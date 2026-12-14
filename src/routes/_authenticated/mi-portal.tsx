import { fetchAll } from "@/lib/fetchAll";
import { ErrorConsulta } from "@/components/ErrorConsulta";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMe } from "@/lib/me";
import { useCatalogos } from "@/lib/catalogos";
import { TIPO_ACTA, errMsg, fmtFecha } from "@/lib/constantes";
import { urlArchivo } from "@/lib/firmas.functions";

import { descargarPdfActa } from "@/lib/descargarPdf";
import { PageHeader, EstadoActa, EstadoEquipo } from "@/components/Estado";
import { DataTablePagination, usePaginacion } from "@/components/DataTablePagination";
import { ActaResumen } from "@/components/ActaResumen";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Download, Wrench, AlertTriangle, ShieldCheck } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";

export const Route = createFileRoute("/_authenticated/mi-portal")({
  head: () => ({
    meta: [
      { title: "Mis equipos y actas — Finesa" },
      { name: "description", content: "Portal del empleado." },
    ],
  }),
  component: Portal,
});

function Portal() {
  const { data: me } = useMe();
  const cat = useCatalogos();
  const url = useServerFn(urlArchivo);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [falla, setFalla] = useState<string | null>(null);
  const [certOpen, setCertOpen] = useState(false);
  const pagActas = usePaginacion(me?.id ?? "", 25);
  const q = useQuery({
    queryKey: ["portal", me?.id],
    enabled: !!me,
    queryFn: async () => {
      const { data: emp, error } = await supabase
        .from("empleados")
        .select("*")
        .eq("user_id", me!.id)
        .maybeSingle();
      if (error) throw error;
      if (!emp) return null;
      const [eq, ac, fa, ce] = await Promise.all([
        fetchAll((a, b) =>
          supabase
            .from("equipos")
            .select("*")
            .eq("empleado_id", emp.id)
            .in("estado", ["asignado", "en_reparacion"])
            .order("id")
            .range(a, b),
        ),
        fetchAll((a, b) =>
          supabase
            .from("actas")
            .select(
              "*, items:acta_items(id, direccion, estado_destino, estado_fisico, accesorios, nota, equipo:equipos(*))",
            )
            .eq("empleado_id", emp.id)
            .order("created_at", { ascending: false })
            .order("id")
            .range(a, b),
        ),
        fetchAll((a, b) =>
          supabase
            .from("reportes_falla")
            .select("equipo_id")
            .eq("empleado_id", emp.id)
            .eq("estado", "abierto")
            .order("id")
            .range(a, b),
        ),
        supabase
          .from("certificaciones")
          .select("id, nombre, fecha_limite, respuestas:certificacion_respuestas(id)")
          .eq("activa", true)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (ce.error) throw ce.error;
      return {
        emp,
        equipos: eq,
        actas: ac,
        fallasAbiertas: new Set(fa.map((x) => x.equipo_id)),
        cert: ce.data,
      };
    },
  });
  if (q.isLoading) return <p className="text-muted-foreground">Cargando…</p>;
  if (q.isError) return <ErrorConsulta reintentar={() => q.refetch()} />;
  if (!q.data)
    return (
      <p className="text-muted-foreground">
        Su cuenta no está vinculada a un empleado. Contacte a soporte.
      </p>
    );
  const { emp, equipos, actas, fallasAbiertas, cert } = q.data;
  const certPendiente = cert && !cert.respuestas.length;
  const pendientes = actas.filter((a) => a.estado === "pendiente");
  const reparacion = equipos.filter((e) => e.estado === "en_reparacion");
  const historial = actas.filter((a) => a.estado !== "pendiente");
  const historialPagina = historial.slice(pagActas.desde, pagActas.desde + pagActas.tamano);
  const actaAbierta = actas.find((a) => a.id === abierta);

  async function descargar(id: string, numero: number) {
    await descargarPdfActa(url, id, `acta-${numero}.pdf`);
  }

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={`Hola, ${emp.nombre.split(" ")[0]}`}
        desc="Sus equipos asignados y actas."
      />
      <section className="mb-8">
        <h2 className="mb-3 text-lg font-bold">Pendientes de firma ({pendientes.length})</h2>
        {pendientes.length ? (
          <div className="space-y-2">
            {pendientes.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 p-4"
              >
                <div>
                  <div className="font-medium">
                    Acta de {TIPO_ACTA[a.tipo]?.toLowerCase()} #{a.numero}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {fmtFecha(a.created_at, true)} · {a.items.length} equipo(s)
                  </div>
                </div>
                <Button onClick={() => setAbierta(a.id)}>Revisar acta</Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No tiene actas pendientes.</p>
        )}
      </section>
      {certPendiente && (
        <section className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-md border border-primary/30 bg-primary/5 p-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <div>
              <div className="font-bold">{cert.nombre}</div>
              <div className="text-xs text-muted-foreground">
                Confirme los equipos a su cargo antes del {fmtFecha(cert.fecha_limite)}
              </div>
            </div>
          </div>
          <Button onClick={() => setCertOpen(true)}>Certificar mis equipos</Button>
        </section>
      )}
      {reparacion.length > 0 && (
        <section className="mb-8 rounded-md border border-warning/40 bg-warning/10 p-4">
          <div className="mb-2 flex items-center gap-2 font-bold">
            <Wrench className="h-4 w-4" />
            Tiene {reparacion.length} equipo(s) en reparación
          </div>
          <ul className="space-y-1 text-sm">
            {reparacion.map((e) => (
              <li key={e.id}>
                {cat.nombre(e.tipo_id)} {cat.nombre(e.marca_id)} {e.modelo} ·{" "}
                <span className="font-mono text-xs">{e.serie}</span>{" "}
                <span className="text-muted-foreground">· desde {fmtFecha(e.updated_at)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Mesa de ayuda le informará cuando el equipo esté listo. Sigue a su cargo mientras se
            repara.
          </p>
        </section>
      )}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-md border border-border bg-card">
          <div className="border-b border-border px-5 py-3 font-medium">
            Equipos a mi cargo ({equipos.length})
          </div>
          <ul className="divide-y divide-border">
            {equipos.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 px-5 py-3 text-sm">
                <span>
                  {cat.nombre(e.tipo_id)} {cat.nombre(e.marca_id)} {e.modelo}
                  <div className="font-mono text-xs text-muted-foreground">{e.serie}</div>
                </span>
                <span className="flex items-center gap-2">
                  {e.prestamo_hasta && e.estado === "asignado" && (
                    <span className="rounded border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium">
                      Préstamo hasta {fmtFecha(e.prestamo_hasta)}
                    </span>
                  )}
                  {e.estado === "en_reparacion" && <EstadoEquipo estado={e.estado} />}
                  {e.estado === "asignado" &&
                    (fallasAbiertas.has(e.id) ? (
                      <span className="text-xs text-muted-foreground">Falla reportada</span>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setFalla(e.id)}>
                        <AlertTriangle className="mr-1 h-3.5 w-3.5" />
                        Reportar falla
                      </Button>
                    ))}
                </span>
              </li>
            ))}
            {!equipos.length && (
              <li className="px-5 py-6 text-sm text-muted-foreground">
                No tiene equipos asignados.
              </li>
            )}
          </ul>
        </section>
        <section className="overflow-hidden rounded-md border border-border bg-card">
          <div className="border-b border-border px-5 py-3 font-medium">
            Historial de actas ({historial.length})
          </div>
          <ul className="divide-y divide-border">
            {historialPagina.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 px-5 py-3 text-sm">
                <span>
                  {TIPO_ACTA[a.tipo]} #{a.numero}
                  <div className="text-xs text-muted-foreground">
                    {fmtFecha(a.firmado_at ?? a.created_at)}
                  </div>
                </span>
                <span className="flex items-center gap-2">
                  <EstadoActa estado={a.estado} />
                  {a.pdf_path && (
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => descargar(a.id, a.numero)}
                      aria-label="Descargar"
                    >
                      <Download className="h-4 w-4" />
                    </Button>
                  )}
                </span>
              </li>
            ))}
            {!historial.length && (
              <li className="px-5 py-6 text-sm text-muted-foreground">Sin actas.</li>
            )}
          </ul>
          {historial.length > 0 && (
            <DataTablePagination
              pagina={pagActas.pagina}
              tamano={pagActas.tamano}
              total={historial.length}
              onPagina={pagActas.setPagina}
              onTamano={pagActas.setTamano}
            />
          )}
        </section>
      </div>
      {falla && <ReportarFalla equipoId={falla} onDone={() => setFalla(null)} />}
      {certOpen && cert && (
        <Certificar
          certId={cert.id}
          equipos={equipos.map((e) => ({
            id: e.id,
            txt: `${cat.nombre(e.tipo_id)} ${cat.nombre(e.marca_id)} ${e.modelo ?? ""}`,
            serie: e.serie,
          }))}
          onDone={() => setCertOpen(false)}
        />
      )}
      <Dialog open={!!actaAbierta} onOpenChange={(o) => !o && setAbierta(null)}>
        <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Firmar acta</DialogTitle>
          </DialogHeader>
          {actaAbierta && (
            <FirmaPortal acta={actaAbierta} emp={emp} onDone={() => setAbierta(null)} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

type ActaP = {
  id: string;
  numero: number;
  tipo: string;
  created_at: string;
  observaciones: string | null;
  tecnico_nombre: string | null;
  es_prestamo?: boolean;
  prestamo_hasta?: string | null;
  items: {
    id: string;
    direccion?: string | null;
    estado_destino?: string | null;
    estado_fisico?: string | null;
    accesorios?: string | null;
    nota?: string | null;
    equipo: {
      serie: string;
      activo_fijo?: string | null;
      modelo: string | null;
      tipo_id: string;
      marca_id: string | null;
    } | null;
  }[];
};

function FirmaPortal({
  acta,
  emp,
  onDone,
}: {
  acta: ActaP;
  emp: {
    nombre: string;
    identificacion: string;
    cargo: string | null;
    area_id: string | null;
    sede_id: string | null;
    empresa_id?: string | null;
  };
  onDone: () => void;
}) {
  const cat = useCatalogos();
  return (
    <div className="space-y-4">
      <ActaResumen
        a={{
          numero: acta.numero,
          tipo: acta.tipo,
          created_at: acta.created_at,
          observaciones: acta.observaciones,
          tecnico: acta.tecnico_nombre,
          es_prestamo: acta.es_prestamo,
          prestamo_hasta: acta.prestamo_hasta,
          empleado: {
            nombre: emp.nombre,
            identificacion: emp.identificacion,
            cargo: emp.cargo ?? "",
            area: cat.nombre(emp.area_id),
            sede: cat.nombre(emp.sede_id),
            empresa: cat.nombre(emp.empresa_id),
          },
          equipos: acta.items
            .filter((i) => i.equipo)
            .map((i) => ({
              serie: i.equipo!.serie,
              activo_fijo: i.equipo!.activo_fijo ?? "",
              modelo: i.equipo!.modelo ?? "",
              tipo: cat.nombre(i.equipo!.tipo_id),
              marca: cat.nombre(i.equipo!.marca_id),
              direccion: i.direccion ?? (acta.tipo === "devolucion" ? "devolucion" : "entrega"),
              estado_fisico: i.estado_fisico ?? "Bueno",
              accesorios: i.accesorios,
              estado_destino: i.estado_destino,
              nota: i.nota,
            })),
        }}
      />
      <p className="rounded-lg border border-border p-4 text-sm">
        Para aceptar esta acta, abra el correo enviado a su dirección corporativa y pulse «Revisar y
        aceptar acta». Si no lo recibió o el enlace venció, solicite a soporte que lo reenvíe.
      </p>
      <Button onClick={onDone}>Cerrar</Button>
    </div>
  );
}

function ReportarFalla({ equipoId, onDone }: { equipoId: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [txt, setTxt] = useState("");
  const [loading, setLoading] = useState(false);
  async function enviar() {
    if (!txt.trim()) return toast.error("Describa la falla");
    setLoading(true);
    const { error } = await supabase.rpc("reportar_falla", {
      p_equipo: equipoId,
      p_descripcion: txt.trim(),
    });
    setLoading(false);
    if (error) return toast.error(errMsg(error));
    toast.success("Reporte enviado a mesa de ayuda");
    qc.invalidateQueries({ queryKey: ["portal"] });
    onDone();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reportar falla</DialogTitle>
        </DialogHeader>
        <Textarea
          placeholder="Ej. No carga la batería"
          value={txt}
          onChange={(e) => setTxt(e.target.value)}
        />
        <Button disabled={loading} onClick={enviar}>
          Enviar reporte
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function Certificar({
  certId,
  equipos,
  onDone,
}: {
  certId: string;
  equipos: { id: string; txt: string; serie: string }[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [faltan, setFaltan] = useState<string[]>([]);
  const [com, setCom] = useState("");
  const [loading, setLoading] = useState(false);
  async function enviar() {
    if (faltan.length && !com.trim())
      return toast.error("Explique qué pasó con los equipos que no tiene");
    setLoading(true);
    const { error } = await supabase.rpc("certificar_equipos", {
      p_cert: certId,
      p_faltantes: faltan,
      p_comentario: com.trim(),
    });
    setLoading(false);
    if (error) return toast.error(errMsg(error));
    toast.success("Certificación registrada");
    qc.invalidateQueries({ queryKey: ["portal"] });
    onDone();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Certificar mis equipos</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Marque solo los equipos que ya <b>no</b> tiene en su poder.
        </p>
        <ul className="divide-y divide-border rounded border border-border">
          {equipos.map((e) => (
            <li key={e.id}>
              <label className="flex items-center gap-3 px-3 py-2 text-sm">
                <Checkbox
                  checked={faltan.includes(e.id)}
                  onCheckedChange={(c) =>
                    setFaltan(c ? [...faltan, e.id] : faltan.filter((x) => x !== e.id))
                  }
                />
                <span className="flex-1">{e.txt}</span>
                <span className="font-mono text-xs text-muted-foreground">{e.serie}</span>
              </label>
            </li>
          ))}
          {!equipos.length && (
            <li className="px-3 py-4 text-sm text-muted-foreground">
              No tiene equipos a su cargo.
            </li>
          )}
        </ul>
        {faltan.length > 0 && (
          <Textarea
            placeholder="¿Qué pasó con esos equipos?"
            value={com}
            onChange={(e) => setCom(e.target.value)}
          />
        )}
        <Button disabled={loading} onClick={enviar}>
          {faltan.length ? "Enviar con novedad" : "Certifico que sigo teniendo estos equipos"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
