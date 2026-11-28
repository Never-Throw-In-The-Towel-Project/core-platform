import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

// Mock the service-role admin client: record upserts/updates.
const upsert = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const eq = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const update = vi.fn(() => ({ eq }));
const fromMock = vi.fn(() => ({ upsert, update }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: fromMock }) }));

const { grantCompLicence, revokeCompanyLicence } = await import("./companyBilling");
const { DIRECT_COMPANY_ID } = await import("@/lib/tenant/constants");

beforeEach(() => vi.clearAllMocks());

describe("grantCompLicence", () => {
  it("upserts a 'comp' licence carrying the given terms, with no lapse", async () => {
    const res = await grantCompLicence({
      companyId: "co-1",
      seats: 50,
      perHeadPricePence: 2000,
      interval: "month",
      collectionMethod: "invoice",
    });
    expect(res.ok).toBe(true);
    expect(fromMock).toHaveBeenCalledWith("company_subscriptions");
    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      company_id: "co-1",
      status: "comp",
      seats: 50,
      per_head_price_pence: 2000,
      interval: "month",
      collection_method: "invoice",
      cancel_at_period_end: false,
      grace_until: null,
    });
  });

  it("rejects the DIRECT (B2C) company — never a company licence there", async () => {
    const res = await grantCompLicence({
      companyId: DIRECT_COMPANY_ID,
      seats: 1,
      perHeadPricePence: 0,
      interval: "month",
      collectionMethod: "invoice",
    });
    expect(res.ok).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("rejects non-positive seats", async () => {
    const res = await grantCompLicence({
      companyId: "co-1",
      seats: 0,
      perHeadPricePence: 0,
      interval: "month",
      collectionMethod: "invoice",
    });
    expect(res.ok).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("revokeCompanyLicence", () => {
  it("cancels with no grace, so the resolver drops employees to Freemium at once", async () => {
    const res = await revokeCompanyLicence("co-1");
    expect(res.ok).toBe(true);
    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "canceled", cancel_at_period_end: false, grace_until: null });
    expect(eq).toHaveBeenCalledWith("company_id", "co-1");
  });
});
