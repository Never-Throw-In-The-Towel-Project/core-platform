import { describe, it, expect } from "vitest";
import {
  bodyPartsFor,
  groupByBodyPart,
  physicalFitnessRows,
  BODY_PART_GROUPS,
  HOME_WORKOUTS_KEY,
  UNGROUPED_KEY,
} from "./bodyParts";
import type { ContentItem } from "@/types/database";

// Real titles + tags from the live Physical Fitness library (Vimeo-synced).
function item(title: string, tags: string[]): ContentItem {
  return { id: title, title, tags } as unknown as ContentItem;
}

describe("bodyPartsFor", () => {
  it("maps whole tags to body parts, case- and space-insensitively", () => {
    expect(bodyPartsFor(item("bench press", ["bench press", "Chest", "barbell"]))).toEqual(["chest"]);
    expect(bodyPartsFor(item("x", ["  Upper   Chest "]))).toEqual(["chest"]);
  });

  it("puts a multi-muscle move in every body part it names, in display order", () => {
    expect(bodyPartsFor(item("dips", ["dips", "triceps", "bodyweight", "chest"]))).toEqual(["chest", "arms"]);
    expect(bodyPartsFor(item("hyperextension", ["hyperextension", "lower back", "core"]))).toEqual(["back", "core"]);
  });

  it("never matches a body-part word inside another tag", () => {
    // A back row, not a chest move.
    expect(bodyPartsFor(item("chest supported row", ["row", "back", "chest supported"]))).toEqual(["back"]);
    // A back row, not an arm move.
    expect(bodyPartsFor(item("single arm bent over row", ["bent over row", "back", "single arm"]))).toEqual(["back"]);
    // A core move, not legs.
    expect(bodyPartsFor(item("leg raises", ["leg raises", "core", "abs"]))).toEqual(["core"]);
  });

  it("returns nothing for tags that name no body part, or no tags", () => {
    expect(bodyPartsFor(item("x", ["barbell", "strength"]))).toEqual([]);
    expect(bodyPartsFor(item("x", []))).toEqual([]);
  });

  it("keeps every group's tags lower-case and trimmed (they're matched against normalised tags)", () => {
    for (const g of BODY_PART_GROUPS) for (const t of g.tags) expect(t).toBe(t.trim().toLowerCase());
  });
});

describe("groupByBodyPart", () => {
  const library = [
    item("dips", ["dips", "triceps", "bodyweight", "chest"]),
    item("Barbell squat", ["squat", "barbell", "legs", "strength"]),
    item("bench press", ["bench press", "chest", "barbell", "strength"]),
    item("leg raises", ["leg raises", "core", "abs"]),
    item("walking", ["walking", "movement", "outdoors"]),
    item("mystery upload", ["barbell"]),
  ];

  it("returns non-empty rows in the fixed order, each keeping the incoming (newest-first) order", () => {
    const rows = groupByBodyPart(library);
    expect(rows.map((r) => r.key)).toEqual(["chest", "arms", "legs", "core", "full_body", UNGROUPED_KEY]);
    expect(rows[0].items.map((i) => i.title)).toEqual(["dips", "bench press"]);
    expect(rows.find((r) => r.key === "arms")?.items.map((i) => i.title)).toEqual(["dips"]);
  });

  it("never drops a video: an unmatched one lands in the closing 'More to try' row", () => {
    const rows = groupByBodyPart(library);
    const more = rows.at(-1)!;
    expect(more.label).toBe("More to try");
    expect(more.items.map((i) => i.title)).toEqual(["mystery upload"]);
    const placed = new Set(rows.flatMap((r) => r.items.map((i) => i.id)));
    expect(placed.size).toBe(library.length);
  });

  it("returns no rows for no videos", () => {
    expect(groupByBodyPart([])).toEqual([]);
  });
});

describe("physicalFitnessRows", () => {
  const withSetting = (title: string, tags: string[], workout_setting: "home" | "gym" | null) =>
    ({ ...item(title, tags), workout_setting }) as ContentItem;

  const library = [
    withSetting("tricep dips 2", ["triceps", "dips", "bodyweight"], "home"),
    withSetting("bench press", ["bench press", "chest", "barbell"], "gym"),
    withSetting("hip raises", ["hip raises", "glutes", "core"], "home"),
    withSetting("walking", ["walking", "movement", "outdoors"], null),
  ];

  it("leads with a 'Home workouts' row of the home-classified videos, newest-first order kept", () => {
    const rows = physicalFitnessRows(library);
    expect(rows[0].key).toBe(HOME_WORKOUTS_KEY);
    expect(rows[0].label).toBe("Home workouts");
    expect(rows[0].items.map((i) => i.title)).toEqual(["tricep dips 2", "hip raises"]);
  });

  it("keeps home videos in their body-part rows too, after the Home row", () => {
    const rows = physicalFitnessRows(library);
    expect(rows.slice(1)).toEqual(groupByBodyPart(library));
    expect(rows.find((r) => r.key === "arms")?.items.map((i) => i.title)).toEqual(["tricep dips 2"]);
  });

  it("never treats gym or unclassified videos as home, even bodyweight-tagged ones", () => {
    const rows = physicalFitnessRows([withSetting("chin ups", ["chin ups", "back", "bodyweight"], null)]);
    expect(rows.map((r) => r.key)).toEqual(["back"]);
  });

  it("drops the Home row when nothing is classified home (no empty carousel)", () => {
    const rows = physicalFitnessRows(library.filter((i) => i.workout_setting !== "home"));
    expect(rows.some((r) => r.key === HOME_WORKOUTS_KEY)).toBe(false);
  });
});
