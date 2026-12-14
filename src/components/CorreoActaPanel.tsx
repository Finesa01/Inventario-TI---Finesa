import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { estadoCorreoActa, reenviarActa } from "@/lib/firmas.functions";
import { errMsg, fmtFecha } from "@/lib/constantes";
import { Button } from "./ui/button";
import { toast } from "sonner";

export function CorreoActaPanel({ actaId, puedeEnviar }: { actaId: string; puedeEnviar: boolean }) {
  const estado = useServerFn(estadoCorreoActa);
  const enviar = useServerFn(reenviarActa);
  const qc = useQueryClient();
  const [ocupado, setOcupado] = useState(false);
  const solicitud = useRef<string | null>(null);
  const lock = useRef(false);
  const q = useQuery({
    queryKey: ["correo-acta", actaId],
    queryFn: () => estado({ data: { actaId } }),
    refetchInterval: 15000,
  });
  const c = q.data;
  const labels: Record<string, string> = {
    preparando: "Preparando correo",
    enviando: "Enviando",
    enviado: "Aceptado por el servidor de correo",
    error: "Error de envío",
    incierto: "Resultado por confirmar",
    revocado: "Solicitud invalidada",
    aceptado: "Acta aceptada",
  };
  async function reenviar() {
    if (lock.current) return;
    lock.current = true;
    setOcupado(true);
    solicitud.current ??= crypto.randomUUID();
    try {
      const result = await enviar({ data: { actaId, solicitudId: solicitud.current } });
      solicitud.current = null;
      if (result.enviado) toast.success(`Acta enviada a ${result.destinatario}`);
      else toast.warning(result.error || "Revise el estado del envío antes de reenviar.");
    } catch (error) {
      toast.error(errMsg(error));
    } finally {
      lock.current = false;
      setOcupado(false);
      await qc.invalidateQueries({ queryKey: ["correo-acta", actaId] });
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">Aceptación por correo corporativo</h2>
      {q.isError ? (
        <p className="text-destructive">
          No se pudo consultar el envío.{" "}
          <button onClick={() => q.refetch()}>Reintentar consulta</button>
        </p>
      ) : q.isPending ? (
        <p>Consultando envío…</p>
      ) : c ? (
        <div className="space-y-1">
          <p>
            Destinatario: <b>{c.destinatario}</b>
          </p>
          <p>Estado: {labels[c.estado] ?? c.estado}</p>
          {c.enviado_at && <p>Enviado: {fmtFecha(c.enviado_at, true)}</p>}
          <p>Vencimiento: {fmtFecha(c.expires_at, true)}</p>
          {c.error && <p className="text-destructive">{c.error}</p>}
        </div>
      ) : (
        <p>El acta aún no tiene un envío registrado.</p>
      )}
      <p className="text-muted-foreground">
        El empleado debe abrir el correo desde la red corporativa o VPN y confirmar «Aceptar y
        firmar». Cada reenvío invalida el enlace anterior.
      </p>
      {puedeEnviar && (
        <Button
          disabled={ocupado || ["preparando", "enviando"].includes(c?.estado ?? "")}
          onClick={reenviar}
        >
          {ocupado ? "Enviando…" : c ? "Reenviar acta por correo" : "Enviar acta por correo"}
        </Button>
      )}
    </section>
  );
}
