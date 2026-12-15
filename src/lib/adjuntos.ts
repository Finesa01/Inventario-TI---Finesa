export const MAX_ADJUNTO_BYTES = 10 * 1024 * 1024;
export const TIPOS_ADJUNTO = ["application/pdf", "image/png", "image/jpeg"] as const;

export function validarArchivoAdjunto(file: Pick<File, "type" | "size" | "name">) {
  if (!TIPOS_ADJUNTO.some((type) => type === file.type))
    throw new Error("Seleccione un archivo PDF, PNG o JPG. No se permiten SVG ni otros formatos.");
  if (!file.size || file.size > MAX_ADJUNTO_BYTES)
    throw new Error("El documento debe tener contenido y no superar 10 MB.");
  return file.type === "application/pdf" ? "pdf" : file.type === "image/png" ? "png" : "jpg";
}
