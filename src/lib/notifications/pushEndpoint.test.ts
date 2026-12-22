import { describe, it, expect } from "vitest";
import { isAllowedPushEndpoint, isValidPushKeys } from "./pushEndpoint";

// Shared with supabase/tests/assertions.sql section 39 (the DB CHECK) -- keep in sync.
const ALLOWED = [
  "https://fcm.googleapis.com/fcm/send/dXk3abc:APA91bHq_x-y",
  "https://fcm.googleapis.com/wp/dXk3abc",
  "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk",
  "https://web.push.apple.com/QGuQyavXutnMH8",
  "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
];

const REJECTED = [
  "http://fcm.googleapis.com/fcm/send/abc", // not https
  "https://169.254.169.254/latest/meta-data/", // metadata service
  "https://localhost/push",
  "https://evil.example/fcm.googleapis.com/",
  "https://fcm.googleapis.com.evil.example/x", // suffix trick
  "https://evilfcm.googleapis.com/x",
  "https://push.apple.com/x", // bare apex, no subdomain
  "https://evilpush.apple.com.example/x",
  "https://notify.windows.com.evil/x",
  "https://fcm.googleapis.com:8443/x", // non-default port
  "https://user:pw@fcm.googleapis.com/x", // credentials
  "https://FCM.googleapis.com/x", // non-canonical host
  "https://fcm.googleapis.com", // no path
  "https://fcm.googleapis.com?x=1",
  "https://fcm.googleapis.com/a b",
  "https://fcm.googleapis.com/a\tb",
  "https://fcm.googleapis.com/\u00e9",
  "https://fcm.googleapis.com/" + "a".repeat(1024),
  "",
];

describe("isAllowedPushEndpoint (L4)", () => {
  it.each(ALLOWED)("accepts a real push-service endpoint: %s", (e) => {
    expect(isAllowedPushEndpoint(e)).toBe(true);
  });

  it.each(REJECTED)("rejects %s", (e) => {
    expect(isAllowedPushEndpoint(e)).toBe(false);
  });

  it("rejects non-strings", () => {
    expect(isAllowedPushEndpoint(undefined)).toBe(false);
    expect(isAllowedPushEndpoint(null)).toBe(false);
    expect(isAllowedPushEndpoint(42)).toBe(false);
  });
});

describe("isValidPushKeys (L4)", () => {
  const p256dh = "B" + "A".repeat(86); // 87 base64url chars
  const auth = "A".repeat(22);

  it("accepts browser-shaped keys", () => {
    expect(isValidPushKeys({ p256dh, auth })).toBe(true);
  });

  it("rejects missing, oversized or non-base64url keys", () => {
    expect(isValidPushKeys(null)).toBe(false);
    expect(isValidPushKeys({ p256dh })).toBe(false);
    expect(isValidPushKeys({ p256dh: "short", auth })).toBe(false);
    expect(isValidPushKeys({ p256dh: p256dh + "A".repeat(200), auth })).toBe(false);
    expect(isValidPushKeys({ p256dh, auth: "not base64!!" + "A".repeat(10) })).toBe(false);
  });
});
