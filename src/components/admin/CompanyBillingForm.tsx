"use client";

import { useState } from "react";
import {
  grantComplimentaryAccess,
  activateInvoiceAccess,
  startCardCheckout,
} from "@/lib/actions/companyBilling";

const LABEL = "block text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted";
const INPUT =
  "mt-1 w-full border border-rule-border bg-transparent px-3 py-2 text-sm focus:border-foreground focus:outline-none";
const PRIMARY =
  "bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:cursor-not-allowed disabled:opacity-40";
const SECONDARY =
  "border border-rule-border px-4 py-2.5 text-sm font-semibold hover:bg-foreground/[0.03] disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Admin Centre › Companies › Licence & billing — the activation form (Phase 2
 * B2B). Client component so it can show a live billed-total as HQ types and keep
 * the paid actions disabled until the terms can actually be billed (seats ≥ 1 and
 * a per-head price above £0), avoiding an accidental £0 Stripe subscription. The
 * three submit paths are the server actions; complimentary is the free, no-Stripe
 * grant and is deliberately subordinate to the two paid activations.
 */
export function CompanyBillingForm({
  companyId,
  defaults,
}: {
  companyId: string;
  defaults: { seats: number; pounds: string; interval: "month" | "year" };
}) {
  const [seats, setSeats] = useState(String(defaults.seats));
  const [pounds, setPounds] = useState(defaults.pounds);
  const [interval, setIntervalValue] = useState<"month" | "year">(defaults.interval);

  const seatsN = Math.max(0, Math.trunc(Number(seats) || 0));
  const poundsN = Math.max(0, Number(pounds) || 0);
  const total = seatsN * poundsN;
  const per = interval === "year" ? "year" : "month";
  const canBill = seatsN > 0 && poundsN > 0;

  return (
    <form className="mt-6 space-y-6">
      <input type="hidden" name="companyId" value={companyId} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <label className="block">
          <span className={LABEL}>Seats (agreed headcount)</span>
          <input
            className={INPUT}
            type="number"
            name="seats"
            min={1}
            step={1}
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
            required
          />
        </label>
        <label className="block">
          <span className={LABEL}>Per-head price (£)</span>
          <input
            className={INPUT}
            type="number"
            name="perHeadPricePounds"
            min={0}
            step="0.01"
            value={pounds}
            onChange={(e) => setPounds(e.target.value)}
            required
          />
        </label>
        <label className="block">
          <span className={LABEL}>Billing interval</span>
          <select
            className={INPUT}
            name="interval"
            value={interval}
            onChange={(e) => setIntervalValue(e.target.value === "year" ? "year" : "month")}
          >
            <option value="month">Monthly</option>
            <option value="year">Annual</option>
          </select>
        </label>
      </div>

      {/* Live billed-total preview, so HQ sees the amount before activating. */}
      <div className="flex items-baseline justify-between gap-4 border border-rule-hairline bg-foreground/[0.02] px-4 py-3">
        <span className={LABEL}>Billed total</span>
        <span className="text-sm">
          <strong className="text-base">£{total.toFixed(2)}</strong> <span className="text-muted">/ {per}</span>
          <span className="ml-2 text-xs text-muted">
            {seatsN} {seatsN === 1 ? "seat" : "seats"} × £{poundsN.toFixed(2)}
          </span>
        </span>
      </div>

      {/* Paid activation — the two primary paths. */}
      <div className="space-y-2">
        <p className={LABEL}>Activate a paid licence</p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" formAction={activateInvoiceAccess} disabled={!canBill} className={PRIMARY}>
            Activate — invoice
          </button>
          <button type="submit" formAction={startCardCheckout} disabled={!canBill} className={SECONDARY}>
            Activate — card (Checkout)
          </button>
        </div>
        <p className="text-xs text-muted">
          {canBill
            ? "Invoice bills via Stripe, paid on 30-day terms. Card generates a Checkout link to send to the company."
            : "Set seats and a per-head price above £0 to activate a paid licence."}
        </p>
      </div>

      {/* Complimentary — deliberately subordinate (free, no Stripe). */}
      <div className="border-t border-rule-hairline pt-4">
        <button
          type="submit"
          formAction={grantComplimentaryAccess}
          className="border border-rule-hairline px-3 py-2 text-xs font-semibold text-muted hover:border-rule-border hover:text-foreground"
        >
          Grant complimentary access
        </button>
        <p className="mt-1 text-xs text-muted">
          Full access with no Stripe subscription — for pilots or grandfathered partners.
        </p>
      </div>
    </form>
  );
}
