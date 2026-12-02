import test from "node:test";
import assert from "node:assert/strict";
import { importedPdf, importedTitle, importKind, isPdfOnly } from "../app/documents.js";

test("keeps the full contents of an imported PDF with a generic file type", async () => {
  const file = new File(["%PDF-1.7\n", new Uint8Array([0xff, 0x00, 0x01]), "\n%%EOF"], "Factura 12.PDF");
  assert.equal(importKind(file), "pdf");
  assert.equal(importedTitle(file.name), "Factura 12");
  const pdf = await importedPdf(file);
  assert.equal(pdf.type, "application/pdf");
  assert.deepEqual(await pdf.arrayBuffer(), await file.arrayBuffer());
});

test("recognizes shared scan images and rejects a file renamed to PDF", async () => {
  assert.equal(importKind(new File([], "Foto.png")), "image");
  assert.equal(importKind(new File([], "Dibujo.svg", { type: "image/svg+xml" })), undefined);
  await assert.rejects(importedPdf(new File(["imagen"], "Escaneo.pdf")), /PDF válido/);
});

test("classifies PDF-only records from previous releases without changing editable scans", () => {
  const pdf = new Blob(["%PDF-1.7"]);
  assert.equal(isPdfOnly({ pdf, pages: [] }), true);
  assert.equal(isPdfOnly({ pdf, pages: [], imported: true }), true);
  assert.equal(isPdfOnly({ pdf, pages: [{}] }), false);
  assert.equal(isPdfOnly({ pdf, pdfStale: true, pages: [] }), false);
});
