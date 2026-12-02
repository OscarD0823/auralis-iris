import { MAX_PAGES, makePage, rotatePage, validQuad, fullFrame, isFullFrame, detectEdges, orientedPage, renderScan, jpeg, newId } from "./scan.js";
import { openLibrary, readScans, saveScan, deleteScan } from "./store.js";
import { setupPair } from "./pair.js";
import { exportImages, exportPdf } from "./export.js";
import { android, exportAndroidFile } from "./android.js";
import { importedPdf, importedTitle, importKind, isPdfOnly } from "./documents.js";
import { pdfCover, setupPdfPreview } from "./pdf-preview.js";

const $ = (selector) => document.querySelector(selector);
const pageDialog = $("#page-dialog");
const cameraDialog = $("#camera-dialog");
const video = $("#camera-video");
const nameInput = $("#doc-name");
const pagesList = $("#pages");
const libraryView = $("#library-view");
const editorView = $("#editor-view");
const librarySearch = $("#library-search");
const importDialog = $("#import-dialog");
const documentFiles = $("#document-files");
const dateFormat = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short" });
const sizeFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });
const thumbURLs = new Map();
const coverURLs = new Map();
const connectLabel = android ? "Conectar dispositivos" : "Conectar celular";

function emptyScan() {
  return { id: newId(), title: "Escaneo sin título", pages: [], pdf: null, profile: "balanced", updated: 0 };
}

let scans = [];
let current = emptyScan();
let editing;
let camera;
let cameraRequest = 0;
let previewURL;
let connected = false;
let guest = false;
let busy = false;
let queue = Promise.resolve();
let installPrompt;
let exportController;
let libraryScroll = 0;
let importedReady = false;

const library = openLibrary();
const pairing = setupPair({ receive: receiveFile, onChange: connectionChanged });
const openPdfPreview = setupPdfPreview();

function notice(message, error = false) {
  const status = $("#status");
  status.hidden = !message;
  status.textContent = message;
  status.classList.toggle("error", error);
}

function serialized(work) {
  const operation = queue.then(work);
  queue = operation.catch(() => {});
  return operation;
}

function foreground(work) {
  return async () => {
    if (busy) return;
    busy = true;
    setControls();
    try {
      await work();
    } catch (error) {
      notice(error.name === "QuotaExceededError" ? "El navegador se quedó sin espacio. Descarga tus PDF y libera espacio en la biblioteca." : error.message || "Ocurrió un error.", true);
    } finally {
      busy = false;
      setControls();
      importAndroidShares();
    }
  };
}

function pageText(count) {
  return count + (count === 1 ? " página" : " páginas");
}

function sizeText(bytes) {
  return bytes < 1048576 ? sizeFormat.format(bytes / 1024) + " KB" : sizeFormat.format(bytes / 1048576) + " MB";
}

function displayTitle(title) {
  return title.trim().slice(0, 120) || "Escaneo sin título";
}

function fileName(title, extension = "pdf", suffix = "") {
  return (displayTitle(title).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/g, "") || "Escaneo") + suffix + "." + extension;
}

function create(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function control(label, symbol, action) {
  const button = create("button", "icon-button", symbol);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", action);
  return button;
}

function selectScan(scan) {
  const changed = current.id !== scan.id;
  current = scan;
  try {
    localStorage.setItem("iris-active", scan.id);
  } catch {
    // The library still works if the browser blocks this preference.
  }
  render(changed);
}

function showLibrary(resetScroll = false) {
  editorView.hidden = true;
  libraryView.hidden = false;
  renderLibrary();
  $("#library-title").focus({ preventScroll: true });
  window.scrollTo(0, resetScroll ? 0 : libraryScroll);
}

function showEditor(scroll = true) {
  if (!libraryView.hidden) libraryScroll = window.scrollY;
  libraryView.hidden = true;
  editorView.hidden = false;
  if (scroll) {
    $("#back-library").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

async function reloadLibrary() {
  scans = (await readScans(await library)).sort((a, b) => b.updated - a.updated);
}

async function libraryWrite(work) {
  try {
    await work();
  } catch (error) {
    if (error.name === "LibraryConflict") {
      await reloadLibrary();
      selectScan(scans.find((scan) => scan.id === current.id) ?? scans[0] ?? emptyScan());
    }
    throw error;
  }
}

async function commit(scan, select = true) {
  const stored = { ...scan, updated: Date.now(), revision: newId() };
  await libraryWrite(async () => saveScan(await library, stored, scan.revision));
  scans = [stored, ...scans.filter((item) => item.id !== stored.id)];
  if (select) selectScan(stored);
  return stored;
}

function pdfKind(scan) {
  return scan.imported ? "PDF importado" : "PDF recibido";
}

function changeDraft(scan, changes) {
  return { ...scan, ...changes, pdfStale: Boolean(scan.pdf) && !isPdfOnly(scan) };
}

function searchable(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es");
}

function releaseThumbnails(cache, live) {
  for (const [id, saved] of cache) {
    if (!live.has(id)) {
      URL.revokeObjectURL(saved.url);
      cache.delete(id);
    }
  }
}

function thumbnail(cache, id, blob) {
  let saved = cache.get(id);
  if (saved?.blob !== blob) {
    if (saved) URL.revokeObjectURL(saved.url);
    saved = { blob, url: URL.createObjectURL(blob) };
    cache.set(id, saved);
  }
  const image = create("img");
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.src = saved.url;
  return image;
}

function renderLibrary() {
  const existing = new Set(scans.map((scan) => scan.id));
  releaseThumbnails(coverURLs, existing);
  if (libraryView.hidden) return;
  const query = searchable(librarySearch.value.trim());
  const visible = query ? scans.filter((scan) => searchable(scan.title).includes(query)) : scans;
  const list = $("#library");
  const fragment = document.createDocumentFragment();
  const count = scans.length + (scans.length === 1 ? " documento" : " documentos");
  $("#library-count").textContent = query ? visible.length + " de " + count : count;
  $("#library-search-field").hidden = !scans.length && !query;
  $("#library-empty").hidden = visible.length > 0;
  $("#library-empty-title").textContent = query ? "No hay coincidencias" : "Tu biblioteca está vacía";
  $("#library-empty-help").textContent = query ? "Prueba con otro nombre." : "Crea un escaneo o importa tus archivos guardados.";
  for (const scan of visible) {
    const item = create("li");
    const entry = create("button", "library-entry");
    entry.type = "button";
    entry.disabled = busy;
    const cover = create("span", "library-cover");
    cover.setAttribute("aria-hidden", "true");
    const blob = scan.pages[0]?.thumb ?? scan.pages[0]?.blob ?? scan.pdfThumb;
    if (blob) cover.append(thumbnail(coverURLs, scan.id, blob));
    else cover.dataset.placeholder = scan.pdf ? "PDF" : "IRIS";
    if (scan.pdf && blob) cover.append(create("span", "library-card-type", "PDF"));
    const details = create("span", "library-details");
    const pages = scan.pages.length || scan.pdfPages;
    const info = pages ? pageText(pages) : (isPdfOnly(scan) ? pdfKind(scan) : "Sin páginas");
    details.append(create("strong", "", scan.title), create("span", "", info + " · " + dateFormat.format(scan.updated)));
    entry.append(cover, details);
    entry.addEventListener("click", () => {
      if (busy) return;
      serialized(() => {
        const selected = scans.find((item) => item.id === scan.id);
        if (!selected) return;
        selectScan(selected);
        notice("");
        showEditor();
        if (isPdfOnly(selected)) void openPdfPreview(selected);
      }).catch((error) => notice(error.message, true));
    });
    item.append(entry);
    fragment.append(item);
  }
  list.replaceChildren(fragment);
}

function renderPages() {
  releaseThumbnails(thumbURLs, new Set(current.pages.map((page) => page.id)));
  pagesList.replaceChildren();
  current.pages.forEach((page, index) => {
    const item = create("li", "page-card");
    const adjust = create("button", "page-thumb");
    adjust.type = "button";
    adjust.setAttribute("aria-label", "Ajustar página " + (index + 1));
    const image = thumbnail(thumbURLs, page.id, page.thumb ?? page.blob);
    adjust.append(image, create("span", "", "Página " + (index + 1)));
    adjust.addEventListener("click", () => openPage(page.id).catch((error) => notice(error.message, true)));
    const actions = create("div", "page-actions");
    const before = control("Mover página " + (index + 1) + " hacia el inicio", "↑", changePage(page.id, -1));
    const after = control("Mover página " + (index + 1) + " hacia el final", "↓", changePage(page.id, 1));
    const saveImage = control("Descargar página " + (index + 1) + " como JPG", "JPG", downloadImages(page.id));
    saveImage.classList.add("jpg-action");
    before.dataset.boundary = String(index === 0);
    after.dataset.boundary = String(index === current.pages.length - 1);
    actions.append(before, after, saveImage, control("Quitar página " + (index + 1), "×", changePage(page.id, 0)));
    item.append(adjust, actions);
    pagesList.append(item);
  });
}

function setControls() {
  const pdfOnly = isPdfOnly(current);
  const count = current.pages.length;
  $("#take-photo").disabled = busy || count >= MAX_PAGES;
  $("#import").disabled = busy || count >= MAX_PAGES;
  $("#generate").disabled = busy || count === 0;
  $("#new-doc").disabled = busy;
  $("#import-documents").disabled = busy;
  $("#back-library").disabled = busy;
  $("#download-images").disabled = busy || count === 0;
  $("#delete-doc").disabled = busy;
  $("#download").disabled = busy;
  $("#open-pdf").disabled = busy;
  $("#share").disabled = busy;
  $("#send-pdf").disabled = busy;
  $("#send-pdf").hidden = !connected;
  $("#send-page").disabled = busy;
  $("#send-page").hidden = !connected;
  nameInput.disabled = busy;
  $("#profile").disabled = busy || pdfOnly;
  document.querySelectorAll(".library-entry, .pages button").forEach((button) => {
    button.disabled = busy || button.dataset.boundary === "true";
  });
}

function render(updateTitle = false) {
  const pdfOnly = isPdfOnly(current);
  if (updateTitle || document.activeElement !== nameInput) nameInput.value = current.updated ? current.title : "";
  $("#page-count").textContent = pdfOnly
    ? (current.pdfPages ? pageText(current.pdfPages) : pdfKind(current))
    : pageText(current.pages.length);
  $("#profile").value = current.profile;
  $("#capture-actions").hidden = pdfOnly;
  $("#capture-help").hidden = pdfOnly;
  $("#pdf-controls").hidden = pdfOnly;
  $("#empty-pages").hidden = pdfOnly || current.pages.length > 0;
  $("#generate").textContent = current.pdfStale ? "Actualizar PDF" : "Generar PDF";
  $("#pdf-result").hidden = !current.pdf;
  $("#pdf-label").textContent = current.pdfStale ? "PDF guardado · versión anterior" : "PDF guardado";
  if (current.pdf) $("#pdf-size").textContent = sizeText(current.pdf.size);
  $("#download-images").hidden = current.pages.length === 0;
  $("#download-images").textContent = current.pages.length > 1 ? "Descargar JPG (ZIP)" : "Descargar JPG";
  $("#delete-doc").hidden = !current.updated;
  renderLibrary();
  renderPages();
  setControls();
}

function changePage(id, offset) {
  return foreground(() => serialized(async () => {
    const pages = [...current.pages];
    const index = pages.findIndex((page) => page.id === id);
    if (index < 0 || index + offset < 0 || index + offset >= pages.length) return;
    if (offset === 0 && !confirm("¿Quitar esta página del documento?")) return;
    const [page] = pages.splice(index, 1);
    if (offset !== 0) pages.splice(index + offset, 0, page);
    await commit(changeDraft(current, { pages }));
  }));
}

function writableScan() {
  return isPdfOnly(current) ? emptyScan() : current;
}

async function addFiles(files) {
  const added = [];
  let warning = "";
  for (const file of files) {
    try {
      const page = await makePage(file);
      const saved = await serialized(async () => {
        const scan = writableScan();
        if (scan.pages.length >= MAX_PAGES) return false;
        await commit(changeDraft(scan, { pages: [...scan.pages, page] }));
        return true;
      });
      if (!saved) {
        warning = "Este documento admite hasta 60 páginas. Crea otro para seguir escaneando.";
        break;
      }
      added.push(page);
    } catch (error) {
      warning = error.name === "QuotaExceededError" ? "El navegador se quedó sin espacio." : error.message;
    }
  }
  if (added.length) navigator.storage?.persist?.().catch(() => {});
  const cropped = added.filter((page) => !isFullFrame(page.quad)).length;
  const cropNotice = cropped ? "Recorte automático en " + pageText(cropped) + "." : "";
  if (guest && connected && added.length) {
    for (const [index, page] of added.entries()) {
      notice("Enviando " + (index + 1) + " de " + added.length + "…");
      try {
        await pairing.send(page.blob, current.title, page.id, page.quad);
      } catch (error) {
        notice("Las páginas están en la biblioteca de este dispositivo. " + error.message, true);
        return;
      }
    }
    const sent = added.length === 1 ? "Página guardada y enviada." : pageText(added.length) + " guardadas y enviadas.";
    notice([sent, cropNotice, warning].filter(Boolean).join(" "), Boolean(warning));
  } else {
    const saved = added.length === 1 ? "Página guardada." : pageText(added.length) + " guardadas.";
    notice([added.length ? saved : "", cropNotice, warning].filter(Boolean).join(" "), Boolean(warning));
  }
}

async function importDocuments(inputs, readFile = (file) => file, rejected = 0) {
  if (!inputs.length && !rejected) return;
  librarySearch.value = "";
  showLibrary(true);
  let saved = 0;
  let title;
  let pages = [];
  let failure = rejected ? "Android no pudo leer algún archivo compartido." : "";

  async function save(scan) {
    await serialized(() => commit({ ...emptyScan(), imported: true, ...scan }, false));
    saved++;
  }

  function skip(count, error) {
    rejected += count;
    failure ||= error.name === "QuotaExceededError" ? "El dispositivo se quedó sin espacio." : error.message;
  }

  async function saveImages() {
    if (!pages.length) return;
    const group = pages;
    pages = [];
    try {
      await save({ title, pages: group });
    } catch (error) {
      skip(group.length, error);
    }
  }

  for (const [index, input] of inputs.entries()) {
    notice("Importando archivo " + (index + 1) + " de " + inputs.length + "…");
    try {
      const kind = importKind(input);
      if (!kind) throw new Error("Elige archivos PDF o imágenes compatibles.");
      const file = await readFile(input);
      if (kind === "pdf") {
        const pdf = await importedPdf(file);
        await save({ title: importedTitle(file.name), pdf, ...await pdfCover(pdf) });
      } else {
        const page = await makePage(file, newId(), fullFrame());
        if (!pages.length) title = importedTitle(file.name);
        pages.push(page);
        if (pages.length === MAX_PAGES) await saveImages();
      }
    } catch (error) {
      skip(1, error);
    }
  }
  await saveImages();
  renderLibrary();
  if (saved) navigator.storage?.persist?.().catch(() => {});
  const summary = saved === 1 ? "1 documento importado." : saved + " documentos importados.";
  const skipped = rejected === 1 ? "1 archivo omitido." : rejected + " archivos omitidos.";
  notice(rejected ? [summary, skipped, failure].filter(Boolean).join(" ") : summary, Boolean(rejected));
}

function importAndroidShares() {
  if (!android || !importedReady || busy || document.querySelector("dialog[open]")) return;
  const batch = android.takeImports();
  if (!batch) return;
  const { entries, skipped } = JSON.parse(batch);
  void foreground(async () => {
    try {
      await importDocuments(entries, async ({ id, name, type }) => {
        const response = await fetch("./__iris_import/" + encodeURIComponent(id), { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error("No se pudo leer el archivo compartido.");
        return new File([await response.blob()], name, { type });
      }, skipped);
    } finally {
      android.finishImports();
    }
  })();
}

async function receiveFile(blob, title, id, quad) {
  const cover = blob.type === "application/pdf" ? await pdfCover(blob) : {};
  return serialized(async () => {
    if (scans.some((scan) => scan.id === id || scan.pages.some((page) => page.id === id))) return;
    if (blob.type === "application/pdf") {
      const scan = { ...emptyScan(), id, title: displayTitle(title), pdf: blob, ...cover };
      await commit(scan, false);
      renderLibrary();
      notice("PDF recibido. Ábrelo desde Mis documentos.");
      return;
    }
    const page = await makePage(blob, id, quad);
    let scan = writableScan();
    if (scan.pages.length >= MAX_PAGES) scan = { ...emptyScan(), title: displayTitle(title) };
    if (!scan.updated) scan = { ...scan, title: displayTitle(title) };
    await commit(changeDraft(scan, { pages: [...scan.pages, page] }));
    notice(isFullFrame(page.quad) ? "Página recibida y guardada." : "Página recibida y guardada con el recorte aplicado.");
  });
}

function connectionChanged(online, isGuest) {
  connected = online;
  guest = isGuest;
  $("#pair span").textContent = online ? "Dispositivo vinculado" : connectLabel;
  $("#take-photo span").textContent = online && isGuest ? "Tomar foto y enviar" : "Tomar foto";
  const banner = $("#connection-banner");
  banner.hidden = !online;
  banner.textContent = isGuest
    ? "Cámara vinculada. Cada foto se guarda aquí y se envía al otro dispositivo."
    : "Dispositivo vinculado. Las páginas recibidas aparecerán en Mis documentos.";
  setControls();
}

function drawCorners() {
  $("#crop-outline").setAttribute("points", editing.page.quad.map(([x, y]) => (100 * x) + "," + (100 * y)).join(" "));
  pageDialog.querySelectorAll(".corner").forEach((corner, index) => {
    const [x, y] = editing.page.quad[index];
    corner.style.left = (100 * x) + "%";
    corner.style.top = (100 * y) + "%";
  });
}

async function drawPreview() {
  const requested = editing.page;
  const blob = await jpeg(await orientedPage(requested, 900), .9);
  if (editing?.page.turns !== requested.turns || editing.page.id !== requested.id) return;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = URL.createObjectURL(blob);
  $("#crop-preview").src = previewURL;
  drawCorners();
}

async function openPage(id) {
  if (busy || pageDialog.open) return;
  const page = current.pages.find((item) => item.id === id);
  if (!page) return;
  editing = { scanId: current.id, page };
  $("#filter").value = page.filter;
  $("#crop-hint").hidden = true;
  pageDialog.showModal();
  await drawPreview();
}

function moveCorner(index, x, y) {
  const quad = [...editing.page.quad];
  quad[index] = [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  if (validQuad(quad)) {
    editing.page = { ...editing.page, quad };
    drawCorners();
  }
}

pageDialog.querySelectorAll(".corner").forEach((corner, index) => {
  corner.addEventListener("pointerdown", (event) => corner.setPointerCapture(event.pointerId));
  corner.addEventListener("pointermove", (event) => {
    if (!corner.hasPointerCapture(event.pointerId)) return;
    const bounds = $("#crop-surface").getBoundingClientRect();
    moveCorner(index, (event.clientX - bounds.left) / bounds.width, (event.clientY - bounds.top) / bounds.height);
  });
  corner.addEventListener("keydown", (event) => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const [x, y] = editing.page.quad[index];
    const step = event.shiftKey ? .05 : .01;
    moveCorner(index, x + direction[0] * step, y + direction[1] * step);
  });
});

$("#rotate").addEventListener("click", () => {
  editing.page = rotatePage(editing.page);
  drawPreview().catch((error) => notice(error.message, true));
});
$("#reset-crop").addEventListener("click", () => {
  editing.page = { ...editing.page, quad: fullFrame() };
  $("#crop-hint").hidden = true;
  drawCorners();
});
$("#auto-crop").addEventListener("click", async () => {
  const requested = editing.page;
  const message = $("#crop-hint");
  try {
    const quad = await detectEdges(requested);
    if (editing?.page !== requested) return;
    if (quad) {
      editing.page = { ...requested, quad };
      drawCorners();
    }
    message.textContent = quad ? "Revisa las esquinas sugeridas antes de guardar." : "No se distinguieron los bordes. Puedes ajustarlos a mano.";
  } catch {
    message.textContent = "No se pudo analizar la imagen. Puedes ajustar las esquinas a mano.";
  }
  message.hidden = false;
});

$("#apply-page").addEventListener("click", foreground(async () => {
  const { scanId, page } = editing;
  const adjusted = { ...page, filter: $("#filter").value };
  pageDialog.close();
  adjusted.thumb = await jpeg(await renderScan(adjusted, 360), .78);
  await serialized(async () => {
    const scan = scans.find((item) => item.id === scanId);
    if (!scan) return;
    const pages = scan.pages.map((item) => item.id === adjusted.id ? adjusted : item);
    await commit(changeDraft(scan, { pages }), current.id === scanId);
  });
  notice("Ajustes de la página guardados.");
}));

$("#send-page").addEventListener("click", foreground(async () => {
  const page = { ...editing.page, filter: $("#filter").value };
  const title = current.title;
  pageDialog.close();
  const blob = await jpeg(await renderScan(page, 2480), .88);
  await pairing.send(blob, title, undefined, fullFrame());
  notice("Página enviada y guardada en el otro dispositivo.");
}));

pageDialog.addEventListener("close", () => {
  editing = undefined;
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = undefined;
  $("#crop-preview").removeAttribute("src");
});

async function openCamera() {
  if (android || !navigator.mediaDevices?.getUserMedia || matchMedia("(pointer: coarse)").matches || guest) {
    $("#camera-file").click();
    return;
  }
  const request = ++cameraRequest;
  cameraDialog.showModal();
  $("#capture").disabled = true;
  $("#camera-hint").textContent = "Esperando acceso a la cámara…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (!cameraDialog.open || request !== cameraRequest) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    camera = stream;
    video.srcObject = stream;
    await video.play();
    $("#capture").disabled = false;
    $("#camera-hint").textContent = "Deja visibles las cuatro esquinas de la hoja.";
  } catch {
    $("#camera-hint").textContent = "No se pudo abrir la cámara. Revisa el permiso o cierra esta ventana e importa una foto.";
  }
}

$("#capture").addEventListener("click", foreground(async () => {
  if (!video.videoWidth) return;
  const canvas = create("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  cameraDialog.close();
  await addFiles([await jpeg(canvas, .94)]);
}));
cameraDialog.addEventListener("close", () => {
  cameraRequest++;
  camera?.getTracks().forEach((track) => track.stop());
  camera = undefined;
  video.srcObject = null;
});

$("#take-photo").addEventListener("click", openCamera);
$("#import").addEventListener("click", () => $("#image-files").click());
for (const id of ["#camera-file", "#image-files"]) {
  const input = $(id);
  input.addEventListener("change", foreground(async () => {
    const files = Array.from(input.files);
    input.value = "";
    await addFiles(files);
  }));
}

librarySearch.addEventListener("input", renderLibrary);
$("#back-library").addEventListener("click", () => showLibrary());
$("#library-home").addEventListener("click", (event) => {
  event.preventDefault();
  if (!busy) showLibrary();
});
$("#import-documents").addEventListener("click", () => importDialog.showModal());
$("#pick-documents").addEventListener("click", () => documentFiles.click());
documentFiles.addEventListener("change", foreground(async () => {
  const files = Array.from(documentFiles.files);
  documentFiles.value = "";
  if (!files.length) return;
  importDialog.close();
  await importDocuments(files);
}));
$("#open-pdf").addEventListener("click", () => void openPdfPreview(current));

$("#new-doc").addEventListener("click", foreground(() => serialized(() => {
  selectScan(emptyScan());
  notice("");
  showEditor();
})));

$("#delete-doc").addEventListener("click", foreground(() => serialized(async () => {
  if (!current.updated || !confirm("¿Eliminar este documento de la biblioteca de este dispositivo?")) return;
  await libraryWrite(async () => deleteScan(await library, current));
  scans = scans.filter((item) => item.id !== current.id);
  selectScan(scans[0] ?? emptyScan());
  showLibrary();
  notice("Documento eliminado.");
})));

nameInput.addEventListener("change", () => {
  const title = displayTitle(nameInput.value);
  serialized(async () => {
    if (current.title !== title) await commit(changeDraft(current, { title }));
  }).catch((error) => notice(error.message, true));
});

$("#profile").addEventListener("change", (event) => {
  const profile = event.target.value;
  serialized(async () => {
    if (current.profile !== profile) await commit(changeDraft(current, { profile }));
  }).catch((error) => notice(error.message, true));
});

const exportJob = $("#export-job");
const exportLabel = $("#export-label");
const exportProgress = $("#export-progress");
const cancelExport = $("#cancel-export");

cancelExport.addEventListener("click", () => exportController?.abort());
async function withExportProgress(count, format, run) {
  exportController = new AbortController();
  const { signal } = exportController;
  cancelExport.disabled = false;
  exportLabel.textContent = "Preparando " + format + "…";
  exportProgress.max = count;
  exportProgress.removeAttribute("value");
  exportJob.hidden = false;
  notice("");
  const progress = (page) => {
    exportProgress.value = page - 1;
    exportLabel.textContent = "Procesando página " + page + " de " + count + "…";
  };
  const finishing = (message) => {
    signal.throwIfAborted();
    cancelExport.disabled = true;
    exportLabel.textContent = message;
    exportProgress.value = count;
  };
  try {
    await run(signal, progress, finishing);
  } catch (error) {
    if (error.name !== "AbortError") throw error;
    notice("Exportación cancelada. Las páginas siguen en la biblioteca.");
  } finally {
    exportController = undefined;
    exportJob.hidden = true;
  }
}

$("#generate").addEventListener("click", foreground(async () => {
  const snapshot = await serialized(() => current);
  if (!snapshot.pages.length) return;
  await withExportProgress(snapshot.pages.length, "PDF", async (signal, progress, finishing) => {
    const pdf = await exportPdf(snapshot, progress, signal);
    finishing("Guardando PDF…");
    const stored = await serialized(() => {
      const latest = scans.find((scan) => scan.id === snapshot.id);
      if (!latest) throw new Error("Este documento ya no está en la biblioteca.");
      return commit({ ...latest, pdf, pdfStale: latest.revision !== snapshot.revision }, current.id === latest.id);
    });
    const suffix = stored.pdfStale ? ". El documento recibió cambios durante la exportación." : "";
    notice("PDF optimizado y guardado · " + sizeText(pdf.size) + suffix);
  });
}));

function download(blob, filename) {
  if (android) return exportAndroidFile(blob, filename);
  const url = URL.createObjectURL(blob);
  const link = create("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

$("#download").addEventListener("click", foreground(async () => {
  if (await download(current.pdf, fileName(current.title)) && android) notice("PDF guardado.");
}));

function downloadImages(pageId) {
  return foreground(async () => {
    const { title, pages } = await serialized(() => current);
    const index = pageId ? pages.findIndex((page) => page.id === pageId) : -1;
    if ((pageId && index < 0) || !pages.length) return;
    const selected = pageId ? [pages[index]] : pages;
    const multiple = selected.length > 1;
    const suffix = pageId && pages.length > 1 ? " - " + String(index + 1).padStart(2, "0") : "";
    await withExportProgress(selected.length, multiple ? "imágenes JPG" : "JPG", async (signal, progress, finishing) => {
      const file = await exportImages(selected, progress, signal);
      finishing("Preparando descarga…");
      if (await download(file, fileName(title, multiple ? "zip" : "jpg", suffix))) {
        notice(multiple ? "ZIP listo con " + selected.length + " imágenes JPG." : "Imagen JPG lista.");
      }
    });
  });
}

$("#download-images").addEventListener("click", downloadImages());
$("#share").addEventListener("click", foreground(async () => {
  const file = new File([current.pdf], fileName(current.title), { type: "application/pdf" });
  if (android) {
    await exportAndroidFile(file, file.name, true);
    return;
  }
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    download(file, file.name);
    notice("PDF descargado. Puedes enviarlo desde el menú Compartir o el asistente Bluetooth del sistema.");
  } catch (error) {
    if (error.name !== "AbortError") notice("El sistema no pudo compartir el PDF. Descárgalo para enviarlo.", true);
  }
}));

$("#send-pdf").addEventListener("click", foreground(async () => {
  await pairing.send(current.pdf, current.title);
  notice("PDF enviado y guardado en el otro dispositivo.");
}));

document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
});

$("#install").addEventListener("click", async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = undefined;
    await prompt.prompt();
  } else $("#install-dialog").showModal();
});
if (android || matchMedia("(display-mode: standalone)").matches || navigator.standalone) $("#install").hidden = true;
if (android) {
  $("#pair span").textContent = connectLabel;
  $("#import-android-help").hidden = false;
  $("#import-web-help").hidden = true;
  window.irisBack = () => {
    if (busy) return true;
    if (editorView.hidden) return false;
    showLibrary();
    return true;
  };
  window.addEventListener("iris-android-import", importAndroidShares);
  document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("close", importAndroidShares));
}
if (!android && isSecureContext && "serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});

serialized(async () => {
  await reloadLibrary();
  let saved;
  try {
    saved = localStorage.getItem("iris-active");
  } catch {
    // Fall back to the most recent scan.
  }
  selectScan(scans.find((scan) => scan.id === saved) ?? scans[0] ?? current);
  importedReady = true;
  importAndroidShares();
}).catch(() => notice("El navegador bloqueó la biblioteca local. Habilita el almacenamiento para poder escanear.", true));
