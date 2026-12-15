import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail } from "lucide-react";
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
  const envioEnCurso = ["preparando", "enviando"].includes(c?.estado ?? "");
  const consultando = q.isPending || q.isFetching;
  const envioBloqueado = ocupado || consultando || q.isError || envioEnCurso;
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
    if (lock.current || envioBloqueado || !puedeEnviar || c?.estado === "aceptado") return;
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
      <h2 className="flex items-center gap-2 font-semibold">
        <Mail className="h-4 w-4" aria-hidden="true" />
        Aceptación por correo corporativo
      </h2>
      {q.isError ? (
        <p className="text-destructive">
          No se pudo consultar el envío.{" "}
          <button
            type="button"
            className="underline underline-offset-2 disabled:opacity-50"
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            {q.isFetching ? "Consultando…" : "Reintentar consulta"}
          </button>
        </p>
      ) : q.isPending ? (
        <p className="flex items-center gap-2" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Consultando envío…
        </p>
      ) : c ? (
        <div className="space-y-1">
          <p>
            Destinatario: <b>{c.destinatario}</b>
          </p>
          <p>Estado: {labels[c.estado] ?? c.estado}</p>
          {c.enviado_at && <p>Enviado: {fmtFecha(c.enviado_at, true)}</p>}
          <p>Vencimiento: {fmtFecha(c.expires_at, true)}</p>
          {c.error && <p className="text-destructive">{c.error}</p>}
          {c.estado === "incierto" && (
            <p className="text-muted-foreground">
              El correo podría haberse enviado. Verifique con el empleado si lo recibió antes de
              reenviar.
            </p>
          )}
        </div>
      ) : (
        <p>El acta aún no tiene un envío registrado.</p>
      )}
      <p className="text-muted-foreground">
        El empleado debe abrir el correo desde la red corporativa o VPN y confirmar «Aceptar y
        firmar». Cada reenvío invalida el enlace anterior.
      </p>
      {puedeEnviar && c?.estado !== "aceptado" && (
        <Button type="button" disabled={envioBloqueado} onClick={reenviar}>
          {ocupado || consultando || envioEnCurso ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <Mail aria-hidden="true" />
          )}
          {ocupado || c?.estado === "enviando"
            ? "Enviando…"
            : c?.estado === "preparando"
              ? "Preparando correo…"
              : c?.estado === "error"
                ? "Reintentar envío"
                : c
                  ? "Reenviar acta por correo"
                  : "Enviar acta por correo"}
        </Button>
      )}
    </section>
  );
}
