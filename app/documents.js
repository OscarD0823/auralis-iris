import { MAX_FILE } from "./scan.js";

export function isPdfOnly(scan) {
  return Boolean(scan.pdf && !scan.pages.length && !scan.pdfStale);
}

export function importKind(file) {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (file.type === "image/svg+xml" || /\.svgz?$/i.test(file.name)) return;
  if (file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp|tiff?)$/i.test(file.name)) return "image";
}

export function importedTitle(name) {
  return name.replace(/\.[^.]+$/, "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || "Documento importado";
}

export async function importedPdf(file) {
  if (!file.size || file.size > MAX_FILE) throw new Error("El archivo está vacío o supera los 40 MB.");
  const header = new TextDecoder().decode(await file.slice(0, 1032).arrayBuffer());
  if (!/%PDF-\d\.\d/.test(header)) throw new Error("El archivo no contiene un PDF válido.");
  return file.slice(0, file.size, "application/pdf");
}
