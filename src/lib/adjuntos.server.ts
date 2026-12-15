import sharp from "sharp";
import { PDFDocument, PDFDict, PDFArray, PDFStream, PDFName, type PDFObject } from "pdf-lib";
import { MAX_ADJUNTO_BYTES, TIPOS_ADJUNTO } from "./adjuntos";
import { validatePdfResourceLimits } from "./pdf-limits.server";

/** Validate bytes, not just a browser-provided MIME. Attachments are always downloaded. */
export async function normalizarAdjunto(input: Uint8Array, contentType: string) {
  if (!input.length || input.length > MAX_ADJUNTO_BYTES)
    throw new Error("El documento debe tener contenido y no superar 10 MB.");
  if (!TIPOS_ADJUNTO.some((type) => type === contentType))
    throw new Error("Solo se permiten documentos PDF e imágenes PNG o JPG.");
  const bytes = Buffer.from(input);
  if (contentType === "application/pdf") {
    if (
      !bytes
        .subarray(0, 8)
        .toString("ascii")
        .match(/^%PDF-1\.[0-9]|^%PDF-2\.0/)
    )
      throw new Error("El archivo no corresponde a un PDF válido.");
    try {
      await validatePdfResourceLimits(bytes);
      const pdf = await PDFDocument.load(bytes, {
        updateMetadata: false,
        throwOnInvalidObject: true,
      });
      if (pdf.getPageCount() < 1 || pdf.getPageCount() > 500) throw new Error("pages");
      // Reject active content, including nested direct dictionaries, without rewriting
      // the original evidence or invalidating an existing document signature.
      const queue: PDFObject[] = pdf.context.enumerateIndirectObjects().map(([, object]) => object);
      const seen = new Set<PDFObject>();
      const forbidden = [
        "A",
        "AA",
        "OpenAction",
        "JS",
        "JavaScript",
        "EmbeddedFiles",
        "EF",
        "RichMediaContent",
        "RichMediaSettings",
        "XFA",
      ];
      while (queue.length) {
        const object = queue.pop()!;
        if (seen.has(object)) continue;
        seen.add(object);
        if (seen.size > 50_000) throw new Error("complexity");
        if (object instanceof PDFDict) {
          if (forbidden.some((name) => object.has(PDFName.of(name))))
            throw new Error("active content");
          queue.push(...object.values());
        } else if (object instanceof PDFArray) queue.push(...object.asArray());
        else if (object instanceof PDFStream) queue.push(object.dict);
      }
      return { bytes: input, contentType: "application/pdf", extension: "pdf" };
    } catch {
      throw new Error(
        "El PDF está dañado, cifrado, contiene acciones activas o excede los límites permitidos.",
      );
    }
  }
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if ((contentType === "image/png" && !png) || (contentType === "image/jpeg" && !jpg))
    throw new Error("El contenido no corresponde al formato de imagen seleccionado.");
  try {
    const image = sharp(bytes, {
      limitInputPixels: 20_000_000,
      failOn: "warning",
      animated: false,
    });
    const info = await image.metadata();
    if (
      !info.width ||
      !info.height ||
      info.width > 8192 ||
      info.height > 8192 ||
      (info.pages ?? 1) > 1
    )
      throw new Error("dimensions");
    const clean = await (png ? image.png() : image.jpeg({ quality: 90 })).toBuffer();
    if (clean.length > MAX_ADJUNTO_BYTES) throw new Error("size");
    return { bytes: new Uint8Array(clean), contentType, extension: png ? "png" : "jpg" };
  } catch {
    throw new Error("La imagen está dañada o excede las dimensiones permitidas.");
  }
}
