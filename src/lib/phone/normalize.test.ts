import { describe, expect, it } from "vitest";
import {
  formatPhoneForDisplay,
  normalizePhone,
  PHONE_INVALID_MESSAGE,
  PHONE_NOT_MOBILE_MESSAGE,
  PHONE_REQUIRED_MESSAGE,
} from "./normalize";
import { phoneShapeError } from "./shape";
import { telUrl, whatsAppUrl } from "./links";

// 07400 123456 is libphonenumber's own example GB mobile. (Ofcom's 07700 900xxx
// "drama" range is unallocated, so the full metadata correctly rejects it.)
describe("normalizePhone", () => {
  it.each([
    ["07400 123456", "+447400123456"],
    ["07400123456", "+447400123456"],
    ["+44 7400 123456", "+447400123456"],
    ["+44 (0) 7400 123456", "+447400123456"],
    ["0044 7400 123456", "+447400123456"],
    ["074-0012-3456", "+447400123456"],
    ["  07400 123456  ", "+447400123456"],
  ])("reads the UK mobile %j as %s", (typed, e164) => {
    expect(normalizePhone(typed)).toEqual({ ok: true, e164 });
  });

  it("accepts an international mobile with its country code", () => {
    expect(normalizePhone("+353 85 123 4567")).toEqual({ ok: true, e164: "+353851234567" });
  });

  it("accepts a number whose type is fixed-line-or-mobile (US)", () => {
    expect(normalizePhone("+1 201 555 0123")).toEqual({ ok: true, e164: "+12015550123" });
  });

  it("requires a value", () => {
    expect(normalizePhone("")).toEqual({ ok: false, message: PHONE_REQUIRED_MESSAGE });
    expect(normalizePhone("   ")).toEqual({ ok: false, message: PHONE_REQUIRED_MESSAGE });
    expect(normalizePhone(null)).toEqual({ ok: false, message: PHONE_REQUIRED_MESSAGE });
  });

  it.each(["12345", "07400 1234", "not a number", "+44 7400 123456 999", "x".repeat(41)])(
    "rejects the invalid %j",
    (typed) => {
      expect(normalizePhone(typed)).toEqual({ ok: false, message: PHONE_INVALID_MESSAGE });
    }
  );

  it("refuses a UK landline -- it can't receive WhatsApp or texts", () => {
    expect(normalizePhone("020 7946 0123")).toEqual({ ok: false, message: PHONE_NOT_MOBILE_MESSAGE });
  });

  it("refuses a freephone number", () => {
    expect(normalizePhone("0800 123 4567")).toEqual({ ok: false, message: PHONE_NOT_MOBILE_MESSAGE });
  });

  it("always produces the E.164 shape the database CHECK enforces", () => {
    const r = normalizePhone("07400 123456");
    expect(r.ok && /^\+[1-9][0-9]{6,14}$/.test(r.e164)).toBe(true);
  });
});

describe("formatPhoneForDisplay / contact links", () => {
  it("formats E.164 for people to read", () => {
    expect(formatPhoneForDisplay("+447400123456")).toBe("+44 7400 123456");
  });

  it("falls back to the stored value when it doesn't parse", () => {
    expect(formatPhoneForDisplay("garbage")).toBe("garbage");
  });

  it("builds a digits-only wa.me link", () => {
    expect(whatsAppUrl("+447400123456")).toBe("https://wa.me/447400123456");
  });

  it("builds a tel: link", () => {
    expect(telUrl("+447400123456")).toBe("tel:+447400123456");
  });
});

describe("phoneShapeError (client pre-check)", () => {
  it("passes plausible numbers through to the server", () => {
    expect(phoneShapeError("07400 123456")).toBeNull();
    expect(phoneShapeError("+44 (0) 7400 123-456")).toBeNull();
  });

  it("flags an empty field", () => {
    expect(phoneShapeError(" ")).toBe("Enter your mobile number.");
  });

  it("flags letters and implausible lengths", () => {
    expect(phoneShapeError("call me")).toBe("Enter a valid mobile number.");
    expect(phoneShapeError("12345")).toBe("Enter a valid mobile number.");
    expect(phoneShapeError("1".repeat(16))).toBe("Enter a valid mobile number.");
  });
});
