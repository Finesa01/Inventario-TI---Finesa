import {
  context,
  logs,
  metrics,
  ROOT_CONTEXT,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  trace,
  type Histogram,
} from "@opentelemetry/api";
import type { Database } from "@/integrations/supabase/types";
import { isTelemetryEnabled } from "./telemetry.server";

const scope = "finesa.database";
const methods = new Set(["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]);
// Explicit catalogs prevent URL segments from becoming arbitrary telemetry labels.
// Type checking keeps known entries aligned with the generated database schema.
const tables: ReadonlySet<string> = new Set([
  "acta_correos",
  "acta_items",
  "actas",
  "ad_identidades",
  "ad_sesiones",
  "alertas_stock_config",
  "articulo_proveedores",
  "auditoria",
  "catalogo_items",
  "certificacion_respuestas",
  "certificaciones",
  "empleados",
  "equipo_historial",
  "equipos",
  "pedido_lineas",
  "pedidos_compra",
  "profiles",
  "proveedores",
  "reparaciones",
  "reportes_falla",
  "solicitudes_reabastecimiento",
  "tokens_firma",
  "user_permisos",
  "user_roles",
] satisfies readonly (keyof Database["public"]["Tables"])[]);
const functions: ReadonlySet<string> = new Set([
  "ad_admin_obligatorio",
  "anular_acta",
  "asignar_carga_inicial",
  "atender_falla",
  "cambiar_estado_equipo",
  "cancelar_firma",
  "certificar_equipos",
  "confirmar_firma",
  "consultar_aceptacion",
  "correo_corporativo_valido",
  "corregir_serie",
  "crear_acta",
  "crear_acta_solicitud",
  "crear_pedido",
  "crear_prestamo_contingencia",
  "estadisticas_avanzadas",
  "estadisticas_inventario",
  "finalizar_intento_pin",
  "finalizar_reparacion",
  "has_permiso",
  "has_role",
  "is_active",
  "is_staff",
  "log_evento",
  "marcar_alistado",
  "my_empleado_id",
  "my_owner_id",
  "panel_conteos",
  "panel_conteos_actas",
  "preparar_correo_acta",
  "puede_ver_evento_auditoria",
  "recibir_pedido_linea",
  "reemplazar_permisos_usuario",
  "registrar_sesion_ad",
  "reportar_falla",
  "reservar_firma",
  "reservar_intento_pin",
  "resumen_proveedores",
  "sesion_ad_autorizada",
  "stock_bajo",
  "usuario_habilitado",
] satisfies readonly (keyof Database["public"]["Functions"])[]);

let operationDuration: Histogram | undefined;

function safely<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    // Never expose telemetry exceptions or change the database operation's behavior.
    return undefined;
  }
}

function describeOperation(input: RequestInfo | URL, init?: RequestInit) {
  if (!isTelemetryEnabled()) return;
  const target = new URL(input instanceof Request ? input.url : input);
  const base = new URL(process.env.SUPABASE_URL!);
  if (target.origin !== base.origin) return;
  const path = /^\/rest\/v1\/(?:(rpc)\/)?([^/]+)\/?$/.exec(target.pathname);
  if (!path) return;

  const rpc = path[1] === "rpc";
  const candidate = path[2]!;
  const resource = (rpc ? functions : tables).has(candidate) ? candidate : "_OTHER";
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  // These are logical PostgREST operations, not inferred SQL statements (POST may upsert).
  const operation = `${rpc ? "RPC" : "REST"}.${methods.has(method) ? method : "_OTHER"}`;
  const summary = `${operation} ${resource}`;
  return {
    name: summary,
    attributes: {
      "db.system.name": "postgresql",
      // SigNoz versions using the earlier conventions classify DB calls by db.system.
      "db.system": "postgresql",
      "db.operation.name": operation,
      "db.operation": operation,
      "db.query.summary": summary,
      "finesa.db.interface": "postgrest",
      [rpc ? "finesa.db.rpc.name" : "db.collection.name"]: resource,
      [rpc ? "db.stored_procedure.name" : "db.sql.table"]: resource,
    },
    startedAt: performance.now(),
  };
}

/**
 * Observes only this application's PostgREST requests. The duration ends when fetch
 * returns response headers; it includes network/gateway time and is not SQL execution
 * time. Request/response bodies, filters, headers and raw errors are never inspected.
 */
export async function observeDatabaseRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  callback: () => Response | Promise<Response>,
): Promise<Response> {
  const observation = safely(() => describeOperation(input, init));
  if (!observation) return callback();
  const { name, attributes, startedAt } = observation;
  const parentContext = safely(() => context.active()) ?? ROOT_CONTEXT;
  const span = safely(() =>
    trace.getTracer(scope).startSpan(name, { kind: SpanKind.CLIENT, attributes }, parentContext),
  );
  const operationContext =
    (span && safely(() => trace.setSpan(parentContext, span))) || parentContext;

  const complete = (status?: number) => {
    const failed = status === undefined || status === 0 || status >= 400;
    const outcome = status === undefined ? "transport_error" : failed ? "http_error" : "success";
    const completedAttributes = {
      ...attributes,
      "finesa.db.outcome": outcome,
      ...(status === undefined ? {} : { "http.response.status_code": status }),
    };
    safely(() => span?.setAttributes(completedAttributes));
    if (failed) safely(() => span?.setStatus({ code: SpanStatusCode.ERROR }));
    const duration = safely(() => Math.max(0, performance.now() - startedAt) / 1_000);
    if (duration === undefined || !Number.isFinite(duration)) return;
    safely(() => {
      operationDuration ??= metrics
        .getMeter(scope)
        .createHistogram("db.client.operation.duration", {
          unit: "s",
          description:
            "PostgREST request duration until response headers, including transport and gateway time; not SQL execution time.",
          advice: {
            explicitBucketBoundaries: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60],
          },
        });
      operationDuration.record(duration, completedAttributes, operationContext);
    });
    safely(() =>
      logs.getLogger(scope).emit({
        body: failed ? "db.operation.error" : "db.operation.completed",
        severityNumber: failed ? SeverityNumber.ERROR : SeverityNumber.INFO,
        severityText: failed ? "ERROR" : "INFO",
        attributes: { ...completedAttributes, "db.client.operation.duration": duration },
        context: operationContext,
      }),
    );
  };

  let pending: Promise<Response> | undefined;
  safely(() =>
    context.with(operationContext, () => {
      pending = Promise.resolve().then(callback);
    }),
  );
  pending ??= Promise.resolve().then(callback);
  try {
    const response = await pending;
    complete(response.status);
    return response;
  } catch (error) {
    complete();
    throw error;
  } finally {
    safely(() => span?.end());
  }
}

/** Injected at server client/BFF boundaries; never patches the global fetch implementation. */
export const databaseFetch: typeof fetch = (input, init) =>
  observeDatabaseRequest(input, init, () => fetch(input, init));
