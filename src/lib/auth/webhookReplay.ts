import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Replay guard for the Supabase Auth "Send Email" hook (security remediation,
 * Wave 4). verifyStandardWebhook (./webhookVerify.ts) proves a request is signed
 * and its timestamp is within 5 minutes, but a captured request can be replayed
 * verbatim inside that window. So each verified `webhook-id` is claimed for 10
 * minutes (the whole window a signed request stays acceptable, see the
 * migration 20261222180000_auth_hook_replay_guard.sql) and a second delivery of
 * the same id is refused.
 *
 *   claimed      first time seen: go ahead and send.
 *   replay       already seen in the last 10 minutes: do not send again.
 *   unavailable  the guard itself failed (DB error or migration not applied).
 *
 * The route FAILS OPEN on `unavailable`, logging an alertable line: the request
 * is still signature- and timestamp-verified, the worst a replay does is re-send
 * the same email to the account's own address, while failing closed would stop
 * every sign-in, invite and recovery email whenever the guard's table is
 * unreachable.
 */
export type WebhookClaim = "claimed" | "replay" | "unavailable";

export async function claimWebhookId(webhookId: string): Promise<WebhookClaim> {
  try {
    const { data, error } = await createAdminClient().rpc("claim_auth_hook_webhook_id", {
      p_webhook_id: webhookId,
    });
    if (error) {
      console.error(
        JSON.stringify({ event: "auth_hook_replay_guard_unavailable", cause: String(error.message).slice(0, 300) })
      );
      return "unavailable";
    }
    return data === true ? "claimed" : "replay";
  } catch (err) {
    console.error(JSON.stringify({ event: "auth_hook_replay_guard_unavailable", cause: String(err).slice(0, 300) }));
    return "unavailable";
  }
}

/** Free a claim after a failed send, so a genuine retry of the same delivery
 *  (Standard Webhooks retries reuse the id) isn't mistaken for a replay.
 *  Best-effort: if this fails the id simply ages out after 10 minutes. */
export async function releaseWebhookId(webhookId: string): Promise<void> {
  try {
    await createAdminClient().rpc("release_auth_hook_webhook_id", { p_webhook_id: webhookId });
  } catch {
    // Ages out on its own.
  }
}
