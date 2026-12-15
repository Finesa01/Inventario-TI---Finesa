import { CorreoActaPanel } from "@/components/CorreoActaPanel";
import { ErrorConsulta } from "@/components/ErrorConsulta";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMe } from "@/lib/me";
import { useCatalogos } from "@/lib/catalogos";
import { errMsg, fmtFecha } from "@/lib/constantes";
import { urlArchivo } from "@/lib/firmas.functions";

import { descargarPdfActa } from "@/lib/descargarPdf";
import { adjuntarFirmaTecnico } from "@/lib/ajustes.functions";

import { PageHeader, EstadoActa } from "@/components/Estado";
import { ActaResumen, type ActaVista } from "@/components/ActaResumen";

import { Button } from "@/components/ui/button";

import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Download, FileText, RefreshCw } from "lucide-react";

export const Route = createFileRoute("/_authenticated/actas/$id")({
  head: () => ({
    meta: [
      { title: "Acta — Finesa" },
      { name: "description", content: "Detalle y aceptación del acta por correo corporativo." },
    ],
  }),
  component: DetalleActa,
});

function DetalleActa() {
  const { id } = Route.useParams();
  const { data: me } = useMe();
  const cat = useCatalogos();
  const qc = useQueryClient();

  const url = useServerFn(urlArchivo);
  const adjuntarFirma = useServerFn(adjuntarFirmaTecnico);

  const [adjuntandoFirma, setAdjuntandoFirma] = useState(false);

  const q = useQuery({
    queryKey: ["acta", id],
    queryFn: async () => {
      const { data: a, error } = await supabase
        .from("actas")
        .select("*, empleado:empleados(*)")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      if (!a) return null;

      const { data: items, error: itemsErr } = await supabase
        .from("acta_items")
        .select("id, direccion, estado_destino, estado_fisico, accesorios, nota, equipo:equipos(*)")
        .eq("acta_id", id);
      if (itemsErr) throw itemsErr;

      return { a, items: items ?? [] };
    },
  });

  const a = q.data?.a;
  if (q.isError) return <ErrorConsulta reintentar={() => q.refetch()} />;
  if (q.isLoading) return <p className="text-muted-foreground">Cargando…</p>;
  if (!a) return <p className="text-muted-foreground">Acta no encontrada.</p>;

  const emp = (a.empleado as {
    nombre?: string;
    identificacion?: string;
    cargo?: string | null;
    area_id?: string | null;
    sede_id?: string | null;
    empresa_id?: string | null;
  } | null) ?? {
    nombre: "Colaborador no registrado",
    identificacion: "—",
    cargo: null,
    area_id: null,
    sede_id: null,
    empresa_id: null,
  };

  const vista: ActaVista = {
    numero: a.numero,
    tipo: a.tipo,
    created_at: a.created_at,
    observaciones: a.observaciones,
    tecnico: a.tecnico_nombre,
    es_prestamo: a.es_prestamo,
    prestamo_hasta: a.prestamo_hasta,
    empleado: {
      nombre: emp.nombre || "—",
      identificacion: emp.identificacion || "—",
      cargo: emp.cargo ?? "",
      area: cat.nombre(emp.area_id),
      sede: cat.nombre(emp.sede_id),
      empresa: cat.nombre(emp.empresa_id),
    },
    equipos: (q.data?.items ?? []).map((i) => {
      const e = i.equipo as {
        serie?: string;
        activo_fijo?: string | null;
        modelo?: string | null;
        tipo_id?: string | null;
        marca_id?: string | null;
      } | null;
      return {
        serie: e?.serie || "Sin serie",
        activo_fijo: e?.activo_fijo ?? "",
        modelo: e?.modelo ?? "",
        tipo: cat.nombre(e?.tipo_id),
        marca: cat.nombre(e?.marca_id),
        direccion: i.direccion ?? (a.tipo === "devolucion" ? "devolucion" : "entrega"),
        estado_fisico: i.estado_fisico ?? "Bueno",
        accesorios: i.accesorios,
        estado_destino: i.estado_destino,
        nota: i.nota,
      };
    }),
  };

  async function descargar() {
    await descargarPdfActa(url, id, `acta-${a?.numero ?? id.slice(0, 8)}.pdf`);
  }

  async function reintentarFirmaTecnico() {
    setAdjuntandoFirma(true);
    try {
      const resultado = await adjuntarFirma({ data: { actaId: id } });
      if (!resultado.ok) throw new Error("Registre su firma en Configuración antes de continuar.");
      await qc.invalidateQueries({ queryKey: ["acta", id] });
      toast.success("Firma del técnico asociada al acta.");
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      setAdjuntandoFirma(false);
    }
  }

  const faltaFirmaTecnico = a.estado === "pendiente" && !a.tecnico_firma_path;
  const puedeReintentar = faltaFirmaTecnico && me?.id === a.tecnico_id;
  const puedeEnviarCorreo =
    a.estado === "pendiente" && !!a.tecnico_firma_path && me?.can("firmas_capturar");

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title={`Acta #${a.numero}`} desc={`Creada ${fmtFecha(a.created_at, true)}`}>
        <EstadoActa estado={a.estado} />
        {a.pdf_path && (
          <Button variant="outline" onClick={descargar}>
            <Download className="mr-1 h-4 w-4" /> PDF
          </Button>
        )}
        {me?.isAdmin && a.estado !== "anulada" && (
          <Anular id={id} firmada={a.estado === "firmada"} />
        )}
      </PageHeader>

      {faltaFirmaTecnico && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/35 bg-warning/10 p-4 text-sm">
          <p>Falta asociar la firma del técnico. Esta acta no puede firmarse todavía.</p>
          {puedeReintentar && (
            <Button variant="outline" disabled={adjuntandoFirma} onClick={reintentarFirmaTecnico}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              {adjuntandoFirma ? "Adjuntando…" : "Reintentar asociación"}
            </Button>
          )}
        </div>
      )}

      {a.estado === "pendiente" && (
        <div className="flex items-start gap-3 rounded-xl border border-warning/35 bg-warning/10 p-3.5 text-xs text-muted-foreground">
          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="space-y-0.5">
            <p className="font-semibold text-foreground">Acta pendiente de aceptación por correo</p>
            <p>
              El empleado recibirá esta acta en su correo corporativo. Al confirmar su aceptación,
              se generará el PDF definitivo y se registrará el movimiento de inventario.
            </p>
          </div>
        </div>
      )}

      <CorreoActaPanel actaId={id} puedeEnviar={!!puedeEnviarCorreo} />

      <ActaResumen a={vista} />

      {a.estado === "firmada" && (
        <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-sm">
          Firmada el {fmtFecha(a.firmado_at, true)} · Medio: {a.firma_medio} · IP:{" "}
          <span className="font-mono">{a.firma_ip}</span>
        </div>
      )}
      {a.estado === "anulada" && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm">
          Anulada el {fmtFecha(a.anulada_at, true)}. Motivo: {a.anulada_motivo}. Ajuste manualmente
          el estado de los equipos si aplica.
        </div>
      )}
    </div>
  );
}

function Anular({ id, firmada }: { id: string; firmada: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [loading, setLoading] = useState(false);

  async function anular() {
    setLoading(true);
    const { error } = await supabase.rpc("anular_acta", { p_acta: id, p_motivo: motivo.trim() });
    setLoading(false);
    if (error) return toast.error(errMsg(error));
    toast.success("Acta anulada");
    setOpen(false);
    ["acta", "actas", "panel", "equipos"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="destructive">Anular</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Anular acta</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Las actas nunca se eliminan físicamente.{" "}
          {firmada &&
            "Al estar firmada, deberá ajustar manualmente el estado de los equipos si aplica."}
        </p>
        <div className="space-y-1">
          <Label>Motivo *</Label>
          <Textarea
            placeholder="Indique el motivo de la anulación"
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="destructive" onClick={anular} disabled={!motivo.trim() || loading}>
            Anular acta
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
