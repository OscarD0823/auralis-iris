import { jpeg } from "./scan.js";

const assets = new URL("./vendor/pdfjs/", import.meta.url);

async function readPdf(blob, signal) {
  const { getDocument, GlobalWorkerOptions } = await import("./vendor/pdfjs/pdf.min.mjs");
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", assets).href;
  const task = getDocument({
    data,
    cMapUrl: new URL("cmaps/", assets).href,
    standardFontDataUrl: new URL("standard_fonts/", assets).href,
    wasmUrl: new URL("decoders/", assets).href,
    disableWorkerRendering: true,
    useWasm: false,
    maxImageSize: 48_000_000,
    verbosity: 0
  });
  const destroy = () => task.destroy().catch(() => {});
  signal.addEventListener("abort", destroy, { once: true });
  try {
    const pdf = await task.promise;
    signal.throwIfAborted();
    return { pdf, destroy };
  } catch (error) {
    await destroy();
    throw error;
  } finally {
    signal.removeEventListener("abort", destroy);
  }
}

async function pageImage(pdf, number, edge, signal) {
  signal.throwIfAborted();
  const page = await pdf.getPage(number);
  signal.throwIfAborted();
  const unit = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: edge / Math.max(unit.width, unit.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const render = page.render({ canvas, viewport, background: "#fff", annotationMode: 0 });
  const cancel = () => render.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await render.promise;
    signal.throwIfAborted();
    return await jpeg(canvas, edge > 400 ? .9 : .79);
  } finally {
    signal.removeEventListener("abort", cancel);
    canvas.width = canvas.height = 1;
    page.cleanup();
  }
}

export async function pdfCover(blob) {
  const signal = AbortSignal.timeout(12_000);
  let loaded;
  try {
    loaded = await readPdf(blob, signal);
    const pdfPages = loaded.pdf.numPages;
    const pdfThumb = await pageImage(loaded.pdf, 1, 320, signal).catch(() => undefined);
    return { pdfPages, pdfThumb };
  } catch {
    // Files that require a password or cannot be previewed can still be saved and opened elsewhere.
    return {};
  } finally {
    await loaded?.destroy();
  }
}

export function setupPdfPreview() {
  const dialog = document.querySelector("#pdf-dialog");
  const title = document.querySelector("#pdf-view-title");
  const image = document.querySelector("#pdf-preview-image");
  const status = document.querySelector("#pdf-view-status");
  const navigation = document.querySelector("#pdf-navigation");
  const position = document.querySelector("#pdf-position");
  const previous = document.querySelector("#pdf-previous");
  const next = document.querySelector("#pdf-next");
  let session;
  let imageURL;

  function reset() {
    session?.controller.abort();
    void session?.loaded?.destroy();
    session = undefined;
    if (imageURL) URL.revokeObjectURL(imageURL);
    imageURL = undefined;
    image.removeAttribute("src");
    image.hidden = true;
    navigation.hidden = true;
    status.textContent = "";
  }

  async function showPage(active, number) {
    const { loaded, controller: { signal } } = active;
    previous.disabled = next.disabled = true;
    status.textContent = "Cargando página " + number + "…";
    try {
      const blob = await pageImage(loaded.pdf, number, 1650, signal);
      if (signal.aborted) return;
      if (imageURL) URL.revokeObjectURL(imageURL);
      imageURL = URL.createObjectURL(blob);
      image.src = imageURL;
      image.alt = "Página " + number;
      image.hidden = false;
      image.parentElement.scrollTop = 0;
      active.page = number;
      position.textContent = number + " / " + loaded.pdf.numPages;
      navigation.hidden = loaded.pdf.numPages < 2;
      status.textContent = "";
    } catch {
      if (!signal.aborted) status.textContent = "No se pudo mostrar esta página. Puedes descargar el PDF.";
    } finally {
      if (!signal.aborted) {
        previous.disabled = active.page <= 1;
        next.disabled = active.page >= loaded.pdf.numPages;
      }
    }
  }

  previous.addEventListener("click", () => showPage(session, session.page - 1));
  next.addEventListener("click", () => showPage(session, session.page + 1));
  dialog.addEventListener("close", reset);

  return async function open(scan) {
    if (!scan.pdf || dialog.open) return;
    reset();
    const active = { controller: new AbortController(), page: 1 };
    session = active;
    title.textContent = scan.title;
    status.textContent = "Abriendo PDF…";
    dialog.showModal();
    const signal = AbortSignal.any([active.controller.signal, AbortSignal.timeout(20_000)]);
    try {
      const loaded = await readPdf(scan.pdf, signal);
      if (signal.aborted) {
        await loaded.destroy();
        return;
      }
      active.loaded = loaded;
      await showPage(active, 1);
    } catch (error) {
      if (active.controller.signal.aborted) return;
      status.textContent = error.name === "PasswordException"
        ? "Este PDF está protegido con contraseña. Descárgalo para abrirlo con tu visor."
        : "No se pudo abrir la vista previa. Puedes descargar el PDF.";
    }
  };
}
