import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
const { postChatAlert, postThrottledChatAlert, resetChatAlertThrottle } = await import("./chatAlert");

const URL_OK = "https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t";
const fetchMock = vi.fn();

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("GOOGLE_CHAT_ALERT_WEBHOOK_URL", URL_OK);
  resetChatAlertThrottle();
});

describe("postChatAlert", () => {
  it("POSTs {text} as JSON to the Google Chat webhook", async () => {
    expect(await postChatAlert("hello")).toBe("sent");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(URL_OK);
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json; charset=UTF-8");
    expect(JSON.parse(init.body)).toEqual({ text: "hello" });
  });

  it("does nothing when no webhook is configured", async () => {
    vi.stubEnv("GOOGLE_CHAT_ALERT_WEBHOOK_URL", "");
    expect(await postChatAlert("x")).toBe("no_webhook");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["http://chat.googleapis.com/v1/spaces/A/messages", "https://evil.example/hook", "https://chat.googleapis.com.evil.example/x", "not a url"])(
    "refuses to post anywhere but https://chat.googleapis.com (%s)",
    async (bad) => {
      vi.stubEnv("GOOGLE_CHAT_ALERT_WEBHOOK_URL", bad);
      expect(await postChatAlert("x")).toBe("no_webhook");
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("never throws: a network error or non-2xx is reported as failed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect(await postChatAlert("x")).toBe("failed");
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 403 }));
    expect(await postChatAlert("x")).toBe("failed");
  });

  it("caps the message length", async () => {
    await postChatAlert("y".repeat(10_000));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toHaveLength(4000);
  });
});

describe("postThrottledChatAlert", () => {
  it("posts once per key per window, then again after it", async () => {
    expect(await postThrottledChatAlert("k", "a", 600_000, 0)).toBe("sent");
    expect(await postThrottledChatAlert("k", "a", 600_000, 599_999)).toBe("throttled");
    expect(await postThrottledChatAlert("other", "b", 600_000, 1)).toBe("sent");
    expect(await postThrottledChatAlert("k", "a", 600_000, 600_000)).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
