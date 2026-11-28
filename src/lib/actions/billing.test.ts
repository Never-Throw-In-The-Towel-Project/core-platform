import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const verifySession = vi.fn();
const getProfile = vi.fn();
vi.mock("@/lib/auth/dal", () => ({ verifySession, getProfile }));

const checkoutCreate = vi.fn();
vi.mock("@/lib/stripe/client", () => ({ getStripe: () => ({ checkout: { sessions: { create: checkoutCreate } } }) }));

const getOrCreateCustomer = vi.fn(() => Promise.resolve("cus_1"));
const getExistingCustomerId = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({ getOrCreateCustomer, getExistingCustomerId }));

vi.mock("@/lib/billing/trial", () => ({ startAppTrial: vi.fn() }));
vi.mock("@/lib/billing/plans", () => ({ proPriceId: () => "price_pro" }));

const { redirect } = await import("next/navigation");
const { DIRECT_COMPANY_ID } = await import("@/lib/tenant/constants");
const { createCheckout } = await import("./billing");

function form(interval = "month"): FormData {
  const f = new FormData();
  f.set("interval", interval);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.test");
  verifySession.mockResolvedValue({ userId: "u1", email: "u1@test" });
  checkoutCreate.mockResolvedValue({ url: "https://checkout.test/s" });
});

describe("createCheckout — Direct-member self-pay guard", () => {
  it("refuses a partner-company member: redirects to /settings and creates NO Stripe checkout", async () => {
    getProfile.mockResolvedValue({ id: "u1", role: "employee", company_id: "partner-co" });

    await createCheckout(form());

    expect(redirect).toHaveBeenCalledWith("/settings");
    expect(checkoutCreate).not.toHaveBeenCalled();
  });

  it("refuses an hr_admin / ntitt_admin the same way (no charge for access they already have)", async () => {
    getProfile.mockResolvedValue({ id: "u1", role: "ntitt_admin", company_id: DIRECT_COMPANY_ID });

    await createCheckout(form());

    expect(redirect).toHaveBeenCalledWith("/settings");
    expect(checkoutCreate).not.toHaveBeenCalled();
  });

  it("lets a Direct-company member through to Stripe Checkout", async () => {
    getProfile.mockResolvedValue({ id: "u1", role: "employee", company_id: DIRECT_COMPANY_ID });

    await createCheckout(form());

    expect(checkoutCreate).toHaveBeenCalledTimes(1);
    // Redirected to the returned Checkout URL, not the guard's /settings.
    expect(redirect).toHaveBeenCalledWith("https://checkout.test/s");
  });
});
