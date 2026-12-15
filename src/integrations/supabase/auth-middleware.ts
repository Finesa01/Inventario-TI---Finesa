import { createMiddleware } from "@tanstack/react-start";
import { resolveBrowserSession } from "@/lib/browser-session.server";

export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const resolved = await resolveBrowserSession();
    if (!resolved) throw new Error("Unauthorized: Su sesión terminó. Ingrese nuevamente.");
    const { client: supabase, session } = resolved;
    const { data, error } = await supabase.auth.getClaims(session.access);
    if (error || !data?.claims?.sub) throw new Error("Unauthorized: Sesión inválida.");
    const { data: active, error: activeErr } = await supabase.rpc("is_active", {
      _user_id: data.claims.sub,
    });
    if (activeErr || !active)
      throw new Error("Unauthorized: Su cuenta se encuentra suspendida o inactiva.");
    return next({ context: { supabase, userId: data.claims.sub, claims: data.claims } });
  },
);
