import { describe, expect, it } from "vitest";
import { dialableFromLabel } from "./dial";

describe("dialableFromLabel", () => {
  it("drops the parenthetical note before extracting digits", () => {
    // The built-in default label: "24/7" must not leak into the number.
    expect(dialableFromLabel("116 123 (Samaritans, free, 24/7)")).toBe("116123");
  });

  it("keeps a leading + for international numbers", () => {
    expect(dialableFromLabel("+44 800 123 4567")).toBe("+448001234567");
  });

  it("strips punctuation and stray inner plus signs", () => {
    expect(dialableFromLabel("0800-123+456")).toBe("0800123456");
  });

  it("returns null when there is nothing dialable", () => {
    expect(dialableFromLabel(undefined)).toBeNull();
    expect(dialableFromLabel("the helpline")).toBeNull();
    expect(dialableFromLabel("(call 24/7)")).toBeNull();
  });
});
