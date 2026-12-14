import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFPage } from "pdf-lib";
import { generarPdf, type ActaDTO } from "@/lib/firmas.server";
import { crearPng } from "../helpers/png";

describe("PDF de aceptación sin firma dibujada", () => {
  it.each([true, false])("genera evidencia legible (pendiente=%s)", async (pendiente) => {
    const draw = vi.spyOn(PDFPage.prototype, "drawText");
    const dto: ActaDTO = {
      id: "a0000000-0000-4000-8000-000000000001",
      numero: 123,
      tipo: "entrega",
      estado: "pendiente",
      created_at: "2026-12-10T15:00:00Z",
      es_prestamo: false,
      prestamo_hasta: null,
      tecnico: "Técnico de prueba",
      observaciones: "Documento de prueba. No corresponde a una entrega real.",
      empleado: {
        nombre: "Colaborador de prueba",
        identificacion: "000000",
        cargo: "Analista",
        area: "Tecnología",
        sede: "Principal",
        empresa: "FINESA",
      },
      equipos: [
        {
          serie: "PRUEBA-001",
          activo_fijo: "AF-001",
          modelo: "Portátil de prueba",
          tipo: "Portátil",
          marca: "Marca de prueba",
          direccion: "entrega",
          estado_fisico: "Bueno",
          accesorios: "Cargador",
          estado_destino: "disponible",
          nota: "Equipo de prueba",
        },
      ],
    };
    const bytes = await generarPdf(
      dto,
      null,
      {
        fecha: "2026-12-10T15:30:00Z",
        ip: pendiente ? "Pendiente" : "172.18.150.20",
        medio: pendiente
          ? "Pendiente de aceptación por correo"
          : "aceptación por correo corporativo",
        ua: pendiente ? "Pendiente" : "Navegador corporativo",
        correo: "prueba@finesa.com.co",
        pendiente,
        ...(!pendiente ? { documentoHash: "a".repeat(64) } : {}),
      },
      crearPng(120, 40, 99),
    );
    const text = draw.mock.calls.map((c) => c[0]).join(" ");
    expect(text).toContain(pendiente ? "PENDIENTE DE ACEPTACION" : "ACEPTADA POR CORREO");
    expect(text).toContain("prueba@finesa.com.co");
    expect(text).toContain("He revisado el acta");
    expect(text).not.toContain("Huella firma SHA-256");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(0);
    for (const [, options] of draw.mock.calls) {
      expect(options?.y).toBeGreaterThanOrEqual(25);
      expect(options?.y).toBeLessThanOrEqual(812);
    }
    const directory = process.env["FINESA_PDF_QA_DIR"];
    if (directory) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, pendiente ? "acta-pendiente.pdf" : "acta-aceptada.pdf"), bytes);
    }
  });
});
