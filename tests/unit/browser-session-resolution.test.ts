import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ rpc: vi.fn(), refresh: vi.fn(), cookie: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: h.rpc, auth: { refreshSession: h.refresh } }),
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("http://localhost:8080"),
  setCookie: h.cookie,
}));
import { openSession, resolveBrowserSession, sealSession } from "@/lib/browser-session.server";

const current = () => ({
  access: "access-private",
  refresh: "refresh-private",
  expires: Math.floor(Date.now() / 1000) + 3600,
  absolute: Math.floor(Date.now() / 1000) + 28800,
});
const request = (cookie: string, other: Record<string, string> = {}) =>
  new Request("http://localhost:8080/api/session", { headers: { cookie, ...other } });
beforeEach(() => {
  vi.clearAllMocks();
  h.rpc.mockResolvedValue({ data: true, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("Resolución de la sesión exclusivamente en servidor", () => {
  it("ignora Bearer del navegador y cookies duplicadas", async () => {
    expect(await resolveBrowserSession(request("", { authorization: "Bearer fake" }))).toBeNull();
    const sealed = sealSession(current());
    expect(
      await resolveBrowserSession(
        request(`finesa-local-session=${sealed}; finesa-local-session=${sealed}`),
      ),
    ).toBeNull();
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it("revalida autorización SQL y borra cookie revocada", async () => {
    h.rpc.mockResolvedValue({ data: false, error: null });
    expect(
      await resolveBrowserSession(request(`finesa-local-session=${sealSession(current())}`)),
    ).toBeNull();
    expect(h.rpc).toHaveBeenCalledWith("sesion_ad_autorizada");
    expect(h.cookie).toHaveBeenCalledWith(
      "finesa-local-session",
      "",
      expect.objectContaining({ maxAge: 0, httpOnly: true }),
    );
  });
  it("coalesce refresh concurrente y conserva vencimiento absoluto", async () => {
    const old = {
      ...current(),
      refresh: "unique-concurrent-refresh",
      expires: Math.floor(Date.now() / 1000) - 1,
    };
    h.refresh.mockResolvedValue({
      data: {
        session: {
          access_token: "renewed-private-access",
          refresh_token: "renewed-private-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
      },
      error: null,
    });
    const cookie = `finesa-local-session=${sealSession(old)}`;
    const [a, b] = await Promise.all([
      resolveBrowserSession(request(cookie)),
      resolveBrowserSession(request(cookie)),
    ]);
    expect(a?.session.absolute).toBe(old.absolute);
    expect(b?.session.absolute).toBe(old.absolute);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    const renewed = openSession(h.cookie.mock.calls[0]![1]);
    expect(renewed?.access).toBe("renewed-private-access");
    expect(renewed?.absolute).toBe(old.absolute);
  });
  it("al vencer ocho horas no intenta refresh aunque las credenciales sigan válidas", async () => {
    const expired = { ...current(), absolute: Math.floor(Date.now() / 1000) - 1 };
    expect(
      await resolveBrowserSession(request(`finesa-local-session=${sealSession(expired)}`)),
    ).toBeNull();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
