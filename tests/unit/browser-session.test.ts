import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserRequestAllowed,
  browserSessionCookie,
  openSession,
  sealSession,
} from "@/lib/browser-session.server";
import { backendTarget } from "@/lib/browser-backend.server";

const secret = "private-test-only-key-with-sufficient-entropy";
const now = Date.now();
const session = {
  access: "private-access-token",
  refresh: "private-refresh-token",
  expires: Math.floor(now / 1000) + 3600,
  absolute: Math.floor(now / 1000) + 28800,
};
afterEach(() => vi.unstubAllEnvs());

describe("Frontera de sesión HttpOnly", () => {
  it("cifra y autentica ambos tokens y no admite alteraciones", () => {
    const sealed = sealSession(session, secret);
    expect(sealed).not.toContain(session.access);
    expect(Buffer.from(sealed, "base64url").toString()).not.toContain(session.refresh);
    expect(openSession(sealed, secret, now)).toEqual(session);
    const bytes = Buffer.from(sealed, "base64url");
    bytes[30] = bytes[30]! ^ 1;
    expect(openSession(bytes.toString("base64url"), secret, now)).toBeNull();
    expect(openSession(sealed, "another-independent-secret-value", now)).toBeNull();
  });
  it("impone ocho horas aunque el access token dure más", () => {
    expect(openSession(sealSession(session, secret), secret, now + 28801_000)).toBeNull();
    expect(
      openSession(
        sealSession({ ...session, absolute: session.absolute + 3600 }, secret),
        secret,
        now,
      ),
    ).toBeNull();
  });
  it("producción usa __Host, Secure, HttpOnly, Strict y no Domain", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    expect(browserSessionCookie(new Request("http://app:3000/api/session"))).toEqual({
      name: "__Host-finesa-session",
      options: { secure: true, httpOnly: true, sameSite: "strict", path: "/" },
    });
  });
  it("no confía en X-Forwarded-Proto aportado por el navegador", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "local");
    expect(
      browserSessionCookie(
        new Request("http://localhost:8080", { headers: { "x-forwarded-proto": "https" } }),
      ).options.secure,
    ).toBe(false);
  });
  it("solo acepta mutaciones con Origin exacto y cabecera CSRF no simple", () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    vi.stubEnv("APP_ORIGIN", "https://inventario.test");
    const request = (headers: Record<string, string>) =>
      new Request("http://app:3000/api/session", { method: "POST", headers });
    expect(
      browserRequestAllowed(
        request({ origin: "https://inventario.test", "x-finesa-request": "1" }),
      ),
    ).toBe(true);
    expect(
      browserRequestAllowed(request({ origin: "https://evil.test", "x-finesa-request": "1" })),
    ).toBe(false);
    expect(browserRequestAllowed(request({ origin: "https://inventario.test" }))).toBe(false);
    expect(browserRequestAllowed(request({ "x-finesa-request": "1" }))).toBe(false);
    expect(
      browserRequestAllowed(
        request({
          origin: "https://inventario.test",
          "x-finesa-request": "1",
          "sec-fetch-site": "same-site",
        }),
      ),
    ).toBe(false);
  });
  it("rechaza lectura cross-origin aunque lleve cookies", () => {
    expect(
      browserRequestAllowed(
        new Request("http://localhost:8080/api/session", {
          headers: { origin: "https://evil.test" },
        }),
      ),
    ).toBe(false);
  });
  it("el proxy solo permite REST/Storage, nunca Auth/admin ni destinos elegidos por el cliente", () => {
    expect(String(backendTarget("/rest/v1/equipos", "?select=id", "http://supabase:8000"))).toBe(
      "http://supabase:8000/rest/v1/equipos?select=id",
    );
    for (const path of [
      "/auth/v1/admin/users",
      "/realtime/v1/api",
      "//evil.test/rest/v1/equipos",
      "/storage/v1/object/../../auth/v1/admin",
      "/storage/v1/object/%2e%2e/auth",
      "/rest/v1/equipos/extra",
    ])
      expect(backendTarget(path, "", "http://supabase:8000")).toBeNull();
  });
});
