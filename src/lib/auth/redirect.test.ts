import { describe, expect, it } from "vitest";
import { isSafeRedirectPath } from "./redirect";

describe("isSafeRedirectPath", () => {
  it("accepts a plain same-origin absolute path", () => {
    expect(isSafeRedirectPath("/")).toBe(true);
    expect(isSafeRedirectPath("/home")).toBe(true);
    expect(isSafeRedirectPath("/admin/companies/abc")).toBe(true);
    expect(isSafeRedirectPath("/workspace?tab=people")).toBe(true);
  });

  it("rejects protocol-relative and absolute URLs", () => {
    expect(isSafeRedirectPath("//evil.com")).toBe(false);
    expect(isSafeRedirectPath("https://evil.com")).toBe(false);
    expect(isSafeRedirectPath("http://evil.com")).toBe(false);
  });

  it("rejects backslash variants that browsers fold to `/` (open-redirect vector)", () => {
    // new URL("/\\evil.com", origin).host === "evil.com" -- these must NOT pass.
    expect(isSafeRedirectPath("/\\evil.com")).toBe(false);
    expect(isSafeRedirectPath("/\\/evil.com")).toBe(false);
    expect(isSafeRedirectPath("/\\\\evil.com")).toBe(false);
    expect(isSafeRedirectPath("\\evil.com")).toBe(false);
  });

  it("rejects a path that doesn't start at the origin root", () => {
    expect(isSafeRedirectPath("home")).toBe(false);
    expect(isSafeRedirectPath("javascript:alert(1)")).toBe(false);
    expect(isSafeRedirectPath("")).toBe(false);
  });

  // M3: the WHATWG URL parser strips tab/LF/CR anywhere and trims leading/
  // trailing C0-or-space, so each of these used to pass the string checks and
  // then resolve to //evil.com in the browser.
  it("rejects control characters the URL parser strips (M3 open-redirect bypass)", () => {
    for (const ws of ["\t", "\n", "\r"]) {
      const p = `/${ws}/evil.com`;
      expect(new URL(p, "https://ntitt.test").host).toBe("evil.com"); // proves the vector is real
      expect(isSafeRedirectPath(p)).toBe(false);
    }
    expect(isSafeRedirectPath("/\t\\evil.com")).toBe(false);
    expect(isSafeRedirectPath("/home\u0000")).toBe(false);
    expect(isSafeRedirectPath("/home\u001f")).toBe(false);
    expect(isSafeRedirectPath("/home\u007f")).toBe(false);
    expect(isSafeRedirectPath("/home ")).toBe(false);
    expect(isSafeRedirectPath(" /home")).toBe(false);
    expect(isSafeRedirectPath("\t//evil.com")).toBe(false);
  });

  it("rejects every character <= 0x20 and 0x7F wherever it appears", () => {
    for (let c = 0; c <= 0x20; c++) {
      const ch = String.fromCharCode(c);
      expect(isSafeRedirectPath(`/${ch}home`)).toBe(false);
      expect(isSafeRedirectPath(`/home${ch}`)).toBe(false);
    }
    expect(isSafeRedirectPath("/\u007fhome")).toBe(false);
  });

  it("still accepts encoded characters and same-origin URLs in the query", () => {
    expect(isSafeRedirectPath("/events/my%20event")).toBe(true);
    expect(isSafeRedirectPath("/search?q=a%09b")).toBe(true);
    expect(isSafeRedirectPath("/login?next=https://example.com")).toBe(true);
    expect(isSafeRedirectPath("/home#section")).toBe(true);
    expect(isSafeRedirectPath("/caf\u00e9")).toBe(true);
  });

  it("rejects an over-long value", () => {
    expect(isSafeRedirectPath("/" + "a".repeat(2048))).toBe(false);
    expect(isSafeRedirectPath("/" + "a".repeat(2047))).toBe(true);
  });
});
