import { fireAgeBand, fireDisplayAgeBand, FIRE_AGE_BANDS, FIRE_DISPLAY_AGE_BANDS } from "./fire-age.js?v=4";
import { initEvolucaoFocos } from "./fire-trend.js?v=15";
import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";
import { renderMapLegend } from "./map-legend.js?v=3";
import { renderCanvasForExport } from "./geopdf.js?v=12";

export const AMAZONIA_BOUNDS = [[-18.5, -74.5], [6.5, -43.0]];

const $ = (id) => document.getElementById(id);
const formatNumber = new Intl.NumberFormat("pt-BR");
const formatPercent = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const areaKinds = ["estados", "municipios", "ucs", "tis"];
const STATE_CROSS_KINDS = areaKinds.filter((kind) => kind !== "estados");
const ucSpheres = ["Municipal", "Estadual", "Federal"];
const fireAgeRadiusDegrees = 0.0025 / 2;
const fireAgeRadius = (zoom) => fireAgeRadiusDegrees * 256 * 2 ** zoom / 360;
const ucSphereElementIds = {
  Municipal: "uc-sphere-municipal",
  Estadual: "uc-sphere-estadual",
  Federal: "uc-sphere-federal",
};
const monthlyColorStops = [
  [-100, [52, 211, 153]], [-50.01, [65, 204, 168]],
  [-50, [110, 231, 183]], [-15.01, [120, 218, 180]], [-15, [156, 163, 175]],
  [15, [156, 163, 175]], [15.01, [251, 191, 36]], [50, [255, 204, 88]],
  [50.01, [252, 165, 165]], [150, [250, 136, 140]],
  [150.01, [255, 106, 106]], [300, [255, 112, 112]],
];
const kernelColors = [
  [0, 0, 0, 0], [7, 6, 31, 180], [12, 9, 41, 230], [20, 14, 54, 255],
  [26, 16, 66, 255], [33, 17, 78, 255], [41, 17, 90, 255], [49, 17, 101, 255],
  [57, 15, 110, 255], [66, 15, 117, 255], [74, 16, 121, 255], [82, 19, 124, 255],
  [90, 22, 126, 255], [98, 25, 128, 255], [106, 28, 129, 255], [114, 31, 129, 255],
  [121, 34, 130, 255], [129, 37, 129, 255], [137, 40, 129, 255], [145, 43, 129, 255],
  [153, 45, 128, 255], [161, 48, 126, 255], [170, 51, 125, 255], [178, 53, 123, 255],
  [186, 56, 120, 255], [194, 59, 117, 255], [202, 62, 114, 255], [210, 66, 111, 255],
  [217, 70, 107, 255], [224, 76, 103, 255], [231, 82, 99, 255], [236, 88, 96, 255],
  [241, 96, 93, 255], [244, 105, 92, 255], [247, 114, 92, 255], [249, 123, 93, 255],
  [251, 133, 96, 255], [252, 142, 100, 255], [253, 152, 105, 255], [254, 161, 110, 255],
  [254, 170, 116, 255], [254, 180, 123, 255], [254, 189, 130, 255], [254, 198, 138, 255],
  [254, 207, 146, 255], [254, 216, 154, 255], [253, 226, 163, 255], [253, 235, 172, 255],
  [252, 244, 182, 255], [252, 253, 191, 255],
];

export function fireKernelColor(intensity) {
  const position = Math.max(0, Math.min(intensity, 1)) * (kernelColors.length - 1);
  const lower = Math.min(Math.floor(position), kernelColors.length - 2);
  const fraction = position - lower;
  const start = kernelColors[lower];
  const end = kernelColors[lower + 1];
  const alpha = start[3] * (1 - fraction) + end[3] * fraction;
  if (alpha === 0) return [0, 0, 0, 0];
  return [
    ...start.slice(0, 3).map((value, channel) =>
      (value * start[3] * (1 - fraction) + end[channel] * end[3] * fraction) / alpha),
    alpha,
  ];
}

async function fetchJSON(path, signal) {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
  return response.json();
}

export function formatTerritoryPercent(value, total) {
  if (![value, total].every((count) => Number.isSafeInteger(count) && count >= 0)) {
    throw new RangeError("As contagens territoriais devem ser inteiros não negativos.");
  }
  if (!total) return "—";
  const percent = value / total * 100;
  return percent > 0 && percent < 0.05 ? "<0,1%" : `${formatPercent.format(percent)}%`;
}

export function drawTerritoryMask(context, size, features, project) {
  context.clearRect(0, 0, size.x, size.y);
  if (!features.length) return;
  context.fillStyle = "#ff5252";
  context.fillRect(0, 0, size.x, size.y);
  context.globalCompositeOperation = "destination-out";
  for (const feature of features) {
    const geometry = feature.geometry;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      context.beginPath();
      for (const ring of polygon) {
        ring.forEach(([lng, lat], index) => {
          const point = project([lat, lng]);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.closePath();
      }
      context.fill("evenodd");
    }
  }
  context.globalCompositeOperation = "source-over";
}

export function calcularVariacaoMensal(atual, anterior) {
  if (atual == null || anterior == null) return { texto: "—", tipo: "indisponivel" };
  if (![atual, anterior].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new RangeError("As contagens mensais devem ser números não negativos.");
  }
  if (anterior === 0) return atual === 0
    ? { texto: "0%", tipo: "estavel", percentual: 0 }
    : { texto: "Novo", tipo: "alta" };
  const diferenca = (atual - anterior) * 100;
  const percentual = diferenca / anterior;
  const tipo = diferenca > 15 * anterior ? "alta" : diferenca < -15 * anterior ? "queda" : "estavel";
  const valor = Math.round(Math.abs(percentual));
  const sinal = valor === 0 ? "" : percentual > 0 ? "+" : "-";
  return { texto: `${sinal}${formatNumber.format(valor)}%`, tipo, percentual };
}

export function corVariacaoMensal(percentual) {
  if (!Number.isFinite(percentual)) throw new RangeError("A variação mensal deve ser um número finito.");
  const value = Math.max(monthlyColorStops[0][0], Math.min(percentual, monthlyColorStops[monthlyColorStops.length - 1][0]));
  const upper = monthlyColorStops.findIndex(([limit]) => value <= limit);
  if (upper === 0) return monthlyColorStops[0][1].join(" ");
  const [start, startColor] = monthlyColorStops[upper - 1];
  const [end, endColor] = monthlyColorStops[upper];
  const fraction = (value - start) / (end - start);
  return startColor.map((channel, index) => Math.round(channel + (endColor[index] - channel) * fraction)).join(" ");
}

function monthlyReferenceNote(year) {
  return `* Média sem todos os anos desde 2012. Dados de ${year} provisórios (10h–22h em Manaus).`;
}

export function initOperationalFires(map, L) {
  const satelliteButtons = [...document.querySelectorAll("[data-fire-satellite]")];
  const visualizationButtons = [...document.querySelectorAll("[data-fire-visualization]")];
  const ageLegend = $("fire-age-visual-legend");
  const compactBands = ["<6h", "6–12h", "12–24h", "1–3d", "3–7d", "7–15d", "15–30d", "30–90d"];
  renderMapLegend($("fire-point-legend"), {
    title: "IDADE DA DETECÇÃO", subtitle: "Focos · Faixas exclusivas",
    description: "Faixas exclusivas de idade em relação à última atualização disponível. Ative ou desative cada faixa no mapa; as contagens não são alteradas.",
    scaleClass: "fire-legend", scaleLabel: "Faixas de idade da detecção",
    classes: FIRE_AGE_BANDS.map((band, index) => ({
      label: compactBands[index], overline: index ? "Faixa" : "Menos de",
      fullLabel: `${band.label}${band.key === "90d" ? " · opacidade de 65% no mapa" : ""}`,
      color: `var(--fire-${band.key})`, control: { fireBand: band.key },
    })),
  });
  renderMapLegend(ageLegend, {
    title: "IDADE DOS FOCOS", subtitle: "Aros · Detecção recente",
    description: "Aro ilustrativo; não representa área queimada. Idade em relação à última atualização disponível. Filtre as faixas em Camadas ativas.",
    classes: FIRE_DISPLAY_AGE_BANDS.map((band, index) => ({
      label: index === 0 ? "<6h" : band.symbol, fullLabel: band.label, color: band.color, kind: "ring",
      control: { mode: "fires-display", category: String(band.maxHours) },
    })),
  });
  const rampStops = kernelColors.map(([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${a / 255})`);
  renderMapLegend($("fire-kernel-legend"), {
    title: "KERNEL · RAIO DE 0,2°", subtitle: "Intensidade acumulada",
    description: "Ausência de cor não indica ausência de focos. Não representa área queimada. Kernel quártico, valores somados por foco; intensidades baixas podem ser pouco visíveis. A resolução e a aparência podem diferir do QGIS. Filtre as faixas em Camadas ativas.",
    ramp: { gradient: `linear-gradient(90deg, ${rampStops.join(", ")})`, min: "Baixa", max: "1.000+", maxNote: "ou mais",
      label: "Intensidade relativa do kernel, de baixa a 1.000 ou mais" },
  });
  const ucSphereButtons = [...document.querySelectorAll("[data-uc-sphere]")];
  const status = $("fires-status");
  const territoryStatus = $("territory-status");
  const boundaryStatus = $("boundary-status");
  const navigationError = $("navigation-error");
  const breadcrumb = $("territory-breadcrumb");
  const territoryContext = breadcrumb.parentElement;
  const territoryMenu = $("territory-menu");
  const periodButtons = [...document.querySelectorAll("[data-fire-window]")];
  const countsStatus = $("fire-counts-status");
  const trendStatus = $("trend-status");
  const trendChart = $("trend-chart");
  const trendValues = $("trend-values");
  const trendButtons = [...document.querySelectorAll("[data-trend-days]")];
  const trend = initEvolucaoFocos({
    canvas: trendChart, buttons: trendButtons, status: trendStatus,
    chartError: $("trend-chart-error"), legendMean: $("trend-legend-mean"),
    note: $("trend-24h-note"), valuesContainer: trendValues,
  });
  const fireStyles = getComputedStyle(document.documentElement);
  const colors = Object.fromEntries(FIRE_AGE_BANDS.map(({ key }) => [
    key, fireStyles.getPropertyValue(`--fire-${key}`).trim(),
  ]));
  const oldestFireOpacity = Number(fireStyles.getPropertyValue("--fire-90d-opacity").trim());
  const boundaryPane = map.createPane("territoryPane");
  boundaryPane.style.zIndex = "450";
  const maskPane = map.createPane("territoryMaskPane");
  maskPane.style.zIndex = "449";
  maskPane.style.pointerEvents = "none";
  const firePane = map.createPane("firePane");
  firePane.style.zIndex = "470";
  firePane.style.pointerEvents = "none";
  let visible = true;
  let analysisVisible = true;
  let mode = "fires";
  let visualization = "points";
  const selectionListeners = new Set();
  const loadErrors = {};
  let catalog;
  let ucSphereById = new Map();
  let data;
  let thermalFeatures = null;
  let priorityFeatures = null;
  let annualData;
  let historicalData;
  let periodData;
  let dailyData;
  let dailyError;
  let annualDailyData;
  let historicalDailyData;
  let annualDailyError;
  let historicalDailyError;
  let expandedMonth = null;
  let monthlyChart;
  let currentWindow = "3d";
  let satellite = "ambos";
  const selectedBands = new Set(FIRE_AGE_BANDS.slice(0, 4).map((band) => band.key));
  let visibleBands = new Set(FIRE_AGE_BANDS.map((band) => band.key));
  const visibleDisplayBands = new Set(FIRE_DISPLAY_AGE_BANDS.map((band) => String(band.maxHours)));
  let request;
  let states;
  let municipalities;
  let stateLayer;
  let municipalityLayer;
  const areaBoundaryData = {};
  const areaBoundaryLayers = {};
  const stateIdsByArea = { ucs: new Map(), tis: new Map() };
  let boundaryPreview = null;
  let boundaryVersion = 0;
  let displayedBoundary = null;
  let selection = { kind: "amazonia", ids: new Set(), name: "Amazônia Legal", mapName: "Amazônia Legal" };
  let stateSelection = null;
  let municipalityScope = null;
  let parentStateScope = null;
  let parentStateName = null;
  const navigationStates = { fires: null, anomaly: null, thermal: null, priority: null };
  let selectionVersion = 0;
  let selectedEntries = [];
  let menuTrigger;
  let browseKind = null;
  let ucSphereFilter = null;
  let popupTime = null;
  const mobileLayout = window.matchMedia("(max-width: 800px)");
  const mobileClear = $("mobile-selection-clear");
  const mobileStatus = $("mobile-selection-status");
  const mapContainer = map.getContainer();
  const mobileTerritories = new WeakMap();
  let mobileSelectionKind = null;
  let mobileHold = null;
  let suppressHeldClick = false;

  function cancelMobileHold() {
    if (mobileHold) clearTimeout(mobileHold.timer);
    mobileHold = null;
  }

  function endMobileSelection() {
    cancelMobileHold();
    mobileSelectionKind = null;
    mobileClear.hidden = true;
    mobileStatus.textContent = "";
  }

  function registerMobileTerritory(layer, kind, id) {
    layer.on("add", () => {
      const element = layer.getElement();
      if (element) mobileTerritories.set(element, { kind, id });
    });
  }

  function selectMobileTerritory(kind, id, first = false) {
    const ids = first ? new Set() : new Set(selection.ids);
    if (!first && ids.has(id)) return;
    ids.add(id);
    mobileSelectionKind = kind;
    selectAreas(kind, ids, { mobileMulti: true });
    if (selection.kind !== kind || !selection.ids.has(id)) {
      endMobileSelection();
      return;
    }
    mobileClear.hidden = false;
    mobileStatus.textContent = `Seleção múltipla de ${categoryNames[kind].toLocaleLowerCase("pt-BR")} ativa. Toque em outros territórios ou limpe a seleção.`;
  }

  mapContainer.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !mobileLayout.matches) return;
    suppressHeldClick = false;
    if (mobileHold || !event.isPrimary) { cancelMobileHold(); return; }
    const territory = mobileTerritories.get(event.target);
    if (!territory) return;
    const hold = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: null };
    mobileHold = hold;
    hold.timer = setTimeout(() => {
      if (mobileHold !== hold) return;
      suppressHeldClick = true;
      selectMobileTerritory(territory.kind, territory.id, true);
      if (mobileSelectionKind && navigator.vibrate) navigator.vibrate(30);
    }, 550);
  }, true);
  window.addEventListener("pointermove", (event) => {
    if (mobileHold?.id === event.pointerId &&
        Math.hypot(event.clientX - mobileHold.x, event.clientY - mobileHold.y) > 10) cancelMobileHold();
  }, true);
  for (const type of ["pointerup", "pointercancel"]) {
    window.addEventListener(type, (event) => {
      if (mobileHold?.id === event.pointerId) cancelMobileHold();
    }, true);
  }
  mapContainer.addEventListener("click", (event) => {
    if (!suppressHeldClick) return;
    suppressHeldClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  mapContainer.addEventListener("contextmenu", (event) => {
    if (mobileLayout.matches && mobileHold && mobileTerritories.has(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  mobileClear.addEventListener("click", () => {
    endMobileSelection();
    selectAmazonia(false);
  });
  mobileLayout.addEventListener("change", () => {
    if (!mobileLayout.matches && mobileSelectionKind) {
      endMobileSelection();
      if (municipalityScope?.size && (selection.kind === "estados" || selection.kind === "municipios")) {
        showMunicipalities(municipalityScope, ++selectionVersion, new Set());
      }
    }
  });

  function reportNavigationError(message) {
    navigationError.textContent = message;
    navigationError.hidden = false;
  }

  function clearNavigationError() {
    navigationError.hidden = true;
  }

  const TerritoryMaskLayer = L.Layer.extend({
    renderForExport(targetMap, scale) {
      renderCanvasForExport(this, targetMap, "territoryMaskPane", scale);
    },
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      this.canvas.style.opacity = "0.08";
      maskPane.appendChild(this.canvas);
      currentMap.on("move zoom resize", this.schedule, this);
      this.schedule();
    },
    schedule() {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => { this.frame = null; this.draw(); });
    },
    draw() {
      const size = this.map.getSize();
      const scale = this.exportScale || 1;
      this.canvas.width = Math.round(size.x * scale);
      this.canvas.height = Math.round(size.y * scale);
      if (this.exportScale) {
        this.canvas.style.width = `${size.x}px`;
        this.canvas.style.height = `${size.y}px`;
      }
      L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));
      const layer = selection.kind === "estados" ? stateLayer :
        selection.kind === "municipios" ? municipalityLayer : areaBoundaryLayers[selection.kind];
      const idOf = (feature) => selection.kind === "estados" ? feature.properties.abbrev_state :
        selection.kind === "municipios" ? String(feature.properties.code_muni) : feature.properties.area_id;
      const features = layer ? layer.getLayers()
        .filter((item) => selection.ids.has(idOf(item.feature)))
        .map((item) => item.feature) : [];
      const context = this.canvas.getContext("2d");
      context.setTransform(scale, 0, 0, scale, 0, 0);
      drawTerritoryMask(context, size,
        features.length === selection.ids.size ? features : [],
        (latlng) => this.map.latLngToContainerPoint(latlng));
    },
  });
  const territoryMask = new TerritoryMaskLayer().addTo(map);

  const FireLayer = L.Layer.extend({
    renderForExport(targetMap, scale) {
      renderCanvasForExport(this, targetMap, "firePane", scale);
    },
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      firePane.appendChild(this.canvas);
      currentMap.on("moveend zoomend resize", this.schedule, this);
      this.schedule();
    },
    onRemove(currentMap) {
      currentMap.off("moveend zoomend resize", this.schedule, this);
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = null;
      this.canvas.remove();
    },
    schedule() {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => { this.frame = null; this.draw(); });
    },
    draw() {
      const size = this.map.getSize();
      const scale = this.exportScale || window.devicePixelRatio || 1;
      this.canvas.width = Math.round(size.x * scale);
      this.canvas.height = Math.round(size.y * scale);
      this.canvas.style.width = `${size.x}px`;
      this.canvas.style.height = `${size.y}px`;
      L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));
      const context = this.canvas.getContext("2d");
      context.setTransform(scale, 0, 0, scale, 0, 0);
      if (visualization === "kernel") {
        this.drawKernel(context, size);
        return;
      }
      const bounds = this.map.getBounds().pad(0.02);
      const ageRadius = fireAgeRadius(this.map.getZoom());
      for (const entry of selectedEntries) {
        if (!visibleBands.has(entry.band)) continue;
        if (visualization === "age") {
          if (!visibleDisplayBands.has(String(entry.displayBand.maxHours))) continue;
          if (entry.lat < bounds.getSouth() - fireAgeRadiusDegrees || entry.lat > bounds.getNorth() + fireAgeRadiusDegrees ||
              entry.lon < bounds.getWest() - fireAgeRadiusDegrees || entry.lon > bounds.getEast() + fireAgeRadiusDegrees) continue;
          const point = this.map.latLngToContainerPoint([entry.lat, entry.lon]);
          if (point.x + ageRadius < 0 || point.y + ageRadius < 0 ||
              point.x - ageRadius > size.x || point.y - ageRadius > size.y) continue;
          context.globalAlpha = 1;
          context.beginPath();
          context.strokeStyle = entry.displayBand.color;
          context.lineWidth = Math.max(0.5, ageRadius * 0.07);
          context.arc(point.x, point.y, ageRadius, 0, Math.PI * 2);
          context.stroke();
          let fontSize = ageRadius * 1.15;
          if (fontSize >= 5) {
            context.font = `600 ${fontSize}px sans-serif`;
            const width = context.measureText(entry.displayBand.symbol).width;
            if (width > ageRadius * 1.7) fontSize *= ageRadius * 1.7 / width;
          }
          if (fontSize >= 5) {
            context.font = `600 ${fontSize}px sans-serif`;
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.strokeStyle = "#0d1117";
            context.lineWidth = Math.max(0.75, fontSize * 0.12);
            context.strokeText(entry.displayBand.symbol, point.x, point.y);
            context.fillStyle = entry.displayBand.color;
            context.fillText(entry.displayBand.symbol, point.x, point.y);
          }
          continue;
        }
        if (!bounds.contains([entry.lat, entry.lon])) continue;
        const point = this.map.latLngToContainerPoint([entry.lat, entry.lon]);
        context.beginPath();
        context.arc(point.x, point.y, 3, 0, Math.PI * 2);
        context.globalAlpha = entry.band === "90d" ? oldestFireOpacity : 0.85;
        context.fillStyle = colors[entry.band];
        context.fill();
      }
    },
    drawKernel(context, size) {
      const step = Math.max(1, Math.ceil(Math.max(size.x, size.y) / 512));
      const width = Math.ceil(size.x / step);
      const height = Math.ceil(size.y / step);
      const values = new Float32Array(width * height);
      const bounds = this.map.getBounds();
      for (const entry of selectedEntries) {
        if (!visibleBands.has(entry.band)) continue;
        if (entry.lat < bounds.getSouth() - 0.2 || entry.lat > bounds.getNorth() + 0.2 ||
            entry.lon < bounds.getWest() - 0.2 || entry.lon > bounds.getEast() + 0.2) continue;
        const point = this.map.latLngToContainerPoint([entry.lat, entry.lon]);
        const edge = this.map.latLngToContainerPoint([entry.lat + 0.2, entry.lon + 0.2]);
        const radiusX = Math.max(1, Math.abs(edge.x - point.x) / step);
        const radiusY = Math.max(1, Math.abs(edge.y - point.y) / step);
        const x = point.x / step;
        const y = point.y / step;
        const left = Math.max(0, Math.floor(x - radiusX));
        const right = Math.min(width - 1, Math.ceil(x + radiusX));
        const top = Math.max(0, Math.floor(y - radiusY));
        const bottom = Math.min(height - 1, Math.ceil(y + radiusY));
        for (let row = top; row <= bottom; row++) {
          const dy = (row + 0.5 - y) / radiusY;
          for (let column = left; column <= right; column++) {
            const dx = (column + 0.5 - x) / radiusX;
            const remaining = 1 - dx * dx - dy * dy;
            if (remaining > 0) values[row * width + column] += remaining * remaining;
          }
        }
      }
      const surface = document.createElement("canvas");
      surface.width = width;
      surface.height = height;
      const surfaceContext = surface.getContext("2d");
      const image = surfaceContext.createImageData(width, height);
      for (let i = 0; i < values.length; i++) {
        if (!values[i]) continue;
        image.data.set(fireKernelColor(values[i] / 1000), i * 4);
      }
      surfaceContext.putImageData(image, 0, 0);
      context.drawImage(surface, 0, 0, size.x, size.y);
    },
  });
  const fireLayer = new FireLayer().addTo(map);

  for (const button of visualizationButtons) {
    button.addEventListener("click", () => {
      const enteringAge = visualization !== "age" && button.dataset.fireVisualization === "age";
      visualization = button.dataset.fireVisualization;
      for (const item of visualizationButtons) {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", String(active));
      }
      $("fire-kernel-legend").hidden = visualization !== "kernel";
      ageLegend.hidden = visualization !== "age";
      $("fire-point-legend").hidden = visualization !== "points";
      map.closePopup();
      if (enteringAge) {
        for (const band of FIRE_AGE_BANDS.slice(0, 5)) selectedBands.add(band.key);
        updatePeriodSelection();
      }
      if (map.hasLayer(fireLayer)) fireLayer.schedule();
    });
  }

  function showPoint(point) {
    if (mode !== "fires" || visualization === "kernel" || !analysisVisible || !data) return false;
    const bounds = map.getBounds().pad(0.02);
    let best;
    let distance = visualization === "age" ? Math.max(8, fireAgeRadius(map.getZoom())) : 8;
    for (const entry of selectedEntries) {
      if (!visibleBands.has(entry.band)) continue;
      if (visualization === "age") {
        if (entry.lat < bounds.getSouth() - fireAgeRadiusDegrees || entry.lat > bounds.getNorth() + fireAgeRadiusDegrees ||
            entry.lon < bounds.getWest() - fireAgeRadiusDegrees || entry.lon > bounds.getEast() + fireAgeRadiusDegrees) continue;
      } else if (!bounds.contains([entry.lat, entry.lon])) continue;
      const projected = map.latLngToContainerPoint([entry.lat, entry.lon]);
      const next = projected.distanceTo(point);
      if (next <= distance) { best = entry; distance = next; }
    }
    if (!best) return false;
    const content = document.createElement("div");
    content.className = "fire-popup";
    const title = document.createElement("strong");
    title.textContent = `Foco ${best.properties.satellite}`;
    const time = document.createElement("div");
    popupTime = { element: time, timestamp: best.timestamp };
    time.textContent = `${formatDateTime(best.timestamp)} (${getTimeZone()})`;
    const frp = document.createElement("div");
    frp.textContent = best.properties.frp === null ? "FRP: indisponível" : `FRP: ${formatNumber.format(best.properties.frp)} MW`;
    content.append(title, time, frp);
    L.popup().setLatLng([best.lat, best.lon]).setContent(content).openOn(map);
    return true;
  }

  function menuButton(text, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", callback);
    return button;
  }

  function closeMenu(restoreFocus = false) {
    territoryMenu.hidden = true;
    if (boundaryPreview && boundaryPreview.kind !== browseKind) {
      boundaryPreview = null;
      syncAreaBoundaries();
    }
    if (menuTrigger) {
      menuTrigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) menuTrigger.focus();
      menuTrigger = null;
    }
  }

  function finishMenuSelection(callback) {
    closeMenu();
    callback();
    breadcrumb.lastElementChild.focus();
  }

  const categoryNames = {
    estados: "Estados", municipios: "Municípios",
    ucs: "Unidades de conservação", tis: "Terras indígenas",
  };

  function activeStateScope() {
    if (parentStateScope) return parentStateScope;
    return selection.kind === "estados" ? selection.ids : null;
  }

  function activeStateName(scope = activeStateScope()) {
    if (parentStateName) return parentStateName;
    if (selection.kind === "estados") return selection.name;
    if (!scope) return null;
    if (scope.size === 1) {
      return catalog.estados.find((item) => item.id === [...scope][0])?.nome || null;
    }
    return `${formatNumber.format(scope.size)} estados`;
  }

  function areaInStateScope(kind, item, scope) {
    if (!scope) return true;
    if (kind === "municipios") return scope.has(item.uf);
    if (kind === "ucs" || kind === "tis") {
      return (item.estados || []).some((id) => scope.has(id));
    }
    return false;
  }

  function showAreaList(kind, stateId = null, withBack = false, stateIds = null, initialIds = null) {
    territoryMenu.replaceChildren();
    if (withBack) territoryMenu.append(menuButton("‹ Tipos de território", () => {
      if (activeStateScope()) showFilterMenu();
      else showRootMenu();
    }));
    const heading = document.createElement("strong");
    heading.textContent = stateId ? `Municípios — ${stateId}` : categoryNames[kind];
    territoryMenu.append(heading);
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Buscar território";
    search.setAttribute("aria-label", `Buscar em ${heading.textContent}`);
    territoryMenu.append(search);
    const draft = new Set(initialIds || (selection.kind === kind ? selection.ids : []));
    boundaryPreview = kind === "ucs" || kind === "tis" ? { kind, ids: draft } : null;
    syncAreaBoundaries();
    const summary = document.createElement("p");
    summary.className = "territory-menu-summary";
    summary.setAttribute("aria-live", "polite");
    const list = document.createElement("div");
    list.className = "territory-menu-list";
    const actions = document.createElement("div");
    actions.className = "territory-menu-actions";
    const clear = menuButton("Limpar seleção", () => { draft.clear(); updateList(); updateSummary(); });
    const apply = menuButton("Aplicar seleção", () => finishMenuSelection(() => selectAreas(kind, draft)));
    function updateSummary() {
      summary.textContent = `${formatNumber.format(draft.size)} selecionado(s). Um tipo de território por vez.`;
      apply.disabled = draft.size === 0;
      clear.disabled = draft.size === 0;
      refreshStyles();
    }
    actions.append(clear, apply);
    const items = catalog[kind]
      .filter((item) => (!stateId || item.uf === stateId) &&
        (!stateIds || areaInStateScope(kind, item, stateIds)))
      .slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    function updateList() {
      const query = search.value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
      list.replaceChildren();
      for (const item of items) {
        const suffix = item.uf || item.esfera;
        const label = `${item.nome}${suffix ? ` — ${suffix}` : ""} (${item.id})`;
        if (!label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").includes(query)) continue;
        const row = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = draft.has(item.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) draft.add(item.id);
          else draft.delete(item.id);
          updateSummary();
        });
        const name = document.createElement("span");
        name.textContent = label;
        row.append(checkbox, name);
        list.append(row);
      }
      if (!list.childElementCount) {
        const empty = document.createElement("p");
        empty.textContent = "Nenhum território encontrado.";
        list.append(empty);
      }
    }
    search.addEventListener("input", updateList);
    territoryMenu.append(summary, list, actions);
    updateList();
    updateSummary();
    search.focus();
  }

  function showRootMenu() {
    territoryMenu.replaceChildren();
    territoryMenu.append(menuButton("Toda a Amazônia Legal", () => finishMenuSelection(() => selectAmazonia(true))));
    if (!catalog) {
      const message = document.createElement("p");
      message.textContent = territoryStatus.textContent;
      territoryMenu.append(message);
      return;
    }
    for (const kind of areaKinds) {
      territoryMenu.append(menuButton(categoryNames[kind], () => browseCategory(kind)));
    }
  }

  function showFilterMenu() {
    territoryMenu.replaceChildren();
    const heading = document.createElement("strong");
    heading.textContent = "Adicionar filtro territorial";
    territoryMenu.append(heading);
    const kinds = activeStateScope()
      ? areaKinds.filter((item) => item !== "estados") : areaKinds;
    for (const kind of kinds) {
      territoryMenu.append(menuButton(categoryNames[kind], () => browseCategory(kind, true)));
    }
  }

  function browseCategory(kind, preserveStateScope = false) {
    closeMenu();
    const scope = preserveStateScope && kind !== "estados" ? activeStateScope() : null;
    const scopeName = scope ? activeStateName(scope) : null;
    if (scope) {
      const stateIds = new Set(scope);
      setSelection("estados", stateIds, scopeName, null, scopeName, stateIds, scopeName);
      stateSelection = stateIds.size === 1
        ? { id: [...stateIds][0], name: scopeName } : null;
      municipalityScope = stateIds;
    } else {
      parentStateScope = null;
      parentStateName = null;
      selectAmazonia(true);
    }
    browseKind = kind;
    if (kind === "ucs" || kind === "tis") {
      boundaryPreview = { kind, ids: new Set() };
      syncAreaBoundaries();
    } else if (kind === "municipios") {
      municipalityScope = scope ? new Set(scope) : new Set(catalog.estados.map((item) => item.id));
      const version = ++selectionVersion;
      showMunicipalities(municipalityScope, version, new Set());
    }
    render();
    renderBreadcrumb();
    breadcrumb.lastElementChild.focus();
  }

  function openMenu(trigger, level) {
    if (menuTrigger === trigger && !territoryMenu.hidden) { closeMenu(true); return; }
    closeMenu();
    menuTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    territoryMenu.hidden = false;
    if (level === "root" || !catalog) showRootMenu();
    else if (level === "state") {
      showAreaList("municipios", stateSelection.id);
      territoryMenu.prepend(menuButton(`Selecionar ${stateSelection.name}`, () => {
        const id = stateSelection.id;
        finishMenuSelection(() => selectState(id, true));
      }));
    } else if (level === "state-scope") {
      showAreaList("estados", null, true, null, activeStateScope());
    } else if (level === "add") showFilterMenu();
    else if (level === "browse") showAreaList(browseKind, null, true, activeStateScope());
    else if (level === "category") showAreaList(selection.kind, null, true, parentStateScope);
    else if (selection.kind === "municipios") {
      showAreaList("municipios", stateSelection?.id, false, municipalityScope, selection.ids);
    } else showAreaList(selection.kind, null, false, parentStateScope);
  }

  function appendAddFilter() {
    if (!catalog || browseKind || !["amazonia", "estados"].includes(selection.kind) ||
        territoryContext.querySelector(".territory-add-filter")) return;
    const add = menuButton("", (event) => openMenu(event.currentTarget, "add"));
    const icon = document.createElement("span");
    icon.className = "territory-add-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "+";
    add.append(icon);
    add.className = "territory-add-filter";
    add.title = "Adicionar filtro territorial";
    add.setAttribute("aria-label", "Adicionar filtro territorial");
    add.setAttribute("aria-expanded", "false");
    add.setAttribute("aria-controls", "territory-menu");
    territoryContext.append(add);
  }

  function renderBreadcrumb() {
    closeMenu();
    territoryContext.querySelector(".territory-add-filter")?.remove();
    breadcrumb.replaceChildren();
    function addLevel(name, level, mobileSuffix = "") {
      if (breadcrumb.childElementCount) breadcrumb.append("›");
      const button = menuButton(name, (event) => openMenu(event.currentTarget, level));
      if (mobileSuffix) button.dataset.mobileSuffix = mobileSuffix;
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "territory-menu");
      breadcrumb.append(button);
    }
    addLevel("Amazônia Legal", "root");
    if (parentStateScope) {
      addLevel(activeStateName(parentStateScope), parentStateScope.size === 1 ? "state" : "state-scope");
    } else if (stateSelection) {
      addLevel(stateSelection.name, "state");
    } else if (!browseKind && selection.kind === "estados") {
      addLevel(selection.name, "state-scope");
    }
    if (browseKind) {
      addLevel(categoryNames[browseKind], "browse");
    } else if (parentStateScope && selection.kind !== "estados") {
      addLevel(categoryNames[selection.kind], "category");
      const suffix = selection.kind === "municipios" && selection.ids.size === 1
        ? selection.mapName.slice(selection.name.length) : "";
      addLevel(selection.name, "selected", suffix);
    } else if (selection.kind !== "amazonia" && selection.kind !== "estados") {
      const suffix = selection.kind === "municipios" && selection.ids.size === 1
        ? selection.mapName.slice(selection.name.length) : "";
      addLevel(selection.name, "selected", suffix);
    }
    appendAddFilter();
    if (window.matchMedia("(max-width: 800px)").matches) breadcrumb.scrollLeft = breadcrumb.scrollWidth;
  }

  function territoryName() {
    const stateScope = activeStateScope();
    const nestedName = stateScope && browseKind
      ? `${activeStateName(stateScope)} · ${categoryNames[browseKind]}`
      : stateScope && parentStateScope && selection.kind !== "estados"
        ? `${activeStateName(stateScope)} · ${selection.mapName}`
        : null;
    return nestedName || (browseKind ? categoryNames[browseKind] : selection.mapName);
  }

  function territoryRankingKind() {
    return browseKind || (stateSelection && !parentStateScope ? "municipios" :
      (selection.kind === "amazonia" || selection.kind === "estados" ? "estados" : selection.kind));
  }

  function rankingRows(kind, counts, selectedCount, rankingMode, available, thermalCounts = null) {
    const items = catalog[kind].filter((item) =>
      (!stateSelection || browseKind || parentStateScope || item.uf === stateSelection.id) &&
      (!parentStateScope || areaInStateScope(kind, item, parentStateScope)) &&
      (selection.kind !== kind || selection.ids.has(item.id)) &&
      (kind !== "ucs" || !ucSphereFilter || item.esfera === ucSphereFilter) &&
      (rankingMode !== "priority" || !available || kind === "estados" ||
        (!browseKind && selection.kind === kind) || (counts[kind].get(item.id) || 0) > 0));
    items.sort((a, b) => {
      if (rankingMode === "thermal") {
        const activeDifference = (thermalCounts[kind].get(b.id) || 0) - (thermalCounts[kind].get(a.id) || 0);
        if (activeDifference) return activeDifference;
      }
      return (counts[kind].get(b.id) || 0) - (counts[kind].get(a.id) || 0) || a.nome.localeCompare(b.nome, "pt-BR");
    });
    return items.map((item) => {
      const suffix = kind === "municipios" && !stateSelection ? item.uf : kind === "ucs" ? item.esfera : null;
      const name = `${item.nome}${suffix ? ` — ${suffix}` : ""}`;
      const count = counts[kind].get(item.id) || 0;
      const percent = available ? formatTerritoryPercent(count, selectedCount) : "—";
      return { item, name, count, percent };
    });
  }

  function renderTerritory(counts, selectedCount, sensorCounts, thermalCounts = null) {
    const available = mode === "thermal" ? thermalFeatures !== null :
      mode === "priority" ? priorityFeatures !== null :
      mode === "anomaly" ? false : Boolean(data);
    $("territory-total").textContent = data || !selectedBands.size ? formatNumber.format(selectedEntries.length) : "—";
    for (const sensor of ["NOAA-20", "NOAA-21"]) {
      const selected = satellite === "ambos" || satellite === sensor;
      const id = `territory-${sensor.toLowerCase()}`;
      $(id).textContent = (data || !selectedBands.size) && selected ? formatNumber.format(sensorCounts[sensor]) : "—";
      $(`${id}-note`).textContent = selected ? "Focos de calor" : "Não selecionado";
    }
    $("territory-total-source").textContent = satellite === "ambos" ? "NOAA-20 + NOAA-21" : `Filtro: ${satellite}`;
    renderUcSphereMetrics();
    $("map-place").textContent = territoryName();
    const description = mode === "fires" ? "Focos de calor · limites simplificados" :
      mode === "thermal" ? "Anomalia térmica · GOES-19" :
        mode === "priority" ? "Áreas prioritárias · experimental" :
          mode === "air" ? "Qualidade do ar · estimativa CAMS" : "Anomalia local · comparação histórica";
    $("map-description").textContent = description;
    $("mobile-map-description").textContent = description;
    const list = $("territory-list");
    list.replaceChildren();
    if (!catalog) return;
    const kind = territoryRankingKind();
    $("territory-list-title").textContent = !browseKind && stateSelection && !parentStateScope
      ? `MUNICÍPIOS — ${stateSelection.id}` : categoryNames[kind].toLocaleUpperCase("pt-BR");
    const items = rankingRows(kind, counts, selectedCount, mode, available, thermalCounts);
    const unit = mode === "priority" ? (selectedCount === 1 ? "área prioritária" : "áreas prioritárias") :
      mode === "thermal" ? (selectedCount === 1 ? "anomalia" : "anomalias") : (selectedCount === 1 ? "foco" : "focos");
    $("territory-list-summary").textContent = `${formatNumber.format(items.length)} ${items.length === 1 ? "território" : "territórios"} · ${available ? formatNumber.format(selectedCount) : "—"} ${unit}`;
    list.style.setProperty("--rank-width", `${Math.max(2, String(items.length).length)}ch`);
    const maxCount = items.reduce((max, row) => Math.max(max, row.count), 0);
    for (const [index, { item, name: label, count: value, percent: share }] of items.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "territory-rank-item";
      button.dataset.rankId = item.id;
      const position = document.createElement("span");
      position.className = `territory-rank-position${available && index < 3 ? " top" : ""}`;
      position.textContent = available ? String(index + 1).padStart(2, "0") : "—";
      position.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "territory-rank-name";
      name.textContent = label;
      const values = document.createElement("span");
      values.className = "territory-rank-values";
      const percent = document.createElement("span");
      percent.className = "territory-rank-percent";
      percent.textContent = share;
      const separator = document.createElement("span");
      separator.className = "territory-rank-separator";
      separator.textContent = "·";
      const count = document.createElement("strong");
      count.className = "territory-rank-count";
      count.textContent = available ? formatNumber.format(value) : "—";
      const arrow = document.createElement("span");
      arrow.className = "territory-rank-arrow";
      arrow.textContent = "›";
      arrow.setAttribute("aria-hidden", "true");
      values.append(percent, separator, count, arrow);
      let breakdown = "";
      let track;
      if (mode === "thermal") {
        const active = thermalCounts[kind].get(item.id) || 0;
        const inactive = value - active;
        breakdown = `, ${formatNumber.format(active)} ${active === 1 ? "ativa" : "ativas"} e ${formatNumber.format(inactive)} ${inactive === 1 ? "inativa" : "inativas"}`;
        track = document.createElement("span");
        track.className = "thermal-rank-bars";
        track.setAttribute("aria-hidden", "true");
        for (const [amount, color] of [[active, "active"], [inactive, "inactive"]]) {
          const row = document.createElement("span");
          row.className = "thermal-rank-row";
          const background = document.createElement("span");
          background.className = "thermal-rank-track";
          const bar = document.createElement("span");
          bar.className = `thermal-rank-bar thermal-territory-${color}`;
          bar.style.setProperty("--bar-width", `${maxCount ? 100 * amount / maxCount : 0}%`);
          const number = document.createElement("strong");
          number.textContent = available ? formatNumber.format(amount) : "—";
          background.append(bar);
          row.append(background, number);
          track.append(row);
        }
      } else {
        track = document.createElement("span");
        track.className = "territory-rank-track";
        track.setAttribute("aria-hidden", "true");
        const bar = document.createElement("span");
        bar.className = "territory-rank-bar";
        track.append(bar);
        button.style.setProperty("--bar-width", `${maxCount ? 100 * value / maxCount : 0}%`);
      }
      button.setAttribute("aria-label", `${name.textContent}: ${available
        ? `posição ${index + 1}, ${count.textContent} ${mode === "priority" ? (value === 1 ? "área prioritária" : "áreas prioritárias") : mode === "thermal" ? (value === 1 ? "anomalia" : "anomalias") : (value === 1 ? "foco" : "focos")}${breakdown}, ${selectedCount ? `${percent.textContent} ${mode === "priority" ? "das áreas prioritárias" : mode === "thermal" ? "das anomalias" : "dos focos"} na seleção` : "percentual indisponível"}`
        : "dados indisponíveis"}.`);
      button.append(position, name, values, track);
      button.addEventListener("click", (event) => selectAreaFromInteraction(kind, item.id, event.shiftKey));
      if (!browseKind && selection.kind !== "amazonia") {
        const returnToState = selection.kind === "municipios" && !parentStateScope;
        const stateId = returnToState ? item.uf : stateSelection?.id || (kind === "estados" ? item.id : null);
        const backLabel = parentStateScope ? `Voltar para ${activeStateName()}`
          : returnToState ? `Voltar de ${item.nome} para o estado ${stateId}`
            : "Voltar para Amazônia Legal";
        const row = document.createElement("div");
        row.className = "territory-rank-with-back";
        const back = document.createElement("button");
        back.type = "button";
        back.className = "territory-rank-back";
        back.textContent = "‹";
        back.setAttribute("aria-label", backLabel);
        back.title = parentStateScope ? activeStateName()
          : returnToState ? `Voltar para ${stateId}` : "Voltar para Amazônia Legal";
        back.addEventListener("click", () => {
          if (returnToState) selectState(stateId, true);
          else if (parentStateScope) selectParentStates(true);
          else selectAmazonia(true);
          const targetId = returnToState ? item.id : stateId;
          const target = [...list.querySelectorAll(".territory-rank-item")]
            .find((entry) => entry.dataset.rankId === targetId);
          (target || $("territory-list-title")).focus();
        });
        row.append(button, back);
        list.append(row);
      } else {
        list.append(button);
      }
    }
  }

  function renderUcSphereMetrics() {
    const section = $("uc-sphere-section");
    const active = browseKind === "ucs" || selection.kind === "ucs";
    section.hidden = !active;
    if (!active) return;
    const counts = new Map(ucSpheres.map((sphere) => [sphere, 0]));
    if (data && catalog) {
      for (const entry of selectedEntries) {
        for (const sphere of new Set(scopedUcIds(entry.properties.areas)
          .map((id) => ucSphereById.get(id)).filter((value) => counts.has(value)))) {
          counts.set(sphere, counts.get(sphere) + 1);
        }
      }
    }
    for (const sphere of ucSpheres) {
      const button = ucSphereButtons.find((item) => item.dataset.ucSphere === sphere);
      const selected = ucSphereFilter === sphere;
      const value = data && catalog && (!ucSphereFilter || selected) ? formatNumber.format(counts.get(sphere)) : "—";
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
      $(ucSphereElementIds[sphere]).textContent = value;
      $(`${ucSphereElementIds[sphere]}-note`).textContent = ucSphereFilter && !selected
        ? "Não selecionada" : selected ? "Filtro ativo" : "Focos de calor";
      const countLabel = value === "—" ? "fora do filtro" : `${value} ${value === "1" ? "foco" : "focos"}`;
      const actionLabel = selected ? "clique novamente para limpar o filtro" :
        ucSphereFilter ? "clique para trocar o filtro" : "clique para filtrar";
      button.setAttribute("aria-label", `${button.querySelector("span").textContent}: ${countLabel}; ${actionLabel}.`);
    }
  }

  function scopedUcIds(areas) {
    return selection.kind === "ucs" && !browseKind
      ? areas.ucs.filter((id) => selection.ids.has(id))
      : areas.ucs;
  }

  function matchesUcSphere(areas) {
    return !ucSphereFilter || scopedUcIds(areas).some((id) => ucSphereById.get(id) === ucSphereFilter);
  }

  function countSelection(stats) {
    const kind = browseKind || selection.kind;
    if (kind === "amazonia") return stats.total;
    const stateScope = parentStateScope || (browseKind && selection.kind === "estados" ? selection.ids : null);
    if (stateScope && kind !== "estados") {
      const selectedAreas = !browseKind && selection.kind === kind ? selection.ids : null;
      return stats.by_state[kind].reduce((sum, [[states, ids], count]) => {
        if (!states.some((id) => stateScope.has(id))) return sum;
        const matchingIds = selectedAreas ? ids.filter((id) => selectedAreas.has(id)) : ids;
        if (!matchingIds.length) return sum;
        if (kind === "ucs" && ucSphereFilter &&
            !matchingIds.some((id) => ucSphereById.get(id) === ucSphereFilter)) return sum;
        return sum + count;
      }, 0);
    }
    return stats[kind].reduce((sum, [ids, count]) => {
      const selectedIds = browseKind ? ids : ids.filter((id) => selection.ids.has(id));
      if (!selectedIds.length) return sum;
      if (kind === "ucs" && ucSphereFilter &&
          !selectedIds.some((id) => ucSphereById.get(id) === ucSphereFilter)) return sum;
      return sum + count;
    }, 0);
  }

  function monthlySeries() {
    if (!annualData) return { rows: [] };
    const localEnd = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Manaus", year: "numeric", month: "numeric",
    }).formatToParts(new Date(annualData.end_utc_inclusive)).map((part) => [part.type, part.value]));
    const currentMonth = Number(localEnd.year) === annualData.year ? Number(localEnd.month) : 0;
    const values = Array.from({ length: 12 }, (_, index) => {
      const month = annualData.months[index];
      return month && index < currentMonth ? countSelection(month.reference) : null;
    });
    const december = historicalData?.years.find((year) => year.year === annualData.year - 1)?.months[11].reference;
    const previousDecember = december?.available ? countSelection(december) : null;
    const averages = values.map((_, index) => {
      if (!historicalData) return null;
      const years = historicalData.years.filter((year) => year.months[index].reference.available);
      if (!years.length) return { value: null, years: [] };
      const sum = years.reduce((total, year) => total + countSelection(year.months[index].reference), 0);
      return {
        value: sum / years.length, sum,
        years: years.map((year) => year.year),
      };
    });
    const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });
    const rows = values.map((value, index) => {
      const name = monthName.format(new Date(Date.UTC(annualData.year, index, 1)));
      const partial = value != null && index + 1 === currentMonth;
      const average = averages[index];
      const incomplete = average?.value != null && average.years.length < annualData.year - 2012;
      const previous = calcularVariacaoMensal(value, index ? values[index - 1] : previousDecember);
      const reference = calcularVariacaoMensal(
        value == null || !average?.years.length ? null : value * average.years.length,
        average?.sum,
      );
      return { name, value, average, incomplete, partial, previous, reference };
    });
    return { rows, currentMonth, december, previousDecember };
  }

  function renderAnnual() {
    const list = $("monthly-list");
    monthlyChart?.destroy();
    monthlyChart = undefined;
    list.replaceChildren();
    if (!annualData) return;
    const { rows, currentMonth, december, previousDecember } = monthlySeries();
    const max = Math.max(0, ...rows.map(({ value, average }) => Math.max(value ?? 0, average?.value ?? 0)));
    const digits = Math.max(1, ...rows.map(({ value }) => value == null ? 1 : formatNumber.format(value).length),
      ...rows.map(({ average, incomplete }) => average?.value == null ? 1 :
        formatNumber.format(Math.round(average.value)).length + (incomplete ? 1 : 0)));
    const partialDigits = currentMonth ? formatNumber.format(rows[currentMonth - 1].value).length : 1;
    list.style.setProperty("--monthly-label-space", `max(calc(${digits}ch + 5px), calc(${partialDigits}ch + 43px))`);
    rows.forEach(({ name: label, value, average, incomplete, partial, previous, reference }, index) => {
      const row = document.createElement("div");
      row.className = "monthly-row";
      row.setAttribute("role", "img");
      row.style.setProperty("--bar-width", `${max && value != null ? 100 * value / max : 0}%`);
      row.dataset.partial = String(partial);
      row.dataset.average = average?.value == null ? "none" : "available";
      row.style.setProperty("--average-width", `${max && average?.value != null ? 100 * average.value / max : 0}%`);
      const name = document.createElement("span");
      name.className = "monthly-name";
      name.textContent = label;
      const bars = document.createElement("div");
      bars.className = "monthly-bars";
      const currentTrack = document.createElement("div");
      currentTrack.className = "monthly-track";
      const currentScale = document.createElement("div");
      currentScale.className = "monthly-scale";
      const currentBar = document.createElement("span");
      currentBar.className = "monthly-bar monthly-bar-current";
      const count = document.createElement("strong");
      count.className = "monthly-value monthly-value-current";
      count.textContent = value == null ? "—" : formatNumber.format(value);
      if (partial) {
        const tag = document.createElement("span");
        tag.className = "monthly-partial";
        tag.textContent = "Parcial";
        count.append(tag);
      }
      currentScale.append(currentBar, count);
      currentTrack.append(currentScale);
      const averageTrack = document.createElement("div");
      averageTrack.className = "monthly-track monthly-track-average";
      const averageScale = document.createElement("div");
      averageScale.className = "monthly-scale";
      const averageBar = document.createElement("span");
      averageBar.className = "monthly-bar monthly-bar-average";
      const mean = document.createElement("small");
      mean.className = "monthly-value monthly-value-average";
      mean.textContent = average?.value == null ? "—" :
        `${formatNumber.format(Math.round(average.value))}${incomplete ? "*" : ""}`;
      if (average?.years.length) {
        row.title = `Média de ${average.years.length} ${average.years.length === 1 ? "ano" : "anos"}: ${average.years.join(", ")}.`;
      } else if (historicalData) {
        row.title = "Nenhum ano com registros diários do satélite de referência neste mês.";
      }
      if (value != null) {
        const start = Date.UTC(annualData.year, index, 1, 4);
        const end = partial ? Date.parse(annualData.end_utc_inclusive) : Date.UTC(annualData.year, index + 1, 1, 4);
        row.title += ` Período no fuso ${getTimeZone()}: ${formatDateTime(start)} – ${formatDateTime(end)} (${partial ? "fim inclusivo" : "fim exclusivo"}).`;
      }
      if (index === 0) {
        row.title += previousDecember == null
          ? ` Dezembro de ${annualData.year - 1}: dados indisponíveis.`
          : ` Dezembro de ${annualData.year - 1}: ${formatNumber.format(previousDecember)} focos (${december.sensor}).`;
      }
      const badges = document.createElement("div");
      badges.className = "monthly-badges";
      for (const [result, cssClass] of [[previous, "monthly-badge-previous"], [reference, "monthly-badge-reference"]]) {
        const badge = document.createElement("span");
        badge.className = `monthly-badge ${cssClass}`;
        badge.dataset.trend = result.tipo;
        badge.textContent = result.texto;
        badge.style.setProperty("--badge-length", String(result.texto.length));
        if (result.tipo !== "indisponivel") {
          badge.style.setProperty("--badge-color", corVariacaoMensal(result.percentual ?? 300));
        }
        badges.append(badge);
      }
      row.setAttribute("aria-label", `${name.textContent}: ${value == null ? "focos indisponíveis" : `${formatNumber.format(value)} focos${partial ? ", mês parcial" : ""}`}. Média: ${mean.textContent}. ${row.title} Variação frente ao mês anterior: ${previous.texto}; frente à média: ${reference.texto}.`);
      averageScale.append(averageBar, mean);
      averageTrack.append(averageScale);
      bars.append(currentTrack, averageTrack);
      row.append(name, bars, badges);
      const card = document.createElement("div");
      card.className = "priority-area-item monthly-card";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "monthly-card-button";
      button.setAttribute("aria-expanded", String(expandedMonth === index));
      button.setAttribute("aria-label", `${row.getAttribute("aria-label")} ${expandedMonth === index ? "Fechar" : "Abrir"} gráfico diário.`);
      button.append(row);
      const panel = document.createElement("div");
      panel.className = "monthly-card-details";
      panel.hidden = expandedMonth !== index;
      card.classList.toggle("is-expanded", expandedMonth === index);
      card.append(button, panel);
      list.append(card);
      button.addEventListener("click", () => {
        expandedMonth = expandedMonth === index ? null : index;
        renderAnnual();
        list.querySelectorAll(".monthly-card-button")[index].focus();
      });
      if (expandedMonth === index) renderMonthlyDaily(panel, index, name.textContent);
    });
    $("monthly-status").textContent = `${annualData.year} · até ${formatDateTime(annualData.end_utc_inclusive)} (${getTimeZone()})`;
    $("monthly-legend-average-label").textContent = `Média mensal de referência (2012–${annualData.year - 1})`;
    if (historicalData) {
      $("monthly-baseline-note").textContent = monthlyReferenceNote(annualData.year);
    }

    function renderMonthlyDaily(panel, index, name) {
      const heading = document.createElement("h3");
      heading.textContent = `${name} de ${annualData.year}`;
      const headingBar = document.createElement("div");
      headingBar.className = "monthly-card-detail-heading";
      const close = document.createElement("button");
      close.type = "button";
      close.className = "monthly-card-close";
      close.textContent = "−";
      close.setAttribute("aria-label", `Minimizar gráfico de ${name}`);
      close.addEventListener("click", () => {
        expandedMonth = null;
        renderAnnual();
        list.querySelectorAll(".monthly-card-button")[index].focus();
      });
      headingBar.append(heading, close);
      const note = document.createElement("p");
      note.className = "status-message";
      const errors = [];
      if (historicalDailyError) errors.push(`Média diária indisponível: ${historicalDailyError}`);
      else if (!historicalDailyData) errors.push("Carregando média diária histórica…");
      if (annualDailyError) errors.push(`Focos diários indisponíveis: ${annualDailyError}`);
      else if (!annualDailyData) errors.push("Carregando focos diários…");
      else if (annualDailyData.end_utc_inclusive !== annualData.end_utc_inclusive) {
        errors.push("Focos diários indisponíveis: os dados foram atualizados. Recarregue a página.");
      }
      const localEnd = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Manaus", year: "numeric", month: "numeric", day: "numeric",
      }).formatToParts(new Date(annualData.end_utc_inclusive)).map((part) => [part.type, part.value]));
      const partial = Number(localEnd.year) === annualData.year && Number(localEnd.month) === index + 1;
      const length = new Date(Date.UTC(annualData.year, index + 1, 0)).getUTCDate();
      const historicDays = historicalDailyData?.months[index].days;
      const currentValid = annualDailyData && annualDailyData.end_utc_inclusive === annualData.end_utc_inclusive;
      const current = new Map(currentValid ? annualDailyData.days.map((item) => [item.date, item.reference]) : []);
      const partialDate = partial
        ? `${annualData.year}-${String(index + 1).padStart(2, "0")}-${String(localEnd.day).padStart(2, "0")}`
        : null;
      const waiting = currentValid && partialDate && current.get(partialDate)?.total === 0;
      note.textContent = `${errors.join(" ")}${currentValid && partial ? waiting
        ? " Aguardando o primeiro registro NOAA-20 do dia na Amazônia Legal."
        : " Último dia parcial; trecho tracejado e dados provisórios." : ""}`.trim();
      note.classList.toggle("error", Boolean(historicalDailyError || annualDailyError));
      panel.append(headingBar, note);
      const days = Array.from({ length }, (_, offset) => {
        const day = offset + 1;
        const date = `${annualData.year}-${String(index + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const historic = historicDays?.[offset];
        return {
          day,
          value: current.has(date) && !(waiting && date === partialDate) ? countSelection(current.get(date)) : null,
          mean: historic?.years.length ? countSelection(historic.sum) / historic.years.length : null,
          years: historic?.years || [],
        };
      });
      const legend = document.createElement("div");
      legend.className = "trend-legend";
      legend.innerHTML = '<span><i class="trend-daily"></i>Focos diários</span><span><i class="trend-mean"></i>Média histórica diária</span>';
      const visual = document.createElement("div");
      visual.className = "trend-visual";
      const canvas = document.createElement("canvas");
      canvas.className = "trend-chart";
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `Focos diários e média histórica diária em ${name} de ${annualData.year}. Valores na tabela abaixo.`);
      visual.append(canvas);
      const details = document.createElement("details");
      details.className = "trend-details";
      const summary = document.createElement("summary");
      summary.textContent = "Ver valores diários";
      const table = document.createElement("table");
      const header = table.createTHead().insertRow();
      for (const label of ["Dia", "Focos", "Média histórica", "Anos"]) {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = label;
        header.append(cell);
      }
      const body = table.createTBody();
      const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
      for (const day of days) {
        const row = body.insertRow();
        for (const text of [day.day, day.value == null ? "—" : formatNumber.format(day.value),
          day.mean == null ? "—" : decimal.format(day.mean), day.years.join(", ") || "—"]) {
          row.insertCell().textContent = text;
        }
      }
      details.append(summary, table);
      panel.append(legend, visual, details);
      if (typeof Chart === "undefined") {
        note.textContent += " Gráfico indisponível; consulte a tabela.";
        return;
      }
      monthlyChart = new Chart(canvas, {
        type: "line",
        data: {
          labels: days.map((day) => String(day.day).padStart(2, "0")),
          datasets: [
            { label: "Focos diários", data: days.map((day) => day.value), borderColor: "#ef4444",
              backgroundColor: "rgba(239,68,68,.16)", fill: true, tension: .2, spanGaps: false,
              segment: { borderDash: (context) => partial && !waiting && context.p1DataIndex === Number(localEnd.day) - 1 ? [5, 4] : undefined },
              pointRadius: (context) => partial && !waiting && context.dataIndex === Number(localEnd.day) - 1 ? 4 : 2,
              pointBackgroundColor: (context) => partial && !waiting && context.dataIndex === Number(localEnd.day) - 1 ? "#111827" : "#ef4444" },
            { label: "Média histórica diária", data: days.map((day) => day.mean), borderColor: "#f59e0b",
              fill: false, tension: .2, pointRadius: 0, spanGaps: false },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          interaction: { mode: "index", intersect: false },
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: "#9ca3af", maxTicksLimit: 8 }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: "#9ca3af" }, grid: { color: "rgba(255,255,255,.08)" } },
          },
        },
      });
    }
  }

  function validStats(stats) {
    return stats && Number.isSafeInteger(stats.total) && stats.total >= 0 && areaKinds.every((kind) =>
      Array.isArray(stats[kind]) && !stats[kind].some((group) => !Array.isArray(group) || group.length !== 2 ||
        !Array.isArray(group[0]) || group[0].some((id) => typeof id !== "string") ||
        !Number.isSafeInteger(group[1]) || group[1] <= 0) &&
      stats[kind].reduce((sum, group) => sum + group[1], 0) === stats.total) &&
      STATE_CROSS_KINDS.every((kind) =>
        Array.isArray(stats.by_state?.[kind]) &&
        !stats.by_state[kind].some((group) => !Array.isArray(group) || group.length !== 2 ||
          !Array.isArray(group[0]) || group[0].length !== 2 ||
          group[0].some((ids) => !Array.isArray(ids) || ids.some((id) => typeof id !== "string")) ||
          !Number.isSafeInteger(group[1]) || group[1] <= 0) &&
        stats.by_state[kind].reduce((sum, group) => sum + group[1], 0) === stats.total);
  }

  function selectedSensors() {
    return satellite === "ambos" ? ["NOAA-20", "NOAA-21"] : [satellite];
  }

  function bandCount(index) {
    const stats = periodData.bands[index].satellites;
    return selectedSensors().reduce((sum, sensor) => sum + countSelection(stats[sensor]), 0);
  }

  function renderPeriodCounts() {
    const mismatch = periodData && data &&
      Date.parse(periodData.end_utc_inclusive) !== Date.parse(data.metadata.end_utc_inclusive);
    if (mismatch) {
      countsStatus.classList.add("error");
      countsStatus.textContent = "Contagens indisponíveis: os dados foram atualizados. Recarregue a página.";
    } else if (periodData) {
      countsStatus.classList.remove("error");
      countsStatus.textContent = "";
    }
    for (const [index, button] of periodButtons.entries()) {
      const text = periodData && !mismatch ? formatNumber.format(bandCount(index)) : "—";
      const count = button.querySelector(".fire-period-count");
      count.textContent = text;
      count.style.setProperty("--count-length", String(text.length));
      button.setAttribute("aria-label", `${FIRE_AGE_BANDS[index].label}: ${text === "—" ? "contagem indisponível" : `${text} focos na faixa`}`);
    }
  }

  async function loadPeriodCounts() {
    countsStatus.textContent = "Carregando contagens dos períodos…";
    try {
      const next = await fetchJSON("./data/live/focos_contagens.json");
      if (Number.isNaN(Date.parse(next.end_utc_inclusive)) || !Array.isArray(next.bands) ||
          next.bands.length !== FIRE_AGE_BANDS.length || next.bands.some((band, index) =>
            band.window !== FIRE_AGE_BANDS[index].key ||
            ["NOAA-20", "NOAA-21"].some((sensor) => !validStats(band.satellites?.[sensor]))) ||
          (next.trend_24h !== undefined && ["atual", "anterior"].some((key) =>
            ["NOAA-20", "NOAA-21"].some((sensor) => !validStats(next.trend_24h?.[key]?.[sensor]))))) {
        throw new Error("Formato das contagens inválido.");
      }
      periodData = next;
      renderPeriodCounts();
      renderTrend();
    } catch (error) {
      periodData = undefined;
      loadErrors.period = `Contagens dos períodos indisponíveis: ${error.message}`;
      countsStatus.classList.add("error");
      countsStatus.textContent = loadErrors.period;
      renderPeriodCounts();
      renderTrend();
    }
  }

  function trendData() {
    const end = data && Date.parse(data.metadata.end_utc_inclusive);
    const dailyMismatch = dailyData && data && Date.parse(dailyData.end_utc_inclusive) !== end;
    const periodMismatch = periodData && ((data && Date.parse(periodData.end_utc_inclusive) !== end) ||
      (dailyData && Date.parse(periodData.end_utc_inclusive) !== Date.parse(dailyData.end_utc_inclusive)));
    const days = dailyData && !dailyMismatch ? dailyData.days.map((day) => ({
      date: day.date,
      value: countSelection(day.satellites["NOAA-20"]),
    })) : [];
    const currentDay = dailyData?.current_day && !dailyMismatch ? {
      date: dailyData.current_day.date,
      value: countSelection(dailyData.current_day.satellites["NOAA-20"]),
      partial: true,
    } : null;
    const rolling = periodData?.trend_24h && !periodMismatch ? Object.fromEntries(
      ["atual", "anterior"].map((key) => [key, countSelection(periodData.trend_24h[key]["NOAA-20"])]),
    ) : null;
    let statusError;
    if (dailyMismatch) {
      statusError = "Evolução indisponível: os dados foram atualizados. Recarregue a página.";
    } else if (periodMismatch) {
      statusError = "Comparação de 24h indisponível: dados atualizados. Recarregue a página.";
    } else if (dailyError) {
      statusError = `Evolução diária indisponível: ${dailyError}`;
    }
    return { days, currentDay, rolling, statusError, end: dailyData?.end_utc_inclusive };
  }

  function renderTrend() {
    const next = trendData();
    trend.render(next);
    trendStatus.classList.toggle("error", Boolean(next.statusError));
  }

  async function loadDaily() {
    trendStatus.textContent = "Carregando evolução diária…";
    try {
      const next = await fetchJSON("./data/live/focos_diarios.json");
      const end = new Date(next.end_utc_inclusive);
      const midnight = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
      if (Number.isNaN(end.getTime()) || !Array.isArray(next.days) || next.days.length > 60 ||
          next.current_day?.date !== new Date(midnight).toISOString().slice(0, 10) ||
          ["NOAA-20", "NOAA-21"].some((sensor) => !validStats(next.current_day.satellites?.[sensor])) ||
          next.days.some((day, index) =>
            day.date !== new Date(midnight - (next.days.length - index) * 86400000).toISOString().slice(0, 10) ||
            ["NOAA-20", "NOAA-21"].some((sensor) => !validStats(day.satellites?.[sensor])))) {
        throw new Error("Formato ou período dos dados diários inválido.");
      }
      dailyData = next;
      dailyError = undefined;
      renderTrend();
    } catch (error) {
      dailyData = undefined;
      dailyError = error.message;
      renderTrend();
    }
  }

  async function loadHistorical() {
    const status = $("monthly-baseline-status");
    try {
      const next = await fetchJSON("./data/live/focos_historicos.json");
      const year = new Date().getUTCFullYear();
      if (!Array.isArray(next.years) || next.years.length !== year - 2012 || next.years.some((item, index) =>
        item.year !== 2012 + index || !Array.isArray(item.months) || item.months.length !== 12 ||
        item.months.some((month, monthIndex) => {
          const stats = month.reference;
          const days = new Date(Date.UTC(item.year, month.month, 0)).getUTCDate();
          return month.month !== monthIndex + 1 ||
            !validStats(stats) || stats.sensor !== (item.year < 2021 ? "NPP-375" : "NOAA-20") ||
            typeof stats.available !== "boolean" ||
            !Number.isInteger(stats.observed_days) || stats.observed_days < 0 || stats.observed_days > days ||
            (stats.available && stats.observed_days !== days);
        }))) throw new Error("Formato ou período do histórico inválido.");
      historicalData = next;
      status.classList.remove("error");
      status.textContent = "";
      $("monthly-baseline-note").textContent = monthlyReferenceNote(year);
      renderAnnual();
    } catch (error) {
      historicalData = undefined;
      loadErrors.historical = `Média histórica indisponível: ${error.message}`;
      status.classList.add("error");
      status.textContent = loadErrors.historical;
      renderAnnual();
    }
  }

  async function loadMonthlyDaily() {
    try {
      const next = await fetchJSON("./data/live/focos_anuais_diarios.json");
      const end = new Date(next.end_utc_inclusive);
      if (!Number.isInteger(next.year) || Number.isNaN(end.getTime()) || end.getUTCFullYear() !== next.year ||
          !Array.isArray(next.days) || next.days.some((day, index) =>
            day.date !== new Date(Date.UTC(next.year, 0, index + 1)).toISOString().slice(0, 10) ||
            !validStats(day.reference))) {
        throw new Error("Formato dos focos diários inválido.");
      }
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Manaus", year: "numeric", month: "numeric", day: "numeric",
      }).formatToParts(end).map((part) => [part.type, part.value]));
      const expected = Number(parts.year) === next.year
        ? (Date.UTC(next.year, Number(parts.month) - 1, Number(parts.day)) - Date.UTC(next.year, 0, 1)) / 86400000 + 1 : 0;
      if (next.days.length !== expected) throw new Error("Período dos focos diários incompleto.");
      annualDailyData = next;
      annualDailyError = undefined;
    } catch (error) {
      annualDailyData = undefined;
      annualDailyError = error.message;
    }
    renderAnnual();
  }

  async function loadDailyAverage() {
    try {
      const next = await fetchJSON("./data/live/focos_medias_diarias.json");
      const year = new Date().getUTCFullYear();
      if (next.first_year !== 2012 || next.last_year !== year - 1 || next.timezone !== "America/Manaus" ||
          !Array.isArray(next.months) || next.months.length !== 12 || next.months.some((month, index) =>
            month.month !== index + 1 || !Array.isArray(month.days) ||
            month.days.length !== new Date(Date.UTC(2000, index + 1, 0)).getUTCDate() ||
            month.days.some((day, offset) => day.day !== offset + 1 || !validStats(day.sum) ||
              !Array.isArray(day.years) || day.years.some((value, i) =>
                !Number.isInteger(value) || value < next.first_year || value > next.last_year ||
                (i > 0 && value <= day.years[i - 1]))))) {
        throw new Error("Formato da média diária histórica inválido.");
      }
      historicalDailyData = next;
      historicalDailyError = undefined;
    } catch (error) {
      historicalDailyData = undefined;
      historicalDailyError = error.message;
    }
    renderAnnual();
  }

  async function loadAnnual() {
    try {
      const next = await fetchJSON("./data/live/focos_mensais.json");
      const end = new Date(next.end_utc_inclusive);
      if (!Number.isInteger(next.year) || Number.isNaN(end.getTime()) || end.getUTCFullYear() !== next.year ||
          !Array.isArray(next.months) || next.months.length !== end.getUTCMonth() + 1 ||
          next.months.some((month, index) => month.month !== index + 1 || !validStats(month.reference) || ["NOAA-20", "NOAA-21"].some((sensor) => {
            const stats = month.satellites?.[sensor];
            return !validStats(stats);
          }))) throw new Error("Formato da distribuição mensal inválido.");
      if (next.year !== new Date().getUTCFullYear()) throw new Error("Dados do ano corrente ainda indisponíveis.");
      annualData = next;
      $("monthly-status").classList.remove("error");
      renderAnnual();
    } catch (error) {
      loadErrors.annual = `Não foi possível carregar a distribuição mensal: ${error.message}`;
      $("monthly-status").classList.add("error");
      $("monthly-status").textContent = loadErrors.annual;
    }
  }

  function isFireStale(end) {
    return Date.now() - end.getTime() > 13 * 60 * 60 * 1000;
  }

  function renderFireStatus() {
    if (!data) return;
    const meta = data.metadata;
    const end = new Date(meta.end_utc_inclusive);
    const stale = isFireStale(end);
    status.classList.remove("error");
    status.textContent = `${formatNumber.format(selectedEntries.length)} focos · Faixas: ${FIRE_AGE_BANDS.filter((band) => selectedBands.has(band.key)).map((band) => band.key).join(", ")} · Atualização: ${formatDateTime(end)} (${getTimeZone()}). Dados provisórios.${stale ? " Atualização atrasada: o período termina na última atualização, não no horário atual." : ""}`;
  }

  function collectFires(source) {
    const counts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
    const sensorCounts = { "NOAA-20": 0, "NOAA-21": 0 };
    const stateScope = parentStateScope || (browseKind && selection.kind === "estados" ? selection.ids : null);
    const nestedKind = browseKind || (parentStateScope ? selection.kind : null);
    const entries = [];
    if (source) {
      for (const entry of source.entries) {
        if (satellite !== "ambos" && entry.properties.satellite !== satellite) continue;
        if (!selectedBands.has(entry.band)) continue;
        if (stateScope && !entry.properties.areas.estados.some((id) => stateScope.has(id))) continue;
        if (nestedKind) {
          const scopedIds = entry.properties.areas[nestedKind];
          if (!scopedIds.length || (!browseKind &&
              !scopedIds.some((id) => selection.ids.has(id)))) continue;
          for (const id of scopedIds) {
            counts[nestedKind].set(id, (counts[nestedKind].get(id) || 0) + 1);
          }
        } else {
          for (const kind of areaKinds) {
            for (const id of entry.properties.areas[kind]) counts[kind].set(id, (counts[kind].get(id) || 0) + 1);
          }
        }
        if (!stateScope && browseKind && !entry.properties.areas[browseKind].length) continue;
        if (!stateScope && !browseKind && selection.kind !== "amazonia" &&
            !entry.properties.areas[selection.kind].some((id) => selection.ids.has(id))) continue;
        if (ucSphereFilter && !matchesUcSphere(entry.properties.areas)) continue;
        entries.push(entry);
        sensorCounts[entry.properties.satellite] += 1;
      }
    }
    return { entries, counts, sensorCounts };
  }

  function render() {
    const { entries, counts, sensorCounts } = collectFires(mode === "anomaly" ? null : data);
    selectedEntries = entries.sort((a, b) => a.timestamp - b.timestamp);
    if (data && mode === "fires") renderFireStatus();
    let rankingCounts = counts;
    let rankingTotal = selectedEntries.length;
    let thermalCounts = null;
    if (mode === "thermal") {
      rankingCounts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
      thermalCounts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
      rankingTotal = 0;
      for (const feature of thermalFeatures || []) {
        const { areas, active } = feature.properties;
        if (!matchesSelection(areas)) continue;
        rankingTotal++;
        for (const kind of areaKinds) {
          for (const id of new Set(areas[kind])) {
            rankingCounts[kind].set(id, (rankingCounts[kind].get(id) || 0) + 1);
            if (active) thermalCounts[kind].set(id, (thermalCounts[kind].get(id) || 0) + 1);
          }
        }
      }
    } else if (mode === "priority") {
      rankingCounts = Object.fromEntries(areaKinds.map((kind) => [kind, new Map()]));
      rankingTotal = 0;
      for (const feature of priorityFeatures || []) {
        const areas = priorityScopedAreas(feature.properties);
        if (!matchesSelection(areas)) continue;
        rankingTotal++;
        for (const kind of areaKinds) {
          for (const id of areas[kind]) rankingCounts[kind].set(id, (rankingCounts[kind].get(id) || 0) + 1);
        }
      }
    }
    renderTerritory(rankingCounts, rankingTotal, sensorCounts, thermalCounts);
    if (mode === "fires") {
      renderPeriodCounts();
      renderTrend();
      renderAnnual();
    }
    if (map.hasLayer(fireLayer)) fireLayer.schedule();
    for (const listener of selectionListeners) listener();
  }

  function matchesSelection(areas) {
    const stateScope = parentStateScope || (browseKind && selection.kind === "estados" ? selection.ids : null);
    if (stateScope && !areas.estados.some((id) => stateScope.has(id))) return false;
    const kind = browseKind || (parentStateScope ? selection.kind : null);
    if (kind && (!areas[kind].length || (!browseKind && !areas[kind].some((id) => selection.ids.has(id))))) return false;
    if (!stateScope && !browseKind && selection.kind !== "amazonia" &&
        !areas[selection.kind].some((id) => selection.ids.has(id))) return false;
    return !ucSphereFilter || matchesUcSphere(areas);
  }

  function priorityScopedAreas(properties) {
    const scope = parentStateScope || (browseKind && selection.kind === "estados" ? selection.ids : null);
    if (!scope) return properties.areas;
    const areas = Object.fromEntries(areaKinds.map((kind) => [kind, []]));
    for (const state of scope) {
      const membership = properties.areas_por_estado[state];
      if (!membership) continue;
      areas.estados.push(state);
      for (const kind of STATE_CROSS_KINDS) areas[kind].push(...membership[kind]);
    }
    for (const kind of STATE_CROSS_KINDS) areas[kind] = [...new Set(areas[kind])];
    return areas;
  }

  function stateStyle(feature) {
    const active = (stateSelection && feature.properties.abbrev_state === stateSelection.id) ||
      (selection.kind === "estados" && selection.ids.has(feature.properties.abbrev_state)) ||
      (parentStateScope && parentStateScope.has(feature.properties.abbrev_state)) ||
      (selection.kind === "municipios" && municipalityScope?.has(feature.properties.abbrev_state));
    return { color: active ? "#f0f3f6" : "#9ca9b9", weight: active ? 2 : 1, fillOpacity: 0, pane: "territoryPane" };
  }

  function municipalityStyle(feature) {
    const active = selection.kind === "municipios" && selection.ids.has(String(feature.properties.code_muni));
    return { color: active ? "#ff5252" : "#9ca9b9", weight: active ? 2 : 0.7, fillOpacity: 0, fillColor: "#ff5252", pane: "territoryPane" };
  }

  function areaBoundaryStyle(kind, feature) {
    const ids = boundaryPreview?.kind === kind ? boundaryPreview.ids :
      (selection.kind === kind ? selection.ids : new Set());
    const areaId = feature.properties.area_id;
    const stateScope = activeStateScope();
    const areaStates = stateIdsByArea[kind].get(areaId);
    const inScope = !stateScope || [...(areaStates || [])].some((id) => stateScope.has(id));
    const active = inScope && (ids.has(areaId) ||
      (kind === "ucs" && ucSphereFilter && ucSphereById.get(areaId) === ucSphereFilter));
    return {
      color: active ? "#ff5252" : "#b9d1c5",
      weight: active ? 2 : 1,
      opacity: inScope ? 1 : 0,
      fillOpacity: 0,
      fillColor: "#ff5252",
      pane: "territoryPane",
    };
  }

  function refreshStyles() {
    if (stateLayer) stateLayer.setStyle(stateStyle);
    if (municipalityLayer) municipalityLayer.setStyle(municipalityStyle);
    for (const kind of ["ucs", "tis"]) {
      if (areaBoundaryLayers[kind]) areaBoundaryLayers[kind].setStyle((feature) => areaBoundaryStyle(kind, feature));
    }
    territoryMask.schedule();
  }

  async function syncAreaBoundaries(zoomIds = null) {
    const version = ++boundaryVersion;
    const kind = boundaryPreview?.kind || (selection.kind === "ucs" || selection.kind === "tis" ? selection.kind : null);
    if (displayedBoundary) {
      map.removeLayer(displayedBoundary);
      displayedBoundary = null;
    }
    if (!kind || (!visible && !zoomIds?.size)) {
      boundaryStatus.hidden = true;
      return;
    }
    boundaryStatus.hidden = false;
    boundaryStatus.classList.remove("error");
    boundaryStatus.textContent = `Carregando limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")}…`;
    try {
      if (!areaBoundaryLayers[kind]) {
        if (!areaBoundaryData[kind]) areaBoundaryData[kind] = fetchJSON(`./data/live/limites_${kind}.geojson`);
        const request = areaBoundaryData[kind];
        let collection;
        try {
          collection = await request;
        } catch (error) {
          if (areaBoundaryData[kind] === request) delete areaBoundaryData[kind];
          throw error;
        }
        if (version !== boundaryVersion) return;
        const ids = new Set(catalog[kind].map((item) => item.id));
        if (collection.type !== "FeatureCollection" || !Array.isArray(collection.features) ||
            collection.features.length !== ids.size || collection.features.some((feature) =>
              !ids.delete(feature.properties?.area_id) || !["Polygon", "MultiPolygon"].includes(feature.geometry?.type) ||
              !Array.isArray(feature.geometry.coordinates) || !feature.geometry.coordinates.length)) {
          throw new Error("Limites incompatíveis com o catálogo territorial.");
        }
        areaBoundaryLayers[kind] = L.geoJSON(collection, {
          pane: "territoryPane",
          style: (feature) => areaBoundaryStyle(kind, feature),
          onEachFeature: (feature, layer) => layer.on("click", (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            const stateScope = activeStateScope();
            const areaStates = stateIdsByArea[kind].get(feature.properties.area_id);
            if (stateScope && ![...(areaStates || [])].some((id) => stateScope.has(id))) return;
            if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
              selectAreaFromInteraction(kind, feature.properties.area_id, event.originalEvent.shiftKey);
            }
          }),
        });
      }
      if (version !== boundaryVersion) return;
      const layer = areaBoundaryLayers[kind];
      territoryMask.schedule();
      if (visible) {
        displayedBoundary = layer.addTo(map);
        displayedBoundary.setStyle((feature) => areaBoundaryStyle(kind, feature));
      }
      boundaryStatus.textContent = `Limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")} exibidos; clique em uma área para selecioná-la.`;
      if (zoomIds?.size) {
        const targets = layer.getLayers().filter((item) => zoomIds.has(item.feature.properties.area_id));
        if (targets.length !== zoomIds.size) throw new Error("Limite territorial selecionado não encontrado.");
        fitLayers(targets);
      }
    } catch (error) {
      if (version !== boundaryVersion) return;
      delete areaBoundaryData[kind];
      boundaryStatus.classList.add("error");
      boundaryStatus.textContent = `Não foi possível carregar os limites de ${categoryNames[kind].toLocaleLowerCase("pt-BR")}: ${error.message}`;
      reportNavigationError(boundaryStatus.textContent);
    }
  }

  function setSelection(kind, ids, name, zoomIds = null, mapName = name, scopeStateIds = null, scopeName = null, preserveMobileSelection = false) {
    if (mobileSelectionKind && !preserveMobileSelection) endMobileSelection();
    clearNavigationError();
    browseKind = null;
    if (kind !== "ucs") ucSphereFilter = null;
    boundaryPreview = null;
    selection = { kind, ids: new Set(ids), name, mapName };
    parentStateScope = scopeStateIds ? new Set(scopeStateIds) : null;
    parentStateName = parentStateScope ? scopeName : null;
    renderBreadcrumb();
    refreshStyles();
    render();
    syncAreaBoundaries(zoomIds);
  }

  function selectAmazonia(zoom) {
    selectionVersion += 1;
    stateSelection = null;
    municipalityScope = null;
    if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
    setSelection("amazonia", [], "Amazônia Legal");
    territoryStatus.classList.remove("error");
    if (states) territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
    if (zoom && stateLayer) map.fitBounds(stateLayer.getBounds(), { padding: [20, 20] });
  }

  function selectParentStates(zoom) {
    if (!parentStateScope) return;
    const ids = new Set(parentStateScope);
    parentStateScope = null;
    parentStateName = null;
    if (ids.size === 1) selectState([...ids][0], zoom);
    else selectAreas("estados", ids);
  }

  async function showMunicipalities(stateIds, version, zoomIds) {
    territoryStatus.textContent = "Carregando municípios…";
    try {
      if (!municipalities) municipalities = await fetchJSON("./data/live/limites_municipios.geojson");
      if (version !== selectionVersion) return;
      if (municipalities.type !== "FeatureCollection" || !Array.isArray(municipalities.features)) throw new Error("Limites de municípios inválidos.");
      if (municipalityLayer) map.removeLayer(municipalityLayer);
      municipalityLayer = L.geoJSON(municipalities, {
        pane: "territoryPane",
        filter: (feature) => stateIds.has(feature.properties.abbrev_state),
        style: municipalityStyle,
        onEachFeature: (feature, layer) => {
          const id = String(feature.properties.code_muni);
          registerMobileTerritory(layer, "municipios", id);
          layer.on("click", (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            if (mobileSelectionKind) {
              if (mobileSelectionKind === "municipios") selectMobileTerritory("municipios", id);
              else mobileStatus.textContent = "Limpe a seleção de estados antes de selecionar municípios.";
            } else if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
              selectAreaFromInteraction("municipios", id, event.originalEvent.shiftKey);
            }
          });
        },
      }).addTo(map);
      territoryMask.schedule();
      if (!municipalityLayer.getLayers().length) throw new Error("Nenhum limite municipal encontrado para os estados selecionados.");
      territoryStatus.textContent = "Selecione um município no mapa ou na lista.";
      if (zoomIds.size) {
        const targets = municipalityLayer.getLayers().filter((layer) => zoomIds.has(String(layer.feature.properties.code_muni)));
        if (targets.length !== zoomIds.size) throw new Error("Limite de município selecionado não encontrado.");
        fitLayers(targets);
      }
    } catch (error) {
      if (version !== selectionVersion) return;
      territoryStatus.textContent = `Não foi possível carregar os municípios: ${error.message}`;
      territoryStatus.classList.add("error");
      reportNavigationError(territoryStatus.textContent);
    }
  }

  function selectState(id, zoom) {
    if (!catalog) return;
    const item = catalog.estados.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Estado não encontrado no catálogo."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    if (municipalityLayer && stateSelection?.id !== id) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = { id, name: item.nome };
    municipalityScope = new Set([id]);
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("estados", [id], item.nome);
    if (zoom && stateLayer) {
      const target = stateLayer.getLayers().find((layer) => layer.feature.properties.abbrev_state === id);
      if (target) map.fitBounds(target.getBounds(), { padding: [20, 20] });
      else reportNavigationError("Limite de estado selecionado não encontrado.");
    }
    showMunicipalities(new Set([id]), version, new Set());
  }

  function selectMunicipality(id, zoom) {
    if (!catalog) return;
    const item = catalog.municipios.find((entry) => entry.id === id);
    if (!item) { territoryStatus.textContent = "Município não encontrado no catálogo."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    const state = catalog.estados.find((entry) => entry.id === item.uf);
    if (!state) { territoryStatus.textContent = "Estado do município não encontrado."; territoryStatus.classList.add("error"); reportNavigationError(territoryStatus.textContent); return; }
    const keepScope = municipalityScope?.has(state.id) && (selection.kind === "estados" || selection.kind === "municipios");
    const nestedStateIds = browseKind && selection.kind === "estados"
      ? activeStateScope() : parentStateScope;
    const nestedStateLabel = nestedStateIds ? activeStateName(nestedStateIds) : null;
    municipalityScope = keepScope ? municipalityScope : new Set([state.id]);
    if (municipalityLayer) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    stateSelection = municipalityScope.size === 1 ? { id: state.id, name: state.nome } : null;
    const version = ++selectionVersion;
    territoryStatus.classList.remove("error");
    setSelection("municipios", [id], item.nome, null, `${item.nome} - ${item.uf}`,
      nestedStateIds, nestedStateLabel);
    showMunicipalities(municipalityScope, version, new Set(zoom ? [id] : []));
  }

  function selectAreaFromInteraction(kind, id, additive) {
    if (additive) {
      const ids = new Set(boundaryPreview?.kind === kind ? boundaryPreview.ids : selection.kind === kind ? selection.ids : []);
      ids.add(id);
      selectAreas(kind, ids);
    } else if (kind === "estados") selectState(id, true);
    else if (kind === "municipios") selectMunicipality(id, true);
    else selectAreas(kind, new Set([id]));
  }

  function fitLayers(layers) {
    const bounds = L.latLngBounds();
    for (const layer of layers) bounds.extend(layer.getBounds());
    map.fitBounds(bounds, { padding: [20, 20] });
  }

  function selectAreas(kind, ids, { mobileMulti = false } = {}) {
    const nestedStateIds = kind === "estados" ? null : activeStateScope();
    const nestedStateLabel = nestedStateIds ? activeStateName(nestedStateIds) : null;
    const items = catalog[kind].filter((item) => ids.has(item.id));
    if (!items.length || items.length !== ids.size) {
      territoryStatus.textContent = "Seleção territorial inválida.";
      territoryStatus.classList.add("error");
      reportNavigationError(territoryStatus.textContent);
      return;
    }
    if (!mobileMulti && items.length === 1 && kind === "estados") { selectState(items[0].id, true); return; }
    if (!mobileMulti && items.length === 1 && kind === "municipios") { selectMunicipality(items[0].id, true); return; }
    let stateIds;
    let parentState = null;
    if (kind === "municipios") {
      stateIds = new Set(items.map((item) => item.uf));
      if (stateIds.has(undefined) || [...stateIds].some((id) => !catalog.estados.some((state) => state.id === id))) {
        territoryStatus.textContent = "Estado de município selecionado não encontrado.";
        territoryStatus.classList.add("error");
        reportNavigationError(territoryStatus.textContent);
        return;
      }
      if (municipalityScope && (selection.kind === "estados" || selection.kind === "municipios") &&
          [...stateIds].every((id) => municipalityScope.has(id))) stateIds = new Set(municipalityScope);
      if (stateIds.size === 1) parentState = catalog.estados.find((state) => state.id === items[0].uf);
    }
    const version = ++selectionVersion;
    if (municipalityLayer && (!mobileMulti || kind !== "municipios")) {
      map.removeLayer(municipalityLayer);
      municipalityLayer = null;
    }
    municipalityScope = kind === "municipios" ? stateIds : kind === "estados" ? new Set(ids) : null;
    stateSelection = mobileMulti && kind === "estados" && items.length === 1
      ? { id: items[0].id, name: items[0].nome }
      : nestedStateIds?.size === 1
      ? { id: [...nestedStateIds][0], name: nestedStateLabel }
      : parentState ? { id: parentState.id, name: parentState.nome } : null;
    territoryStatus.classList.remove("error");
    const name = items.length === 1 ? items[0].nome : `${formatNumber.format(items.length)} ${categoryNames[kind].toLocaleLowerCase("pt-BR")}`;
    const mapName = kind === "municipios" && items.length === 1 ? `${name} - ${items[0].uf}` : name;
    setSelection(kind, ids, name, kind === "ucs" || kind === "tis" ? ids : null, mapName,
      nestedStateIds, nestedStateLabel, mobileMulti);
    if (kind === "municipios") {
      if (!mobileMulti) showMunicipalities(stateIds, version, new Set(ids));
    } else if (kind === "estados") {
      const targets = stateLayer.getLayers().filter((layer) => ids.has(layer.feature.properties.abbrev_state));
      if (targets.length !== ids.size) {
        territoryStatus.classList.add("error");
        territoryStatus.textContent = "Limite de estado selecionado não encontrado.";
        reportNavigationError(territoryStatus.textContent);
        return;
      }
      territoryStatus.textContent = mobileMulti
        ? "Seleção múltipla de estados ativa. Toque em outros estados ou limpe a seleção."
        : "Estados selecionados. Escolha um estado para navegar pelos municípios.";
      if (!mobileMulti) {
        fitLayers(targets);
        showMunicipalities(municipalityScope, version, new Set());
      }
    } else {
      territoryStatus.textContent = "Selecione áreas no mapa ou no menu territorial.";
    }
  }

  async function loadTerritories() {
    try {
      const [nextCatalog, nextStates] = await Promise.all([
        fetchJSON("./data/live/territorios_focos.json"),
        fetchJSON("./data/live/limites_estados.geojson"),
      ]);
      const stateIds = new Set(nextCatalog.estados?.map((item) => item.id));
      if (areaKinds.some((kind) => !Array.isArray(nextCatalog[kind]) || nextCatalog[kind].some((item) => typeof item.id !== "string" || typeof item.nome !== "string")) ||
          nextCatalog.ucs.some((item) => !ucSpheres.includes(item.esfera)) ||
          ["ucs", "tis"].some((kind) => nextCatalog[kind].some((item) =>
            !Array.isArray(item.estados) || item.estados.some((id) => !stateIds.has(id)))) ||
          nextStates.type !== "FeatureCollection" || !Array.isArray(nextStates.features)) throw new Error("Catálogo ou limites estaduais inválidos.");
      catalog = nextCatalog;
      ucSphereById = new Map(catalog.ucs.map((item) => [item.id, item.esfera]));
      for (const kind of ["ucs", "tis"]) {
        stateIdsByArea[kind] = new Map(catalog[kind].map((item) => [item.id, new Set(item.estados)]));
      }
      states = nextStates;
      stateLayer = L.geoJSON(states, {
        pane: "territoryPane",
        style: stateStyle,
        onEachFeature: (feature, layer) => {
          const id = feature.properties.abbrev_state;
          registerMobileTerritory(layer, "estados", id);
          layer.on("click", (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            if (mobileSelectionKind) {
              if (mobileSelectionKind === "estados") selectMobileTerritory("estados", id);
              else mobileStatus.textContent = "Limpe a seleção de municípios antes de selecionar estados.";
            } else if (event.originalEvent.shiftKey || !showPoint(event.containerPoint)) {
              selectAreaFromInteraction("estados", id, event.originalEvent.shiftKey);
            }
          });
        },
      }).addTo(map);
      territoryMask.schedule();
      territoryStatus.classList.remove("error");
      territoryStatus.textContent = "Selecione um estado no mapa ou na lista.";
      appendAddFilter();
      render();
    } catch (error) {
      loadErrors.catalog = `Não foi possível carregar os territórios: ${error.message}`;
      territoryStatus.classList.add("error");
      territoryStatus.textContent = loadErrors.catalog;
      reportNavigationError(territoryStatus.textContent);
    }
  }

  async function load() {
    if (request) request.abort();
    const current = new AbortController();
    request = current;
    data = null;
    loadErrors.fires = null;
    status.classList.remove("error");
    status.textContent = "Carregando focos…";
    render();
    try {
      const next = await fetchJSON(`./data/live/focos_${currentWindow}.geojson`, current.signal);
      if (current !== request) return;
      const end = Date.parse(next.metadata?.end_utc_inclusive);
      if (next.type !== "FeatureCollection" || !Array.isArray(next.features) || next.metadata?.count !== next.features.length ||
          Number.isNaN(Date.parse(next.metadata?.start_utc_exclusive)) || Number.isNaN(end)) throw new Error("Formato dos focos operacionais inválido.");
      const entries = next.features.map((feature) => {
        const p = feature.properties;
        const coords = feature.geometry?.coordinates;
        const timestamp = Date.parse(p?.acq_datetime_utc);
        if (feature.geometry?.type !== "Point" || !Array.isArray(coords) || coords.length !== 2 ||
            coords.some((value) => !Number.isFinite(value)) || !["NOAA-20", "NOAA-21"].includes(p?.satellite) ||
            !p.areas || areaKinds.some((kind) => !Array.isArray(p.areas[kind])) ||
            timestamp <= Date.parse(next.metadata.start_utc_exclusive)) throw new Error("Registro de foco inválido.");
        return { lon: coords[0], lat: coords[1], timestamp, band: fireAgeBand(timestamp, end),
          displayBand: fireDisplayAgeBand(timestamp, end), properties: p };
      });
      data = { metadata: next.metadata, entries };
      render();
    } catch (error) {
      if (error.name === "AbortError" || current !== request) return;
      loadErrors.fires = `Não foi possível carregar os focos: ${error.message}`;
      status.classList.add("error");
      status.textContent = loadErrors.fires;
    }
  }

  function updatePeriodSelection() {
    for (const button of periodButtons) {
      const active = selectedBands.has(button.dataset.fireWindow);
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    const nextWindow = [...FIRE_AGE_BANDS].reverse().find((item) => selectedBands.has(item.key))?.key;
    if (!nextWindow) {
      if (request) request.abort();
      request = null;
      fireLoad = null;
      data = null;
      loadErrors.fires = "Nenhuma faixa selecionada.";
      render();
      status.classList.remove("error");
      status.textContent = loadErrors.fires;
    } else if (nextWindow !== currentWindow || !data) {
      currentWindow = nextWindow;
      fireLoad = load();
    } else {
      render();
    }
  }
  for (const button of periodButtons) button.addEventListener("click", () => {
    const band = button.dataset.fireWindow;
    if (selectedBands.has(band)) selectedBands.delete(band);
    else selectedBands.add(band);
    updatePeriodSelection();
  });
  for (const button of satelliteButtons) button.addEventListener("click", () => {
    satellite = button.dataset.fireSatellite;
    for (const option of satelliteButtons) {
      const active = option === button;
      option.classList.toggle("active", active);
      option.setAttribute("aria-pressed", String(active));
    }
    render();
  });
  for (const button of ucSphereButtons) button.addEventListener("click", () => {
    const sphere = button.dataset.ucSphere;
    ucSphereFilter = ucSphereFilter === sphere ? null : sphere;
    render();
    if (browseKind === "ucs" || selection.kind === "ucs") refreshStyles();
  });
  document.addEventListener("click", (event) => {
    const path = event.composedPath();
    if (!territoryMenu.hidden && !path.includes(territoryMenu) && !path.includes(breadcrumb) &&
        !path.includes(menuTrigger)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !territoryMenu.hidden) closeMenu(true);
  });
  onTimeZoneChange(() => {
    if (popupTime) popupTime.element.textContent = `${formatDateTime(popupTime.timestamp)} (${getTimeZone()})`;
    renderFireStatus();
    renderTrend();
    renderAnnual();
  });
  map.on("click", (event) => { if (visible) showPoint(event.containerPoint); });
  renderBreadcrumb();
  const territoriesLoad = loadTerritories();
  let fireLoad = load();
  const reportLoads = Promise.all([territoriesLoad, loadPeriodCounts(), loadDaily(), loadAnnual(), loadHistorical()]);
  loadMonthlyDaily();
  loadDailyAverage();
  return {
    async getReportData() {
      await reportLoads;
      let pending;
      do {
        pending = fireLoad;
        await pending;
      } while (pending !== fireLoad);
      const fires = data ? collectFires(data) : null;
      const updated = data?.metadata.end_utc_inclusive ?? null;
      const total = fires?.entries.length ?? null;
      const rankingKind = territoryRankingKind();
      const ranking = catalog && fires
        ? rankingRows(rankingKind, fires.counts, total, "fires", true)
          .map(({ name, count, percent }) => ({ name, count, percent }))
        : [];
      const daily = trendData();
      const samePeriod = periodData && updated && Date.parse(updated) === Date.parse(periodData.end_utc_inclusive);
      const area = !browseKind && selection.ids.size === 1 && ["ucs", "tis"].includes(selection.kind)
        ? catalog?.[selection.kind].find((item) => selection.ids.has(item.id)) : null;
      return {
        kind: browseKind || selection.kind,
        name: territoryName(),
        sphere: ucSphereFilter || area?.esfera,
        states: area?.estados,
        stateScope: parentStateName || stateSelection?.name,
        filteredGroup: Boolean(browseKind || (ucSphereFilter && !area)),
        sensors: selectedSensors().map((name) => ({ name, count: fires?.sensorCounts[name] ?? null })),
        bands: FIRE_AGE_BANDS.flatMap(({ key }, index) => selectedBands.has(key) ? [{
          label: compactBands[index].replace(/([hd])$/, " $1"),
          count: samePeriod ? bandCount(index) : null, color: colors[key],
        }] : []),
        updated,
        stale: updated != null && isFireStale(new Date(updated)),
        total,
        error: [loadErrors.fires, loadErrors.catalog].filter(Boolean).join(" ") || null,
        rankingKind,
        ranking,
        trend: {
          ...trend.getSeries(daily),
          end: daily.end ?? periodData?.end_utc_inclusive ?? null,
          error: daily.statusError || loadErrors.period || (daily.rolling ? null : "Comparação de 24 horas indisponível."),
        },
        monthly: {
          year: annualData?.year ?? null,
          end: annualData?.end_utc_inclusive ?? null,
          rows: monthlySeries().rows.map(({ name, value, average, incomplete, partial, previous, reference }) => ({
            name, value, average: average?.value ?? null, incomplete, partial,
            previous: previous.texto, reference: reference.texto,
          })),
          error: [loadErrors.annual, loadErrors.historical].filter(Boolean).join(" ") || null,
        },
      };
    },
    getSelectionBounds() {
      if (selection.kind === "amazonia") return stateLayer ? stateLayer.getBounds() : L.latLngBounds(AMAZONIA_BOUNDS);
      const layer = selection.kind === "estados" ? stateLayer :
        selection.kind === "municipios" ? municipalityLayer : areaBoundaryLayers[selection.kind];
      if (!layer) return null;
      const targets = layer.getLayers().filter((item) => {
        const properties = item.feature.properties;
        const id = selection.kind === "estados" ? properties.abbrev_state :
          selection.kind === "municipios" ? String(properties.code_muni) : properties.area_id;
        return selection.ids.has(id);
      });
      if (targets.length !== selection.ids.size) return null;
      const bounds = L.latLngBounds();
      for (const target of targets) bounds.extend(target.getBounds());
      return bounds;
    },
    onSelectionChange(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    territoryNames(kind, ids) {
      const wanted = new Set(ids);
      return (catalog?.[kind] || []).filter((item) => wanted.has(item.id))
        .map((item) => ({ id: item.id, name: item.nome, state: item.uf }));
    },
    getTerritorySelection() {
      const stateScope = activeStateScope();
      return {
        kind: selection.kind,
        ids: [...selection.ids],
        name: selection.name,
        stateScope: stateScope ? [...stateScope] : null,
      };
    },
    selectTerritory(kind, id) {
      if (kind === "amazonia") {
        selectAmazonia(true);
        return true;
      }
      if (!areaKinds.includes(kind) || !catalog?.[kind]?.some((item) => item.id === id)) {
        const message = "Território não encontrado no catálogo.";
        territoryStatus.textContent = message;
        territoryStatus.classList.add("error");
        reportNavigationError(message);
        return false;
      }
      if (kind === "estados") selectState(id, true);
      else if (kind === "municipios") selectMunicipality(id, true);
      else selectAreaFromInteraction(kind, id, false);
      return true;
    },
    matchesSelection,
    isPriorityMode() {
      return mode === "priority";
    },
    matchesPrioritySelection(properties) {
      return matchesSelection(priorityScopedAreas(properties));
    },
    setPriorityFeatures(features) {
      priorityFeatures = features;
      if (mode === "priority") render();
    },
    setThermalFeatures(features) {
      thermalFeatures = features;
      if (mode === "thermal") render();
    },
    setAnalysisVisible(value) {
      analysisVisible = value;
    },
    setVisibleBands(bands) {
      visibleBands = new Set(bands);
      if (map.hasLayer(fireLayer)) fireLayer.schedule();
    },
    setVisibleDisplayBands(bands) {
      visibleDisplayBands.clear();
      for (const band of bands) visibleDisplayBands.add(String(band));
      if (map.hasLayer(fireLayer)) fireLayer.schedule();
    },
    setVisible(value) {
      this.setMode(value ? "fires" : "anomaly");
    },
    setMode(nextMode) {
      if (!["fires", "anomaly", "thermal", "priority", "air"].includes(nextMode)) throw new Error("Modo de mapa inválido.");
      if (mode === nextMode) return;
      if (mobileSelectionKind) endMobileSelection();
      closeMenu();
      navigationStates[mode] = {
        selection, stateSelection, municipalityScope, parentStateScope, parentStateName, browseKind, ucSphereFilter,
      };
      const next = navigationStates[nextMode] || {
        selection, stateSelection, municipalityScope, parentStateScope, parentStateName, browseKind,
        ucSphereFilter: nextMode === "fires" ? ucSphereFilter : null,
      };
      mode = nextMode;
      visible = mode !== "anomaly";
      ({ selection, stateSelection, municipalityScope, parentStateScope, parentStateName, browseKind, ucSphereFilter } = next);
      boundaryPreview = browseKind === "ucs" || browseKind === "tis"
        ? { kind: browseKind, ids: new Set() } : null;
      const version = ++selectionVersion;
      if (municipalityLayer) { map.removeLayer(municipalityLayer); municipalityLayer = null; }
      clearNavigationError();
      renderBreadcrumb();
      refreshStyles();
      syncAreaBoundaries();
      boundaryPane.style.pointerEvents = visible ? "auto" : "none";
      if (mode === "fires") {
        fireLayer.addTo(map);
      } else {
        if (map.hasLayer(fireLayer)) map.removeLayer(fireLayer);
      }
      render();
      if (browseKind === "municipios") {
        showMunicipalities(activeStateScope() || new Set(catalog.estados.map((item) => item.id)), version, new Set());
      } else if (municipalityScope?.size && (selection.kind === "estados" || selection.kind === "municipios")) {
        showMunicipalities(municipalityScope, version, new Set());
      }
    },
  };
}
