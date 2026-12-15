import { afterEach, describe, expect, it, vi } from "vitest";
vi.unmock("@tanstack/react-start/server");
import { requestHandler } from "@tanstack/start-server-core/request-response";
import {
  clearBrowserSession,
  establishBrowserSession,
  openSession,
} from "@/lib/browser-session.server";

afterEach(() => vi.unstubAllEnvs());
describe("Set-Cookie real en el runtime HTTP de TanStack", () => {
  it("incluye cookie Secure/HttpOnly/Strict en respuesta sin credenciales JSON", async () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    const access = `fixture.${Buffer.from(JSON.stringify({ sub: "test-user", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.fixture`;
    const handler = requestHandler(async () => {
      establishBrowserSession({
        access_token: access,
        refresh_token: "private-refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      });
      return Response.json({ ok: true });
    });
    const response = await handler(new Request("http://app:3000/login"), {});
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("__Host-finesa-session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).not.toContain(access);
    expect(cookie).not.toContain("private-refresh");
    expect(await response.json()).toEqual({ ok: true });
    const encrypted = cookie.split(";")[0]!.split("=")[1]!;
    expect(openSession(encrypted)?.refresh).toBe("private-refresh");
  });
  it("también entrega la eliminación de cookie junto a una respuesta de rechazo", async () => {
    vi.stubEnv("DEPLOYMENT_MODE", "platform");
    const handler = requestHandler(async () => {
      clearBrowserSession();
      return new Response("Unauthorized", { status: 401 });
    });
    const response = await handler(new Request("http://app:3000/api/session"), {});
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});
