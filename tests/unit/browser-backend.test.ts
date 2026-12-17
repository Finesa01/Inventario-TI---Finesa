import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ resolve: vi.fn(), allowed: vi.fn(), clear: vi.fn() }));
vi.mock("@/lib/browser-session.server", () => ({
  resolveBrowserSession: h.resolve,
  browserRequestAllowed: h.allowed,
  clearBrowserSession: h.clear,
}));
import { handleBrowserBackend } from "@/lib/browser-backend.server";

beforeEach(() => {
  vi.clearAllMocks();
  h.allowed.mockReturnValue(true);
  h.resolve.mockResolvedValue({ session: { access: "server-private-access" }, client: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("BFF de datos y documentos", () => {
  it("rechaza visitantes sin sesión y peticiones cross-origin antes del upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    h.resolve.mockResolvedValue(null);
    expect(
      (await handleBrowserBackend(new Request("http://localhost/api/backend/rest/v1/equipos")))
        ?.status,
    ).toBe(401);
    h.allowed.mockReturnValue(false);
    expect(
      (await handleBrowserBackend(new Request("http://localhost/api/backend/rest/v1/equipos")))
        ?.status,
    ).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("sustituye credenciales aportadas por el cliente por el contexto autenticado del usuario", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json([]));
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleBrowserBackend(
      new Request("http://localhost/api/backend/rest/v1/equipos?select=id", {
        headers: {
          authorization: "Bearer browser-forged",
          apikey: "browser-forged",
          cookie: "must-not-forward",
          "x-forwarded-for": "must-not-forward",
        },
      }),
    );
    expect(response?.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.headers.get("authorization")).toBe("Bearer server-private-access");
    expect(init.headers.get("apikey")).toBe("anon-test-key");
    expect(init.headers.has("cookie")).toBe(false);
    expect(init.headers.has("x-forwarded-for")).toBe(false);
  });
  it("documentos históricos se descargan con sandbox y nosniff", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("historical-file", { headers: { "content-type": "image/svg+xml" } }),
        ),
    );
    const response = await handleBrowserBackend(
      new Request(
        "http://localhost/api/backend/storage/v1/object/sign/facturas/id/file.svg?token=personal",
      ),
    );
    expect(response?.headers.get("content-disposition")).toBe("attachment");
    expect(response?.headers.get("content-security-policy")).toContain("sandbox");
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
  });
  it("no permite copiar/mover objetos para omitir validación de cargas", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleBrowserBackend(
      new Request("http://localhost/api/backend/storage/v1/object/copy", {
        method: "POST",
        body: "{}",
      }),
    );
    expect(response?.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("limita cuerpos REST aunque no exista Content-Length", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleBrowserBackend(
      new Request("http://localhost/api/backend/rest/v1/equipos", {
        method: "POST",
        body: "x".repeat(1024 * 1024 + 1),
      }),
    );
    expect(response?.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("Realtime solo transmite invalidaciones y elimina la suscripción al cerrar el navegador", async () => {
    const handlers = new Map<string, () => void>();
    const channel = {
      on: vi.fn((_event: string, filter: { table: string }, callback: () => void) => {
        handlers.set(filter.table, callback);
        return channel;
      }),
      subscribe: vi.fn((callback: (status: string) => void) => callback("SUBSCRIBED")),
    };
    const client = {
      rpc: vi.fn(async (name: string) => ({ data: name === "is_staff", error: null })),
      channel: vi.fn(() => channel),
      realtime: { setAuth: vi.fn().mockResolvedValue(undefined) },
      removeChannel: vi.fn().mockResolvedValue(undefined),
    };
    const access = `fixture.${Buffer.from(JSON.stringify({ sub: "sse-test-user" })).toString("base64url")}.fixture`;
    h.resolve.mockResolvedValue({ session: { access }, client });
    const response = await handleBrowserBackend(new Request("http://localhost/api/events"));
    expect(response?.headers.get("content-type")).toBe("text/event-stream");
    const reader = response!.body!.getReader();
    const ready = new TextDecoder().decode((await reader.read()).value);
    expect(ready).toContain("event: ready");
    handlers.get("actas")!();
    const update = new TextDecoder().decode((await reader.read()).value);
    expect(update).toBe('event: change\ndata: {"table":"actas"}\n\n');
    expect(update).not.toContain(access);
    expect(client.realtime.setAuth).toHaveBeenCalledWith(access);
    await reader.cancel();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });
  it("no abre eventos operativos para superadministradores o roles sin operación", async () => {
    const client = { rpc: vi.fn(async () => ({ data: false, error: null })), channel: vi.fn() };
    const access = `fixture.${Buffer.from(JSON.stringify({ sub: "super-user" })).toString("base64url")}.fixture`;
    h.resolve.mockResolvedValue({ session: { access }, client });
    expect((await handleBrowserBackend(new Request("http://localhost/api/events")))?.status).toBe(
      403,
    );
    expect(client.channel).not.toHaveBeenCalled();
  });
  it("no abre eventos si falla la comprobación de permisos aunque la otra consulta autorice", async () => {
    const client = {
      rpc: vi.fn(async (name: string) =>
        name === "is_staff"
          ? { data: true, error: null }
          : { data: false, error: { message: "unavailable" } },
      ),
      channel: vi.fn(),
    };
    const access = `fixture.${Buffer.from(JSON.stringify({ sub: "staff-user" })).toString("base64url")}.fixture`;
    h.resolve.mockResolvedValue({ session: { access }, client });
    expect((await handleBrowserBackend(new Request("http://localhost/api/events")))?.status).toBe(
      403,
    );
    expect(client.channel).not.toHaveBeenCalled();
  });
});
