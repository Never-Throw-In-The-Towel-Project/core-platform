import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { POST } = await import("./route");

/** A chunked body with NO Content-Length, counting how many chunks were pulled. */
function chunkedStream(chunkCount: number, chunkBytes: number) {
  const state = { pulled: 0, cancelled: false };
  const chunk = new TextEncoder().encode("x".repeat(chunkBytes));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunkCount) {
        controller.close();
        return;
      }
      state.pulled += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

function req(body: BodyInit, headers: Record<string, string> = {}): NextRequest {
  // `duplex: "half"` is required by undici for a streamed request body.
  const init = {
    method: "POST",
    body,
    headers: { "content-type": "application/csp-report", ...headers },
    duplex: "half",
  };
  return new NextRequest("https://app.test/api/csp-report", init as ConstructorParameters<typeof NextRequest>[1]);
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

const logged = () => warn.mock.calls.map((c: unknown[]) => c.map(String).join(" ")).join("\n");

describe("POST /api/csp-report (L8)", () => {
  it("cuts off a chunked body with no Content-Length at 16 KB, without draining it", async () => {
    // 1000 x 1 KB = ~1 MB offered; the route must stop after ~17 chunks.
    const { stream, state } = chunkedStream(1000, 1024);
    const res = await POST(req(stream));

    expect(res.status).toBe(413);
    expect(state.pulled).toBeLessThan(40);
    expect(state.cancelled).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("rejects a declared Content-Length over the cap up front", async () => {
    const res = await POST(req("{}", { "content-length": String(64 * 1024) }));
    expect(res.status).toBe(413);
  });

  it("logs only selected fields, with query strings and fragments stripped", async () => {
    const report = {
      "csp-report": {
        "document-uri": "https://app.test/support/ack?request=r1&token=SECRET_ACK_TOKEN#x",
        referrer: "https://app.test/auth/confirm?token_hash=SECRET_HASH",
        "violated-directive": "script-src-elem",
        "effective-directive": "script-src-elem",
        "original-policy": "default-src 'self'; script-src 'self' ORIGINAL_POLICY_MARKER",
        disposition: "report",
        "blocked-uri": "https://evil.example/x.js?k=SECRET_QS",
        "line-number": 12,
        "column-number": 3,
        "source-file": "https://app.test/_next/static/chunk.js?v=SECRET_V",
        "status-code": 200,
        "script-sample": "SCRIPT_SAMPLE_MARKER",
      },
    };
    const res = await POST(req(JSON.stringify(report)));
    expect(res.status).toBe(204);

    const out = logged();
    expect(out).toContain("script-src-elem");
    expect(out).toContain("https://evil.example/x.js");
    expect(out).toContain("https://app.test/support/ack");
    for (const secret of [
      "SECRET_ACK_TOKEN",
      "SECRET_HASH",
      "SECRET_QS",
      "SECRET_V",
      "ORIGINAL_POLICY_MARKER",
      "SCRIPT_SAMPLE_MARKER",
    ]) {
      expect(out).not.toContain(secret);
    }
  });

  it("handles the Reporting API array format and caps the number of entries", async () => {
    const entry = {
      type: "csp-violation",
      body: { documentURL: "https://app.test/home?t=SECRET", effectiveDirective: "img-src", blockedURL: "inline" },
    };
    const res = await POST(req(JSON.stringify(Array.from({ length: 50 }, () => entry))));
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(10);
    expect(logged()).not.toContain("SECRET");
    expect(logged()).toContain("img-src");
  });

  it("never echoes a non-JSON body", async () => {
    const res = await POST(req("ARBITRARY_ATTACKER_TEXT\n[csp-report] forged line"));
    expect(res.status).toBe(204);
    expect(logged()).not.toContain("ARBITRARY_ATTACKER_TEXT");
    expect(logged()).not.toContain("forged");
  });
});
