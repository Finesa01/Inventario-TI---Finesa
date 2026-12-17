import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { usuarioADSchema } from "./ad-client.server";
import { obtenerIdentidadAD } from "./ad-directory.server";
import { clientIp } from "./firmas.server";
import { checkRateLimit } from "./security.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Context = { supabase: SupabaseClient<Database>; userId: string };
const NO_SUPERADMIN = { error: "Solo el Superadministrador puede gestionar administradores." };
const usuarioSchema = z.object({ usuarioAD: usuarioADSchema }).strict();

async function ecosistema(context: Context) {
  // Usa la sesión del solicitante, nunca un rol o propietario enviado por el navegador.
  const { data, error } = await context.supabase.rpc("ecosistema_superadmin");
  return !error && typeof data === "string" ? data : null;
}

export const listarAdministradores = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ownerId = await ecosistema(context);
    if (!ownerId) return NO_SUPERADMIN;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const roles = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .eq("role", "admin")
      .eq("owner_id", ownerId);
    if (roles.error) return { error: "No se pudo consultar la lista de administradores." };
    const ids = (roles.data ?? []).map((r) => r.user_id);
    if (!ids.length) return { usuarios: [] };
    const [profiles, bindings] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select("id, nombre, email, activo, created_at")
        .in("id", ids)
        .order("nombre"),
      supabaseAdmin.from("ad_identidades").select("user_id, usuario_ad, activo").in("user_id", ids),
    ]);
    if (profiles.error || bindings.error)
      return { error: "No se pudo consultar la lista de administradores." };
    return {
      usuarios: (profiles.data ?? []).map((p) => {
        const binding = bindings.data?.find((b) => b.user_id === p.id);
        return {
          ...p,
          usuarioAD: binding?.usuario_ad ?? "",
          activo: p.activo && binding?.activo === true,
        };
      }),
    };
  });

export const consultarAdministradorAD = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => usuarioSchema.parse(input))
  .handler(async ({ data, context }) => {
    if (!(await ecosistema(context))) return NO_SUPERADMIN;
    if (
      !checkRateLimit(`consulta-admin-ad:${context.userId}:${clientIp()}`, 20, 5 * 60_000).allowed
    )
      return { error: "Demasiadas consultas al directorio. Intente en unos minutos." };
    try {
      const { usuarioAD, nombre, email } = await obtenerIdentidadAD(data.usuarioAD);
      return { usuarioAD, nombre, email };
    } catch {
      return {
        error:
          "No se pudo consultar ese usuario en AD. Verifique que esté activo y tenga nombre y correo corporativo.",
      };
    }
  });

export const crearAdministrador = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => usuarioSchema.parse(input))
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistema(context);
    if (!ownerId) return NO_SUPERADMIN;
    if (!checkRateLimit(`alta-admin:${context.userId}`, 10, 5 * 60_000).allowed)
      return { error: "Demasiadas solicitudes de alta. Intente en unos minutos." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const existing = await supabaseAdmin
      .from("ad_identidades")
      .select("user_id")
      .eq("usuario_ad", data.usuarioAD)
      .maybeSingle();
    if (existing.error) return { error: "No se pudo verificar si la cuenta ya existe." };
    if (existing.data)
      return {
        error: "Ese usuario corporativo ya tiene una cuenta. No se cambia su rol automáticamente.",
      };
    let identity: Awaited<ReturnType<typeof obtenerIdentidadAD>>;
    try {
      // Revalidar al confirmar; no confiar en la vista previa del navegador.
      identity = await obtenerIdentidadAD(data.usuarioAD);
    } catch {
      return {
        error:
          "No se pudo validar el usuario en AD. Verifique su estado, nombre y correo corporativo.",
      };
    }
    const created = await supabaseAdmin.auth.admin.createUser({
      email: identity.email,
      email_confirm: true,
      user_metadata: { nombre: identity.nombre },
    });
    if (created.error || !created.data.user)
      return { error: "No se pudo crear la cuenta. Verifique que su correo no esté registrado." };
    const id = created.data.user.id;
    const registration = await supabaseAdmin.rpc("registrar_administrador", {
      p_actor: context.userId,
      p_user: id,
      p_usuario_ad: identity.usuarioAD,
    });
    if (!registration.error) return { id };
    // Una respuesta perdida no demuestra rollback: nunca borrar un alta confirmada.
    const [roles, binding] = await Promise.all([
      supabaseAdmin.from("user_roles").select("role, owner_id").eq("user_id", id),
      supabaseAdmin
        .from("ad_identidades")
        .select("user_id, usuario_ad")
        .eq("user_id", id)
        .maybeSingle(),
    ]);
    if (
      !roles.error &&
      !binding.error &&
      roles.data?.length === 1 &&
      roles.data[0]?.role === "admin" &&
      roles.data[0].owner_id === ownerId &&
      binding.data?.usuario_ad === identity.usuarioAD
    )
      return { id };
    if (!roles.error && !binding.error && !roles.data?.length && !binding.data) {
      const rollback = await supabaseAdmin.auth.admin.deleteUser(id);
      if (!rollback.error)
        return { error: "No se completó el alta del administrador. Puede volver a intentarlo." };
    }
    return {
      error:
        "No se pudo confirmar el alta. Actualice la lista antes de reintentar; si la cuenta no aparece, solicite revisión a TI.",
    };
  });

export const cambiarEstadoAdministrador = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({ userId: z.string().uuid(), activo: z.boolean() }).strict().parse(input),
  )
  .handler(async ({ data, context }) => {
    if (!(await ecosistema(context))) return NO_SUPERADMIN;
    if (data.userId === context.userId)
      return { error: "No puede cambiar el estado del Superadministrador." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Rol, ecosistema, auditoría y revocación de sesiones se comprueban en una transacción.
    const { error } = await supabaseAdmin.rpc("cambiar_estado_administrador", {
      p_actor: context.userId,
      p_user: data.userId,
      p_activo: data.activo,
    });
    return error
      ? {
          error:
            "No se pudo confirmar el cambio. Actualice la lista y verifique el estado de la cuenta.",
        }
      : { ok: true as const };
  });
