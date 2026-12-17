import { beforeEach, describe, expect, it, vi } from "vitest";
import { crearSupabaseMock } from "../helpers/supabase-mock";

const h = vi.hoisted(() => ({
  admin: null as unknown as { client: Record<string, unknown> },
  enabled: true,
  active: true,
  bound: true,
  role: "auxiliar",
  portal: true,
  authenticate: vi.fn(),
  limiter: vi.fn(),
  getUser: vi.fn(),
  link: vi.fn(),
  otp: vi.fn(),
  signOut: vi.fn(),
  setCookie: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, p) => h.admin.client[p as string] }),
}));
vi.mock("@/lib/ad-client.server", () => ({
  accesoADDisponible: () => h.enabled,
  accesoADRequiereTLS: () => false,
  autenticarAD: h.authenticate,
}));
vi.mock("@/lib/security.server", () => ({ checkRateLimit: h.limiter }));
vi.mock("@/lib/configuracion.server", () => ({ leerPortalEmpleadosActivo: async () => h.portal }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    Object.assign(new Request("http://localhost:8080"), {
      runtime: { node: { req: { socket: { remoteAddress: "127.0.0.1" } } } },
    }),
  getRequestIP: () => "127.0.0.1",
  getRequestHeader: () => undefined,
  setCookie: h.setCookie,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { verifyOtp: h.otp, signOut: h.signOut } }),
}));
import { iniciarSesionAD } from "@/lib/ad-session.server";
import { obtenerConfigAD } from "@/lib/ad.functions";
const ID = "a0000000-0000-4000-8000-000000000001";
const SID = "b0000000-0000-4000-8000-000000000001";
const ACCESS = `header.${Buffer.from(JSON.stringify({ sub: ID, session_id: SID })).toString("base64url")}.signature`;
let admin: ReturnType<typeof crearSupabaseMock>;
beforeEach(() => {
  vi.resetAllMocks();
  h.enabled = true;
  h.active = true;
  h.bound = true;
  h.role = "auxiliar";
  h.portal = true;
  h.limiter.mockReturnValue({ allowed: true });
  h.authenticate.mockResolvedValue({ usuario: "roddy", statusProcess: "success", rol: "admin" });
  h.getUser.mockResolvedValue({
    data: { user: { id: ID, email: "authorized@finesa.test", email_confirmed_at: "2026-01-01" } },
    error: null,
  });
  h.link.mockResolvedValue({
    data: {
      user: { id: ID },
      properties: { hashed_token: "one-use-secret", action_link: "never-return" },
    },
    error: null,
  });
  h.otp.mockResolvedValue({
    data: { user: { id: ID }, session: { access_token: ACCESS, refresh_token: "refresh" } },
    error: null,
  });
  h.signOut.mockResolvedValue({ error: null });
  admin = crearSupabaseMock({
    onQuery: (q) =>
      q.table === "ad_identidades"
        ? { data: h.bound ? { user_id: ID } : null }
        : q.table === "user_roles"
          ? { data: h.role ? [{ role: h.role }] : [] }
          : { data: null },
    onRpc: () => ({ data: h.active }),
  });
  Object.assign(admin.client.auth.admin, { getUserById: h.getUser, generateLink: h.link });
  h.admin = admin as unknown as typeof h.admin;
});

describe("Sesión AD con autorización existente", () => {
  it("admite al superadministrador vinculado a AD sin asignarle permisos operativos", async () => {
    h.role = "superadmin";
    expect(await iniciarSesionAD("usrinvti", "fixture-password")).toEqual({ ok: true });
    expect(h.authenticate).toHaveBeenCalledWith("usrinvti", "fixture-password");
    expect(admin.find("user_roles", "insert")).toEqual([]);
    expect(admin.client.auth.admin.createUser).not.toHaveBeenCalled();
  });
  it.each([["superadmin", "admin"], ["admin", "auxiliar"], ["rol-desconocido"]])(
    "rechaza roles no exclusivos o desconocidos antes de llamar al proveedor (%j)",
    async (...roles) => {
      admin.setOnQuery((q) =>
        q.table === "ad_identidades"
          ? { data: { user_id: ID } }
          : q.table === "user_roles"
            ? { data: roles.map((role) => ({ role })) }
            : { data: null },
      );
      expect(await iniciarSesionAD("usrinvti", "fixture-password")).toHaveProperty("error");
      expect(h.authenticate).not.toHaveBeenCalled();
      expect(h.link).not.toHaveBeenCalled();
      expect(h.setCookie).not.toHaveBeenCalled();
    },
  );
  it("entrega una cookie HttpOnly sin devolver tokens y registra auditoría sin elevar roles", async () => {
    expect(await iniciarSesionAD("roddy", "password")).toEqual({ ok: true });
    expect(h.setCookie).toHaveBeenCalledWith(
      "finesa-local-session",
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        sameSite: "strict",
        path: "/",
        maxAge: expect.any(Number),
      }),
    );
    expect(h.setCookie.mock.calls[0]![2].maxAge).toBeGreaterThanOrEqual(28798);
    expect(h.setCookie.mock.calls[0]![2].maxAge).toBeLessThanOrEqual(28800);
    expect(h.setCookie.mock.calls[0]![1]).not.toContain(ACCESS);
    expect(h.authenticate).toHaveBeenCalledWith("roddy", "password");
    expect(h.link).toHaveBeenCalledWith({ type: "magiclink", email: "authorized@finesa.test" });
    expect(h.otp).toHaveBeenCalledWith({ type: "magiclink", token_hash: "one-use-secret" });
    expect(admin.client.auth.admin.createUser).not.toHaveBeenCalled();
    expect(admin.client.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(admin.find("user_roles", "insert")).toEqual([]);
    expect(admin.auditorias()[0]?.user_id).toBe(ID);
    expect(h.signOut).not.toHaveBeenCalled();
    expect(admin.rpcs).toContainEqual({
      name: "registrar_sesion_ad",
      args: { p_session_id: SID, p_user_id: ID, p_usuario_ad: "roddy" },
    });
  });
  it.each(["unbound", "suspended", "no-role", "employee-portal-off", "disabled"])(
    "no autentica ni emite sesión para %s",
    async (mode) => {
      if (mode === "unbound") h.bound = false;
      if (mode === "suspended") h.active = false;
      if (mode === "no-role") h.role = "";
      if (mode === "employee-portal-off") {
        h.role = "empleado";
        h.portal = false;
      }
      if (mode === "disabled") h.enabled = false;
      expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
      expect(h.authenticate).not.toHaveBeenCalled();
      expect(h.link).not.toHaveBeenCalled();
    },
  );
  it("limita intentos antes de llamar al AD", async () => {
    h.limiter.mockReturnValue({ allowed: false });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.authenticate).not.toHaveBeenCalled();
  });
  it("un error del AD no activa el acceso local como alternativa", async () => {
    h.authenticate.mockRejectedValue(new Error("private provider error"));
    const result = await iniciarSesionAD("roddy", "password");
    expect(result).toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain("private provider");
    expect(h.link).not.toHaveBeenCalled();
  });
  it("rechaza una cuenta Auth bloqueada o no confirmada", async () => {
    h.getUser.mockResolvedValue({
      data: { user: { id: ID, email: "authorized@finesa.test", banned_until: "2999-01-01" } },
      error: null,
    });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.link).not.toHaveBeenCalled();
  });
  it("no consume enlaces de una identidad distinta", async () => {
    h.link.mockResolvedValue({
      data: { user: { id: "other" }, properties: { hashed_token: "other-token" } },
      error: null,
    });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.otp).not.toHaveBeenCalled();
  });
  it("revoca la sesión si su identidad no coincide", async () => {
    h.otp.mockResolvedValue({
      data: {
        user: { id: "other" },
        session: { access_token: "other-access", refresh_token: "other-refresh" },
      },
      error: null,
    });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
  it("revalida la vinculación y suspensión después de crear la sesión", async () => {
    h.otp.mockImplementation(async () => {
      h.active = false;
      return {
        data: { user: { id: ID }, session: { access_token: "access", refresh_token: "refresh" } },
        error: null,
      };
    });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
  it("revoca la sesión si no se registra auditoría", async () => {
    admin.setOnQuery((q) =>
      q.table === "auditoria"
        ? { error: { message: "db error" } }
        : q.table === "ad_identidades"
          ? { data: { user_id: ID } }
          : { data: [{ role: "auxiliar" }] },
    );
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
  it("la configuración pública solo expone disponibilidad", async () => {
    expect(await obtenerConfigAD()).toEqual({ activo: true, adminSoloAD: true });
  });
  it("revoca una sesión que no se puede registrar como validada por AD", async () => {
    admin.setOnRpc((name) =>
      name === "registrar_sesion_ad" ? { error: { message: "db error" } } : { data: true },
    );
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(admin.find("ad_sesiones", "delete")).toHaveLength(1);
    expect(admin.auditorias()).toHaveLength(0);
  });
  it("no acepta un JWT sin sesión identificable", async () => {
    h.otp.mockResolvedValue({
      data: { user: { id: ID }, session: { access_token: "invalid", refresh_token: "refresh" } },
      error: null,
    });
    expect(await iniciarSesionAD("roddy", "password")).toHaveProperty("error");
    expect(h.signOut).toHaveBeenCalled();
    expect(admin.rpcs.some((r) => r.name === "registrar_sesion_ad")).toBe(false);
  });
});
