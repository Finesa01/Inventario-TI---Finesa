import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail } from "lucide-react";
import { estadoCorreoActa, reenviarActa } from "@/lib/firmas.functions";
import { errMsg, fmtFecha } from "@/lib/constantes";
import { Button } from "./ui/button";
import { toast } from "sonner";

function esSolicitudPosterior(fecha: string | undefined, referencia: string | undefined) {
  return Boolean(fecha && referencia && Date.parse(fecha) > Date.parse(referencia));
}

export function CorreoActaPanel({ actaId, puedeEnviar }: { actaId: string; puedeEnviar: boolean }) {
  const estado = useServerFn(estadoCorreoActa);
  const enviar = useServerFn(reenviarActa);
  const qc = useQueryClient();
  const [ocupado, setOcupado] = useState(false);
  const [inicioConfirmado, setInicioConfirmado] = useState<{
    actaId: string;
    solicitudId: string;
    creadaAt: string;
  } | null>(null);
  const solicitud = useRef<{ actaId: string; id: string; creadaAt?: string } | null>(null);
  const lock = useRef(false);
  const q = useQuery({
    queryKey: ["correo-acta", actaId],
    queryFn: ({ signal }) =>
      estado({
        data: { actaId },
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      }),
    retry: false,
    refetchInterval: (query) =>
      (inicioConfirmado?.actaId === actaId &&
        query.state.data?.id !== inicioConfirmado.solicitudId &&
        !esSolicitudPosterior(query.state.data?.created_at, inicioConfirmado.creadaAt)) ||
      ["preparando", "enviando"].includes(query.state.data?.estado ?? "")
        ? 2000
        : 15000,
  });
  const c = q.data;
  const inicioPendiente =
    inicioConfirmado?.actaId === actaId &&
    c?.id !== inicioConfirmado.solicitudId &&
    !esSolicitudPosterior(c?.created_at, inicioConfirmado.creadaAt);
  const envioEnCurso = inicioPendiente || ["preparando", "enviando"].includes(c?.estado ?? "");
  const consultaInicial = q.isPending;
  const envioBloqueado =
    ocupado || consultaInicial || (q.isError && q.data === undefined) || envioEnCurso;
  useEffect(() => {
    if (
      c &&
      solicitud.current?.actaId === actaId &&
      ((c.id === solicitud.current.id && !["preparando", "enviando"].includes(c.estado)) ||
        esSolicitudPosterior(c.created_at, solicitud.current.creadaAt))
    )
      solicitud.current = null;
    setInicioConfirmado((confirmado) =>
      confirmado?.actaId === actaId &&
      (c?.id === confirmado.solicitudId || esSolicitudPosterior(c?.created_at, confirmado.creadaAt))
        ? null
        : confirmado,
    );
  }, [actaId, c]);
  const labels: Record<string, string> = {
    preparando: "Preparando correo",
    enviando: "Enviando",
    enviado: "Aceptado por el servidor de correo",
    error: "Error de envío",
    incierto: "Resultado por confirmar",
    revocado: "Solicitud invalidada",
    aceptado: "Acta aceptada",
  };
  const fases: Record<string, string> = {
    preparando_pdf: "Preparando el documento",
    conectando: "Conectando con el servicio de correo",
    negociando_tls: "Protegiendo la conexión de correo",
    autenticando: "Validando el buzón de envío",
    remitente: "Confirmando el remitente",
    destinatario: "Confirmando el destinatario",
    transfiriendo: "Enviando el acta adjunta",
    confirmando: "Registrando la confirmación del servicio de correo",
    reintentando: "Preparando un nuevo intento",
  };
  async function reenviar() {
    if (lock.current || envioBloqueado || !puedeEnviar || c?.estado === "aceptado") return;
    lock.current = true;
    setOcupado(true);
    const anterior = solicitud.current;
    const termino =
      c &&
      ((c.id === anterior?.id && !["preparando", "enviando"].includes(c.estado)) ||
        esSolicitudPosterior(c.created_at, anterior?.creadaAt));
    const solicitudId = anterior?.actaId === actaId && !termino ? anterior.id : crypto.randomUUID();
    solicitud.current = { actaId, id: solicitudId };
    try {
      const result = await enviar({
        data: { actaId, solicitudId },
        signal: AbortSignal.timeout(20_000),
      });
      if (result.enProceso) {
        solicitud.current = { actaId, id: result.solicitudId, creadaAt: result.solicitudCreadaAt };
        setInicioConfirmado({
          actaId,
          solicitudId: result.solicitudId,
          creadaAt: result.solicitudCreadaAt,
        });
        toast.info("Envío iniciado; puede seguir trabajando.");
      } else {
        solicitud.current = null;
        if (result.enviado) toast.success(`Acta enviada a ${result.destinatario}`);
        else toast.warning(result.error || "Revise el estado del envío antes de reenviar.");
      }
    } catch (error) {
      // La respuesta puede perderse después de registrar la solicitud. Consultar
      // antes de permitir otro UUID evita duplicar un envío que ya comenzó.
      const consulta = await q.refetch();
      const recuperado = consulta.data;
      if (!consulta.isError && recuperado?.id === solicitudId) {
        if (["preparando", "enviando"].includes(recuperado.estado)) {
          solicitud.current = { actaId, id: solicitudId, creadaAt: recuperado.created_at };
          toast.info("Envío iniciado; puede seguir trabajando.");
        } else {
          solicitud.current = null;
          if (["enviado", "aceptado"].includes(recuperado.estado))
            toast.success("El servidor de correo ya confirmó este envío.");
          else
            toast.warning(
              recuperado.error || "El envío terminó. Revise su estado para reintentar.",
            );
        }
      } else if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))
        toast.warning(
          "No se pudo confirmar el inicio a tiempo. La solicitud se conserva para reintentar sin duplicar el envío.",
        );
      else toast.error(errMsg(error));
    } finally {
      lock.current = false;
      setOcupado(false);
      void qc.invalidateQueries({ queryKey: ["correo-acta", actaId] });
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="flex items-center gap-2 font-semibold">
        <Mail className="h-4 w-4" aria-hidden="true" />
        Aceptación por correo corporativo
      </h2>
      {q.isError && (
        <p className="text-destructive">
          {q.data === undefined
            ? "No se pudo consultar el envío."
            : "No se pudo actualizar el estado. Se conserva la última información disponible."}{" "}
          <button
            type="button"
            className="underline underline-offset-2 disabled:opacity-50"
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            {q.isFetching ? "Consultando…" : "Reintentar consulta"}
          </button>
        </p>
      )}
      {consultaInicial ? (
        <p className="flex items-center gap-2" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Consultando envío…
        </p>
      ) : inicioPendiente ? (
        <p role="status">Envío registrado. Consultando su progreso… Puede seguir trabajando.</p>
      ) : c ? (
        <div className="space-y-1" aria-live="polite">
          <p>
            Destinatario: <b>{c.destinatario}</b>
          </p>
          <p>Estado: {labels[c.estado] ?? c.estado}</p>
          {c.fase && fases[c.fase] && (
            <p className="text-muted-foreground">
              {envioEnCurso ? `${fases[c.fase]}…` : `Último paso: ${fases[c.fase]}.`}
            </p>
          )}
          {c.intentos > 0 && <p>Intento: {c.intentos}</p>}
          {c.actualizado_at && <p>Última actualización: {fmtFecha(c.actualizado_at, true)}</p>}
          {envioEnCurso && (
            <p className="text-muted-foreground">
              El envío continúa en el servidor. Puede seguir trabajando y consultar aquí el
              resultado.
            </p>
          )}
          {c.enviado_at && <p>Enviado: {fmtFecha(c.enviado_at, true)}</p>}
          <p>Vencimiento: {fmtFecha(c.expires_at, true)}</p>
          {c.error && <p className="text-destructive">{c.error}</p>}
          {c.codigo_error && (
            <p className="text-muted-foreground">Referencia para soporte: {c.codigo_error}</p>
          )}
          {c.estado === "incierto" && (
            <p className="text-muted-foreground">
              El correo podría haberse enviado. Verifique con el empleado si lo recibió antes de
              reenviar.
            </p>
          )}
        </div>
      ) : !q.isError ? (
        <p>El acta aún no tiene un envío registrado.</p>
      ) : null}
      <p className="text-muted-foreground">
        El empleado debe abrir el correo desde la red corporativa o VPN y confirmar «Aceptar y
        firmar». Cada reenvío invalida el enlace anterior.
      </p>
      {puedeEnviar && c?.estado !== "aceptado" && (
        <Button type="button" disabled={envioBloqueado} onClick={reenviar}>
          {ocupado || consultaInicial || envioEnCurso ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <Mail aria-hidden="true" />
          )}
          {ocupado
            ? "Iniciando envío…"
            : consultaInicial
              ? "Consultando envío…"
              : envioEnCurso
                ? "Envío en curso"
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
