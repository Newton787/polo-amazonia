const LIBRARIES = [
  {
    name: "html2canvas",
    url: "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
    integrity: "sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H",
  },
  {
    name: "PDFLib",
    url: "https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js",
    integrity: "sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI",
  },
];

const WEB_MERCATOR_WKT = 'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator_Auxiliary_Sphere"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],PARAMETER["Standard_Parallel_1",0.0],PARAMETER["Auxiliary_Sphere_Type",0.0],UNIT["Meter",1.0]]';
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const LAYOUT_WIDTH = 1200;

export function renderCanvasForExport(layer, targetMap, paneName, scale) {
  const copy = Object.create(layer);
  copy.map = targetMap;
  copy.exportScale = scale;
  copy.canvas = document.createElement("canvas");
  copy.canvas.className = layer.canvas.className;
  copy.canvas.style.cssText = layer.canvas.style.cssText;
  targetMap.getPane(paneName).append(copy.canvas);
  copy.draw();
}

function loadLibrary({ name, url, integrity }) {
  if (window[name]) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.integrity = integrity;
    script.crossOrigin = "anonymous";
    script.onload = () => window[name] ? resolve() : reject(new Error(`Biblioteca ${name} indisponível.`));
    script.onerror = () => reject(new Error(`Não foi possível carregar ${name}. Verifique a conexão.`));
    document.head.append(script);
  });
}

function isDisplayed(element, stop) {
  for (let node = element; node && node !== stop; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
  }
  return true;
}

function checkMapImages(container) {
  const bounds = container.getBoundingClientRect();
  for (const tile of container.querySelectorAll("img.leaflet-tile")) {
    if (!isDisplayed(tile.parentElement, container)) continue;
    const rect = tile.getBoundingClientRect();
    if (rect.right <= bounds.left || rect.left >= bounds.right || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    if (!tile.complete || !tile.naturalWidth) throw new Error("Há imagens do mapa carregando ou indisponíveis. Aguarde ou tente novamente.");
    if (new URL(tile.currentSrc || tile.src, location.href).origin !== location.origin && tile.crossOrigin !== "anonymous") {
      throw new Error("Uma camada visível não permite captura segura. Oculte-a e tente novamente.");
    }
  }
  for (const canvas of container.querySelectorAll("canvas")) {
    if (!canvas.width || !canvas.height || !isDisplayed(canvas, container)) continue;
    try {
      canvas.getContext("2d").getImageData(0, 0, 1, 1);
    } catch (error) {
      console.error("Não foi possível ler uma camada do mapa.", error);
      throw new Error("Uma camada visível impede a captura. Oculte-a e tente novamente.");
    }
  }
}

function checkLegendImages() {
  const content = document.getElementById("map-legend-content");
  for (const image of content.querySelectorAll("img")) {
    if (!isDisplayed(image, content) || image.closest(".polo-legend__info")) continue;
    if (!image.complete || !image.naturalWidth) {
      throw new Error("A imagem da legenda está carregando ou indisponível. Aguarde ou tente novamente.");
    }
    if (new URL(image.currentSrc || image.src, location.href).origin !== location.origin && image.crossOrigin !== "anonymous") {
      throw new Error("A imagem da legenda não permite captura segura.");
    }
  }
}

function buttonText(button) {
  return button ? [...button.childNodes].map((node) => node.nodeName === "BR" ? " " : node.textContent)
    .join("").replace(/\s+/g, " ").trim() : "";
}

export function prepareGeoPdfLibraries() {
  return Promise.all(LIBRARIES.map(loadLibrary));
}

export function loadLogo() {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Não foi possível carregar a marca POLO para o PDF."));
    image.src = new URL("../img/polo-amazonia-logo.png", import.meta.url).href;
  });
}

function headerCanvas(title, subtitle, logo) {
  const canvas = document.createElement("canvas");
  canvas.width = LAYOUT_WIDTH;
  canvas.height = 140;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#ad0000";
  context.fillRect(0, 20, canvas.width, 98);
  context.fillStyle = "#ffffff";
  context.fillRect(900, 12, 236, 114);
  context.drawImage(logo, 906, 15, 224, 106);
  context.textBaseline = "top";
  context.font = "42px sans-serif";
  context.fillText(title, 50, 30, 815);
  if (subtitle) {
    context.font = "29px sans-serif";
    context.fillText(subtitle, 50, 78, 815);
  }
  return canvas;
}

function footerCanvas(legend, lines) {
  const canvas = document.createElement("canvas");
  canvas.width = LAYOUT_WIDTH;
  const context = canvas.getContext("2d");
  const padding = 50;
  const fontSize = 18;
  const lineHeight = 23;
  const legendWidth = canvas.width - 2 * padding;
  const legendHeight = legend.height * legendWidth / legend.width;
  context.font = `${fontSize}px sans-serif`;
  const wrapped = [];
  for (const text of lines) {
    let current = "";
    for (const word of text.trim().split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (current && context.measureText(next).width > legendWidth) {
        wrapped.push(current);
        current = word;
      } else current = next;
    }
    if (current) wrapped.push(current);
  }
  canvas.height = Math.ceil(24 + legendHeight + 20 + wrapped.length * lineHeight + 70);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(legend, padding, 12, legendWidth, legendHeight);
  context.fillStyle = "#222222";
  context.font = `${fontSize}px sans-serif`;
  context.textBaseline = "top";
  wrapped.forEach((line, index) => {
    context.fillText(line, padding, 24 + legendHeight + index * lineHeight);
  });
  context.fillStyle = "#b5b5b5";
  context.fillRect(padding, canvas.height - 44, legendWidth, 2);
  context.textAlign = "right";
  context.fillText("1", canvas.width - padding, canvas.height - 34);
  context.fillStyle = "#ad0000";
  context.fillRect(0, canvas.height - 6, canvas.width, 6);
  return canvas;
}

export function canvasBytes(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error("Não foi possível gerar a imagem do mapa.")); return; }
      try { resolve(await blob.arrayBuffer()); } catch (error) { reject(error); }
    }, "image/png");
  });
}

export async function createGeoPdf(PDFLib, mapCanvas, header, footer, northWest, southEast, dpi) {
  const { PDFDocument, PDFName, PDFString } = PDFLib;
  const width = mapCanvas.width;
  const height = mapCanvas.height;
  const headerHeight = header.height * PAGE_WIDTH / header.width;
  const footerHeight = footer.height * PAGE_WIDTH / footer.width;
  const availableHeight = PAGE_HEIGHT - headerHeight - footerHeight;
  if (!width || !height || !header.width || !header.height || !footer.width || !footer.height ||
      width > 14400 || height > 14400) {
    throw new Error("A dimensão do mapa não é compatível com a exportação em PDF.");
  }
  if (availableHeight < 100) throw new Error("A legenda e as informações são grandes demais para caber na página do PDF.");
  if (dpi !== undefined && (!Number.isFinite(dpi) || dpi <= 0)) throw new Error("A resolução do PDF é inválida.");
  const scale = dpi === undefined ? Math.max(PAGE_WIDTH / width, availableHeight / height) : 72 / dpi;
  const mapWidth = width * scale;
  const mapHeight = height * scale;
  if (mapWidth < PAGE_WIDTH - 1e-8 || mapHeight < availableHeight - 1e-8) {
    throw new Error("A imagem do mapa é pequena demais para a resolução solicitada.");
  }
  const mapX = (PAGE_WIDTH - mapWidth) / 2;
  const mapY = footerHeight + (availableHeight - mapHeight) / 2;
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const image = await pdf.embedPng(await canvasBytes(mapCanvas));
  const headerImage = await pdf.embedPng(await canvasBytes(header));
  const footerImage = await pdf.embedPng(await canvasBytes(footer));
  page.drawImage(image, { x: mapX, y: mapY, width: mapWidth, height: mapHeight });
  page.drawImage(headerImage, { x: 0, y: PAGE_HEIGHT - headerHeight, width: PAGE_WIDTH, height: headerHeight });
  page.drawImage(footerImage, { x: 0, y: 0, width: PAGE_WIDTH, height: footerHeight });
  const context = pdf.context;
  const gcs = context.register(context.obj({
    Type: "PROJCS", EPSG: 3857, WKT: PDFString.of(WEB_MERCATOR_WKT),
  }));
  const measure = context.register(context.obj({
    Type: "Measure", Subtype: "GEO", GCS: gcs,
    Bounds: [0, 1, 0, 0, 1, 0, 1, 1],
    LPTS: [0, 1, 0, 0, 1, 0, 1, 1],
    GPTS: [
      northWest.lat, northWest.lng, southEast.lat, northWest.lng,
      southEast.lat, southEast.lng, northWest.lat, southEast.lng,
    ],
  }));
  const viewport = context.register(context.obj({
    Type: "Viewport", Name: PDFString.of("Mapa POLO"),
    BBox: [0, footerHeight, PAGE_WIDTH, footerHeight + availableHeight], Measure: measure,
  }));
  page.node.set(PDFName.of("VP"), context.obj([viewport]));
  pdf.setTitle("POLO Amazônia - mapa georreferenciado");
  return pdf.save({ useObjectStreams: false });
}

export function exportAreaDimensions(size, ratio, widthPoints, heightPoints, dpi) {
  if (![ratio, widthPoints, heightPoints, dpi].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("As dimensões da área de exportação são inválidas.");
  }
  let width = Math.ceil(Math.max(size.x, size.y * ratio));
  let mapHeight = Math.ceil(Math.max(size.y, size.x / ratio));
  const pixelsWide = Math.ceil(widthPoints * dpi / 72) + 1;
  const pixelsHigh = Math.ceil(heightPoints * dpi / 72) + 1;
  const padding = Math.ceil(2 / Math.max(pixelsWide / width, pixelsHigh / mapHeight)) + 2;
  width += padding;
  mapHeight += padding;
  const scale = Math.max(pixelsWide / width, pixelsHigh / mapHeight);
  if (width > 14400 || mapHeight > 14400 || Math.ceil(width * scale) > 14400 ||
      Math.ceil(mapHeight * scale) > 14400) {
    throw new Error("A dimensão do mapa não é compatível com a exportação em PDF.");
  }
  return { width, height: mapHeight, ratio, scale, dpi };
}

function exportDimensions(size, header, footer, dpi) {
  const height = PAGE_HEIGHT - (header.height / header.width + footer.height / footer.width) * PAGE_WIDTH;
  if (height < 100) throw new Error("A legenda e as informações são grandes demais para caber na página do PDF.");
  return exportAreaDimensions(size, PAGE_WIDTH / height, PAGE_WIDTH, height, dpi);
}

function exportBounds(map, size, canvas) {
  const scale = 72 / size.dpi;
  const width = PAGE_WIDTH / scale / size.scale;
  const height = PAGE_WIDTH / size.ratio / scale / size.scale;
  const x = (canvas.width / size.scale - width) / 2;
  const y = (canvas.height / size.scale - height) / 2;
  return {
    northWest: map.containerPointToLatLng([x, y]),
    southEast: map.containerPointToLatLng([x + width, y + height]),
  };
}

async function waitForExportLayers(map, errors) {
  const deadline = Date.now() + 60000;
  let readySince = 0;
  while (Date.now() < deadline) {
    let loading = false;
    map.eachLayer((layer) => {
      if (typeof layer.hasExportError === "function" && layer.hasExportError()) {
        errors.add("Uma camada não carregou completamente na área ampliada.");
      }
      if (typeof layer.isLoading === "function" && layer.isLoading()) loading = true;
    });
    if (errors.size) throw new Error([...errors][0]);
    if (!loading) {
      if (!readySince) readySince = Date.now();
      if (Date.now() - readySince >= 500) return;
    } else readySince = 0;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("O carregamento da área ampliada demorou demais. Tente novamente.");
}

export async function captureExpandedMap(source, size, { omitPopups = false } = {}) {
  const L = window.L;
  const container = document.createElement("div");
  container.id = "geopdf-export-map";
  Object.assign(container.style, {
    position: "fixed", left: "-20000px", top: "0", width: `${size.width}px`,
    height: `${size.height}px`, background: "#0d1117",
  });
  document.body.append(container);
  let target;
  try {
    target = L.map(container, {
      zoomControl: false, attributionControl: true, zoomAnimation: false,
      fadeAnimation: false, markerZoomAnimation: false, zoomSnap: 0,
    }).setView(source.getCenter(), source.getZoom(), { animate: false });
    for (const [name, pane] of Object.entries(source.getPanes())) {
      if (name === "mapPane") continue;
      const copy = target.getPane(name) || target.createPane(name);
      copy.style.cssText = pane.style.cssText;
    }
    const layers = [];
    source.eachLayer((layer) => layers.push(layer));
    const children = new Set(layers.flatMap((layer) =>
      typeof layer.exportChildren === "function" ? layer.exportChildren() : []));
    const errors = new Set();
    const canvasRenderers = new Map();
    for (const layer of layers) {
      if (children.has(layer) || layer instanceof L.LayerGroup || layer instanceof L.Renderer) continue;
      if (omitPopups && layer instanceof L.Popup) continue;
      if (typeof layer.isLoading === "function" && layer.isLoading()) {
        throw new Error("Há camadas carregando. Aguarde antes de exportar.");
      }
      if (typeof layer.hasExportError === "function" && layer.hasExportError()) {
        throw new Error("Uma camada visível está indisponível. Resolva o erro antes de exportar.");
      }
      if (typeof layer.renderForExport === "function") {
        layer.renderForExport(target, size.scale);
        continue;
      }
      if (typeof layer.createExportLayer === "function") {
        layer.createExportLayer(target).addTo(target);
        continue;
      }
      if (layer instanceof L.TileLayer) {
        if (layer instanceof L.TileLayer.WMS) {
          throw new Error("Não é possível exportar a camada WMS selecionada.");
        }
        if (typeof layer._url !== "string" || !layer._url) {
          throw new Error("Uma camada de mosaicos não permite exportação ampliada.");
        }
        const copy = L.tileLayer(layer._url, { ...layer.options });
        copy.on("tileerror", () => errors.add("Não foi possível carregar todos os blocos da área ampliada."));
        copy.addTo(target);
        continue;
      }
      if (layer instanceof L.Path) {
        const options = { ...layer.options, interactive: false };
        if (options.renderer instanceof L.Canvas) {
          const pane = options.pane || "overlayPane";
          if (!canvasRenderers.has(pane)) canvasRenderers.set(pane, L.canvas({ pane }));
          options.renderer = canvasRenderers.get(pane);
        } else delete options.renderer;
        let copy;
        if (layer instanceof L.Circle) copy = L.circle(layer.getLatLng(), { ...options, radius: layer.getRadius() });
        else if (layer instanceof L.CircleMarker) copy = L.circleMarker(layer.getLatLng(), options);
        else if (layer instanceof L.Polygon) copy = L.polygon(layer.getLatLngs(), options);
        else if (layer instanceof L.Polyline) copy = L.polyline(layer.getLatLngs(), options);
        else throw new Error("Uma camada vetorial não permite exportação ampliada.");
        copy.addTo(target);
        continue;
      }
      if (layer instanceof L.Marker) {
        L.marker(layer.getLatLng(), { ...layer.options, interactive: false }).addTo(target);
        continue;
      }
      throw new Error("Uma camada visível não permite exportação ampliada. Oculte-a e tente novamente.");
    }
    await waitForExportLayers(target, errors);
    checkMapImages(container);
    const canvas = await window.html2canvas(container, {
      backgroundColor: "#0d1117", scale: size.scale, useCORS: true,
      width: size.width, height: size.height, windowWidth: document.documentElement.clientWidth,
      onclone: (doc) => {
        const clone = doc.getElementById(container.id);
        clone.style.left = "0";
        clone.style.top = "0";
        const rect = clone.getBoundingClientRect();
        if (Math.abs(rect.width - size.width) > 1 || Math.abs(rect.height - size.height) > 1) {
          throw new Error("O tamanho do mapa mudou durante a captura.");
        }
        positionVectorRenderers(clone);
      },
      ignoreElements: (element) => element.classList?.contains("leaflet-control-container"),
    });
    if (canvas.width !== Math.floor(size.width * size.scale) ||
        canvas.height !== Math.floor(size.height * size.scale)) {
      throw new Error("A imagem capturada não corresponde às dimensões do mapa.");
    }
    checkMapImages(container);
    if (errors.size) throw new Error([...errors][0]);
    return { canvas, ...exportBounds(target, size, canvas) };
  } finally {
    if (target) target.remove();
    container.remove();
  }
}

function mapDescription(map) {
  const activeMode = document.querySelector(".view-modes button.active");
  const analysis = buttonText(activeMode) || "Análise territorial";
  const statusId = {
    "mode-thermal": "thermal-status",
    "mode-anomaly": "anomaly-territory-status",
    "mode-priority": "priority-status",
    "mode-air": "air-status",
  }[activeMode?.id] || "fires-status";
  const dataStatus = document.getElementById(statusId).textContent.trim();
  const layers = [...document.querySelectorAll("#layers-list .layer-card-title")].map((node) => node.textContent.trim());
  const dailyDates = [...document.querySelectorAll("#layers-list .layer-card")]
    .filter((card) => card.querySelector(".layer-visibility")?.getAttribute("aria-pressed") === "true")
    .map((card) => {
      const status = card.querySelector(".layer-daily-status");
      return status ? `${card.querySelector(".layer-card-title").textContent.trim()}: ${status.textContent.trim()}` : null;
    }).filter(Boolean);
  const territorial = document.getElementById("territorial-map-legends");
  let legendDescription = "";
  if (!territorial.hidden) {
    const section = [...territorial.querySelectorAll("section")].find((item) => !item.hidden);
    const legend = section && [...section.querySelectorAll(".polo-legend")]
      .find((element) => isDisplayed(element, territorial));
    legendDescription = legend?.querySelector(".polo-legend__details")?.textContent.trim() || "";
  }
  const attributions = map.attributionControl.getContainer().innerText.replace(/\s+/g, " ").trim();
  const goesClock = document.getElementById("goes-map-clock");
  return [
    `POLO Amazônia · ${analysis} · gerado em ${new Date().toLocaleString("pt-BR")} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    `${document.getElementById("map-place").textContent} · ${dataStatus}`,
    `Camadas no gerenciador: ${layers.join(", ") || "nenhuma"}. ${goesClock.hidden ? "" : goesClock.textContent}`,
    ...dailyDates,
    ...(legendDescription ? [legendDescription] : []),
    "Imagem estática. Dados provisórios, sujeitos a atrasos e limitações; ausência de detecção não comprova ausência de fogo.",
    `Fontes cartográficas: ${attributions}`,
  ];
}

export function mapTitles() {
  const activeMode = document.querySelector(".view-modes button.active");
  const title = buttonText(activeMode) || "Análise territorial";
  const selector = activeMode?.id === "mode-fires" ? "[data-fire-visualization][aria-pressed='true']" :
    activeMode?.id === "mode-air" ? ".air-product-metrics button[aria-pressed='true']" : null;
  const subtitle = selector ? document.querySelector(selector)?.textContent.replace(/\s+/g, " ").trim() : "";
  return { title, subtitle: subtitle || "" };
}

function viewSignature() {
  const ids = ["mode-fires", "mode-thermal", "mode-anomaly", "mode-priority", "mode-air", "fires-status", "thermal-status", "anomaly-territory-status", "priority-status", "air-status", "goes-map-clock", "map-place", "map-legend-content"];
  return JSON.stringify({
    values: ids.map((id) => {
      const element = document.getElementById(id);
      return [element.className, element.hidden, element.outerHTML];
    }),
    titles: mapTitles(),
    layers: [...document.querySelectorAll("#layers-list .layer-card")].map((element) => element.outerHTML),
  });
}

export async function captureLegend(scale = 1, width = 1100) {
  const panel = document.getElementById("map-legend-panel");
  const compact = width < 1100;
  return window.html2canvas(panel, {
    backgroundColor: null, scale, useCORS: true, windowWidth: LAYOUT_WIDTH + 100,
    onclone: (doc) => {
      const clone = doc.getElementById("map-legend-panel");
      clone.hidden = false;
      Object.assign(clone.style, { position: "fixed", left: "0", top: "0", width: `${width}px`, maxWidth: "none", margin: "0" });
      clone.querySelector("#map-legend-tabs")?.remove();
      clone.querySelectorAll(".polo-legend__info, .polo-legend__hint, .polo-legend__details, .map-layer-legend-hint")
        .forEach((element) => element.remove());
      clone.querySelectorAll(".polo-legend__scroll, .map-layer-legend-content, .map-layer-legend-band13-note")
        .forEach((element) => { element.style.overflow = "visible"; element.style.whiteSpace = "normal"; });
      clone.querySelectorAll(".polo-legend__track, .polo-legend__scale, .map-layer-legend-content, .map-layer-legend-items")
        .forEach((element) => { element.style.flexWrap = "wrap"; element.style.minWidth = "0"; });
      clone.querySelectorAll(".polo-legend__scale").forEach((element) => {
        element.style.flex = "1 1 100%";
      });
      // Narrow captures share each row instead of stretching a wrapped item across the panel.
      if (compact) {
        clone.querySelectorAll(".polo-legend__scale > li").forEach((element) => {
          Object.assign(element.style, { flex: "1 1 0", minWidth: "max-content" });
        });
        clone.querySelectorAll(".polo-legend__segment").forEach((element) => {
          Object.assign(element.style, { minWidth: "0", paddingLeft: "4px", paddingRight: "4px" });
        });
        // The narrow capture is reduced on the page; keep small legend text readable.
        const view = doc.defaultView;
        [...clone.querySelectorAll("*")]
          .filter((element) => parseFloat(view.getComputedStyle(element).fontSize) < 10)
          .forEach((element) => { element.style.fontSize = "10px"; });
      }
      const visibility = clone.querySelector("#map-legend-visibility");
      if (visibility) visibility.style.position = "static";
    },
  });
}

function positionVectorRenderers(container) {
  for (const svg of container.querySelectorAll(".leaflet-pane > svg")) {
    const style = svg.ownerDocument.defaultView.getComputedStyle(svg);
    if (style.transform === "none") continue;
    const transform = new DOMMatrixReadOnly(style.transform);
    const left = parseFloat(style.left);
    const top = parseFloat(style.top);
    if (!transform.is2D || transform.a !== 1 || transform.b !== 0 || transform.c !== 0 ||
      transform.d !== 1 || !Number.isFinite(left) || !Number.isFinite(top)) {
      throw new Error("Não foi possível posicionar uma camada vetorial para exportação.");
    }
    // html2canvas applies an SVG's CSS translation twice; position the clone instead.
    svg.style.left = `${left + transform.e}px`;
    svg.style.top = `${top + transform.f}px`;
    svg.style.transform = "none";
  }
}

export function initGeoPdfExport(map, button, status) {
  button.addEventListener("click", async () => {
    const report = (message) => { status.textContent = message; status.hidden = false; };
    button.disabled = true;
    let moved = false;
    const markMoved = () => { moved = true; };
    map.on("movestart zoomstart resize layeradd layerremove", markMoved);
    try {
      report("Preparando exportação georreferenciada…");
      const [, logo] = await Promise.all([prepareGeoPdfLibraries(), loadLogo()]);
      const container = map.getContainer();
      const size = map.getSize();
      if (size.x < 100 || size.y < 100) throw new Error("A área do mapa é pequena demais para exportar.");
      checkMapImages(container);
      checkLegendImages();
      const description = mapDescription(map);
      const { title, subtitle } = mapTitles();
      const signature = viewSignature();
      const legendCanvas = await captureLegend();
      if (!legendCanvas.width || !legendCanvas.height) throw new Error("Não foi possível capturar a legenda do mapa.");
      const header = headerCanvas(title, subtitle, logo);
      const footer = footerCanvas(legendCanvas, description);
      report("Carregando a área ampliada do mapa…");
      const dpi = window.matchMedia("(max-width: 800px)").matches ? 120 : 300;
      const { canvas: mapCanvas, northWest, southEast } = await captureExpandedMap(map, exportDimensions(size, header, footer, dpi));
      if (moved || map.getSize().x !== size.x || map.getSize().y !== size.y) {
        throw new Error("O mapa mudou durante a captura. Tente novamente sem movê-lo.");
      }
      checkMapImages(container);
      checkLegendImages();
      if (viewSignature() !== signature) {
        throw new Error("As camadas mudaram durante a captura. Pause a animação e tente novamente.");
      }
      report("Gerando PDF georreferenciado…");
      const bytes = await createGeoPdf(window.PDFLib, mapCanvas, header, footer, northWest, southEast, dpi);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `polo-mapa-${new Date().toISOString().replace(/[:.]/g, "-")}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      report("PDF gerado. É uma imagem estática; confira sua posição no aplicativo de campo.");
    } catch (error) {
      console.error("Erro ao exportar PDF georreferenciado:", error);
      report(`Não foi possível exportar o mapa: ${error.message}`);
    } finally {
      map.off("movestart zoomstart resize layeradd layerremove", markMoved);
      button.disabled = false;
    }
  });
}
