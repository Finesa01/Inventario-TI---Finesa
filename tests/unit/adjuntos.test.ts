import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { deflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { normalizarAdjunto } from "@/lib/adjuntos.server";
import { validarArchivoAdjunto } from "@/lib/adjuntos";

describe("adjuntos seguros", () => {
  it("rechaza SVG, HTML y MIME falso antes de almacenar", async () => {
    const plainSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
    );
    await expect(normalizarAdjunto(plainSvg, "image/svg+xml")).rejects.toThrow(/Solo/);
    await expect(normalizarAdjunto(plainSvg, "image/png")).rejects.toThrow(/contenido/);
    await expect(normalizarAdjunto(plainSvg, "application/pdf")).rejects.toThrow(/PDF válido/);
    expect(() =>
      validarArchivoAdjunto({ type: "text/html", size: 500, name: "foto.png" }),
    ).toThrow();
  });
  it.each(["png", "jpeg"] as const)(
    "recodifica %s sin conservar datos añadidos",
    async (format) => {
      const original = await sharp({
        create: { width: 20, height: 20, channels: 3, background: "white" },
      })
        [format]()
        .toBuffer();
      const result = await normalizarAdjunto(
        Buffer.concat([original, Buffer.from("private-marker")]),
        `image/${format}`,
      );
      expect(Buffer.from(result.bytes).includes(Buffer.from("private-marker"))).toBe(false);
      expect((await sharp(result.bytes).metadata()).format).toBe(format);
    },
  );
  it("valida y conserva un PDF legible", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const result = await normalizarAdjunto(await pdf.save(), "application/pdf");
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });
  it.each([false, true])("rechaza acciones PDF con escapes hex=%s", async (escaped) => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.catalog.set(
      PDFName.of("OpenAction"),
      pdf.context.obj({ S: PDFName.of("JavaScript"), JS: PDFString.of("void 0") }),
    );
    let bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
    if (escaped)
      bytes = Buffer.from(
        bytes.toString("latin1").replace("/OpenAction", "/#4fpenAction").replace("/JS", "/#4aS"),
        "latin1",
      );
    await expect(normalizarAdjunto(bytes, "application/pdf")).rejects.toThrow(/límites/);
  });
  it("limita la expansión de streams estructurales antes de cargar el PDF", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const compressed = deflateSync(Buffer.alloc(16 * 1024 * 1024 + 1, 32));
    pdf.context.register(
      pdf.context.stream(compressed, { Type: "ObjStm", N: 0, First: 0, Filter: "FlateDecode" }),
    );
    const bytes = await pdf.save({ useObjectStreams: false });
    expect(bytes.length).toBeLessThan(20_000);
    await expect(normalizarAdjunto(bytes, "application/pdf")).rejects.toThrow(/límites/);
  });
  it("rechaza contadores XRef excesivos antes de recorrer las entradas", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.context.register(
      pdf.context.stream(new Uint8Array(1), { Type: "XRef", Size: 50_001, W: [0, 0, 0] }),
    );
    await expect(
      normalizarAdjunto(await pdf.save({ useObjectStreams: false }), "application/pdf"),
    ).rejects.toThrow(/límites/);
  });
  it("conserva un PDF habitual con imágenes y objetos comprimidos", async () => {
    const pdf = await PDFDocument.create();
    const image = await sharp({
      create: { width: 20, height: 20, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const embedded = await pdf.embedPng(image);
    pdf.addPage().drawImage(embedded);
    const bytes = await pdf.save({ useObjectStreams: true });
    const result = await normalizarAdjunto(bytes, "application/pdf");
    expect(Buffer.from(result.bytes)).toEqual(Buffer.from(bytes));
  });
  it("rechaza tamaños excesivos y documentos dañados", async () => {
    await expect(
      normalizarAdjunto(new Uint8Array(10 * 1024 * 1024 + 1), "image/png"),
    ).rejects.toThrow(/10 MB/);
    await expect(
      normalizarAdjunto(Buffer.from("%PDF-1.7\ninvalid"), "application/pdf"),
    ).rejects.toThrow(/dañado/);
  });
});
