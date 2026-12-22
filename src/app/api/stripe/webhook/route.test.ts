import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

// Stripe: signature verification + the subscription re-fetch.
const constructEvent = vi.fn();
const retrieve = vi.fn();
vi.mock("@/lib/stripe/client", () => ({
  getStripe: () => ({ webhooks: { constructEvent }, subscriptions: { retrieve } }),
}));

const syncSubscriptionFromStripe = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock("@/lib/billing/sync", () => ({ syncSubscriptionFromStripe }));

const syncCompanySubscriptionFromStripe = vi.fn(() => Promise.resolve({ ok: true }));
const isCompanyStripeCustomer = vi.fn(() => Promise.resolve(false));
vi.mock("@/lib/billing/companyBilling", () => ({ syncCompanySubscriptionFromStripe, isCompanyStripeCustomer }));

const postThrottledChatAlert = vi.fn(() => Promise.resolve("sent"));
vi.mock("@/lib/ops/chatAlert", () => ({ postThrottledChatAlert }));

const { POST } = await import("./route");

function req(body = "{}", sig: string | null = "t=1,v1=sig"): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (sig) headers.set("stripe-signature", sig);
  return new NextRequest("https://app.test/api/stripe/webhook", { method: "POST", body, headers });
}

function subEvent(type: string, payload: Record<string, unknown>) {
  return { id: "evt_1", type, data: { object: { object: "subscription", ...payload } } };
}

const sub = (o: Record<string, unknown>) => ({ id: "sub_1", customer: "cus_1", metadata: {}, ...o });

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks keeps queued mock*Once values; reset these so an unconsumed
  // value can never leak into the next test.
  constructEvent.mockReset();
  retrieve.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  isCompanyStripeCustomer.mockResolvedValue(false);
});

describe("Stripe webhook — authenticity", () => {
  it("500s (not configured) without a webhook secret, never processing the event", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(constructEvent).not.toHaveBeenCalled();
  });

  it("400s without a stripe-signature header", async () => {
    const res = await POST(req("{}", null));
    expect(res.status).toBe(400);
    expect(constructEvent).not.toHaveBeenCalled();
  });

  it("400s on a bad signature and syncs nothing", async () => {
    constructEvent.mockImplementationOnce(() => {
      throw new Error("No signatures found matching the expected signature");
    });
    const res = await POST(req());
    expect(res.status).toBe(400);
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
  });

  it("verifies the RAW body with the configured secret", async () => {
    constructEvent.mockReturnValueOnce({ id: "evt_x", type: "invoice.created", data: { object: {} } });
    await POST(req('{"raw":true}', "t=9,v1=abc"));
    expect(constructEvent).toHaveBeenCalledWith('{"raw":true}', "t=9,v1=abc", "whsec_test");
  });

  it("ACKs (200) events it doesn't handle, without calling Stripe", async () => {
    constructEvent.mockReturnValueOnce({ id: "evt_x", type: "invoice.created", data: { object: {} } });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(retrieve).not.toHaveBeenCalled();
  });
});

describe("Stripe webhook — M1: state comes from Stripe NOW, never the (possibly stale) payload", () => {
  it("a late `updated` carrying 'active' after the sub was deleted syncs the CURRENT 'canceled' state", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({ status: "active" })));
    retrieve.mockResolvedValueOnce(sub({ status: "canceled" }));

    const res = await POST(req());

    expect(res.status).toBe(200);
    expect(retrieve).toHaveBeenCalledWith("sub_1");
    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }));
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalledWith(expect.objectContaining({ status: "active" }));
  });

  it("a late `created` carrying 'incomplete' after payment succeeded syncs the CURRENT 'active' state", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.created", sub({ status: "incomplete" })));
    retrieve.mockResolvedValueOnce(sub({ status: "active" }));

    await POST(req());

    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(expect.objectContaining({ status: "active" }));
  });

  it("`deleted` also syncs from the re-fetched subscription", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.deleted", sub({ status: "canceled" })));
    retrieve.mockResolvedValueOnce(sub({ status: "canceled" }));

    await POST(req());

    expect(retrieve).toHaveBeenCalledWith("sub_1");
    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }));
  });

  it("500s (so Stripe retries) when the re-fetch fails, syncing nothing", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({ status: "active" })));
    retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));

    const res = await POST(req());

    expect(res.status).toBe(500);
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
  });

  it("checkout.session.completed syncs the retrieved subscription with the session (user mapping)", async () => {
    const session = { object: "checkout.session", mode: "subscription", subscription: "sub_1", client_reference_id: "u1" };
    constructEvent.mockReturnValueOnce({ id: "evt_c", type: "checkout.session.completed", data: { object: session } });
    retrieve.mockResolvedValueOnce(sub({ status: "active" }));

    await POST(req());

    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(expect.objectContaining({ status: "active" }), session);
  });

  it("ignores a non-subscription checkout session", async () => {
    constructEvent.mockReturnValueOnce({
      id: "evt_c",
      type: "checkout.session.completed",
      data: { object: { object: "checkout.session", mode: "payment", subscription: null } },
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(retrieve).not.toHaveBeenCalled();
  });
});

describe("Stripe webhook — L2: company licences are routed to the company path", () => {
  it("routes by metadata.company_id", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({ status: "active" })));
    retrieve.mockResolvedValueOnce(sub({ status: "active", metadata: { company_id: "co_1" } }));

    await POST(req());

    expect(syncCompanySubscriptionFromStripe).toHaveBeenCalled();
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
  });

  it("routes by the company's Stripe CUSTOMER when the metadata is missing (e.g. created in the dashboard)", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({ status: "active" })));
    retrieve.mockResolvedValueOnce(sub({ status: "active", customer: "cus_company" }));
    isCompanyStripeCustomer.mockResolvedValueOnce(true);

    await POST(req());

    expect(isCompanyStripeCustomer).toHaveBeenCalledWith("cus_company");
    expect(syncCompanySubscriptionFromStripe).toHaveBeenCalled();
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
  });

  it("routes a member's subscription to the B2C path", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({ status: "active" })));
    retrieve.mockResolvedValueOnce(sub({ status: "active" }));

    await POST(req());

    expect(syncSubscriptionFromStripe).toHaveBeenCalled();
    expect(syncCompanySubscriptionFromStripe).not.toHaveBeenCalled();
  });
});

describe("Stripe webhook — every 500 logs one structured `stripe_webhook_failed` line", () => {
  /** The JSON records of every console.error line that carries the alert key. */
  function failureLines(): Array<Record<string, unknown>> {
    const spy = console.error as unknown as { mock: { calls: unknown[][] } };
    return spy.mock.calls
      .map((args) => args[0])
      .filter((first): first is string => typeof first === "string" && first.includes("stripe_webhook_failed"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it("on a handler failure: event, reason, Stripe event id + type, and the cause", async () => {
    constructEvent.mockReturnValueOnce({ ...subEvent("customer.subscription.updated", sub({})), id: "evt_fail" });
    retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));

    const res = await POST(req());

    expect(res.status).toBe(500);
    const lines = failureLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      event: "stripe_webhook_failed",
      reason: "handler_error",
      stripe_event_id: "evt_fail",
      stripe_event_type: "customer.subscription.updated",
      cause: "Error: Stripe unavailable",
    });
  });

  it("when the webhook secret is not configured", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(failureLines()).toEqual([expect.objectContaining({ event: "stripe_webhook_failed", reason: "not_configured" })]);
  });

  it("when something unexpected throws outside the handler (reading the body fails)", async () => {
    // Reading the body fails: nothing maps it to a response, so the outer guard must.
    const bad = req();
    vi.spyOn(bad, "text").mockRejectedValueOnce(new Error("stream aborted"));
    const res = await POST(bad);
    expect(res.status).toBe(500);
    expect(failureLines()).toEqual([
      expect.objectContaining({ event: "stripe_webhook_failed", reason: "unexpected_error", cause: "Error: stream aborted" }),
    ]);
  });

  it("caps the logged cause so a huge error can't flood the logs", async () => {
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({})));
    retrieve.mockRejectedValueOnce(new Error("x".repeat(5000)));
    await POST(req());
    expect(String(failureLines()[0].cause).length).toBeLessThanOrEqual(500);
  });

  it("does NOT log it for a 400 (bad signature) or a 200, so forged POSTs can't page anyone", async () => {
    constructEvent.mockImplementationOnce(() => {
      throw new Error("bad sig");
    });
    expect((await POST(req())).status).toBe(400);
    constructEvent.mockReturnValueOnce({ id: "evt_x", type: "invoice.created", data: { object: {} } });
    expect((await POST(req())).status).toBe(200);
    constructEvent.mockReturnValueOnce(subEvent("customer.subscription.updated", sub({})));
    retrieve.mockResolvedValueOnce(sub({ status: "active" }));
    expect((await POST(req())).status).toBe(200);
    expect(failureLines()).toHaveLength(0);
  });

  it("posts a throttled Google Chat alert keyed by failure reason on a 500, and none on a 400", async () => {
    constructEvent.mockReturnValueOnce({ ...subEvent("customer.subscription.updated", sub({})), id: "evt_chat" });
    retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));
    await POST(req());
    expect(postThrottledChatAlert).toHaveBeenCalledTimes(1);
    const [key, text, windowMs] = postThrottledChatAlert.mock.calls[0] as unknown as [string, string, number];
    expect(key).toBe("stripe_webhook_failed:handler_error");
    expect(text).toContain("Stripe webhook failed");
    expect(text).toContain("customer.subscription.updated evt_chat");
    expect(windowMs).toBe(10 * 60_000);

    postThrottledChatAlert.mockClear();
    constructEvent.mockImplementationOnce(() => {
      throw new Error("bad sig");
    });
    await POST(req());
    expect(postThrottledChatAlert).not.toHaveBeenCalled();
  });
});
