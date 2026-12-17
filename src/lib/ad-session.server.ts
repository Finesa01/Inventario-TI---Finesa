import { createHash } from "node:crypto";
import { z } from "zod";
import { getRequest } from "@tanstack/react-start/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { clientIp, registrarAuditoria } from "./firmas.server";
import { checkRateLimit } from "./security.server";
import { accesoADDisponible, autenticarAD } from "./ad-client.server";
import { leerPortalEmpleadosActivo } from "./configuracion.server";
import { transporteADSeguro } from "./ad-transport.server";
import { establishBrowserSession } from "./browser-session.server";

const rechazo = {
  error:
    "No fue posible ingresar. Verifique sus credenciales y que su acceso al inventario esté autorizado.",
};

async function cuentaAutorizada(usuario: string) {
  const { data: binding, error } = await supabaseAdmin
    .from("ad_identidades")
    .select("user_id")
    .eq("usuario_ad", usuario)
    .eq("activo", true)
    .maybeSingle();
  if (error || !binding) return null;
  const [enabled, roles] = await Promise.all([
    supabaseAdmin.rpc("usuario_habilitado", { p_user: binding.user_id }),
    supabaseAdmin.from("user_roles").select("role").eq("user_id", binding.user_id),
  ]);
  if (enabled.error || enabled.data !== true || roles.error || !roles.data?.length) return null;
  if (
    roles.data.length !== 1 ||
    roles.data.some(({ role }) => !["superadmin", "admin", "auxiliar", "empleado"].includes(role))
  )
    return null;
  if (roles.data.some(({ role }) => role === "empleado") && !(await leerPortalEmpleadosActivo()))
    return null;
  return binding.user_id;
}

export async function iniciarSesionAD(usuario: string, password: string) {
  if (!transporteADSeguro(getRequest())) {
    console.warn("[AD] Ingreso rechazado: transporte no permitido");
    return {
      error:
        "Para ingresar con AD use HTTPS o abra la aplicación en localhost desde el equipo servidor.",
    };
  }
  if (!accesoADDisponible())
    return { error: "El acceso corporativo aún no está disponible. Comuníquese con TI." };
  const accountKey = createHash("sha256").update(usuario).digest("hex");
  if (
    !checkRateLimit(`ad-ip:${clientIp()}`, 10, 5 * 60_000).allowed ||
    !checkRateLimit(`ad-user:${accountKey}`, 5, 15 * 60_000).allowed
  ) {
    return { error: "Demasiados intentos. Espere 15 minutos antes de volver a intentar." };
  }
  let issued = false;
  let completed = false;
  let adSessionId: string | undefined;
  let etapa = "autorizacion";
  const inicio = Date.now();
  // Cliente aislado por solicitud: nunca guardar sesiones en el cliente admin compartido.
  const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  try {
    // Las cuentas sin vinculación no generan intentos contra el directorio corporativo.
    const userId = await cuentaAutorizada(usuario);
    if (!userId) return rechazo;
    etapa = "proveedor";
    await autenticarAD(usuario, password);
    etapa = "cuenta";
    const account = await supabaseAdmin.auth.admin.getUserById(userId);
    const user = account.data.user;
    if (
      account.error ||
      user?.id !== userId ||
      !user.email ||
      !user.email_confirmed_at ||
      (user.banned_until && Date.parse(user.banned_until) > Date.now())
    )
      return rechazo;
    // Genera y consume un enlace de un solo uso exclusivamente en el servidor;
    // no envía correo, no cambia contraseñas y no expone el enlace al navegador.
    etapa = "enlace_interno";
    const link = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: user.email,
    });
    if (link.error || link.data.user?.id !== userId || !link.data.properties?.hashed_token)
      return rechazo;
    etapa = "sesion";
    const result = await anon.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.data.properties.hashed_token,
    });
    issued = !!result.data.session;
    if (result.error || !result.data.session || result.data.user?.id !== userId) return rechazo;
    etapa = "revalidacion";
    if ((await cuentaAutorizada(usuario)) !== userId) return rechazo;
    // verifyOtp emite el token; la RPC comprueba la sesión real en auth.sessions.
    const claims = z
      .object({ sub: z.string().uuid(), session_id: z.string().uuid() })
      .parse(
        JSON.parse(
          Buffer.from(result.data.session.access_token.split(".")[1] || "", "base64url").toString(
            "utf8",
          ),
        ),
      );
    if (claims.sub !== userId) return rechazo;
    adSessionId = claims.session_id;
    etapa = "registro";
    const registered = await supabaseAdmin.rpc("registrar_sesion_ad", {
      p_session_id: adSessionId,
      p_user_id: userId,
      p_usuario_ad: usuario,
    });
    if (registered.error || registered.data !== true) return rechazo;
    etapa = "auditoria";
    await registrarAuditoria(
      supabaseAdmin,
      userId,
      "sesion",
      "LOGIN",
      userId,
      "Ingreso con Active Directory de Finesa",
    );
    establishBrowserSession(result.data.session);
    completed = true;
    return { ok: true };
  } catch {
    return rechazo;
  } finally {
    // Solo códigos internos y duración: nunca identidad, credenciales o respuesta AD.
    if (!completed) console.warn(`[AD] Ingreso rechazado: ${etapa}; ${Date.now() - inicio} ms`);
    if (issued && !completed) {
      try {
        if (adSessionId)
          await supabaseAdmin.from("ad_sesiones").delete().eq("session_id", adSessionId);
      } catch {
        // El cierre en Auth también invalida el vínculo por su FK a auth.sessions.
      } finally {
        await anon.auth.signOut({ scope: "local" }).catch(() => {});
      }
    }
  }
}
