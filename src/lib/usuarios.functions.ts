import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { clientIp, registrarAuditoria, rpcServidor } from "./firmas.server";
import { checkRateLimit, validarPoliticaPassword } from "./security.server";
import { usuarioADSchema } from "./ad-client.server";
import { obtenerIdentidadAD } from "./ad-directory.server";
import { limitArray } from "./input-limits";

const PERMISOS_DB = [
  "equipos_editar",
  "empleados_editar",
  "cargas_masivas",
  "actas_entrega",
  "actas_devolucion",
  "firmas_capturar",
  "repositorio_ver",
  "reportes_exportar",
] as const;

const PERMISOS_EXTRA = [
  "reabastecimiento_gestionar",
  "proveedores_editar",
  "estadisticas_ver",
  "catalogos_editar",
] as const;

const PERMISOS = [...PERMISOS_DB, ...PERMISOS_EXTRA] as const;
const permisosSchema = z.preprocess(
  (value) => {
    limitArray(value, PERMISOS.length, "Permisos");
    return value;
  },
  z
    .array(z.enum(PERMISOS))
    .max(PERMISOS.length)
    .transform((values) => [...new Set(values)]),
);

function verificarOperacion(result: { error: { message: string } | null }) {
  if (result.error) throw new Error(result.error.message);
}

type Ctx = {
  supabase: import("@supabase/supabase-js").SupabaseClient<
    import("@/integrations/supabase/types").Database
  >;
  userId: string;
};

async function ecosistemaAdmin(ctx: Ctx) {
  const [admin, activo, owner] = await Promise.all([
    ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" }),
    ctx.supabase.rpc("is_active", { _user_id: ctx.userId }),
    ctx.supabase.rpc("my_owner_id"),
  ]);
  if (admin.error || activo.error || owner.error) return null;
  return admin.data === true && activo.data === true ? owner.data : null;
}
const NO_ADMIN = { error: "Solo el Administrador puede realizar esta acción." };

export const consultarAuxiliarAD = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ usuarioAD: usuarioADSchema }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await ecosistemaAdmin(context))) return NO_ADMIN;
    if (!checkRateLimit(`consulta-ad:${context.userId}:${clientIp()}`, 20, 5 * 60_000).allowed)
      return { error: "Demasiadas consultas al directorio. Intente en unos minutos." };
    try {
      const { usuarioAD, nombre, email } = await obtenerIdentidadAD(data.usuarioAD);
      return { usuarioAD, nombre, email };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "No se pudo consultar AD." };
    }
  });

export const crearAuxiliar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        usuarioAD: usuarioADSchema,
        permisos: permisosSchema,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return NO_ADMIN;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const vinculo = await supabaseAdmin
      .from("ad_identidades")
      .select("user_id")
      .eq("usuario_ad", data.usuarioAD)
      .maybeSingle();
    verificarOperacion(vinculo);
    if (vinculo.data)
      return { error: "Ese usuario corporativo ya tiene acceso registrado en el inventario." };
    const identidad = await obtenerIdentidadAD(data.usuarioAD);
    const { data: u, error } = await supabaseAdmin.auth.admin.createUser({
      email: identidad.email,
      email_confirm: true,
      user_metadata: { nombre: identidad.nombre },
    });
    if (error || !u.user)
      return {
        error: error?.message.includes("already")
          ? "Ya existe un usuario con ese correo."
          : (error?.message ?? "No se pudo crear el usuario."),
      };
    const id = u.user.id;
    try {
      verificarOperacion(
        await supabaseAdmin.from("profiles").upsert({
          id,
          email: identidad.email,
          nombre: identidad.nombre,
          activo: true,
          acceso_ad_obligatorio: true,
        }),
      );
      verificarOperacion(
        await supabaseAdmin
          .from("user_roles")
          .insert({ user_id: id, role: "auxiliar", owner_id: ownerId }),
      );
      verificarOperacion(
        await supabaseAdmin.rpc("reemplazar_permisos_usuario", {
          p_user: id,
          p_permisos: data.permisos,
          p_actor: context.userId,
        }),
      );
      verificarOperacion(
        await supabaseAdmin
          .from("ad_identidades")
          .insert({ usuario_ad: data.usuarioAD, user_id: id, activo: true }),
      );
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "usuarios",
        "CREAR_AUXILIAR",
        id,
        `Auxiliar AD ${data.usuarioAD} (${identidad.email}) creado con permisos: ${data.permisos.join(", ") || "ninguno"}`,
      );
    } catch (failure) {
      const rollback = await supabaseAdmin.auth.admin.deleteUser(id);
      if (rollback.error)
        throw new Error(
          "No se completó el alta y no se pudo revertir la cuenta: " + rollback.error.message,
        );
      throw failure;
    }
    return { id };
  });

/** Conserva un rechazo explícito para clientes anteriores a esta versión. */
export const actualizarDatosAuxiliar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({ error: "El nombre completo no se puede modificar por trazabilidad." }));

export const actualizarPermisos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid(), permisos: permisosSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return NO_ADMIN;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: esAux } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", data.userId)
      .eq("role", "auxiliar")
      .eq("owner_id", ownerId)
      .maybeSingle();
    if (!esAux)
      return { error: "Solo se pueden configurar permisos de auxiliares de su ecosistema." };
    verificarOperacion(
      await supabaseAdmin.rpc("reemplazar_permisos_usuario", {
        p_user: data.userId,
        p_permisos: data.permisos,
        p_actor: context.userId,
      }),
    );
    return { ok: true };
  });

export const obtenerPermisosExtraUsuarios = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return { extras: {} as Record<string, string[]> };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roles, error: rolesError } = await supabaseAdmin
      .from("user_roles")
      .select("user_id")
      .eq("role", "auxiliar")
      .eq("owner_id", ownerId);
    if (rolesError) throw new Error(rolesError.message);
    const extras: Record<string, string[]> = {};
    for (const r of roles ?? []) {
      const { data: u, error } = await supabaseAdmin.auth.admin.getUserById(r.user_id);
      if (error) throw new Error(error.message);
      const arr = (u?.user?.app_metadata as { permisos_extra?: unknown } | undefined)
        ?.permisos_extra;
      if (Array.isArray(arr)) {
        extras[r.user_id] = arr.filter((x): x is string => typeof x === "string");
      }
    }
    return { extras };
  });

export const gestionarCatalogo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .discriminatedUnion("accion", [
        z.object({
          accion: z.literal("crear"),
          tipo: z.enum(["marca", "tipo_equipo", "sede", "area", "empresa"]),
          nombre: z.string().trim().min(1).max(100),
        }),
        z.object({
          accion: z.literal("renombrar"),
          id: z.string().uuid(),
          nombre: z.string().trim().min(1).max(100),
        }),
        z.object({
          accion: z.literal("toggle"),
          id: z.string().uuid(),
          activo: z.boolean(),
        }),
        z.object({
          accion: z.literal("eliminar"),
          id: z.string().uuid(),
        }),
      ])
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const [{ data: admin }, { data: activo }, { data: ownerId }] = await Promise.all([
      context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" }),
      context.supabase.rpc("is_active", { _user_id: context.userId }),
      context.supabase.rpc("my_owner_id"),
    ]);
    if (!activo || !ownerId) return { error: "Sin acceso." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (!admin) {
      const { data: u } = await supabaseAdmin.auth.admin.getUserById(context.userId);
      const extras = (u?.user?.app_metadata as { permisos_extra?: unknown } | undefined)
        ?.permisos_extra;
      const tienePermiso = Array.isArray(extras) && extras.includes("catalogos_editar");
      if (!tienePermiso) return { error: "No tiene permiso para gestionar catálogos." };
    }
    if (data.accion === "crear") {
      const { error } = await supabaseAdmin.from("catalogo_items").insert({
        tipo: data.tipo,
        nombre: data.nombre,
        owner_id: ownerId,
      });
      if (error) return { error: error.code === "23505" ? "Ya existe ese nombre." : error.message };
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "catalogo_items",
        "CREAR",
        null,
        `${data.tipo}: ${data.nombre}`,
      );
      return { ok: true };
    }
    if (data.accion === "renombrar") {
      const { error } = await supabaseAdmin
        .from("catalogo_items")
        .update({ nombre: data.nombre })
        .eq("id", data.id)
        .eq("owner_id", ownerId);
      if (error) return { error: error.code === "23505" ? "Ya existe ese nombre." : error.message };
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "catalogo_items",
        "RENOMBRAR",
        data.id,
        `Nuevo nombre: ${data.nombre}`,
      );
      return { ok: true };
    }
    if (data.accion === "toggle") {
      const { error } = await supabaseAdmin
        .from("catalogo_items")
        .update({ activo: data.activo })
        .eq("id", data.id)
        .eq("owner_id", ownerId);
      if (error) return { error: error.message };
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "catalogo_items",
        data.activo ? "ACTIVAR" : "DESACTIVAR",
        data.id,
        data.activo ? "Ítem de catálogo activado" : "Ítem de catálogo desactivado",
      );
      return { ok: true };
    }
    const { error } = await supabaseAdmin
      .from("catalogo_items")
      .delete()
      .eq("id", data.id)
      .eq("owner_id", ownerId);
    if (error)
      return {
        error:
          error.code === "23503"
            ? "Este ítem está en uso. Solo puede desactivarlo."
            : error.message,
      };
    await registrarAuditoria(
      supabaseAdmin,
      context.userId,
      "catalogo_items",
      "ELIMINAR",
      data.id,
      "Ítem de catálogo eliminado",
    );
    return { ok: true };
  });

export const cambiarEstadoUsuario = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid(), activo: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return NO_ADMIN;
    if (data.userId === context.userId) return { error: "No puede suspender su propia cuenta." };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("role, owner_id")
      .eq("user_id", data.userId);
    if (roles?.some((r) => r.role === "admin" || r.role === "superadmin")) {
      return { error: "Solo el Superadministrador puede gestionar administradores." };
    }
    const perteneceEcosistema = roles?.some((r) => r.role === "auxiliar" && r.owner_id === ownerId);
    if (!perteneceEcosistema) {
      return { error: "No tiene autorización sobre este usuario." };
    }
    verificarOperacion(
      await supabaseAdmin.auth.admin.updateUserById(data.userId, {
        ban_duration: data.activo ? "none" : "876000h",
      }),
    );
    const profile = await supabaseAdmin
      .from("profiles")
      .update({ activo: data.activo })
      .eq("id", data.userId)
      .select("id")
      .single();
    verificarOperacion(profile);
    if (!profile.data) throw new Error("No se confirmó el cambio de estado del usuario.");
    await registrarAuditoria(
      supabaseAdmin,
      context.userId,
      "usuarios",
      data.activo ? "REACTIVAR" : "SUSPENDER",
      data.userId,
      data.activo ? "Cuenta reactivada" : "Cuenta suspendida",
    );
    return { ok: true };
  });

export const cambiarPasswordAuxiliar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ userId: z.string().uuid(), password: z.string().min(8).max(72) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return NO_ADMIN;
    const pwdErr = validarPoliticaPassword(data.password);
    if (pwdErr) return { error: pwdErr };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("role, owner_id")
      .eq("user_id", data.userId);
    if (
      !roles?.some((r) => r.role === "auxiliar" && r.owner_id === ownerId) ||
      roles.some((r) => r.role === "admin" || r.role === "superadmin")
    ) {
      return { error: "Solo se puede cambiar la contraseña de auxiliares de su ecosistema." };
    }
    const perfil = await supabaseAdmin
      .from("profiles")
      .select("acceso_ad_obligatorio")
      .eq("id", data.userId)
      .maybeSingle();
    verificarOperacion(perfil);
    if (!perfil.data || perfil.data.acceso_ad_obligatorio)
      return {
        error: "La contraseña corporativa se administra en Active Directory, no en el inventario.",
      };
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.password,
    });
    if (error) return { error: error.message };
    await registrarAuditoria(
      supabaseAdmin,
      context.userId,
      "usuarios",
      "CAMBIAR_CONTRASEÑA",
      data.userId,
      "Contraseña del auxiliar cambiada por el Administrador",
    );
    return { ok: true };
  });

export const eliminarAuxiliar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const ownerId = await ecosistemaAdmin(context);
    if (!ownerId) return NO_ADMIN;
    if (data.userId === context.userId) return { error: "No puede eliminar su propia cuenta." };
    if (data.userId === ownerId)
      return {
        error:
          "La cuenta que conserva el ecosistema histórico no se puede eliminar. Manténgala inactiva por trazabilidad.",
      };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roles } = await supabaseAdmin
      .from("user_roles")
      .select("role, owner_id")
      .eq("user_id", data.userId);
    if (
      !roles?.some((r) => r.role === "auxiliar" && r.owner_id === ownerId) ||
      roles.some((r) => r.role === "admin" || r.role === "superadmin")
    ) {
      return { error: "Solo se pueden eliminar cuentas de auxiliares de su ecosistema." };
    }
    const { data: p } = await supabaseAdmin
      .from("profiles")
      .select("email, nombre")
      .eq("id", data.userId)
      .maybeSingle();
    // Auth elimina perfil/roles/permisos mediante sus FK en una sola transacción.
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.userId);
    if (error) return { error: error.message };
    await registrarAuditoria(
      supabaseAdmin,
      context.userId,
      "usuarios",
      "ELIMINAR_AUXILIAR",
      data.userId,
      `Cuenta de auxiliar eliminada: ${p?.email ?? data.userId} (${p?.nombre ?? "sin nombre"})`,
    );
    return { ok: true };
  });

export const habilitarAccesoEmpleado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ empleadoId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: ok } = await context.supabase.rpc("has_permiso", {
      _user_id: context.userId,
      _p: "empleados_editar",
    });
    if (!ok) return { error: "No tiene permiso para habilitar accesos." };
    const { data: emp } = await context.supabase
      .from("empleados")
      .select("*")
      .eq("id", data.empleadoId)
      .maybeSingle();
    if (!emp) return { error: "Empleado no encontrado" };
    if (!emp.activo) return { error: "El empleado está inactivo." };
    const { emailEmpleado, passwordEmpleado, generarPin, normalizarCedula } =
      await import("./acceso-empleado.server");
    const cedula = normalizarCedula(emp.identificacion);
    if (!cedula) return { error: "El empleado no tiene número de cédula válido." };
    const email = emailEmpleado(cedula);
    const pin = generarPin();
    const password = passwordEmpleado(cedula, pin);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let userId = emp.user_id;
    let cuentaCreada = false;
    if (userId) {
      const { data: roles, error: rolesError } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", userId);
      if (rolesError) throw new Error(rolesError.message);
      if (!roles?.length || roles.some((r) => r.role !== "empleado"))
        return { error: "Este empleado está vinculado a una cuenta de Administrador o Auxiliar." };
      const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        email,
        password,
        email_confirm: true,
        ban_duration: "none",
      });
      if (error) return { error: error.message };
    } else {
      const { data: u, error } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { nombre: emp.nombre },
      });
      if (u?.user) {
        userId = u.user.id;
        cuentaCreada = true;
      } else if (error?.message.toLowerCase().includes("already"))
        return {
          error:
            "Ya existe una cuenta con esa cédula. El Administrador debe revisar la vinculación; no se modificaron sus credenciales.",
        };
      else return { error: error?.message ?? "No se pudo crear la cuenta." };
    }
    try {
      if (cuentaCreada)
        verificarOperacion(
          await supabaseAdmin
            .from("user_roles")
            .insert({ user_id: userId, role: "empleado", owner_id: emp.owner_id }),
        );
      verificarOperacion(
        await supabaseAdmin
          .from("profiles")
          .upsert({ id: userId, email, nombre: emp.nombre, activo: true }),
      );
      const linked = await supabaseAdmin
        .from("empleados")
        .update({ user_id: userId, pin_intentos: 0, pin_bloqueo_hasta: null })
        .eq("id", emp.id)
        .select("id")
        .single();
      verificarOperacion(linked);
      if (!linked.data) throw new Error("No se confirmó la vinculación del acceso.");
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "empleados",
        "HABILITAR_ACCESO",
        emp.id,
        `PIN de acceso al portal generado para la cédula ${cedula}`,
      );
    } catch (failure) {
      if (cuentaCreada) {
        const rollback = await supabaseAdmin.auth.admin.deleteUser(userId);
        if (rollback.error)
          throw new Error(
            "No se completó el alta y no se pudo revertir la cuenta: " + rollback.error.message,
          );
      }
      throw failure;
    }
    return { cedula, pin };
  });

export const ingresoEmpleado = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({ cedula: z.string().trim().min(3).max(30), pin: z.string().regex(/^\d{4}$/) })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const ip = clientIp();
    const rl = checkRateLimit(`ingreso-emp:${ip}`, 10, 5 * 60_000);
    if (!rl.allowed) {
      return {
        error: `Demasiados intentos desde esta dirección. Intente nuevamente en ${Math.ceil(rl.retryAfterSec / 60)} min.`,
      };
    }
    const { leerPortalEmpleadosActivo } = await import("./configuracion.server");
    if (!(await leerPortalEmpleadosActivo())) {
      return { error: "El portal de empleados se encuentra deshabilitado." };
    }
    const generico = { error: "Cédula o PIN incorrectos." };
    const { emailEmpleado, passwordEmpleado, normalizarCedula } =
      await import("./acceso-empleado.server");
    const cedula = normalizarCedula(data.cedula);
    if (cedula.length < 3) return generico;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: emp, error: lookupError } = await supabaseAdmin
      .from("empleados")
      .select("id, identificacion, activo, user_id")
      .eq("identificacion_normalizada", cedula)
      .maybeSingle();
    if (lookupError) throw new Error("No se pudo verificar el acceso. Intente nuevamente.");
    if (!emp || !emp.user_id) return generico;
    if (!emp.activo)
      return { error: "Su acceso está suspendido. Comuníquese con la mesa de ayuda." };
    const { data: roles, error: rolesError } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", emp.user_id);
    if (rolesError) throw new Error("No se pudo verificar la identidad de la cuenta.");
    if (!roles?.length || roles.some((r) => r.role !== "empleado")) return generico;
    const attempt = await rpcServidor<{
      permitido: boolean;
      bloqueo_hasta: string | null;
      intentos: number;
      lease_id: string | null;
    }>(supabaseAdmin, "reservar_intento_pin", { p_empleado: emp.id });
    if (!attempt.permitido || !attempt.lease_id)
      return { error: "Demasiados intentos fallidos. Intente de nuevo en 15 minutos." };
    const { createClient } = await import("@supabase/supabase-js");
    const anon = createClient(
      process.env["SUPABASE_URL"]!,
      (process.env["SUPABASE_PUBLISHABLE_KEY"] ?? process.env["SUPABASE_ANON_KEY"])!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const { data: s, error } = await anon.auth.signInWithPassword({
      email: emailEmpleado(cedula),
      password: passwordEmpleado(cedula, data.pin),
    });
    const success = !error && !!s.session && s.user?.id === emp.user_id;
    verificarOperacion(
      await supabaseAdmin.rpc("finalizar_intento_pin", {
        p_empleado: emp.id,
        p_lease: attempt.lease_id,
        p_exito: success,
      }),
    );
    if (!success || !s.session) {
      if (s.session) verificarOperacion(await anon.auth.signOut({ scope: "local" }));
      return error?.message.includes("banned") ? { error: "Su acceso está suspendido." } : generico;
    }
    await registrarAuditoria(
      supabaseAdmin,
      emp.user_id,
      "sesion",
      "LOGIN",
      emp.id,
      "Ingreso al portal con cédula y PIN",
    );
    const { establishBrowserSession } = await import("./browser-session.server");
    establishBrowserSession(s.session);
    return { ok: true };
  });

export const retirarEmpleado = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ empleadoId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // La actualización con el cliente del usuario aplica RLS y la regla de paz y salvo
    const { data: emp, error } = await context.supabase
      .from("empleados")
      .update({ activo: false })
      .eq("id", data.empleadoId)
      .select("id, user_id")
      .maybeSingle();
    if (error) return { error: error.message };
    if (!emp) return { error: "No tiene permiso para retirar empleados." };
    if (emp.user_id) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      verificarOperacion(
        await supabaseAdmin.auth.admin.updateUserById(emp.user_id, { ban_duration: "876000h" }),
      );
      const profile = await supabaseAdmin
        .from("profiles")
        .update({ activo: false })
        .eq("id", emp.user_id)
        .select("id")
        .single();
      verificarOperacion(profile);
      if (!profile.data) throw new Error("No se confirmó la suspensión del perfil.");
      await registrarAuditoria(
        supabaseAdmin,
        context.userId,
        "empleados",
        "SUSPENDER_ACCESO",
        emp.id,
        "Acceso al portal suspendido por retiro",
      );
    }
    return { ok: true };
  });
