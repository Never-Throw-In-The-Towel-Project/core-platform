import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A chainable query builder whose awaited result ({ data, count }) depends on the
// `.eq("category", …)` value the caller pins — enough to exercise listContentItems
// through listCategoryShelves without a real Supabase client.
function makeClient(byCategory: Record<string, { data: unknown[]; count: number }>) {
  return {
    from: () => {
      let category: string | undefined;
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        eq: (col: string, val: unknown) => {
          if (col === "category") category = String(val);
          return b;
        },
        neq: () => b,
        order: () => b,
        gt: () => b,
        lte: () => b,
        or: () => b,
        range: () => b,
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
          Promise.resolve(
            (category && byCategory[category]) || { data: [], count: 0 }
          ).then(onF, onR),
      });
      return b;
    },
  };
}

const { listCategoryShelves } = await import("./queries");

describe("listCategoryShelves", () => {
  it("returns a shelf per non-empty category, in the given order, carrying the exact total", async () => {
    const client = makeClient({
      mental_fitness: { data: [{ id: "a" }, { id: "b" }], count: 24 },
      physical_fitness: { data: [{ id: "c" }], count: 31 },
      nutrition: { data: [], count: 0 }, // empty → must be dropped
      tools_tips: { data: [{ id: "d" }], count: 5 },
    });

    const shelves = await listCategoryShelves(
      client as unknown as Parameters<typeof listCategoryShelves>[0],
      ["mental_fitness", "physical_fitness", "nutrition", "tools_tips"],
      { maxItems: 12 }
    );

    // Order preserved; the empty category (nutrition) dropped.
    expect(shelves.map((s) => s.category)).toEqual(["mental_fitness", "physical_fitness", "tools_tips"]);
    // The total is the category's exact count, not the number of items shown.
    expect(shelves[0]).toMatchObject({ category: "mental_fitness", total: 24 });
    expect(shelves[0].items).toHaveLength(2);
    expect(shelves.find((s) => s.category === "nutrition")).toBeUndefined();
  });

  it("returns an empty array when no category has content", async () => {
    const client = makeClient({});
    const shelves = await listCategoryShelves(
      client as unknown as Parameters<typeof listCategoryShelves>[0],
      ["mental_fitness", "physical_fitness"],
      { maxItems: 12 }
    );
    expect(shelves).toEqual([]);
  });
});
