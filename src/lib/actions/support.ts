"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getProfile } from "@/lib/auth/dal";
import {
  dispatchSupportAlert,
  verifyAckToken,
  type AlertKind,
  type AlertRoute,
  type DeliveryStatus,
} from "@/lib/support/alert";
import type { Company, SupportUrgency } from "@/types/database";

const SupportRequestSchema = z.object({
  stayAnonymous: z.boolean(),
  displayName: z.string().max(100).optional(),
  urgency: z.enum(["check_in", "talk_today", "urgent"]),
  contactMethod: z.string().max(200).optional(),
});

// ---------------------------------------------------------------------------
// Repeat / flood handling (finding M4). The rule this whole function is built
// around: a genuine cry for help is NEVER blocked or silently dropped. Every
// submit is recorded and the person always sees the helpline. What we limit is
// how often a real person's phone gets paged, not whether a request exists.
//
//   * ATTACH: a repeat from the same member within ATTACH_WINDOW_MINUTES of a
//     still-open ('new') request is attached to that request (repeat_count,
//     last_repeat_at, urgency raised to the higher of the two) instead of
//     becoming a second row -- and no second SMS/email goes out. A repeat that
//     RAISES the urgency (say check_in -> urgent) is the one exception: that is
//     new information the responder needs, so one "UPDATE" alert goes out. As
//     urgency only ever rises, a single request can produce at most two such
//     updates.
//   * HOURLY CAP: once a company's own support contact has had
//     COMPANY_ALERTS_PER_HOUR alerts in the last hour, further alerts route to
//     the NTITT fallback contact instead -- a human still gets every one, but a
//     flood (one account or many) can't alert-bomb a first-aider's phone. If the
//     fallback isn't configured the alert goes to the company contact anyway.
//
// Both decisions are made inside the database by service-role-only functions
// (private.record_support_request / private.claim_support_alert_route, migration
// 20261222000000) under an advisory lock, so a double-tap or a parallel flood
// can't race past them. The member never gets UPDATE on support_requests: the
// old FOR ALL policy let a member rewrite their own row's status or
// delivery_status over REST (e.g. mark it 'contacted' and silence escalation).
//
// The first request is unaffected by any of this: it is logged, alerted, and
// still escalates on monitor-support-response-time's timer if unanswered.
// ---------------------------------------------------------------------------
const ATTACH_WINDOW_MINUTES = 10;
const COMPANY_ALERTS_PER_HOUR = 3;

export type SupportActionState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "success"; attached?: boolean };

type RecordedRequest = { id: string; attached: boolean; urgencyRaised: boolean; urgency: SupportUrgency };

/**
 * Record the request, trying each path in turn so that a failure in one never
 * loses it:
 *   1. private.record_support_request (service role) -- atomic attach-or-insert.
 *   2. a plain service-role insert -- e.g. if the code deploys before the
 *      migration, or the RPC errors for any other reason. No attach, but a
 *      duplicate row is far better than a lost request.
 *   3. the member's own session insert (RLS tenant-locked, C1) -- if the
 *      service-role client itself is unavailable.
 * Returns null only if every path failed.
 */
async function recordSupportRequest(row: {
  userId: string;
  companyId: string;
  contactDisplayName: string | null;
  urgency: SupportUrgency;
  contactMethod: string | null;
}): Promise<RecordedRequest | null> {
  const insertRow = {
    user_id: row.userId,
    company_id: row.companyId,
    contact_display_name: row.contactDisplayName,
    urgency: row.urgency,
    contact_method: row.contactMethod,
  };

  try {
    const admin = createAdminClient("private");
    try {
      const { data, error } = await admin.rpc("record_support_request", {
        p_user_id: row.userId,
        p_company_id: row.companyId,
        p_contact_display_name: row.contactDisplayName,
        p_urgency: row.urgency,
        p_contact_method: row.contactMethod,
        p_attach_window_minutes: ATTACH_WINDOW_MINUTES,
      });
      const r = Array.isArray(data) ? data[0] : data;
      if (!error && r?.request_id) {
        return {
          id: String(r.request_id),
          attached: Boolean(r.attached),
          urgencyRaised: Boolean(r.urgency_raised),
          urgency: (r.urgency as SupportUrgency) ?? row.urgency,
        };
      }
      console.error("[support] record_support_request failed; falling back to a direct insert", error);
    } catch (err) {
      console.error("[support] record_support_request threw; falling back to a direct insert", err);
    }

    const { data, error } = await admin.from("support_requests").insert(insertRow).select("id").single();
    if (!error && data) return { id: String(data.id), attached: false, urgencyRaised: false, urgency: row.urgency };
    console.error("[support] service-role insert failed; falling back to the session insert", error);
  } catch (err) {
    console.error("[support] service-role client unavailable; falling back to the session insert", err);
  }

  try {
    const sessionClient = await createClient("private");
    const { data, error } = await sessionClient.from("support_requests").insert(insertRow).select("id").single();
    if (!error && data) return { id: String(data.id), attached: false, urgencyRaised: false, urgency: row.urgency };
    console.error("[support] session insert failed -- request NOT recorded", error);
  } catch (err) {
    console.error("[support] session insert threw -- request NOT recorded", err);
  }
  return null;
}

/** Ask the DB which contact this alert goes to (and count it). Fails open to
 *  the company's own contact: the cap is a courtesy to the first-aider, never a
 *  reason to send nothing. */
async function claimAlertRoute(requestId: string, companyId: string, kind: AlertKind): Promise<AlertRoute> {
  const fallbackAvailable = Boolean(
    process.env.NTITT_FALLBACK_CONTACT_PHONE?.trim() || process.env.NTITT_FALLBACK_CONTACT_EMAIL?.trim()
  );
  try {
    const { data, error } = await createAdminClient("private").rpc("claim_support_alert_route", {
      p_request_id: requestId,
      p_company_id: companyId,
      p_kind: kind,
      p_fallback_available: fallbackAvailable,
      p_limit_per_hour: COMPANY_ALERTS_PER_HOUR,
    });
    if (!error && (data === "company" || data === "fallback")) return data;
    console.error("[support] claim_support_alert_route failed; routing to the company contact", error);
  } catch (err) {
    console.error("[support] claim_support_alert_route threw; routing to the company contact", err);
  }
  return "company";
}

export async function submitSupportRequest(
  _prevState: SupportActionState,
  formData: FormData
): Promise<SupportActionState> {
  // Every screen shows this button, but submitting still requires a session
  // -- "Ask for Support" identifies a real platform user internally (even
  // when they choose to appear anonymous to the responder), it is not an
  // open unauthenticated form.
  //
  // companyId always comes from the caller's own profile, never a
  // client-submitted value -- previously this trusted a hidden form field,
  // which let a tampered request pollute another company's support-count
  // KPI and route the Twilio/email alert to a different company's real
  // contact. Same defense-in-depth pattern as inviteEmployee
  // (lib/actions/invite.ts).
  const profile = await getProfile();

  const parsed = SupportRequestSchema.safeParse({
    stayAnonymous: formData.get("stayAnonymous") === "true",
    displayName: formData.get("displayName") || undefined,
    urgency: formData.get("urgency"),
    contactMethod: formData.get("contactMethod") || undefined,
  });

  if (!parsed.success) {
    return { status: "error", message: "Please check the form and try again." };
  }

  const companyId = profile.company_id;
  const { stayAnonymous, displayName, urgency, contactMethod } = parsed.data;
  const contactDisplayName = stayAnonymous ? null : displayName?.trim() || null;
  const trimmedContactMethod = contactMethod?.trim() || null;

  const request = await recordSupportRequest({
    userId: profile.id,
    companyId,
    contactDisplayName,
    urgency,
    contactMethod: trimmedContactMethod,
  });

  if (!request) {
    return {
      status: "error",
      message: "Something went wrong submitting this. Please call the helpline if this is urgent.",
    };
  }

  // A repeat attached to the open request: recorded, no second page -- unless
  // it raised the urgency, which the responder needs to know.
  if (request.attached && !request.urgencyRaised) {
    return { status: "success", attached: true };
  }
  const kind: AlertKind = request.attached ? "urgency_raised" : "initial";

  // Look up where to route the alert. The support_contact_* columns are no
  // longer readable by the RLS session (`authenticated`) client -- they were
  // world-readable via the anon key before
  // 20260810020000_restrict_company_contact_columns.sql restricted them to
  // service_role. So this read uses the admin client. That's the correct
  // client for it anyway: this is staff routing info, not the user's own
  // private data, and the admin client already handles every other
  // support_contact_* read (the Twilio webhook and both cron jobs).
  //
  // A failure here degrades rather than fails the action outright: the
  // request is already saved, so a throw just means "skip the alert dispatch"
  // -- the monitor cron still escalates it on its timer.
  let company: Pick<
    Company,
    "name" | "support_contact_name" | "support_contact_phone" | "support_contact_email"
  > | null = null;
  try {
    const adminClient = createAdminClient();
    const { data } = await adminClient
      .from("companies")
      .select("name, support_contact_name, support_contact_phone, support_contact_email")
      .eq("id", companyId)
      .single();
    company = data;
  } catch {
    company = null;
  }

  if (company) {
    const route = await claimAlertRoute(request.id, companyId, kind);
    const deliveryStatus = await dispatchSupportAlert(
      {
        requestId: request.id,
        company,
        contactDisplayName,
        // For an attached repeat this is the request's (raised) urgency.
        urgency: request.urgency,
        contactMethod: trimmedContactMethod,
      },
      { route, kind }
    );

    // Best-effort status write on an already-saved request, via the service
    // role: members no longer have UPDATE on support_requests (M4). A throw
    // here shouldn't fail the action the user already got a success for.
    try {
      const admin = createAdminClient("private");
      let toWrite: DeliveryStatus = deliveryStatus;
      if (kind === "urgency_raised") {
        const { data: existing } = await admin
          .from("support_requests")
          .select("delivery_status")
          .eq("id", request.id)
          .maybeSingle();
        const prev = (existing?.delivery_status ?? {}) as Partial<DeliveryStatus>;
        toWrite = {
          ...deliveryStatus,
          escalation: prev.escalation ?? deliveryStatus.escalation,
          previous: [
            ...(prev.previous ?? []),
            ...(prev.sms || prev.email
              ? [{ sms: prev.sms!, email: prev.email!, route: prev.route, kind: prev.kind }]
              : []),
          ],
        };
        if (!toWrite.escalation) delete toWrite.escalation;
      }
      await admin.from("support_requests").update({ delivery_status: toWrite }).eq("id", request.id);
    } catch {
      // best-effort; the request itself is already saved
    }
  }

  return request.attached ? { status: "success", attached: true } : { status: "success" };
}

/**
 * Mark an Ask-for-Support request "contacted" -- the side effect that used to
 * live on the ack link's GET (finding E5). Now it runs only from a human
 * submitting the /support/ack landing-page form (a POST), so a link-scanner
 * that fetches the alert link can't silently acknowledge (and thereby silence
 * the escalation in monitor-support-response-time). No session: the company's
 * first-aider / support contact isn't a platform user, so this is gated by the
 * signed ack token re-verified HERE (the landing page's check is for display
 * only), the same trust model the old GET route used. The `.eq("status","new")`
 * keeps it idempotent (a second tap doesn't re-stamp contacted_at), and the
 * service-role client is the correct one -- support_requests is own-rows under
 * RLS and the contact has no session to scope to.
 */
export async function acknowledgeSupportRequest(formData: FormData): Promise<void> {
  const id = String(formData.get("request") ?? "");
  const token = String(formData.get("token") ?? "");
  let done = "error";

  if (id && token && (await verifyAckToken(id, token))) {
    try {
      const admin = createAdminClient("private");
      const { data } = await admin
        .from("support_requests")
        .update({ status: "contacted", contacted_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "new")
        .select("id")
        .maybeSingle();
      done = data ? "contacted" : "already";
    } catch {
      done = "error";
    }
  }

  redirect(`/support/ack?done=${done}`);
}
