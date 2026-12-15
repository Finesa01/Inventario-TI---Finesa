import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase, refreshBrowserIdentity } from "@/integrations/supabase/client";
import { ingresoAD, obtenerConfigAD } from "@/lib/ad.functions";
import { registrarActividadGlobal, limpiarActividadGlobal } from "@/lib/inactividad";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "@/lib/theme";
import { toast } from "sonner";
import { ArrowRight, Loader2 } from "lucide-react";

export const Route = createFileRoute("/")({
  loader: async () => {
    try {
      const config = await obtenerConfigAD();
      return { adActivo: config.activo, adMensaje: config.motivo };
    } catch {
      return { adActivo: false, adMensaje: undefined };
    }
  },
  head: () => ({
    meta: [
      { title: "Ingresar — Finesa Inventario y Actas" },
      {
        name: "description",
        content: "Acceso corporativo al sistema de inventario y actas digitales de Finesa S.A.",
      },
      { property: "og:title", content: "Ingresar — Finesa Inventario y Actas" },
      {
        property: "og:description",
        content: "Acceso corporativo al sistema de inventario y actas digitales de Finesa S.A.",
      },
    ],
  }),
  component: Login,
});

function Login() {
  const { adActivo, adMensaje } = Route.useLoaderData();
  const nav = useNavigate();
  const qc = useQueryClient();
  const ingresarAD = useServerFn(ingresoAD);
  const [usuarioAD, setUsuarioAD] = useState("");
  const [passwordAD, setPasswordAD] = useState("");
  const [loading, setLoading] = useState(false);
  const [transporteSeguro, setTransporteSeguro] = useState(false);

  useEffect(() => {
    setTransporteSeguro(window.isSecureContext);
  }, []);

  const irDestino = useCallback(() => {
    nav({ to: "/panel", replace: true });
  }, [nav]);

  useEffect(() => {
    supabase.auth
      .getUser()
      .then(({ data, error }) => {
        if (!error && data.user) {
          registrarActividadGlobal();
          irDestino();
        } else {
          limpiarActividadGlobal();
        }
      })
      .catch(() => {
        /* Permitir reintentar el ingreso ante fallos de red. */
      });
  }, [irDestino]);

  async function submitAD(e: React.FormEvent) {
    e.preventDefault();
    if (!window.isSecureContext) {
      toast.error("Para ingresar con AD abra la aplicación por HTTPS o en localhost.");
      return;
    }
    setLoading(true);
    try {
      const result = await ingresarAD({
        data: { usuario: usuarioAD.trim(), password: passwordAD },
      });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      if (!(await refreshBrowserIdentity())) throw new Error("No se pudo verificar la sesión.");
      registrarActividadGlobal();
      qc.removeQueries({ queryKey: ["me"] });
      irDestino();
    } catch {
      toast.error("No fue posible ingresar con su cuenta corporativa. Intente nuevamente.");
    } finally {
      setPasswordAD("");
      setLoading(false);
    }
  }

  return (
    <main className="login-bg relative flex min-h-screen flex-col items-center justify-center overflow-hidden p-4">
      <div className="fixed right-4 top-4 z-20">
        <ThemeToggle />
      </div>

      <div className="login-card w-full max-w-[410px] rounded-2xl border border-border/80 bg-card/90 p-7 shadow-2xl backdrop-blur-xl sm:p-8">
        <div className="mb-6 flex flex-col items-center text-center">
          <h1 className="sr-only">Finesa — Plataforma de activos TI y actas digitales</h1>
          <div className="flex items-center justify-center">
            <img
              src="/logo-finesa-light.png"
              alt="Finesa"
              className="h-16 w-auto max-w-[260px] object-contain drop-shadow-sm transition-all duration-200 dark:hidden"
            />
            <img
              src="/logo-finesa-dark.png"
              alt="Finesa"
              className="hidden h-16 w-auto max-w-[260px] object-contain drop-shadow-sm transition-all duration-200 dark:block"
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Plataforma de activos TI y actas digitales
          </p>
        </div>

        <h2 className="mb-4 text-center text-sm font-semibold text-foreground">
          Acceso al sistema
        </h2>
        {adActivo && transporteSeguro ? (
          <form onSubmit={submitAD} className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Ingrese con su usuario de red y contraseña corporativa. Su cuenta debe tener acceso
              autorizado al inventario.
            </p>
            <div className="space-y-1.5">
              <label htmlFor="ad-usuario" className="text-xs font-medium text-muted-foreground">
                Usuario de red
              </label>
              <Input
                id="ad-usuario"
                autoComplete="username"
                placeholder="usuario"
                required
                maxLength={64}
                pattern="[a-zA-Z0-9._\-]+"
                value={usuarioAD}
                onChange={(e) => setUsuarioAD(e.target.value)}
                disabled={loading}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="ad-password" className="text-xs font-medium text-muted-foreground">
                Contraseña corporativa
              </label>
              <Input
                id="ad-password"
                type="password"
                autoComplete="current-password"
                required
                maxLength={256}
                value={passwordAD}
                onChange={(e) => setPasswordAD(e.target.value)}
                disabled={loading}
              />
            </div>
            <Button
              type="submit"
              className="h-10 w-full gap-2"
              disabled={loading || !usuarioAD.trim() || !passwordAD}
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>Ingresar con AD</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </Button>
          </form>
        ) : (
          <p
            role="status"
            className="rounded-xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground"
          >
            {adActivo
              ? "Para ingresar con AD abra la aplicación por HTTPS o en localhost desde el equipo servidor."
              : adMensaje || "El acceso corporativo aún no está disponible. Comuníquese con TI."}
          </p>
        )}
      </div>

      <div className="mt-6 text-center text-[11px] text-muted-foreground/70">
        Finesa S.A. · Gestión de Activos Tecnológicos y Firmas Digitales
      </div>
    </main>
  );
}
