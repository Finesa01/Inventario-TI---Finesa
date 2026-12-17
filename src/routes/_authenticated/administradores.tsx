import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState } from "react";
import { UserCog, UserPlus, Search, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useMe } from "@/lib/me";
import { errMsg, fmtFecha } from "@/lib/constantes";
import {
  listarAdministradores,
  consultarAdministradorAD,
  crearAdministrador,
  cambiarEstadoAdministrador,
} from "@/lib/administradores.functions";
import { PageHeader } from "@/components/Estado";
import { ErrorConsulta } from "@/components/ErrorConsulta";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/administradores")({
  head: () => ({ meta: [{ title: "Administradores — Finesa" }] }),
  component: Administradores,
});

function Administradores() {
  const { data: me } = useMe();
  const listar = useServerFn(listarAdministradores);
  const cambiarEstado = useServerFn(cambiarEstadoAdministrador);
  const qc = useQueryClient();
  const [cambiando, setCambiando] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const q = useQuery({
    queryKey: ["administradores"],
    enabled: !!me?.isSuperAdmin,
    queryFn: async () => {
      const result = await listar();
      if ("error" in result) throw new Error(result.error);
      return result.usuarios;
    },
  });

  async function cambiar(userId: string, activo: boolean, nombre: string) {
    if (
      !window.confirm(
        activo
          ? `¿Reactivar el acceso de ${nombre} como administrador?`
          : `¿Suspender el acceso de ${nombre}? Sus registros y los auxiliares se conservarán.`,
      )
    )
      return;
    setCambiando(userId);
    try {
      const result = await cambiarEstado({ data: { userId, activo } });
      if ("error" in result) throw new Error(result.error);
      toast.success(activo ? "Administrador reactivado" : "Administrador suspendido");
      await qc.invalidateQueries({ queryKey: ["administradores"] });
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      setCambiando(null);
    }
  }

  if (!me?.isSuperAdmin) return <p>Solo el superadministrador puede gestionar administradores.</p>;
  const term = busca.trim().toLocaleLowerCase("es");
  const usuarios =
    q.data?.filter((u) =>
      [u.nombre, u.email, u.usuarioAD].some((v) => v?.toLocaleLowerCase("es").includes(term)),
    ) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Administradores"
        desc="Autorice cuentas corporativas para operar el inventario y gestionar los auxiliares."
      >
        <NuevoAdministrador />
      </PageHeader>
      <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 text-sm">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <p>
          Los administradores tienen acceso completo a la operación del inventario y comparten la
          gestión de auxiliares y sus permisos. La consulta de auditoría es exclusiva del
          superadministrador.
        </p>
      </div>
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          aria-label="Buscar administradores"
          placeholder="Buscar por nombre, usuario o correo"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="pl-9"
        />
      </div>
      {q.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Cargando administradores…
        </p>
      ) : q.isError ? (
        <ErrorConsulta mensaje={errMsg(q.error)} reintentar={() => q.refetch()} />
      ) : !usuarios.length ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {q.data?.length
            ? "No hay administradores que coincidan con la búsqueda."
            : "Aún no hay administradores. Autorice una cuenta corporativa para iniciar la operación."}
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {usuarios.map((u) => (
            <article
              key={u.id}
              className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 gap-3">
                <UserCog className="mt-1 h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="break-words text-sm font-semibold">{u.nombre}</h2>
                    <Badge variant={u.activo ? "secondary" : "outline"}>
                      {u.activo ? "Activo" : "Suspendido"}
                    </Badge>
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    {u.usuarioAD} · {u.email}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Registrado el {fmtFecha(u.created_at)}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={cambiando !== null}
                onClick={() => cambiar(u.id, !u.activo, u.nombre || u.usuarioAD)}
              >
                {cambiando === u.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {cambiando === u.id
                  ? "Guardando…"
                  : u.activo
                    ? "Suspender acceso"
                    : "Reactivar acceso"}
              </Button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function NuevoAdministrador() {
  const consultar = useServerFn(consultarAdministradorAD);
  const crear = useServerFn(crearAdministrador);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [usuario, setUsuario] = useState("");
  const [identidad, setIdentidad] = useState<{
    usuarioAD: string;
    nombre: string;
    email: string;
  } | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const solicitud = useRef(0);

  function cambiarUsuario(value: string) {
    solicitud.current++;
    setUsuario(value);
    setIdentidad(null);
    setError(null);
    setBuscando(false);
  }

  async function buscar() {
    const usuarioAD = usuario.trim().toLowerCase();
    if (!usuarioAD) return;
    const actual = ++solicitud.current;
    setBuscando(true);
    setIdentidad(null);
    setError(null);
    try {
      const result = await consultar({ data: { usuarioAD } });
      if (actual !== solicitud.current) return;
      if ("error" in result) throw new Error(result.error);
      setIdentidad(result);
    } catch (failure) {
      if (actual === solicitud.current) setError(errMsg(failure));
    } finally {
      if (actual === solicitud.current) setBuscando(false);
    }
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!identidad || identidad.usuarioAD !== usuario.trim().toLowerCase()) return;
    setGuardando(true);
    setError(null);
    try {
      const result = await crear({ data: { usuarioAD: identidad.usuarioAD } });
      if ("error" in result) throw new Error(result.error);
      toast.success("Administrador autorizado. Puede ingresar con su cuenta corporativa.");
      setOpen(false);
      cambiarUsuario("");
      await qc.invalidateQueries({ queryKey: ["administradores"] });
    } catch (failure) {
      setError(errMsg(failure));
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (guardando) return;
        setOpen(value);
        cambiarUsuario("");
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <UserPlus className="mr-2 h-4 w-4" />
          Nuevo administrador
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Autorizar administrador</DialogTitle>
          <p className="text-sm text-muted-foreground">
            Consulte una cuenta existente en Active Directory. El nombre y correo se obtienen del
            directorio corporativo.
          </p>
        </DialogHeader>
        <form onSubmit={guardar} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="admin-ad">Usuario corporativo</Label>
            <div className="flex gap-2">
              <Input
                id="admin-ad"
                value={usuario}
                onChange={(e) => cambiarUsuario(e.target.value)}
                disabled={guardando}
                maxLength={64}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                placeholder="usuario de AD"
                required
                pattern="[a-zA-Z0-9._\-]+"
              />
              <Button
                type="button"
                variant="outline"
                disabled={buscando || guardando || !usuario.trim()}
                onClick={buscar}
              >
                {buscando ? "Consultando…" : "Consultar AD"}
              </Button>
            </div>
          </div>
          {identidad && (
            <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
              <div className="space-y-1">
                <Label htmlFor="admin-nombre">Nombre completo</Label>
                <Input id="admin-nombre" value={identidad.nombre} readOnly />
              </div>
              <div className="space-y-1">
                <Label htmlFor="admin-email">Correo corporativo</Label>
                <Input id="admin-email" value={identidad.email} readOnly />
              </div>
              <p className="text-xs text-muted-foreground">
                Acceso completo a la operación y gestión compartida de auxiliares. Sin acceso a
                auditoría ni administración de administradores.
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={guardando}
              onClick={() => {
                setOpen(false);
                cambiarUsuario("");
              }}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={guardando || buscando || !identidad}>
              {guardando ? "Autorizando…" : "Autorizar administrador"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
