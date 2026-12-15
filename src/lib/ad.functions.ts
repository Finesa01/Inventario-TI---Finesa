import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const obtenerConfigAD = createServerFn({ method: "GET" }).handler(async () => {
  const { accesoADDisponible } = await import("./ad-client.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const policy = await supabaseAdmin.rpc("ad_admin_obligatorio");
  return {
    activo: accesoADDisponible(),
    adminSoloAD: policy.error ? true : policy.data !== false,
    ...(process.env.AD_ENABLED === "true" && !accesoADDisponible()
      ? {
          motivo:
            "Configure el microservicio AD HTTP interno autorizado y sus claves en el servidor.",
        }
      : {}),
  };
});

export const ingresoAD = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        usuario: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[a-zA-Z0-9._-]+$/),
        password: z.string().min(1).max(256),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { iniciarSesionAD } = await import("./ad-session.server");
    return iniciarSesionAD(data.usuario.toLowerCase(), data.password);
  });
