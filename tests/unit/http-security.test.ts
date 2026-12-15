import { afterEach, describe, expect, it, vi } from "vitest";
import { contentSecurityPolicy } from "@/lib/http-security";
import { corsRejection, requestSizeRejection, secureResponse } from "@/lib/http-security.server";

afterEach(() => vi.unstubAllEnvs());
describe("seguridad HTTP de la aplicación", () => {
  it("CSP limita scripts a nonce, bloquea frames, objetos y manejadores inline", () => {
    const csp = contentSecurityPolicy("a".repeat(32));
    expect(csp).toContain("'nonce-" + "a".repeat(32) + "'");
    for (const directive of [
      "frame-ancestors 'none'",
      "object-src 'none'",
      "script-src-attr 'none'",
      "base-uri 'none'",
    ])
      expect(csp).toContain(directive);
    expect(csp.split(";").find((s) => s.startsWith(" script-src ")) || csp).not.toContain(
      "unsafe-eval",
    );
    expect(() => contentSecurityPolicy("unsafe'nonce")).toThrow();
  });
  it("no confía en CORS de un upstream ni permite otro origen o null", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("APP_ORIGIN", "https://inventario.finesa.local");
    for (const origin of [
      "https://otro.finesa.local",
      "null",
      "https://inventario.finesa.local.ejemplo",
    ])
      expect(corsRejection(new Request("http://app/", { headers: { origin } }))?.status).toBe(403);
    const request = new Request("http://app/", {
      headers: { origin: "https://inventario.finesa.local" },
    });
    expect(corsRejection(request)).toBeNull();
    const response = secureResponse(
      request,
      new Response("ok", {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Content-Security-Policy": contentSecurityPolicy("b".repeat(32)),
        },
      }),
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://inventario.finesa.local",
    );
    expect(response.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
    expect(response.headers.get("Content-Security-Policy")).toContain("nonce-bbbb");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
  it("limita cuerpo real incluso sin Content-Length, conservando solicitudes válidas", async () => {
    const request = new Request("http://localhost/_server/abc", { method: "POST", body: "{}" });
    expect(await requestSizeRejection(request)).toBeNull();
    expect(await request.text()).toBe("{}");
    const large = new Request("http://localhost/_server/abc", {
      method: "POST",
      body: new Uint8Array(4 * 1024 * 1024 + 1),
    });
    expect((await requestSizeRejection(large))?.status).toBe(413);
    await large.body?.cancel();
    const compressed = new Request("http://localhost/_server/abc", {
      method: "POST",
      body: "{}",
      headers: { "content-encoding": "gzip" },
    });
    expect((await requestSizeRejection(compressed))?.status).toBe(415);
  });
});
