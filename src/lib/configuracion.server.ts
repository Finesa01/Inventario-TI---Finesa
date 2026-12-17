import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** La configuración pertenece al ecosistema, no a una cuenta administradora. */
export async function leerPortalEmpleadosActivo(): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin.rpc("leer_portal_empleados_activo");
    return !error && data === true;
  } catch {
    // Un fallo o ausencia de configuración nunca habilita el portal.
    return false;
  }
}

export async function guardarPortalEmpleadosActivo(adminUserId: string, activo: boolean) {
  const { error } = await supabaseAdmin.rpc("guardar_portal_empleados_activo", {
    p_actor: adminUserId,
    p_activo: activo,
  });
  if (error) return { error: "No se pudo actualizar la configuración del portal." };
  return { ok: true as const, portalEmpleadosActivo: activo };
}
