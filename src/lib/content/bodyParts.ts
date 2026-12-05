// Physical Fitness is browsed as one carousel per body part (Anthony: "searched
// left to right on a carousel"). There's no body-part column -- the grouping is
// derived from the free-text tags each video carries from Vimeo ("chest",
// "triceps", "legs"...). PURE (no DB) so it's unit-testable.
//
// Matching is on WHOLE tags (case-insensitive, trimmed), never on words inside
// a tag: word matching mis-files real videos -- "chest supported" (a back row),
// "single arm" (a row), "leg raises" (a core move) would all land in the wrong
// carousel. Each group lists the exact tags that mean it.
//
// A video carrying tags for several body parts (dips: triceps + chest) appears
// in each of those carousels -- a member looking for chest work should find it.
// A video matching none (walking, a future untagged upload) is never dropped:
// it goes in the closing "More" carousel.

import type { ContentItem } from "@/types/database";

export type BodyPartKey = "chest" | "back" | "shoulders" | "arms" | "legs" | "core" | "full_body";

export const BODY_PART_GROUPS: ReadonlyArray<{ key: BodyPartKey; label: string; tags: readonly string[] }> = [
  { key: "chest", label: "Chest", tags: ["chest", "upper chest", "chest press", "pecs"] },
  { key: "back", label: "Back", tags: ["back", "lower back", "upper back", "lats", "traps"] },
  { key: "shoulders", label: "Shoulders", tags: ["shoulders", "delts", "rear delts", "front delts"] },
  { key: "arms", label: "Arms", tags: ["arms", "biceps", "triceps", "forearms"] },
  { key: "legs", label: "Legs & glutes", tags: ["legs", "glutes", "hamstrings", "quads", "calves", "squat"] },
  { key: "core", label: "Core", tags: ["core", "abs", "obliques"] },
  {
    key: "full_body",
    label: "Full body & movement",
    tags: ["full body", "olympic lift", "movement", "walking", "cardio", "conditioning", "mobility"],
  },
];

/** The catch-all carousel for videos whose tags name no body part. */
export const UNGROUPED_KEY = "more" as const;
export const UNGROUPED_LABEL = "More to try";

export type BodyPartRow = { key: BodyPartKey | typeof UNGROUPED_KEY; label: string; items: ContentItem[] };

/** The "Home workouts" sub-category leading the Physical Fitness view. */
export const HOME_WORKOUTS_KEY = "home" as const;
export const HOME_WORKOUTS_LABEL = "Home workouts";

export type PhysicalFitnessRow = {
  key: BodyPartRow["key"] | typeof HOME_WORKOUTS_KEY;
  label: string;
  items: ContentItem[];
};

const TAG_TO_GROUPS: ReadonlyMap<string, BodyPartKey[]> = (() => {
  const map = new Map<string, BodyPartKey[]>();
  for (const group of BODY_PART_GROUPS) {
    for (const tag of group.tags) map.set(tag, [...(map.get(tag) ?? []), group.key]);
  }
  return map;
})();

const normaliseTag = (tag: string) => tag.trim().toLowerCase().replace(/\s+/g, " ");

/** The body parts a video's tags name, in BODY_PART_GROUPS order. */
export function bodyPartsFor(item: Pick<ContentItem, "tags">): BodyPartKey[] {
  const hits = new Set<BodyPartKey>();
  for (const tag of item.tags ?? []) {
    for (const key of TAG_TO_GROUPS.get(normaliseTag(tag)) ?? []) hits.add(key);
  }
  return BODY_PART_GROUPS.map((g) => g.key).filter((k) => hits.has(k));
}

/**
 * Split a category's videos into body-part carousels, in a fixed order (Chest,
 * Back, Shoulders, Arms, Legs & glutes, Core, Full body & movement, then More).
 * Each row keeps the incoming order (the Library's newest-first). Empty rows
 * are dropped, so a carousel never renders empty.
 */
export function groupByBodyPart(items: ContentItem[]): BodyPartRow[] {
  const rows = new Map<BodyPartRow["key"], ContentItem[]>();
  for (const item of items) {
    const parts = bodyPartsFor(item);
    const keys: BodyPartRow["key"][] = parts.length > 0 ? parts : [UNGROUPED_KEY];
    for (const key of keys) rows.set(key, [...(rows.get(key) ?? []), item]);
  }
  const ordered: BodyPartRow[] = BODY_PART_GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    items: rows.get(g.key) ?? [],
  }));
  ordered.push({ key: UNGROUPED_KEY, label: UNGROUPED_LABEL, items: rows.get(UNGROUPED_KEY) ?? [] });
  return ordered.filter((r) => r.items.length > 0);
}

/**
 * The Physical Fitness carousels: a leading "Home workouts" row, then the
 * body-part rows (groupByBodyPart). "Home" is NOT guessed from tags -- it's the
 * explicit content_items.workout_setting classification content ops set in the
 * Studio / CSV importer, the same source Workout Wednesday's Home mode reads
 * (listWorkoutVideos), so one decision drives both. A home video ALSO stays in
 * its body-part rows (a member browsing Chest should still find it). The Home
 * row is dropped when nothing is classified home, like every other empty row.
 */
export function physicalFitnessRows(items: ContentItem[]): PhysicalFitnessRow[] {
  const home = items.filter((i) => i.workout_setting === "home");
  const rows: PhysicalFitnessRow[] = groupByBodyPart(items);
  return home.length > 0 ? [{ key: HOME_WORKOUTS_KEY, label: HOME_WORKOUTS_LABEL, items: home }, ...rows] : rows;
}
