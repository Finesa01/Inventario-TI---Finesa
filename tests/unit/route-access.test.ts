import { describe, expect, it } from "vitest";
import { destinoInicial, puedeAccederRuta } from "@/lib/route-access";
import type { Me } from "@/lib/me";
import type { Permiso } from "@/lib/constantes";

function perfil(
  rol: "superadmin" | "admin" | "auxiliar" | "empleado",
  permisos: Permiso[] = [],
): Me {
  return {
    id: "user",
    email: "test@example.com",
    nombre: "Test",
    activo: true,
    roles: [rol],
    permisos,
    isSuperAdmin: rol === "superadmin",
    isAdmin: rol === "admin",
    isStaff: rol === "admin" || rol === "auxiliar",
    isEmpleado: rol === "empleado",
    can: (p) => rol === "admin" || (rol === "auxiliar" && permisos.includes(p)),
  };
}

describe("rutas protegidas", () => {
  it("el superadministrador solo abre administradores, auditoría y ajustes personales", () => {
    const me = perfil("superadmin");
    for (const path of ["/administradores", "/auditoria/", "/ajustes"]) {
      expect(puedeAccederRuta(me, path)).toBe(true);
    }
    for (const path of [
      "/panel",
      "/usuarios",
      "/equipos",
      "/empleados/123",
      "/actas/123",
      "/actas/nueva",
      "/catalogos",
      "/carga-masiva",
      "/estadisticas",
      "/reportes",
      "/mi-portal",
    ]) {
      expect(puedeAccederRuta(me, path)).toBe(false);
    }
    expect(puedeAccederRuta({ ...me, activo: false }, "/administradores")).toBe(false);
  });
  it("los administradores operan el inventario pero no consultan auditoría ni administradores", () => {
    const me = perfil("admin");
    for (const path of [
      "/panel",
      "/usuarios",
      "/equipos",
      "/actas/nueva",
      "/carga-masiva",
      "/catalogos",
      "/ajustes",
    ])
      expect(puedeAccederRuta(me, path)).toBe(true);
    for (const path of ["/auditoria", "/administradores"])
      expect(puedeAccederRuta(me, path)).toBe(false);
  });
  it("resuelve el destino inicial por rol y evita enviar al superadministrador al inventario", () => {
    expect(destinoInicial(perfil("superadmin"))).toBe("/administradores");
    expect(destinoInicial(perfil("admin"))).toBe("/panel");
    expect(destinoInicial(perfil("auxiliar"))).toBe("/panel");
    expect(destinoInicial(perfil("empleado"))).toBe("/mi-portal");
  });
  it("limita al empleado al portal y a sus ajustes aunque escriba una URL interna", () => {
    const me = perfil("empleado");
    expect(puedeAccederRuta(me, "/mi-portal/")).toBe(true);
    expect(puedeAccederRuta(me, "/ajustes")).toBe(true);
    for (const path of ["/panel", "/equipos", "/empleados/123", "/actas/123", "/usuarios"]) {
      expect(puedeAccederRuta(me, path)).toBe(false);
    }
  });
  it("exige el permiso de cada módulo al auxiliar", () => {
    const me = perfil("auxiliar", ["reportes_exportar", "actas_devolucion"]);
    expect(puedeAccederRuta(me, "/reportes")).toBe(true);
    expect(puedeAccederRuta(me, "/actas/nueva")).toBe(true);
    expect(puedeAccederRuta(me, "/actas/123")).toBe(true);
    for (const path of ["/actas", "/estadisticas", "/usuarios", "/auditoria", "/carga-masiva"]) {
      expect(puedeAccederRuta(me, path)).toBe(false);
    }
    expect(puedeAccederRuta(me, "/equipos/123")).toBe(true);
  });
  it("bloquea cuentas inactivas y rutas desconocidas incluso para admin", () => {
    const me = perfil("admin");
    expect(puedeAccederRuta(me, "/usuarios")).toBe(true);
    expect(puedeAccederRuta(me, "/modulo-nuevo")).toBe(false);
    expect(puedeAccederRuta({ ...me, activo: false }, "/usuarios")).toBe(false);
  });
});
