import { beforeEach, describe, expect, it, vi } from "vitest";
import { crearSupabaseMock, filtro, type SupabaseMock } from "../helpers/supabase-mock";
const h = vi.hoisted(() => ({
  admin: null as unknown as { client: Record<string, unknown> },
  lookup: vi.fn(),
  limit: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_t, p) => h.admin.client[p as string] }),
}));
vi.mock("@/lib/ad-directory.server", () => ({ obtenerIdentidadAD: h.lookup }));
vi.mock("@/lib/security.server", () => ({ checkRateLimit: h.limit }));
vi.mock("@/lib/firmas.server", () => ({ clientIp: () => "127.0.0.1" }));
import * as f from "@/lib/administradores.functions";
const SUPER = "a0000000-0000-4000-8000-000000000001";
const OWNER = "b0000000-0000-4000-8000-000000000001";
const USER = "11111111-1111-4111-8111-111111111111";
type Fn = (options: { data?: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const call = (fn: unknown, data?: unknown, authorized = true) =>
  (fn as Fn)({
    data,
    context: {
      userId: SUPER,
      supabase: crearSupabaseMock({ onRpc: () => ({ data: authorized ? OWNER : null }) }).client,
    },
  });
let admin: SupabaseMock;
beforeEach(() => {
  admin = crearSupabaseMock();
  h.admin = admin as unknown as typeof h.admin;
  h.lookup.mockReset().mockResolvedValue({
    usuarioAD: "tecnico",
    nombre: "Técnico Prueba",
    email: "tecnico@finesa.com.co",
    activo: true,
  });
  h.limit.mockReset().mockReturnValue({ allowed: true });
});

describe("Administración exclusiva del superadministrador", () => {
  const operations = [
    [f.listarAdministradores, undefined],
    [f.consultarAdministradorAD, { usuarioAD: "tecnico" }],
    [f.crearAdministrador, { usuarioAD: "tecnico" }],
    [f.cambiarEstadoAdministrador, { userId: USER, activo: false }],
  ] as const;
  it.each(operations)("exige sesión y rol superior en cada operación", async (fn, data) => {
    expect((fn as unknown as { middlewareList: unknown[] }).middlewareList).toHaveLength(1);
    expect(await call(fn, data, false)).toHaveProperty("error");
    expect(h.lookup).not.toHaveBeenCalled();
    expect(admin.queries).toEqual([]);
    expect(admin.rpcs).toEqual([]);
    expect(admin.client.auth.admin.createUser).not.toHaveBeenCalled();
  });
  it("solo lista administradores del ecosistema autorizado", async () => {
    admin.setOnQuery((q) =>
      q.table === "user_roles"
        ? { data: [{ user_id: USER }] }
        : q.table === "profiles"
          ? {
              data: [
                {
                  id: USER,
                  nombre: "Técnico",
                  email: "tecnico@finesa.com.co",
                  activo: true,
                  created_at: "2026-01-01",
                },
              ],
            }
          : { data: [{ user_id: USER, usuario_ad: "tecnico", activo: true }] },
    );
    expect(await call(f.listarAdministradores)).toMatchObject({
      usuarios: [{ id: USER, usuarioAD: "tecnico", activo: true }],
    });
    expect(filtro(admin.find("user_roles")[0]!, "owner_id")).toBe(OWNER);
    expect(filtro(admin.find("user_roles")[0]!, "role")).toBe("admin");
    expect(filtro(admin.find("profiles")[0]!, "id", "in")).toEqual([USER]);
  });
  it("no muestra una lista vacía como éxito si falla la consulta", async () => {
    admin.setOnQuery(() => ({ error: { message: "private database error" } }));
    expect(await call(f.listarAdministradores)).toEqual({
      error: "No se pudo consultar la lista de administradores.",
    });
  });
  it("consulta AD y no admite nombre, correo ni rol proporcionados por el cliente", async () => {
    expect(await call(f.consultarAdministradorAD, { usuarioAD: " TECNICO " })).toMatchObject({
      usuarioAD: "tecnico",
    });
    expect(h.lookup).toHaveBeenCalledWith("tecnico");
    expect(() =>
      call(f.crearAdministrador, { usuarioAD: "tecnico", role: "superadmin" }),
    ).toThrow();
    expect(() =>
      call(f.crearAdministrador, { usuarioAD: "tecnico", email: "otro@finesa.com.co" }),
    ).toThrow();
  });
  it("alta sin contraseña, sin correo automático y con rol fijo delegado a transacción SQL", async () => {
    expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toEqual({ id: USER });
    expect(admin.client.auth.admin.createUser).toHaveBeenCalledWith({
      email: "tecnico@finesa.com.co",
      email_confirm: true,
      user_metadata: { nombre: "Técnico Prueba" },
    });
    expect(admin.rpcs).toEqual([
      {
        name: "registrar_administrador",
        args: { p_actor: SUPER, p_user: USER, p_usuario_ad: "tecnico" },
      },
    ]);
    expect(admin.find("user_roles", "insert")).toEqual([]);
  });
  it("no promueve ni duplica una cuenta vinculada", async () => {
    admin.setOnQuery(() => ({ data: { user_id: USER } }));
    expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toHaveProperty("error");
    expect(h.lookup).not.toHaveBeenCalled();
    expect(admin.client.auth.admin.createUser).not.toHaveBeenCalled();
  });
  it.each(["directory", "limit", "lookup"])(
    "rechaza alta antes de Auth cuando falla %s",
    async (mode) => {
      if (mode === "directory") h.lookup.mockRejectedValue(new Error("private AD error"));
      if (mode === "limit") h.limit.mockReturnValue({ allowed: false });
      if (mode === "lookup") admin.setOnQuery(() => ({ error: { message: "private SQL error" } }));
      expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toHaveProperty("error");
      expect(admin.client.auth.admin.createUser).not.toHaveBeenCalled();
    },
  );
  it("revierte únicamente una cuenta nueva sin rol ni vinculación si la transacción falla", async () => {
    admin.setOnRpc(() => ({ error: { message: "rejected" } }));
    expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toHaveProperty("error");
    expect(admin.client.auth.admin.deleteUser).toHaveBeenCalledWith(USER);
  });
  it("reconcilia una respuesta perdida sin borrar el administrador ya registrado", async () => {
    admin.setOnRpc(() => ({ error: { message: "connection interrupted" } }));
    admin.setOnQuery((q) =>
      q.table === "user_roles"
        ? { data: [{ role: "admin", owner_id: OWNER }] }
        : filtro(q, "user_id")
          ? { data: { user_id: USER, usuario_ad: "tecnico" } }
          : { data: null },
    );
    expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toEqual({ id: USER });
    expect(admin.client.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
  it("no borra una identidad cuando no puede confirmar el estado del alta", async () => {
    admin.setOnRpc(() => ({ error: { message: "timeout" } }));
    admin.setOnQuery((q) =>
      q.table === "user_roles" ? { error: { message: "timeout" } } : undefined,
    );
    expect(await call(f.crearAdministrador, { usuarioAD: "tecnico" })).toHaveProperty("error");
    expect(admin.client.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
  it("impide que USRINVTI se suspenda", async () => {
    expect(
      await call(f.cambiarEstadoAdministrador, { userId: SUPER, activo: false }),
    ).toHaveProperty("error");
    expect(admin.rpcs).toEqual([]);
  });
  it("delegación de estado conserva actor real y no realiza escrituras parciales desde HTTP", async () => {
    expect(await call(f.cambiarEstadoAdministrador, { userId: USER, activo: false })).toEqual({
      ok: true,
    });
    expect(admin.rpcs).toEqual([
      {
        name: "cambiar_estado_administrador",
        args: { p_actor: SUPER, p_user: USER, p_activo: false },
      },
    ]);
    expect(admin.client.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(admin.queries).toEqual([]);
  });
});
