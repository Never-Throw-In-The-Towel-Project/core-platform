import { describe, it, expect } from "vitest";
import { vimeoLivenessVerdict, vimeoRepublishCandidates, vimeoRetireCandidates } from "./reconcilePlan";
import type { VimeoResult } from "./client";
import type { VimeoVideoRef } from "./parse";

// A minimal present-and-embeddable video ref; override per case.
function video(overrides: Partial<VimeoVideoRef> = {}): VimeoVideoRef {
  return {
    id: "123",
    name: "A video",
    description: null,
    durationSeconds: null,
    thumbnailUrl: null,
    hash: null,
    privacyView: "anybody",
    privacyEmbed: "public",
    embeddable: true,
    link: null,
    status: "available",
    ...overrides,
  };
}

const ok = (v: VimeoVideoRef): VimeoResult<VimeoVideoRef> => ({ ok: true, data: v });
const fail = (status?: number): VimeoResult<VimeoVideoRef> => ({ ok: false, error: "nope", status });

describe("vimeoLivenessVerdict", () => {
  it("retires a video Vimeo reports as gone (404)", () => {
    expect(vimeoLivenessVerdict(fail(404))).toBe("retire");
  });

  it("retires a video that still exists but can no longer be embedded", () => {
    expect(vimeoLivenessVerdict(ok(video({ embeddable: false, privacyEmbed: "private" })))).toBe("retire");
  });

  it("keeps a present, embeddable video", () => {
    expect(vimeoLivenessVerdict(ok(video()))).toBe("keep");
  });

  it("keeps a present, embeddable video even while it's still transcoding", () => {
    // Transcoding is transient — it'll play once Vimeo finishes, so don't retire.
    expect(vimeoLivenessVerdict(ok(video({ status: "transcoding" })))).toBe("keep");
  });

  it.each([401, 403, 429, 500, 502, 503])(
    "is uncertain (never retires) on a non-404 error status %i",
    (status) => {
      expect(vimeoLivenessVerdict(fail(status))).toBe("uncertain");
    }
  );

  it("is uncertain on a network error with no status (never retires)", () => {
    expect(vimeoLivenessVerdict(fail(undefined))).toBe("uncertain");
  });
});

describe("vimeoRetireCandidates", () => {
  const rows = [
    { id: "a", vimeo_id: "1" },
    { id: "b", vimeo_id: "2" },
    { id: "c", vimeo_id: "3" },
  ];

  it("flags only published videos absent from the present+playable set", () => {
    const present = new Set(["1", "3"]);
    expect(vimeoRetireCandidates(rows, present).map((r) => r.id)).toEqual(["b"]);
  });

  it("returns nothing when every published video is present", () => {
    expect(vimeoRetireCandidates(rows, new Set(["1", "2", "3"]))).toEqual([]);
  });

  it("flags every video when the present set is empty", () => {
    // NB: the caller guards against acting on a wholesale-empty scan; this helper
    // just reports the set difference.
    expect(vimeoRetireCandidates(rows, new Set()).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("never treats a null vimeo_id as a candidate (no id to verify)", () => {
    const withNull = [{ id: "x", vimeo_id: null }, { id: "y", vimeo_id: "9" }];
    expect(vimeoRetireCandidates(withNull, new Set()).map((r) => r.id)).toEqual(["y"]);
  });

  it("narrows the row type so vimeo_id is non-null for the caller", () => {
    const [c] = vimeoRetireCandidates([{ id: "z", vimeo_id: "7" }], new Set());
    // Type-level: c.vimeo_id is `string`, not `string | null`.
    const id: string = c.vimeo_id;
    expect(id).toBe("7");
  });
});

describe("vimeoRepublishCandidates", () => {
  const retired = [
    { id: "a", vimeo_id: "1" },
    { id: "b", vimeo_id: "2" },
    { id: "c", vimeo_id: "3" },
  ];

  it("flags only sync-retired videos that are present+playable again", () => {
    // 1 and 3 are back on Vimeo; 2 is still gone.
    const present = new Set(["1", "3"]);
    expect(vimeoRepublishCandidates(retired, present).map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("returns nothing when none of the retired videos are back", () => {
    expect(vimeoRepublishCandidates(retired, new Set())).toEqual([]);
  });

  it("returns nothing for an empty retired set (no sync-retired rows)", () => {
    expect(vimeoRepublishCandidates([], new Set(["1", "2", "3"]))).toEqual([]);
  });

  it("never treats a null vimeo_id as a candidate", () => {
    const withNull = [{ id: "x", vimeo_id: null }, { id: "y", vimeo_id: "9" }];
    expect(vimeoRepublishCandidates(withNull, new Set(["9"])).map((r) => r.id)).toEqual(["y"]);
  });

  it("is the exact complement of vimeoRetireCandidates over the same set", () => {
    // A video is either present (→ republish-eligible) or absent (→ retire-eligible),
    // never both, for the same present set.
    const present = new Set(["1", "3"]);
    const republish = vimeoRepublishCandidates(retired, present).map((r) => r.id);
    const retire = vimeoRetireCandidates(retired, present).map((r) => r.id);
    expect(republish).toEqual(["a", "c"]);
    expect(retire).toEqual(["b"]);
    expect(republish.filter((id) => retire.includes(id))).toEqual([]); // disjoint
  });
});
