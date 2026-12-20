/**
 * Security recon H1 part B: every Pro server action must refuse a member whose
 * plan doesn't include Pro BEFORE it parses input or touches the database.
 *
 * A server action is a public POST endpoint of its own. The (gated) layout and
 * page checks never run for it, so the guard has to live inside the action
 * (node_modules/next/dist/docs/app/guides/data-security.md).
 *
 * This file is an INVENTORY, not a sample:
 *   1. Every "use server" module in src/lib/actions must be classified below as
 *      PRO, ADMIN or OPEN. A new module fails CI until someone decides which.
 *   2. Every export of every PRO module is called as a freemium member with an
 *      EMPTY payload. It must return its exact "upgrade required" result and
 *      make no database call. An empty payload means an unguarded action would
 *      fail validation with a different message, so the guard is proven to run
 *      before parsing. A new export that is not listed here fails CI too.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { initialRoutineState } from "./routineState";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

// A freemium Direct employee who has opted in to everything, so no earlier
// business-rule check (e.g. "accept the community guidelines first") can return
// before the guard and make a missing guard look present.
const freemiumProfile = {
  id: "11111111-1111-4111-8111-111111111111",
  role: "employee",
  company_id: "00000000-0000-0000-0000-000000000001",
  timezone: "UTC",
  community_opt_in: true,
  display_name: "Test",
};
vi.mock("@/lib/auth/dal", () => ({
  verifySession: vi.fn(async () => ({ userId: freemiumProfile.id, email: "t@example.test" })),
  getProfile: vi.fn(async () => freemiumProfile),
  getOptionalProfile: vi.fn(async () => freemiumProfile),
  requireNtittAdmin: vi.fn(async () => {
    throw new Error("NEXT_REDIRECT /home");
  }),
  requireHrAdmin: vi.fn(async () => {
    throw new Error("NEXT_REDIRECT /home");
  }),
}));

// Every database entry point records itself. The session client still answers
// auth.getUser(), because recordContentProgress resolves its user that way
// before the guard.
const dbCalls: string[] = [];
function fakeClient(kind: string) {
  const record = (what: string) => () => {
    dbCalls.push(`${kind}.${what}`);
    throw new Error(`unexpected database call: ${kind}.${what}`);
  };
  return {
    from: vi.fn(record("from")),
    rpc: vi.fn(record("rpc")),
    schema: vi.fn(record("schema")),
    storage: { from: vi.fn(record("storage")) },
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: freemiumProfile.id } }, error: null })) },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => fakeClient("session")) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => fakeClient("admin")) }));

const hasFullAccess = vi.fn(async () => false);
vi.mock("@/lib/billing/entitlement", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/billing/entitlement")>();
  return { ...real, hasFullAccess };
});

const { UPGRADE_REQUIRED_STATE } = await import("@/lib/billing/entitlement");

// ---------------------------------------------------------------------------
// 1. Module classification
// ---------------------------------------------------------------------------

/** Pro feature modules: every export is checked in section 2. */
const PRO_MODULES = [
  "challenges",
  "community",
  "contentProgress",
  "gamification",
  "habits",
  "morning",
  "night",
  "periodicReview",
  "stand",
  "sundaySetup",
  "themedCheckin",
  "userRoutines",
  "weeklyReview",
] as const;

/** Staff (ntitt_admin) or HR (hr_admin) tools. Each action checks the role
 *  itself and RLS backs it. Not a member paywall concern. */
const ADMIN_MODULES = [
  "aiOrganize",
  "aiSchedule",
  "aiStudio",
  "brainBulk",
  "brainStages",
  "brainTopicManage",
  "brainTopics",
  "communityModeration",
  "companyAdmin",
  "companyBilling",
  "content",
  "contentCalendar",
  "contentFolders",
  "invite",
  "notices",
  "stepChallengeAdmin",
  "vimeoImport",
];

/** Deliberately open to every signed-in member (or the public), Pro or not. */
const OPEN_MODULES: Record<string, string> = {
  account: "export and delete your own account: a legal right, never paywalled",
  auth: "sign in and sign out",
  billing: "buying Pro must work for someone without Pro",
  events: "Events stay on the free plan",
  onboarding: "first-run setup happens before any plan applies",
  pushSubscription: "device registration for support and events notifications",
  settings: "your own settings stay reachable on the free plan",
  signup: "public sign-up",
  steps: "company step programme (decision D3: company_step_* is not gated)",
  stepChallenge: "company step challenge opt-in (decision D3)",
  support: "Get Support is on the free plan and safety-critical",
  welcomeVideo: "the free Welcome screen",
};

describe("server action inventory", () => {
  const dir = __dirname;
  const serverModules = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => /^\s*["']use server["']/.test(readFileSync(join(dir, f), "utf8")))
    .map((f) => f.replace(/\.ts$/, ""))
    .sort();

  it("classifies every 'use server' module as PRO, ADMIN or OPEN, exactly once", () => {
    const classified = [...PRO_MODULES, ...ADMIN_MODULES, ...Object.keys(OPEN_MODULES)];
    expect(new Set(classified).size).toBe(classified.length);
    const unclassified = serverModules.filter((m) => !classified.includes(m));
    expect(unclassified, "Classify these new server-action modules in proActions.inventory.test.ts").toEqual([]);
    const stale = classified.filter((m) => !serverModules.includes(m));
    expect(stale, "These classified modules no longer exist").toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2. Every Pro export rejects a freemium caller before touching anything
// ---------------------------------------------------------------------------

type Call = { args: unknown[]; expected: unknown; admin?: true };
const ADMIN_DENIED = { status: "error", message: "You don’t have access to challenge authoring." };
const state = (): Call => ({ args: [initialRoutineState, new FormData()], expected: UPGRADE_REQUIRED_STATE });

/** module → export → how to call it and the exact refusal it must return.
 *  `admin` entries are staff authoring tools living in a Pro module: they must
 *  refuse a non-admin through their role check (no paywall needed on top). */
const PRO_EXPORTS: Record<(typeof PRO_MODULES)[number], Record<string, Call>> = {
  challenges: {
    enrollInChallenge: state(),
    leaveChallenge: state(),
    setChallengeDayDone: state(),
    createChallenge: { args: [initialRoutineState, new FormData()], expected: ADMIN_DENIED, admin: true },
    addChallengeDay: { args: [initialRoutineState, new FormData()], expected: ADMIN_DENIED, admin: true },
    deleteChallengeDay: { args: [initialRoutineState, new FormData()], expected: ADMIN_DENIED, admin: true },
    setChallengePublished: { args: [initialRoutineState, new FormData()], expected: ADMIN_DENIED, admin: true },
    importChallengeDays: { args: [{ status: "idle" }, new FormData()], expected: ADMIN_DENIED, admin: true },
  },
  community: {
    submitCommunityPost: state(),
    shareBadgeAction: state(),
    submitCommunityComment: state(),
    toggleCommunityLike: { args: ["22222222-2222-4222-8222-222222222222"], expected: { liked: false } },
    reportCommunityPost: state(),
    acceptCommunityGuidelines: { args: [], expected: { ok: false } },
    updatePodcastGuestOptIn: state(),
  },
  contentProgress: {
    recordContentProgress: {
      args: [{ contentItemId: "33333333-3333-4333-8333-333333333333", positionSeconds: 30, durationSeconds: 600 }],
      expected: { ok: false },
    },
  },
  gamification: { syncEarnedBadgesAction: { args: [], expected: { newlyEarned: [] } } },
  habits: {
    createHabitChallengeAction: state(),
    extendHabitChallengeAction: state(),
    markHabitDayAction: state(),
    setHabitStatusAction: state(),
  },
  morning: { submitMorningEntry: state() },
  night: { submitNightEntry: state() },
  periodicReview: { submitPeriodicReview: state() },
  stand: { setStandFundamental: { args: ["__first_key__", true], expected: { ok: false } } },
  sundaySetup: { submitSundaySetup: state() },
  themedCheckin: { submitThemedCheckin: state(), submitWorkoutWednesday: state() },
  userRoutines: {
    createRoutineAction: state(),
    updateRoutineAction: state(),
    setRoutineActiveAction: state(),
    deleteRoutineAction: state(),
    setRoutineDone: { args: ["44444444-4444-4444-8444-444444444444", true], expected: { ok: false } },
  },
  weeklyReview: { submitWeeklyReview: state() },
};

beforeEach(() => {
  dbCalls.length = 0;
  hasFullAccess.mockClear();
  hasFullAccess.mockResolvedValue(false);
});

describe.each(PRO_MODULES)("Pro module %s", (mod) => {
  it("lists every exported function in this inventory", async () => {
    const m = (await import(`./${mod}.ts`)) as Record<string, unknown>;
    const fns = Object.keys(m).filter((k) => typeof m[k] === "function").sort();
    expect(fns, `Add each new export of ${mod}.ts to PRO_EXPORTS`).toEqual(Object.keys(PRO_EXPORTS[mod]).sort());
  });

  it.each(Object.entries(PRO_EXPORTS[mod]))("%s refuses a freemium member and touches nothing", async (name, call) => {
    const m = (await import(`./${mod}.ts`)) as Record<string, (...a: unknown[]) => Promise<unknown>>;
    let args = call.args;
    if (args[0] === "__first_key__") {
      const { STAND_FUNDAMENTAL_KEYS } = await import("@/lib/routines/standConfig");
      args = [STAND_FUNDAMENTAL_KEYS[0], ...args.slice(1)];
    }
    const result = await m[name](...args);
    expect(result).toEqual(call.expected);
    expect(dbCalls, `${mod}.${name} reached the database`).toEqual([]);
    if (!call.admin) expect(hasFullAccess).toHaveBeenCalled();
  });
});

describe("the harness itself can see a database call (control)", () => {
  it("an entitled member's like DOES reach the database", async () => {
    hasFullAccess.mockResolvedValue(true);
    const { toggleCommunityLike } = await import("./community");
    await toggleCommunityLike("22222222-2222-4222-8222-222222222222");
    expect(dbCalls.length).toBeGreaterThan(0);
  });
});
