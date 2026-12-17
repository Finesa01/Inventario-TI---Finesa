import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: h.rpc } }));
import {
  leerPortalEmpleadosActivo,
  guardarPortalEmpleadosActivo,
} from "@/lib/configuracion.server";
beforeEach(() => {
  h.rpc.mockReset();
});
describe("Configuración del ecosistema", () => {
  it("usa el valor confirmado por PostgreSQL sin depender del administrador", async () => {
    h.rpc.mockResolvedValue({ data: true, error: null });
    expect(await leerPortalEmpleadosActivo()).toBe(true);
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith("leer_portal_empleados_activo");
  });
  it.each([
    { data: null, error: null },
    { data: true, error: { message: "failure" } },
    { data: false, error: null },
  ])("no habilita el portal por omisión o fallo", async (response) => {
    h.rpc.mockResolvedValue(response);
    expect(await leerPortalEmpleadosActivo()).toBe(false);
    expect(h.rpc).toHaveBeenCalledWith("leer_portal_empleados_activo");
  });
  it("rechaza un fallo de red sin usar una configuración previa permisiva", async () => {
    h.rpc.mockRejectedValue(new Error("offline"));
    expect(await leerPortalEmpleadosActivo()).toBe(false);
  });
  it("guarda configuración mediante autorización SQL y auditoría transaccional", async () => {
    h.rpc.mockResolvedValue({ error: null });
    expect(await guardarPortalEmpleadosActivo("actor", false)).toEqual({
      ok: true,
      portalEmpleadosActivo: false,
    });
    expect(h.rpc).toHaveBeenCalledWith("guardar_portal_empleados_activo", {
      p_actor: "actor",
      p_activo: false,
    });
  });
  it("no comunica éxito ni expone el detalle SQL cuando no se confirmó el cambio", async () => {
    h.rpc.mockResolvedValue({ error: { message: "private database error" } });
    expect(await guardarPortalEmpleadosActivo("actor", false)).toEqual({
      error: "No se pudo actualizar la configuración del portal.",
    });
  });
});
