import { describe, it, expect } from "vitest";
import { planVimeoMetadataPatch, hasVimeoMetadataChange, type VimeoMetadataRow } from "./metadataPlan";

// A stored row that is fully in sync with `vid()` below (same title, thumb,
// duration, hash, and a baselined synced_name). Override per case.
function row(overrides: Partial<VimeoMetadataRow> = {}): VimeoMetadataRow {
  return {
    title: "Morning Reset",
    thumbnail_url: "https://cdn/thumb-A",
    duration_seconds: 300,
    vimeo_hash: "hashA",
    vimeo_synced_name: "Morning Reset",
    ...overrides,
  };
}

function vid(overrides: Partial<{ name: string; thumbnailUrl: string | null; durationSeconds: number | null; hash: string | null }> = {}) {
  return { name: "Morning Reset", thumbnailUrl: "https://cdn/thumb-A", durationSeconds: 300, hash: "hashA", ...overrides };
}

describe("planVimeoMetadataPatch — objective fields", () => {
  it("is empty when nothing drifted", () => {
    expect(planVimeoMetadataPatch(row(), vid())).toEqual({});
    expect(hasVimeoMetadataChange(planVimeoMetadataPatch(row(), vid()))).toBe(false);
  });

  it("updates a changed thumbnail / duration / hash", () => {
    const patch = planVimeoMetadataPatch(row(), vid({ thumbnailUrl: "https://cdn/thumb-B", durationSeconds: 420, hash: "hashB" }));
    expect(patch).toEqual({ thumbnail_url: "https://cdn/thumb-B", duration_seconds: 420, vimeo_hash: "hashB" });
  });

  it("never nulls a stored value when Vimeo omits the field", () => {
    const patch = planVimeoMetadataPatch(row(), vid({ thumbnailUrl: null, durationSeconds: null, hash: null }));
    expect(patch).toEqual({}); // stored thumb/duration/hash kept
  });

  it("fills a stored null when Vimeo now has a value", () => {
    const patch = planVimeoMetadataPatch(
      row({ thumbnail_url: null, duration_seconds: null, vimeo_hash: null }),
      vid()
    );
    expect(patch).toEqual({ thumbnail_url: "https://cdn/thumb-A", duration_seconds: 300, vimeo_hash: "hashA" });
  });
});

describe("planVimeoMetadataPatch — title (operator-curation guard)", () => {
  it("propagates a Vimeo rename when the title is un-curated (title === synced_name)", () => {
    const patch = planVimeoMetadataPatch(
      row({ title: "Morning Reset", vimeo_synced_name: "Morning Reset" }),
      vid({ name: "Morning Reset (v2)" })
    );
    expect(patch.title).toBe("Morning Reset (v2)");
    expect(patch.vimeo_synced_name).toBe("Morning Reset (v2)");
  });

  it("never touches a curated title (title !== synced_name), even when Vimeo renames", () => {
    const patch = planVimeoMetadataPatch(
      row({ title: "Member-facing name", vimeo_synced_name: "Raw Vimeo Upload" }),
      vid({ name: "Raw Vimeo Upload RENAMED" })
    );
    expect(patch.title).toBeUndefined();
    expect(patch.vimeo_synced_name).toBeUndefined();
  });

  it("baselines synced_name on a never-baselined row WITHOUT changing the title", () => {
    // Pre-existing row: synced_name null. Even though the live title differs from
    // Vimeo's current name, we can't prove it's un-curated — so set the baseline
    // and leave the title alone.
    const patch = planVimeoMetadataPatch(
      row({ title: "Hand-picked title", vimeo_synced_name: null }),
      vid({ name: "Vimeo Original" })
    );
    expect(patch.vimeo_synced_name).toBe("Vimeo Original");
    expect(patch.title).toBeUndefined();
  });

  it("baselines synced_name to the live title when they already match (null baseline)", () => {
    const patch = planVimeoMetadataPatch(
      row({ title: "Morning Reset", vimeo_synced_name: null }),
      vid({ name: "Morning Reset" })
    );
    expect(patch.vimeo_synced_name).toBe("Morning Reset");
    expect(patch.title).toBeUndefined();
  });

  it("normalises the Vimeo name the same way the importer does (trim + fallback)", () => {
    // Blank Vimeo name → the "Untitled Vimeo video" fallback, so an un-curated
    // row whose title is that fallback stays in sync (no spurious title write).
    const patch = planVimeoMetadataPatch(
      row({ title: "Untitled Vimeo video", vimeo_synced_name: "Untitled Vimeo video" }),
      vid({ name: "   " })
    );
    expect(patch.title).toBeUndefined();
    expect(patch.vimeo_synced_name).toBeUndefined();
  });

  it("trims whitespace before comparing (no no-op rename)", () => {
    const patch = planVimeoMetadataPatch(
      row({ title: "Morning Reset", vimeo_synced_name: "Morning Reset" }),
      vid({ name: "  Morning Reset  " })
    );
    expect(patch).toEqual({}); // trimmed name equals the title → nothing to do
  });
});
