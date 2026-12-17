import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useMe } from "@/lib/me";
import { useTheme, type Theme } from "@/lib/theme";
import { errMsg, fmtFecha } from "@/lib/constantes";
import { copiarTexto, cn } from "@/lib/utils";
import { borrarMiFirma, guardarMiFirma, obtenerMiFirma } from "@/lib/ajustes.functions";
import {
  IDLE_CONFIG_EVENT,
  IDLE_STORAGE_KEY,
  leerMinutosInactividad,
  registrarActividadGlobal,
} from "@/lib/inactividad";
import { PageHeader } from "@/components/Estado";
import { SignaturePad } from "@/components/SignaturePad";
import { prepararImagenFirma } from "@/lib/firma-imagen";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  User,
  PenTool,
  ShieldCheck,
  Sun,
  Moon,
  Monitor,
  CheckCircle2,
  Copy,
  Mail,
  Sparkles,
  Trash2,
  RefreshCw,
  Lock,
  KeyRound,
  Clock,
  Activity,
  Eye,
  EyeOff,
  AlertTriangle,
  Upload,
} from "lucide-react";

const search = z.object({
  tab: z.enum(["perfil", "seguridad", "firma", "portal", "certificacion"]).optional(),
});

export const Route = createFileRoute("/_authenticated/ajustes")({
  validateSearch: search,
  head: () => ({
    meta: [
      { title: "Configuración — Finesa" },
      {
        name: "description",
        content: "Perfil, apariencia, firma digital y configuración del sistema.",
      },
    ],
  }),
  component: Ajustes,
});

function iniciales(nombre: string) {
  return nombre
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

function Ajustes() {
  const { data: me } = useMe();
  const { tab = "perfil" } = Route.useSearch();
  const nav = useNavigate({ from: "/ajustes" });

  if (!me) return null;

  const tabs: { id: NonNullable<typeof tab>; label: string; icon: typeof User; badge?: string }[] =
    [
      { id: "perfil", label: "Perfil y apariencia", icon: User },
      { id: "seguridad", label: "Seguridad y sesión", icon: Lock },
      ...(me.isStaff ? [{ id: "firma" as const, label: "Firma digital", icon: PenTool }] : []),
    ];

  // Reservadas para una próxima versión: tampoco montar sus formularios desde enlaces antiguos.
  const actual =
    tab === "certificacion" || tab === "portal" || (tab === "firma" && !me.isStaff)
      ? "perfil"
      : tab;

  const rol = me.isSuperAdmin
    ? "Superadministrador"
    : me.isAdmin
      ? "Administrador"
      : me.isStaff
        ? "Auxiliar de soporte"
        : "Empleado";

  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader
        title="Configuración"
        desc={
          me.isSuperAdmin
            ? "Consulte su perfil y configure la apariencia y su sesión."
            : "Consulte su perfil y configure la apariencia, su sesión y firma electrónica."
        }
      />

      {/* Interactive Segmented Tab Bar */}
      <div className="border-b border-border/70 pb-3">
        <div className="inline-flex flex-wrap gap-1 rounded-xl border border-border/70 bg-muted/50 p-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = actual === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => nav({ search: { tab: t.id } })}
                className={cn(
                  "inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-all",
                  active
                    ? "bg-card text-foreground shadow-2xs ring-1 ring-border/60"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon
                  className={cn("h-3.5 w-3.5", active ? "text-primary" : "text-muted-foreground")}
                />
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.2 font-mono text-[10px]",
                      active
                        ? "bg-primary/15 text-primary font-semibold"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {actual === "perfil" && (
        <div className="space-y-6">
          <Perfil nombre={me.nombre} email={me.email} rol={rol} />
          <AparienciaCard />
        </div>
      )}
      {actual === "seguridad" && (
        <SeguridadPanel userId={me.id} puedeVerAuditoria={me.isSuperAdmin} />
      )}
      {actual === "firma" && me.isStaff && <Firma />}
    </div>
  );
}

function DialogConfirmarCredenciales({
  open,
  onClose,
  titulo,
  descripcion,
  resumen,
  destructivo = false,
  textoConfirmar = "Verificar y guardar",
  onConfirmar,
}: {
  open: boolean;
  onClose: () => void;
  titulo: string;
  descripcion: string;
  resumen?: React.ReactNode;
  destructivo?: boolean;
  textoConfirmar?: string;
  onConfirmar: (credenciales: {
    usuarioAD: string;
    passwordAD: string;
  }) => Promise<{ error?: string } | void>;
}) {
  const [usuarioAD, setUsuarioAD] = useState("");
  const [passwordAD, setPasswordAD] = useState("");
  const [mostrarPwd, setMostrarPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUsuarioAD("");
      setPasswordAD("");
      setMostrarPwd(false);
      setErrorMsg(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    const usuario = usuarioAD.trim().toLowerCase();
    if (!usuario) {
      setErrorMsg("Ingrese su usuario corporativo de AD.");
      return;
    }
    if (!passwordAD) {
      setErrorMsg("Ingrese su contraseña corporativa para verificar su identidad.");
      return;
    }
    setLoading(true);
    try {
      const res = await onConfirmar({ usuarioAD: usuario, passwordAD });
      if (res && "error" in res && res.error) {
        setErrorMsg(res.error);
        setPasswordAD("");
        return;
      }
      onClose();
    } catch (err) {
      setErrorMsg(errMsg(err));
      setPasswordAD("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !loading && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border",
                destructivo
                  ? "border-destructive/30 bg-destructive/10 text-destructive"
                  : "border-primary/25 bg-primary/10 text-primary",
              )}
            >
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle className="text-base">{titulo}</DialogTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">{descripcion}</p>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={submit} className="mt-2 space-y-4">
          {resumen && (
            <div className="rounded-xl border border-border/80 bg-muted/25 p-3 text-xs">
              {resumen}
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-xs">Usuario corporativo de AD</Label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                required
                autoComplete="username"
                value={usuarioAD}
                onChange={(e) => {
                  setUsuarioAD(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                className="pl-8 font-mono text-xs"
                placeholder="Ej.: usuario de red"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs">Contraseña corporativa de AD</Label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type={mostrarPwd ? "text" : "password"}
                required
                autoFocus
                autoComplete="current-password"
                value={passwordAD}
                onChange={(e) => {
                  setPasswordAD(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="Contraseña de su cuenta corporativa"
                className="pl-8 pr-9"
              />
              <button
                type="button"
                onClick={() => setMostrarPwd((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                title={mostrarPwd ? "Ocultar" : "Mostrar"}
              >
                {mostrarPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="rounded-lg border border-border/60 bg-muted/15 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            La firma se confirma con su propia cuenta AD vinculada a esta sesión. La verificación se
            hace en el servidor y el cambio queda en la bitácora de auditoría.
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
            <Button type="button" variant="outline" size="sm" disabled={loading} onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="submit"
              size="sm"
              variant={destructivo ? "destructive" : "default"}
              disabled={loading || !passwordAD || !usuarioAD.trim()}
            >
              {loading ? "Verificando…" : textoConfirmar}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Perfil({ nombre, email, rol }: { nombre: string; email: string; rol: string }) {
  return (
    <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/70 bg-muted/20 px-6 py-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-primary/25 bg-primary/12 font-mono text-sm font-bold text-primary shadow-2xs">
            {iniciales(nombre || "U")}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">{nombre}</h2>
              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                {rol}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Información de identidad visible en las actas, reportes y bitácora de auditoría.
            </p>
          </div>
        </div>
      </div>
      <div className="grid gap-5 p-6 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Nombre completo</Label>
          <Input value={nombre} readOnly aria-readonly="true" />
          <p className="text-[11px] text-muted-foreground">
            El nombre queda fijo para preservar la trazabilidad de los movimientos.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Correo electrónico de acceso</Label>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={email} disabled className="pl-8 pr-9 font-mono text-xs" />
            {email && (
              <button
                type="button"
                title="Copiar correo"
                onClick={async () => {
                  if (await copiarTexto(email)) toast.success("Correo copiado al portapapeles");
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Identificador único vinculado a su cuenta.
          </p>
        </div>
      </div>
    </section>
  );
}
function AparienciaCard() {
  const { theme, resolvedTheme, setTheme } = useTheme();

  const opciones: {
    id: Theme;
    title: string;
    desc: string;
    icon: typeof Sun;
    preview: React.ReactNode;
  }[] = [
    {
      id: "light",
      title: "Modo claro",
      desc: "Superficies claras de alto contraste ideales para entornos muy iluminados.",
      icon: Sun,
      preview: (
        <div className="flex h-20 w-full overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 p-2">
          <div className="w-8 rounded bg-zinc-200/80 p-1">
            <div className="h-2 w-4 rounded-xs bg-indigo-600" />
            <div className="mt-1.5 space-y-1">
              <div className="h-1.5 w-full rounded-xs bg-zinc-300" />
              <div className="h-1.5 w-4/5 rounded-xs bg-zinc-300" />
            </div>
          </div>
          <div className="ml-2 flex-1 space-y-1.5 rounded bg-white p-2 shadow-2xs ring-1 ring-zinc-200/70">
            <div className="h-2 w-1/2 rounded-xs bg-zinc-800" />
            <div className="grid grid-cols-3 gap-1">
              <div className="h-5 rounded-xs bg-zinc-100 ring-1 ring-zinc-200" />
              <div className="h-5 rounded-xs bg-zinc-100 ring-1 ring-zinc-200" />
              <div className="h-5 rounded-xs bg-indigo-50 ring-1 ring-indigo-200" />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "dark",
      title: "Modo oscuro",
      desc: "Tonos carbón profundo e índigo diseñados para reducir la fatiga visual.",
      icon: Moon,
      preview: (
        <div className="flex h-20 w-full overflow-hidden rounded-lg border border-zinc-800 bg-[#0d0f17] p-2">
          <div className="w-8 rounded bg-[#141722] p-1 ring-1 ring-white/5">
            <div className="h-2 w-4 rounded-xs bg-indigo-500" />
            <div className="mt-1.5 space-y-1">
              <div className="h-1.5 w-full rounded-xs bg-zinc-700" />
              <div className="h-1.5 w-4/5 rounded-xs bg-zinc-700" />
            </div>
          </div>
          <div className="ml-2 flex-1 space-y-1.5 rounded bg-[#171b26] p-2 ring-1 ring-white/8">
            <div className="h-2 w-1/2 rounded-xs bg-zinc-200" />
            <div className="grid grid-cols-3 gap-1">
              <div className="h-5 rounded-xs bg-zinc-800/90 ring-1 ring-white/6" />
              <div className="h-5 rounded-xs bg-zinc-800/90 ring-1 ring-white/6" />
              <div className="h-5 rounded-xs bg-indigo-500/20 ring-1 ring-indigo-400/30" />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "system",
      title: "Automático (Sistema)",
      desc: "Sincroniza automáticamente el tema claro u oscuro según su sistema operativo.",
      icon: Monitor,
      preview: (
        <div className="relative flex h-20 w-full overflow-hidden rounded-lg border border-border">
          <div className="flex w-1/2 bg-zinc-50 p-2">
            <div className="w-full space-y-1.5 rounded bg-white p-1.5 ring-1 ring-zinc-200">
              <div className="h-2 w-2/3 rounded-xs bg-zinc-800" />
              <div className="h-5 rounded-xs bg-zinc-100" />
            </div>
          </div>
          <div className="flex w-1/2 bg-[#0d0f17] p-2">
            <div className="w-full space-y-1.5 rounded bg-[#171b26] p-1.5 ring-1 ring-white/10">
              <div className="h-2 w-2/3 rounded-xs bg-zinc-200" />
              <div className="h-5 rounded-xs bg-indigo-500/20 ring-1 ring-indigo-400/30" />
            </div>
          </div>
        </div>
      ),
    },
  ];

  return (
    <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">
              Apariencia del espacio de trabajo
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Seleccione el tema visual de Finesa. Actualmente visualizando en modo{" "}
            <b className="text-foreground">{resolvedTheme === "dark" ? "oscuro" : "claro"}</b>.
          </p>
        </div>
      </div>

      <div className="grid gap-4 p-6 sm:grid-cols-3">
        {opciones.map((op) => {
          const Icon = op.icon;
          const active = theme === op.id;
          return (
            <button
              key={op.id}
              type="button"
              onClick={() => {
                setTheme(op.id);
                toast.success(`Tema cambiado a: ${op.title}`);
              }}
              className={cn(
                "group relative flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all",
                active
                  ? "border-primary bg-primary/6 shadow-sm ring-1 ring-primary/30"
                  : "border-border/80 bg-background/40 hover:border-border hover:bg-muted/30",
              )}
            >
              <div>
                {op.preview}
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon
                      className={cn("h-4 w-4", active ? "text-primary" : "text-muted-foreground")}
                    />
                    <span className="text-xs font-semibold text-foreground">{op.title}</span>
                  </div>
                  {active && <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{op.desc}</p>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Firma() {
  const ver = useServerFn(obtenerMiFirma);
  const guardarFn = useServerFn(guardarMiFirma);
  const borrarFn = useServerFn(borrarMiFirma);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mi-firma"], queryFn: () => ver() });
  const [firma, setFirma] = useState<string | null>(null);
  const [origenFirma, setOrigenFirma] = useState<"dibujar" | "imagen">("dibujar");
  const [procesandoImagen, setProcesandoImagen] = useState(false);
  const [editar, setEditar] = useState(false);
  const [confirmAccion, setConfirmAccion] = useState<"guardar" | "borrar" | null>(null);
  const url = q.data?.url;

  async function cargarImagen(file: File | undefined) {
    if (!file) return;
    setProcesandoImagen(true);
    try {
      setFirma(await prepararImagenFirma(file));
    } catch (error) {
      setFirma(null);
      toast.error(errMsg(error));
    } finally {
      setProcesandoImagen(false);
    }
  }

  async function confirmarGuardar(credenciales: { usuarioAD: string; passwordAD: string }) {
    if (!firma) return { error: "Debe dibujar o cargar una firma válida antes de guardar." };
    const r = await guardarFn({ data: { firma, credenciales } });
    if ("error" in r && r.error) {
      return { error: r.error };
    }
    toast.success(
      "Identidad verificada y firma guardada. Se agregará automáticamente a las actas que genere.",
    );
    setEditar(false);
    setFirma(null);
    qc.invalidateQueries({ queryKey: ["mi-firma"] });
    qc.invalidateQueries({ queryKey: ["mi-seguridad-auditoria"] });
  }

  async function confirmarBorrar(credenciales: { usuarioAD: string; passwordAD: string }) {
    const r = await borrarFn({ data: { credenciales } });
    if ("error" in r && r.error) {
      return { error: r.error };
    }
    toast.success("Identidad verificada y firma eliminada");
    qc.invalidateQueries({ queryKey: ["mi-firma"] });
    qc.invalidateQueries({ queryKey: ["mi-seguridad-auditoria"] });
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-muted/20 px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <PenTool className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">Firma digital del técnico</h2>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                url
                  ? "border-success/30 bg-success/12 text-success"
                  : "border-warning/30 bg-warning/15 text-warning-foreground",
              )}
            >
              {url ? "Activa" : "Pendiente"}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Se estampa automáticamente en el campo «Técnico responsable» de cada acta PDF que usted
            emita.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-background/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" />
          Protegida con confirmación de credenciales
        </span>
      </div>

      <div className="space-y-4 p-6">
        {q.isLoading ? (
          <p className="text-sm text-muted-foreground">Cargando firma…</p>
        ) : url && !editar ? (
          <>
            <div className="flex h-44 flex-col items-center justify-center rounded-xl border border-border bg-white p-4 shadow-inner">
              <img src={url} alt="Firma registrada" className="max-h-32 object-contain" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <span className="text-xs text-muted-foreground">
                Los cambios futuros de firma no alteran las actas que ya fueron emitidas.
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditar(true)}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  Reemplazar firma
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  onClick={() => setConfirmAccion("borrar")}
                >
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  Eliminar
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="flex gap-2" role="group" aria-label="Origen de la firma">
              <Button
                type="button"
                size="sm"
                variant={origenFirma === "dibujar" ? "default" : "outline"}
                onClick={() => {
                  setOrigenFirma("dibujar");
                  setFirma(null);
                }}
              >
                Dibujar firma
              </Button>
              <Button
                type="button"
                size="sm"
                variant={origenFirma === "imagen" ? "default" : "outline"}
                onClick={() => {
                  setOrigenFirma("imagen");
                  setFirma(null);
                }}
              >
                <Upload className="mr-1.5 h-3.5 w-3.5" /> Cargar imagen
              </Button>
            </div>
            {origenFirma === "dibujar" ? (
              <SignaturePad onChange={setFirma} />
            ) : (
              <div className="space-y-3">
                <Input
                  type="file"
                  accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                  aria-label="Seleccionar imagen de firma PNG o JPG"
                  onChange={(event) => {
                    void cargarImagen(event.currentTarget.files?.[0]);
                    event.currentTarget.value = "";
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  PNG o JPG de hasta 8 MB. Se convierte a PNG y se valida antes de guardar.
                </p>
                {firma && (
                  <div className="flex h-36 items-center justify-center rounded-xl border bg-white p-3">
                    <img
                      src={firma}
                      alt="Vista previa de la firma cargada"
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <span className="text-xs text-muted-foreground">
                {firma
                  ? "Firma lista. Al guardar se le solicitarán las credenciales de su cuenta."
                  : origenFirma === "dibujar"
                    ? "Trace su firma digital en el recuadro superior."
                    : "Seleccione una imagen de su firma."}
              </span>
              <div className="flex items-center gap-2">
                {url && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditar(false);
                      setFirma(null);
                    }}
                  >
                    Cancelar
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={!firma || procesandoImagen}
                  onClick={() => setConfirmAccion("guardar")}
                >
                  <Lock className="mr-1.5 h-3.5 w-3.5" />
                  Guardar firma
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Modal de verificación de credenciales para guardar/reemplazar firma */}
      <DialogConfirmarCredenciales
        open={confirmAccion === "guardar"}
        onClose={() => setConfirmAccion(null)}
        titulo={
          url ? "Confirmar reemplazo de firma digital" : "Confirmar registro de firma digital"
        }
        descripcion="Por seguridad documental, confirme sus credenciales antes de guardar su firma electrónica."
        resumen={
          firma ? (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-muted-foreground">
                Vista previa de la firma que se asociará a su cuenta:
              </div>
              <div className="flex h-24 items-center justify-center rounded-lg border border-border bg-white p-2">
                <img src={firma} alt="Nueva firma" className="max-h-20 object-contain" />
              </div>
            </div>
          ) : undefined
        }
        textoConfirmar="Verificar y guardar firma"
        onConfirmar={confirmarGuardar}
      />

      {/* Modal de verificación de credenciales para eliminar firma */}
      <DialogConfirmarCredenciales
        open={confirmAccion === "borrar"}
        onClose={() => setConfirmAccion(null)}
        titulo="Confirmar eliminación de firma digital"
        descripcion="Ingrese sus credenciales para autorizar la eliminación de su firma registrada."
        destructivo
        resumen={
          <div className="text-muted-foreground">
            Las nuevas actas que genere dejarán de incluir su firma automática hasta que vuelva a
            registrar una. Las actas emitidas anteriormente no se verán afectadas.
          </div>
        }
        textoConfirmar="Verificar y eliminar firma"
        onConfirmar={confirmarBorrar}
      />
    </section>
  );
}

function SeguridadPanel({
  userId,
  puedeVerAuditoria,
}: {
  userId: string;
  puedeVerAuditoria: boolean;
}) {
  const [idleMin, setIdleMin] = useState<number>(() => leerMinutosInactividad());

  const eventosSeguridad = useQuery({
    queryKey: ["mi-seguridad-auditoria", userId],
    enabled: puedeVerAuditoria,
    queryFn: async () => {
      const { data } = await supabase
        .from("auditoria")
        .select("id, tabla, accion, detalle, created_at")
        .eq("user_id", userId)
        .in("accion", [
          "LOGIN",
          "LOGOUT",
          "CAMBIO_CLAVE",
          "CAMBIAR_NOMBRE",
          "REGISTRAR_FIRMA",
          "BORRAR_FIRMA",
          "REAUTH_FALLIDA",
          "REVOCAR_SESIONES",
          "FIRMA",
          "ENLACE",
          "PIN_BLOQUEADO",
        ])
        .order("created_at", { ascending: false })
        .limit(10);
      return data ?? [];
    },
  });

  function actualizarInactividad(minutos: number) {
    setIdleMin(minutos);
    localStorage.setItem(IDLE_STORAGE_KEY, String(minutos));
    registrarActividadGlobal();
    window.dispatchEvent(new CustomEvent(IDLE_CONFIG_EVENT));
    toast.success(
      minutos > 0
        ? `Cierre automático configurado en ${minutos} minuto(s) de inactividad`
        : "Cierre automático por inactividad desactivado en este navegador",
    );
  }

  const opcionesIdle = [
    { min: 2, label: "2 minutos", desc: "Prueba rápida de bloqueo (aviso a los 60 segundos)." },
    { min: 5, label: "5 minutos", desc: "Seguridad estricta para puestos compartidos." },
    { min: 15, label: "15 minutos", desc: "Alta seguridad recomendada para estaciones públicas." },
    { min: 30, label: "30 minutos", desc: "Equilibrio estándar para operación diaria." },
    { min: 60, label: "60 minutos", desc: "Sesión extendida para estaciones dedicadas." },
    { min: 0, label: "Desactivado", desc: "No cerrar sesión automáticamente por inactividad." },
  ];

  return (
    <div className="space-y-6">
      {/* Bloqueo automático por inactividad */}
      <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
        <div className="border-b border-border/70 bg-muted/20 px-6 py-4">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">
              Bloqueo automático por inactividad
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Cierra su sesión automáticamente si el navegador permanece sin actividad durante el
            tiempo elegido (con aviso previo de 60 segundos).
          </p>
        </div>

        <div className="grid gap-3 p-6 sm:grid-cols-2 lg:grid-cols-3">
          {opcionesIdle.map((op) => {
            const activo = idleMin === op.min;
            return (
              <button
                key={op.min}
                type="button"
                onClick={() => actualizarInactividad(op.min)}
                className={cn(
                  "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all",
                  activo
                    ? "border-primary bg-primary/6 shadow-2xs ring-1 ring-primary/30"
                    : "border-border/80 bg-background/40 hover:border-border hover:bg-muted/30",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">{op.label}</span>
                  {activo && <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  {op.desc}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Actividad reciente de seguridad de la cuenta */}
      {puedeVerAuditoria && (
        <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
          <div className="border-b border-border/70 bg-muted/20 px-6 py-4">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">
                Actividad reciente de seguridad en su cuenta
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Últimos eventos de ingreso y firmas registrados en la bitácora inmutable.
            </p>
          </div>

          <div className="divide-y divide-border/60">
            {eventosSeguridad.isLoading ? (
              <p className="p-6 text-xs text-muted-foreground">
                Consultando bitácora de seguridad…
              </p>
            ) : !eventosSeguridad.data?.length ? (
              <p className="p-6 text-xs text-muted-foreground">
                Sin eventos de seguridad recientes registrados.
              </p>
            ) : (
              eventosSeguridad.data.map((ev) => {
                const esAlerta = ev.accion === "REAUTH_FALLIDA" || ev.accion === "PIN_BLOQUEADO";
                return (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          "rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold",
                          esAlerta
                            ? "border-destructive/30 bg-destructive/10 text-destructive"
                            : "border-primary/25 bg-primary/10 text-primary",
                        )}
                      >
                        {ev.accion}
                      </span>
                      <span className="text-foreground">{ev.detalle ?? ev.tabla}</span>
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {fmtFecha(ev.created_at, true)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}
    </div>
  );
}
