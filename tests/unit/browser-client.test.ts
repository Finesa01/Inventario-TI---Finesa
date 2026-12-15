import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
describe("Cliente Supabase sin credenciales accesibles por JavaScript", () => {
  it("descarta sesiones antiguas y consulta la identidad por cookie sin persistir tokens", async () => {
    const values = new Map([
      ["sb-old-auth-token", "old-sensitive-session"],
      ["theme", "dark"],
    ]);
    const storage = {
      get length() {
        return values.size;
      },
      key: (i: number) => [...values.keys()][i] || null,
      getItem: (key: string) => values.get(key) || null,
      setItem: vi.fn((key: string, value: string) => {
        values.set(key, value);
      }),
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    vi.stubGlobal("window", { location: { origin: "https://inventario.test" } });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("BroadcastChannel", undefined);
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        user: { id: "test-user", email: "test@finesa.test" },
        expires_at: Math.floor(Date.now() / 1000) + 28800,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { supabase } = await import("@/integrations/supabase/client");
    const result = await supabase.auth.getSession();
    expect(result.data.session?.user.id).toBe("test-user");
    expect(result.data.session?.access_token).toBe("");
    expect(result.data.session?.refresh_token).toBe("");
    expect(values.has("sb-old-auth-token")).toBe(false);
    expect(values.get("theme")).toBe("dark");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith("/api/session", {
      credentials: "same-origin",
      cache: "no-store",
    });
    expect(
      (await supabase.auth.setSession({ access_token: "untrusted", refresh_token: "untrusted" }))
        .error,
    ).toBeTruthy();
  });
  it("una respuesta iniciada antes del cierre no recupera la identidad anterior", async () => {
    vi.stubGlobal("window", { location: { origin: "https://inventario.test" } });
    vi.stubGlobal("localStorage", { length: 0 });
    vi.stubGlobal("BroadcastChannel", undefined);
    let resolveOld!: (response: Response) => void;
    const old = new Promise<Response>((resolve) => {
      resolveOld = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(old)
        .mockImplementation(async () => Response.json({ user: null })),
    );
    const { supabase } = await import("@/integrations/supabase/client");
    const request = supabase.auth.getSession();
    expect((await supabase.auth.signOut()).error).toBeNull();
    resolveOld(
      Response.json({
        user: { id: "previous-user" },
        expires_at: Math.floor(Date.now() / 1000) + 28800,
      }),
    );
    expect((await request).data.session).toBeNull();
    expect((await supabase.auth.getSession()).data.session).toBeNull();
  });
  it("un nuevo login no reutiliza una consulta pendiente de la cuenta anterior", async () => {
    vi.stubGlobal("window", { location: { origin: "https://inventario.test" } });
    vi.stubGlobal("localStorage", { length: 0 });
    vi.stubGlobal("BroadcastChannel", undefined);
    let resolveOld!: (response: Response) => void;
    const old = new Promise<Response>((resolve) => {
      resolveOld = resolve;
    });
    const expires_at = Math.floor(Date.now() / 1000) + 28800;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(old)
        .mockImplementation(async () => Response.json({ user: { id: "new-user" }, expires_at })),
    );
    const { supabase, refreshBrowserIdentity } = await import("@/integrations/supabase/client");
    const request = supabase.auth.getSession();
    expect((await refreshBrowserIdentity())?.user.id).toBe("new-user");
    resolveOld(Response.json({ user: { id: "previous-user" }, expires_at }));
    expect((await request).data.session?.user.id).toBe("new-user");
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe("new-user");
  });
  it("permite cookies aunque el navegador bloquee localStorage", async () => {
    vi.stubGlobal("window", { location: { origin: "https://inventario.test" } });
    vi.stubGlobal("localStorage", {
      get length() {
        throw new Error("Storage disabled");
      },
    });
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => Response.json({ user: null })),
    );
    const { supabase } = await import("@/integrations/supabase/client");
    const result = await supabase.auth.getSession();
    expect(result.error).toBeNull();
    expect(result.data.session).toBeNull();
  });
});
