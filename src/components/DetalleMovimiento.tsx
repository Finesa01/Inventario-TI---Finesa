import { ESTADO_EQUIPO } from "@/lib/constantes";

// Los registros históricos siguen siendo texto inmutable. Solo interpretamos
// los campos de cambio que escriben los triggers; las notas se muestran completas.
const CAMPOS_CAMBIO = new Set([
  "Responsable",
  "Estado",
  "Sede",
  "Marca",
  "Tipo",
  "Modelo",
  "Proveedor",
  "Valor de compra",
  "Garantía",
  "Activo fijo",
  "Nombre de equipo",
  "Sistema operativo",
  "Factura",
  "Año de compra",
  "Novedad",
  "Serie",
]);

export function DetalleMovimiento({ detalle }: { detalle: string | null }) {
  if (!detalle?.trim()) {
    return <p className="text-sm text-muted-foreground">Sin detalle adicional registrado.</p>;
  }

  const partes = detalle.split(" · ").filter((parte) => parte.trim());
  return (
    <div className="min-w-0 space-y-2 text-sm leading-relaxed">
      {partes.map((parte, index) => {
        const campo = /^([^:\n]+):\s*([\s\S]+)$/.exec(parte.trim());
        const nombreCampo = campo?.[1];
        const valores = campo?.[2]?.split(" → ");
        const [antes, despues] = valores ?? [];
        if (
          nombreCampo &&
          CAMPOS_CAMBIO.has(nombreCampo) &&
          valores?.length === 2 &&
          antes !== undefined &&
          despues !== undefined
        ) {
          const valor = (texto: string) =>
            nombreCampo === "Estado" ? (ESTADO_EQUIPO[texto.trim()]?.label ?? texto) : texto;
          return (
            <div key={index} className="overflow-hidden rounded-lg border border-border/70">
              <p className="bg-muted/40 px-3 py-1.5 font-medium text-foreground">{nombreCampo}</p>
              <dl className="grid grid-cols-1 divide-y divide-border/60 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="min-w-0 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Antes</dt>
                  <dd className="whitespace-pre-wrap break-words text-foreground">
                    {valor(antes)}
                  </dd>
                </div>
                <div className="min-w-0 bg-primary/5 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Después</dt>
                  <dd className="whitespace-pre-wrap break-words font-medium text-foreground">
                    {valor(despues)}
                  </dd>
                </div>
              </dl>
            </div>
          );
        }
        return (
          <p key={index} className="whitespace-pre-wrap break-words text-foreground">
            {parte}
          </p>
        );
      })}
      {partes.length > 1 && (
        <details className="pt-1 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Ver registro original
          </summary>
          <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted/30 p-3">
            {detalle}
          </p>
        </details>
      )}
    </div>
  );
}
