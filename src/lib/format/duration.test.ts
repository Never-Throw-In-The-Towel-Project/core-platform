import { describe, it, expect } from "vitest";
import { formatDuration } from "./duration";

describe("formatDuration", () => {
  it("shows seconds under a minute instead of '0 min'", () => {
    expect(formatDuration(18)).toBe("18 sec");
    expect(formatDuration(22)).toBe("22 sec");
    expect(formatDuration(29)).toBe("29 sec");
    expect(formatDuration(59)).toBe("59 sec");
  });

  it("rounds a minute and over to whole minutes", () => {
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(89)).toBe("1 min");
    expect(formatDuration(90)).toBe("2 min");
    expect(formatDuration(156)).toBe("3 min");
    expect(formatDuration(1200)).toBe("20 min");
  });

  it("handles fractional seconds at the boundary and never shows '0 sec'", () => {
    expect(formatDuration(59.6)).toBe("1 min");
    expect(formatDuration(0.4)).toBe("1 sec");
  });

  it("returns null for an unknown or non-positive length", () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(undefined)).toBeNull();
    expect(formatDuration(0)).toBeNull();
    expect(formatDuration(-5)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
  });
});
