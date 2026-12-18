import { DISTRIBUTION_LEGEND, hexAt, hexCenter, hexVertices } from "./grid.js?v=6";
import { prioritizeHexClicks } from "./anomaly-interaction.js";
import { AMAZONIA_BOUNDS, initOperationalFires } from "./operational-fires.js?v=81";
import { initThermalAnomaly, THERMAL_LEGEND_COLORS } from "./thermal-anomaly.js?v=35";
import { initTimeZone } from "./time-zone.js";
import { initLayersManager } from "./layers-manager.js?v=62";
import { SOUTH_AMERICA_BOUNDS } from "./wind-layer.js?v=6";
import { initLocationControl } from "./location-control.js?v=1";
import { initGeoPdfExport, renderCanvasForExport } from "./geopdf.js?v=12";
import { initTerritorialReport } from "./territorial-report.js?v=6";
import { initPriorityAreas, PRIORITY_PERIMETER, PRIORITY_SYMBOL_RADIUS_METERS } from "./priority-areas.js?v=23";
import { initCamsAirQuality } from "./cams-air-quality.js?v=36";
import { renderMapLegend } from "./map-legend.js?v=3";
import { dailyBackground } from "./card-sparkline.js";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const buttons = [...document.querySelectorAll("[data-days]")];
let activeRequest;
let dismissedMapHint = null;
let tileWarningDismissed = false;

document.getElementById("sim-control")?.remove();
const currentUrl = new URL(window.location.href);
if (currentUrl.searchParams.has("sim")) {
  currentUrl.searchParams.delete("sim");
  window.history.replaceState(window.history.state, "", `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
}

document.querySelectorAll(".map-alert-close").forEach((button) => {
  button.addEventListener("click", () => {
    const status = button.previousElementSibling;
    if (status.id === "map-hint") dismissedMapHint = status.textContent;
    if (status.id === "tile-status") tileWarningDismissed = true;
    status.hidden = true;
  });
});

function showMapHint(message) {
  const hint = $("map-hint");
  if (message !== dismissedMapHint) dismissedMapHint = null;
  hint.textContent = message;
  hint.hidden = message === dismissedMapHint;
}

const creatorDialog = $("creator-dialog");
$("creator-open").addEventListener("click", () => creatorDialog.showModal());
creatorDialog.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    creatorDialog.close();
  }
});

function configurePoloScrollAnimation() {
  const svg = document.querySelector(".polo-scroll-animation svg");
  if (!svg) return;

  const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const animatedChildren = Array.from(svg.childNodes, (node) => node.cloneNode(true));
  let motionReduced = false;

  function updateMotion() {
    if (preference.matches === motionReduced) return;
    if (preference.matches) {
      svg.querySelectorAll("animate, animateTransform").forEach((element) => element.remove());
      motionReduced = true;
    } else {
      svg.replaceChildren(...animatedChildren.map((node) => node.cloneNode(true)));
      motionReduced = false;
    }
  }

  updateMotion();
  if (preference.addEventListener) preference.addEventListener("change", updateMotion);
  else preference.addListener(updateMotion);
}

configurePoloScrollAnimation();
initTimeZone($("time-zone"), $("reference-clock"));

const layersDrawer = $("layers-drawer");
const layersPanel = $("layers-panel");
const layersToggle = $("layers-toggle");
const layersMapArea = layersDrawer.parentElement;
const layersMobile = window.matchMedia("(max-width: 800px)");
const sidebar = document.querySelector(".sidebar");
const scrollTrigger = document.querySelector(".polo-scroll-trigger");
const panelViewport = $("sidebar-panel-viewport");
const panelTrack = $("sidebar-panel-track");
const labelTrack = $("polo-label-track");
const territorialPanel = $("territorial-panel");
let mobileLayersOpen = false;
let panelHeightTimer;
let swipeStart = null;
let layersDrag = null;
let suppressLayersClick = false;

function setLayersOpen(open) {
  layersDrawer.classList.toggle("is-open", open);
  layersMapArea.classList.toggle("layers-open", open);
  layersPanel.toggleAttribute("inert", !open);
  layersPanel.setAttribute("aria-hidden", String(!open));
  $("map-legend-panel").hidden = open;
  layersToggle.setAttribute("aria-expanded", String(open));
  layersToggle.setAttribute("aria-label", `${open ? "Fechar" : "Abrir"} gerenciador de camadas`);
}

function layersWidthLimits() {
  const max = Math.max(0, layersMapArea.clientWidth - 120);
  return { min: Math.min(240, max), max };
}

function setLayersWidth(width) {
  layersMapArea.style.setProperty("--layers-user-width", `${width}px`);
}

function restoreLayersWidth(width) {
  if (width) layersMapArea.style.setProperty("--layers-user-width", width);
  else layersMapArea.style.removeProperty("--layers-user-width");
}

function finishLayersDrag(event, cancelled = false) {
  if (!layersDrag || event.pointerId !== layersDrag.pointerId) return;
  const drag = layersDrag;
  layersDrag = null;
  if (drag.moved) {
    if (cancelled) {
      restoreLayersWidth(drag.originalWidth);
      setLayersOpen(drag.wasOpen);
    } else {
      const { min, max } = layersWidthLimits();
      if (drag.width < min / 2) {
        setLayersOpen(false);
        restoreLayersWidth(drag.originalWidth);
      } else {
        setLayersWidth(Math.min(max, Math.max(min, drag.width)));
      }
      suppressLayersClick = true;
      setTimeout(() => { suppressLayersClick = false; }, 0);
    }
    layersMapArea.classList.remove("layers-resizing");
  }
}

layersToggle.addEventListener("pointerdown", (event) => {
  if (layersMobile.matches || !event.isPrimary || event.button !== 0) return;
  const wasOpen = layersToggle.getAttribute("aria-expanded") === "true";
  layersDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startWidth: Math.max(0, layersToggle.getBoundingClientRect().left - layersMapArea.getBoundingClientRect().left - 12),
    originalWidth: layersMapArea.style.getPropertyValue("--layers-user-width"),
    wasOpen,
    moved: false,
    width: 0,
  };
  layersToggle.setPointerCapture(event.pointerId);
});
layersToggle.addEventListener("pointermove", (event) => {
  if (!layersDrag || event.pointerId !== layersDrag.pointerId) return;
  const delta = event.clientX - layersDrag.startX;
  if (!layersDrag.moved && Math.abs(delta) < 5) return;
  if (!layersDrag.moved) {
    layersDrag.moved = true;
    layersMapArea.classList.add("layers-resizing");
  }
  layersDrag.width = Math.min(layersWidthLimits().max, Math.max(0, layersDrag.startWidth + delta));
  setLayersWidth(layersDrag.width);
  setLayersOpen(true);
});
layersToggle.addEventListener("pointerup", (event) => finishLayersDrag(event));
layersToggle.addEventListener("pointercancel", (event) => finishLayersDrag(event, true));
layersToggle.addEventListener("lostpointercapture", (event) => finishLayersDrag(event, true));
layersToggle.addEventListener("click", () => {
  if (suppressLayersClick) return;
  setLayersOpen(layersToggle.getAttribute("aria-expanded") !== "true");
});
layersToggle.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const open = layersToggle.getAttribute("aria-expanded") === "true";
  if (!open) {
    if (event.key === "ArrowRight") setLayersOpen(true);
    return;
  }
  const { min, max } = layersWidthLimits();
  const savedWidth = parseFloat(layersMapArea.style.getPropertyValue("--layers-user-width"));
  const width = Math.min(max, Number.isFinite(savedWidth) ? savedWidth : layersDrawer.getBoundingClientRect().width);
  if (event.key === "ArrowLeft" && width <= min) {
    setLayersOpen(false);
  } else {
    setLayersWidth(Math.min(max, Math.max(min, width + (event.key === "ArrowRight" ? 40 : -40))));
  }
});
layersDrawer.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && layersDrag?.moved) {
    event.preventDefault();
    event.stopPropagation();
    const pointerId = layersDrag.pointerId;
    finishLayersDrag({ pointerId }, true);
    if (layersToggle.hasPointerCapture(pointerId)) layersToggle.releasePointerCapture(pointerId);
    layersToggle.focus();
    return;
  }
  if (event.key === "Escape" && layersToggle.getAttribute("aria-expanded") === "true") {
    event.stopPropagation();
    setLayersOpen(false);
    layersToggle.focus();
  }
});
function setMobilePanel(showLayers) {
  mobileLayersOpen = showLayers;
  territorialPanel.toggleAttribute("inert", showLayers);
  territorialPanel.setAttribute("aria-hidden", String(showLayers));
  layersPanel.toggleAttribute("inert", !showLayers);
  layersPanel.setAttribute("aria-hidden", String(!showLayers));
  $("map-legend-panel").hidden = showLayers;
  panelViewport.setAttribute("aria-label", `${showLayers ? "Gerenciador de camadas" : "Inteligência territorial"}. Deslize ou use as setas para trocar de painel.`);
  panelTrack.classList.toggle("is-layers", showLayers);
  labelTrack.classList.toggle("is-layers", showLayers);
}

function updateMobilePanelHeight() {
  if (layersMobile.matches && !swipeStart?.dragging && !panelHeightTimer) {
    panelViewport.style.height = `${(mobileLayersOpen ? layersPanel : territorialPanel).offsetHeight}px`;
  }
}

function prepareMobileSlide(direction) {
  // Mantém o painel ativo no lado de onde o gesto começa.
  const reversed = (direction > 0) === mobileLayersOpen;
  for (const track of [panelTrack, labelTrack]) {
    track.classList.add("is-dragging");
    track.classList.toggle("is-reversed", reversed);
  }
  const start = mobileLayersOpen !== reversed ? 0 : -panelViewport.clientWidth;
  panelTrack.style.transform = `translateX(${start}px)`;
  labelTrack.style.transform = `translateX(${start === 0 ? 0 : -100}%)`;
  return start;
}

function finishMobileTransition(showLayers) {
  clearTimeout(panelHeightTimer);
  panelViewport.style.height = `${Math.max(layersPanel.offsetHeight, territorialPanel.offsetHeight)}px`;
  panelTrack.classList.remove("is-dragging");
  labelTrack.classList.remove("is-dragging");
  setMobilePanel(showLayers);
  panelTrack.style.transform = "";
  labelTrack.style.transform = "";
  panelHeightTimer = setTimeout(() => {
    panelHeightTimer = null;
    updateMobilePanelHeight();
  }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300);
}

function updateLayersLayout() {
  if (layersDrag) {
    const pointerId = layersDrag.pointerId;
    finishLayersDrag({ pointerId }, true);
    if (layersToggle.hasPointerCapture(pointerId)) layersToggle.releasePointerCapture(pointerId);
  }
  clearTimeout(panelHeightTimer);
  panelHeightTimer = null;
  swipeStart = null;
  panelTrack.classList.remove("is-dragging", "is-reversed");
  labelTrack.classList.remove("is-dragging", "is-reversed");
  panelTrack.style.transform = "";
  labelTrack.style.transform = "";
  setLayersOpen(false);
  if (layersMobile.matches) {
    layersPanel.hidden = false;
    panelTrack.insertBefore(layersPanel, territorialPanel);
    panelViewport.classList.add("is-mobile-ready");
    panelViewport.setAttribute("tabindex", "0");
    panelViewport.setAttribute("role", "region");
    setMobilePanel(false);
    updateMobilePanelHeight();
  } else {
    panelViewport.classList.remove("is-mobile-ready");
    panelViewport.removeAttribute("tabindex");
    panelViewport.removeAttribute("role");
    panelViewport.removeAttribute("aria-label");
    panelViewport.style.height = "";
    territorialPanel.removeAttribute("inert");
    territorialPanel.removeAttribute("aria-hidden");
    layersPanel.hidden = false;
    layersDrawer.insertBefore(layersPanel, layersToggle);
    labelTrack.classList.remove("is-layers");
  }
}

panelViewport.addEventListener("keydown", (event) => {
  if (!layersMobile.matches || event.target !== panelViewport) return;
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    prepareMobileSlide(event.key === "ArrowRight" ? 1 : -1);
    // Aplica a posição inicial antes de iniciar a transição por teclado.
    panelTrack.getBoundingClientRect();
    labelTrack.getBoundingClientRect();
    finishMobileTransition(!mobileLayersOpen);
  }
});
scrollTrigger.addEventListener("click", () => {
  if (layersMobile.matches && mobileLayersOpen) finishMobileTransition(false);
});
layersMobile.addEventListener("change", updateLayersLayout);
const panelResizeObserver = new ResizeObserver(updateMobilePanelHeight);
panelResizeObserver.observe(territorialPanel);
panelResizeObserver.observe(layersPanel);
updateLayersLayout();

sidebar.addEventListener("touchstart", (event) => {
  if (swipeStart?.dragging) finishMobileTransition(mobileLayersOpen);
  swipeStart = null;
  if (!layersMobile.matches || event.touches.length !== 1 ||
      !event.target.closest("#sidebar-panel-viewport, .polo-scroll-invite") ||
      event.target.closest("input, select, textarea, canvas, #layers-catalog, .layer-track, .layer-temporal, [contenteditable='true']")) return;
  for (let element = event.target; element && element !== sidebar; element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowX)) return;
  }
  const touch = event.touches[0];
  swipeStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
}, { passive: true });
sidebar.addEventListener("touchmove", (event) => {
  if (!swipeStart || event.touches.length !== 1) return;
  const touch = Array.from(event.touches).find((item) => item.identifier === swipeStart.id);
  if (!touch) return;
  const dx = touch.clientX - swipeStart.x;
  const dy = touch.clientY - swipeStart.y;
  if (!swipeStart.dragging) {
    if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
      swipeStart = null;
      return;
    }
    if (Math.abs(dx) < 12 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
    clearTimeout(panelHeightTimer);
    panelHeightTimer = null;
    swipeStart.dragging = true;
    swipeStart.direction = Math.sign(dx);
    panelViewport.style.height = `${Math.max(layersPanel.offsetHeight, territorialPanel.offsetHeight)}px`;
    swipeStart.startPosition = prepareMobileSlide(swipeStart.direction);
  }
  if (event.cancelable) event.preventDefault();
  const width = panelViewport.clientWidth;
  const x = Math.max(-width, Math.min(0, swipeStart.startPosition + dx));
  panelTrack.style.transform = `translateX(${x}px)`;
  labelTrack.style.transform = `translateX(${x / width * 100}%)`;
}, { passive: false });
sidebar.addEventListener("touchend", (event) => {
  if (!swipeStart || !swipeStart.dragging) {
    swipeStart = null;
    return;
  }
  if (event.touches.length) {
    swipeStart = null;
    finishMobileTransition(mobileLayersOpen);
    return;
  }
  const touch = Array.from(event.changedTouches).find((item) => item.identifier === swipeStart.id);
  const dx = touch ? touch.clientX - swipeStart.x : 0;
  const showLayers = dx * swipeStart.direction >= 70 ? !mobileLayersOpen : mobileLayersOpen;
  if (event.cancelable) event.preventDefault();
  swipeStart = null;
  finishMobileTransition(showLayers);
}, { passive: false });
sidebar.addEventListener("touchcancel", () => {
  const dragging = swipeStart?.dragging;
  swipeStart = null;
  if (dragging) finishMobileTransition(mobileLayersOpen);
});

function formatDate(value) {
  const parts = value.split("-");
  if (parts.length !== 3 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Data inválida nos dados publicados.");
  }
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function init() {
  if (!window.L || !window.proj4) {
    throw new Error("Não foi possível carregar as bibliotecas do mapa. Verifique a conexão.");
  }
  const L = window.L;
  const proj4 = window.proj4;
  proj4.defs("EPSG:5880", "+proj=poly +lat_0=0 +lon_0=-54 +x_0=5000000 +y_0=10000000 +ellps=GRS80 +units=m +no_defs");
  const projection = proj4("EPSG:5880", "EPSG:4326");
  const mobileLayout = window.matchMedia("(max-width: 800px)");
  const map = L.map("map", {
    zoomControl: true,
    minZoom: 3,
    maxZoom: 18,
    zoomSnap: mobileLayout.matches ? 0.1 : 1,
    maxBounds: SOUTH_AMERICA_BOUNDS,
    maxBoundsViscosity: 1,
  });
  L.DomEvent.disableClickPropagation($("map-legend-panel"));
  L.DomEvent.disableScrollPropagation($("map-legend-panel"));
  const basemapAttribution = 'Tiles &copy; Esri, HERE, Garmin, <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community';
  const basemapLayers = [];
  for (const layer of ["World_Dark_Gray_Base", "World_Dark_Gray_Reference"]) {
    const tiles = L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${layer}/MapServer/tile/{z}/{y}/{x}`, {
      maxNativeZoom: 15,
      maxZoom: 18,
      crossOrigin: "anonymous",
      attribution: basemapAttribution,
    });
    tiles.on("tileerror", () => { if (!tileWarningDismissed) $("tile-status").hidden = false; });
    tiles.addTo(map);
    basemapLayers.push(tiles);
  }
  map.fitBounds(AMAZONIA_BOUNDS, { padding: mobileLayout.matches ? [4, 4] : [20, 20] });
  function updateNavigationLimits() {
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const minimum = map.getBoundsZoom(SOUTH_AMERICA_BOUNDS, true);
    if (Number.isFinite(minimum)) map.setMinZoom(Math.max(3, Math.min(18, minimum)));
    map.panInsideBounds(SOUTH_AMERICA_BOUNDS, { animate: false });
  }
  updateNavigationLimits();
  initLocationControl(map, L, $("locate-user"), $("location-status"), SOUTH_AMERICA_BOUNDS);
  initGeoPdfExport(map, $("export-geopdf"), $("geopdf-status"));
  const fires = initOperationalFires(map, L);
  const thermal = initThermalAnomaly(map, L, fires, {
    onFireTempChange(listener) { return layersManager.onFireTempChange(listener); },
    toggleFireTemp(timestamp) { return layersManager.toggleFireTemp(timestamp); },
  });
  const priority = initPriorityAreas(map, L, fires, () => {
    if (layersMobile.matches && mobileLayersOpen) finishMobileTransition(false);
  });
  const airQuality = initCamsAirQuality(map, L);
  initTerritorialReport(map, $("export-territorial-report"), $("territorial-report-status"), {
    getSelection: fires.getTerritorySelection,
    fires: fires.getReportData, thermal: thermal.getReportData, anomaly: getAnomalyReport,
    priority: priority.getReportData, air: airQuality.getReportData,
  });
  const mapArea = document.querySelector(".map-area");
  let scrollFrame;
  const updateMapHeight = () => {
    scrollFrame = null;
    mapArea.style.setProperty("--map-scroll", `${Math.max(0, window.scrollY)}px`);
  };
  window.addEventListener("scroll", () => {
    if (scrollFrame == null) scrollFrame = requestAnimationFrame(updateMapHeight);
  }, { passive: true });
  updateMapHeight();
  new ResizeObserver(() => {
    mapArea.classList.toggle("layers-narrow", mapArea.classList.contains("layers-open") && map.getContainer().clientWidth < 320);
    mapArea.classList.toggle("layers-catalog-narrow", mapArea.classList.contains("layers-open") && map.getContainer().clientWidth < 470);
    const selectionBounds = fires.getSelectionBounds();
    const wasVisible = mobileLayout.matches && selectionBounds && map.getBounds().contains(selectionBounds);
    map.invalidateSize({ animate: false });
    updateNavigationLimits();
    if (wasVisible && !map.getBounds().contains(selectionBounds)) {
      map.fitBounds(selectionBounds, { padding: [20, 20], animate: false });
    }
  }).observe(map.getContainer());
  const anomalyPane = map.createPane("anomalyPane");
  anomalyPane.style.zIndex = "460";
  anomalyPane.style.pointerEvents = "none";
  let selectedHex = null;
  let analysisVisible = true;
  let analysisOpacity = 1;
  let visibleAnomalyColors = new Set(DISTRIBUTION_LEGEND.map((item) => item.color));
  const cellSide = 25000;
  renderMapLegend($("anomaly-map-legend"), {
    title: "COMPARAÇÃO LOCAL", subtitle: `Células de ${cellSide * 2 / 1000} km`,
    description: "Ausência de cor não indica ausência de fogo. Resultado exploratório, não mede área queimada.",
    classes: DISTRIBUTION_LEGEND.map(({ color, label }) => ({
      color, label, control: { mode: "anomaly", category: color },
    })),
  });
  renderMapLegend($("thermal-map-legend"), {
    title: "ANOMALIA TÉRMICA", subtitle: "GOES-19",
    description: "Indica áreas com temperatura de superfície elevada, NÃO focos de calor/queimadas individuais. As anomalias sem detecção na hora mais recente perdem opacidade conforme a idade.",
    warning: { short: "Não representa focos individuais", full: "Indica áreas com temperatura de superfície elevada, NÃO focos de calor/queimadas individuais." },
    classes: [
      { color: THERMAL_LEGEND_COLORS.active, label: "Ativa", secondary: "Na hora mais recente", kind: "dot",
        fullLabel: "Ativa na hora mais recente", symbolColor: THERMAL_LEGEND_COLORS.active,
        symbolBorder: `1px solid ${THERMAL_LEGEND_COLORS.outline}`,
        control: { mode: "thermal", category: "active" } },
      { color: THERMAL_LEGEND_COLORS.inactive, label: "Sem detecção na hora mais recente", secondary: "Transparência conforme a idade",
        kind: "opacity-dots", symbolColor: THERMAL_LEGEND_COLORS.inactive,
        control: { mode: "thermal", category: "inactive" } },
    ],
  });
  renderMapLegend($("priority-map-legend"), {
    title: "ÁREAS PRIORITÁRIAS", subtitle: "Experimental · Faixas de 24h",
    description: `Faixas de 24h antes do foco mais recente da área. Aro ilustrativo de ${PRIORITY_SYMBOL_RADIUS_METERS * 2} m; aproxime para ler os números. Não representa perímetro de incêndio nem ausência de fogo fora das áreas.`,
    classes: [
      { color: PRIORITY_PERIMETER.color, symbolColor: PRIORITY_PERIMETER.outline, kind: "perimeter",
        label: "Perímetro de atenção", control: { id: "priority-legend-toggle", mode: "priority", category: "priority" } },
      ...Array.from({ length: 7 }, (_, index) => ({
        color: `var(--priority-day-${index + 1})`, label: `${index + 1}d`, kind: "day",
        control: { mode: "priority", category: `day-${index + 1}` },
        fullLabel: `${index + 1}d: faixa de ${index * 24} a menos de ${(index + 1) * 24} horas antes do foco mais recente da área`,
      })),
    ],
  });
  const cellColor = (values) => DISTRIBUTION_LEGEND[
    { atipico: 0, atipico_recorde: 1, normal: 2, sem_historico: 3 }[values.veredito]
  ].color;

  const HexLayer = L.Layer.extend({
    renderForExport(targetMap, scale) {
      const copy = Object.create(this);
      copy.exporting = true;
      renderCanvasForExport(copy, targetMap, "anomalyPane", scale);
    },
    onAdd(currentMap) {
      this.map = currentMap;
      this.canvas = L.DomUtil.create("canvas", "hex-canvas");
      this.canvas.setAttribute("aria-hidden", "true");
      anomalyPane.appendChild(this.canvas);
      currentMap.on("moveend zoomend resize", this.schedule, this);
      this.schedule();
    },
    onRemove(currentMap) {
      currentMap.off("moveend zoomend resize", this.schedule, this);
      if (this.frame) cancelAnimationFrame(this.frame);
      this.canvas.remove();
      $("map-hint").hidden = true;
      dismissedMapHint = null;
    },
    setEntries(entries, failed = false, blocked = "") {
      this.entries = entries;
      this.failed = failed;
      this.blocked = blocked;
      this.schedule();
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
      const hint = $("map-hint");
      if (!analysisVisible || analysisOpacity === 0) {
        if (!this.exporting) hint.hidden = true;
        return;
      }
      if (this.blocked) {
        if (!this.exporting) showMapHint(this.blocked);
        return;
      }
      if (!this.entries) {
        if (!this.exporting) showMapHint(this.failed ? "Dados de anomalia indisponíveis." : "Aguardando dados de anomalia.");
        return;
      }
      if (this.map.getZoom() < 6) {
        if (!this.exporting) showMapHint("Aproxime o mapa para visualizar as células.");
        return;
      }
      const bounds = this.map.getBounds();
      const south = bounds.getSouth() - 0.5;
      const north = bounds.getNorth() + 0.5;
      const west = bounds.getWest() - 0.5;
      const east = bounds.getEast() + 0.5;
      let drawn = 0;
      context.globalAlpha = 0.78;
      for (const entry of this.entries) {
        if (entry.lat < south || entry.lat > north || entry.lon < west || entry.lon > east) continue;
        const color = cellColor(entry.values);
        if (!visibleAnomalyColors.has(color)) continue;
        const vertices = hexVertices(entry.q, entry.r, cellSide);
        context.beginPath();
        vertices.forEach((vertex, index) => {
          const [lon, lat] = projection.forward(vertex);
          const point = this.map.latLngToContainerPoint([lat, lon]);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.closePath();
        context.fillStyle = color;
        context.fill();
        if (selectedHex && entry.q === selectedHex.q && entry.r === selectedHex.r) {
          context.save();
          context.globalAlpha = 1;
          context.strokeStyle = "#ffffff";
          context.lineWidth = 2;
          context.stroke();
          context.restore();
        }
        drawn += 1;
      }
      if (this.exporting) return;
      if (drawn === 0) {
        showMapHint("Nenhuma célula visível nesta área e período.");
      } else {
        hint.hidden = true;
      }
    },
  });
  const hexLayer = new HexLayer();
  const areaLayer = L.featureGroup();
  function applyAnalysisAppearance() {
    const shown = analysisVisible && analysisOpacity > 0;
    for (const pane of [map.getPane("firePane"), anomalyPane, map.getPane("thermalPane"), map.getPane("priorityPane"), map.getPane("camsAirPane")]) {
      pane.style.opacity = String(analysisOpacity);
      pane.style.visibility = shown ? "" : "hidden";
    }
    fires.setAnalysisVisible(shown);
    if (!shown) $("map-hint").hidden = true;
    else if (map.hasLayer(hexLayer)) hexLayer.schedule();
  }
  const layersManager = initLayersManager(map, L, basemapLayers, {
    setOpacity(value) { analysisOpacity = value; applyAnalysisAppearance(); },
    setVisible(value) { analysisVisible = value; applyAnalysisAppearance(); },
    setVisibleCategories(mode, categories) {
      if (mode === "fires") fires.setVisibleBands(categories);
      else if (mode === "thermal") thermal.setVisibleCategories(categories);
      else if (mode === "priority") priority.setVisibleCategories(categories);
      else if (mode === "anomaly") {
        visibleAnomalyColors = new Set(categories);
        if (selectedHex) {
          const values = lookup.get(`${selectedHex.q}_${selectedHex.r}`);
          if (values && !visibleAnomalyColors.has(cellColor(values))) clearSelection();
        }
        if (map.hasLayer(hexLayer)) hexLayer.schedule();
      }
      else if (mode === "air") airQuality.setVisibleCategories(categories);
    },
    setVisibleDisplayBands(categories) { fires.setVisibleDisplayBands(categories); },
  });
  let lookup = new Map();
  const localMode = "completo";
  const historyCharts = new Map();
  let anomalyCellsData = null;
  let anomalyTerritoriesData = null;
  let anomalyCellsById = new Map();
  let anomalyProductsError = null;
  let selectedAnomalyCellId = null;
  let anomalyDetailRequest = 0;
  const anomalySeriesCache = new Map();
  const anomalyMajorCards = new Map();
  let expandedAnomalyCard = null;

  function closeAnomalyCard() {
    if (!expandedAnomalyCard) return;
    const card = expandedAnomalyCard;
    if (card.panel.contains(document.activeElement)) card.button.focus();
    card.button.setAttribute("aria-expanded", "false");
    card.button.querySelector(".priority-area-chevron").textContent = "+";
    card.panel.inert = true;
    card.item.classList.remove("is-expanded", "is-selected");
    $("anomaly-panel").append($("anomaly-hexagon-view"));
    expandedAnomalyCard = null;
  }

  function clearSelection() {
    closeAnomalyCard();
    selectedHex = null;
    selectedAnomalyCellId = null;
    anomalyDetailRequest += 1;
    if (map.hasLayer(hexLayer)) hexLayer.schedule();
    $("anomaly-hexagon-view").hidden = true;
    $("anomaly-territory-view").hidden = false;
    for (const prefix of ["anomaly-annual", "anomaly-daily"]) {
      historyCharts.get(prefix)?.destroy();
      historyCharts.delete(prefix);
    }
    renderAnomalyTerritoryPanel();
  }

  function hexAtLocation(latlng) {
    if (map.getZoom() < 6) return null;
    const [x, y] = projection.inverse([latlng.lng, latlng.lat]);
    const [q, r] = hexAt(x, y, cellSide);
    const id = `${q}_${r}`;
    const values = lookup.get(id);
    return values && visibleAnomalyColors.has(cellColor(values)) ? { id, values, q, r } : null;
  }

  function selectHex({ id, q, r }) {
    closeAnomalyCard();
    selectedHex = { q, r };
    hexLayer.schedule();
    const card = anomalyMajorCards.get(id);
    if (card && !$("anomaly-major-section").hidden) {
      card.panel.firstElementChild.append($("anomaly-hexagon-view"));
      card.panel.inert = false;
      card.button.setAttribute("aria-expanded", "true");
      card.button.querySelector(".priority-area-chevron").textContent = "−";
      card.item.classList.add("is-expanded", "is-selected");
      expandedAnomalyCard = card;
    }
    $("anomaly-territory-view").hidden = Boolean(!card || $("anomaly-major-section").hidden);
    $("anomaly-hexagon-view").hidden = false;
    renderAnomalyHexagon(id);
    if (expandedAnomalyCard) $("anomaly-hexagon-back").textContent = "‹ Fechar detalhes";
  }

  $("anomaly-hexagon-back").addEventListener("click", () => {
    const id = selectedAnomalyCellId;
    const wasExpanded = Boolean(expandedAnomalyCard);
    clearSelection();
    if (wasExpanded) anomalyMajorCards.get(id)?.button.focus();
    else $("anomaly-territory-heading").focus();
  });

  function renderAnomalyAreas(areas) {
    areaLayer.clearLayers();
    for (const area of areas) {
      if (!area || !Number.isSafeInteger(area.id) || !Array.isArray(area.celulas) ||
          area.celulas.length < 3 || area.numero_celulas !== area.celulas.length ||
          !Number.isSafeInteger(area.atual) || !Number.isFinite(area.excesso) ||
          !area.geometria || !["Polygon", "MultiPolygon"].includes(area.geometria.type) ||
          !area.persistencia || !(area.municipios === null || Array.isArray(area.municipios))) {
        throw new Error("Área inválida no produto de células.");
      }
      const outline = L.geoJSON({ type: "Feature", geometry: area.geometria, properties: {} }, {
        pane: "anomalyPane", interactive: false,
        style: { color: "#fff1bd", weight: 2, opacity: 0.95, fill: false },
      }).addTo(areaLayer);
      if (!outline.getBounds().isValid()) throw new Error("Geometria de área local inválida.");
    }
  }

  function validateAnomalyProducts(cellsData, territoriesData, days, mode) {
    const commonIsValid = (data) => data && [1, 2].includes(data.versao) &&
      data.janela_dias === days &&
      data.modo === mode && typeof data.estado === "string" &&
      typeof data.periodo_inicio === "string" && typeof data.periodo_fim === "string" &&
      data.timezone === "America/Manaus";
    if (!commonIsValid(cellsData) || !commonIsValid(territoriesData) ||
        cellsData.versao !== territoriesData.versao ||
        cellsData.estado !== territoriesData.estado ||
        cellsData.periodo_inicio !== territoriesData.periodo_inicio ||
        cellsData.periodo_fim !== territoriesData.periodo_fim) {
      throw new Error("Versão, período ou estado dos arquivos territoriais incompatível.");
    }
    formatDate(cellsData.periodo_inicio);
    formatDate(cellsData.periodo_fim);
    if ((Date.parse(`${cellsData.periodo_fim}T00:00:00Z`) -
        Date.parse(`${cellsData.periodo_inicio}T00:00:00Z`)) / 86400000 !== days - 1) {
      throw new Error("Período dos produtos territoriais não corresponde à janela selecionada.");
    }
    if (cellsData.estado !== "disponivel") {
      if (cellsData.celulas !== null || cellsData.anos !== null || cellsData.areas != null ||
          territoriesData.territorios !== null) {
        throw new Error("Produtos indisponíveis contêm dados inesperados.");
      }
      return new Map();
    }
    if (!Array.isArray(cellsData.anos) || !Array.isArray(cellsData.celulas) ||
        (cellsData.versao === 2 && !Array.isArray(cellsData.areas)) ||
        (cellsData.versao === 1 && cellsData.areas != null) ||
        !Array.isArray(territoriesData.territorios) ||
        cellsData.anos.some((year, index) => !Number.isSafeInteger(year) ||
          (index > 0 && year <= cellsData.anos[index - 1]))) {
      throw new Error("Estrutura dos arquivos territoriais inválida.");
    }
    const cellMap = new Map();
    const validVerdicts = new Set(["atipico", "atipico_recorde", "normal", "sem_historico"]);
    for (const cell of cellsData.celulas) {
      if (!cell || typeof cell.id !== "string" || !/^-?\d+_-?\d+$/.test(cell.id) ||
          cellMap.has(cell.id) || !validVerdicts.has(cell.veredito) ||
          !Number.isSafeInteger(cell.atual) || cell.atual < 0 ||
          !(cell.mediana === null || (Number.isFinite(cell.mediana) && cell.mediana >= 0)) ||
          !(cell.maximo === null || (Number.isSafeInteger(cell.maximo) && cell.maximo >= 0)) ||
          !Number.isSafeInteger(cell.superados) || cell.superados < 0 ||
          !Number.isSafeInteger(cell.anos_validos) || cell.anos_validos !== cellsData.anos.length ||
          !(cell.limite === null || (Number.isSafeInteger(cell.limite) && cell.limite > 0)) ||
          !Array.isArray(cell.historico) || cell.historico.length !== cellsData.anos.length ||
          cell.historico.some((value) => !Number.isSafeInteger(value) || value < 0) ||
          !Number.isSafeInteger(cell.focos_sem_municipio) || cell.focos_sem_municipio < 0 ||
          !Array.isArray(cell.territorios) ||
          cell.territorios.some((item) => !item || typeof item.id !== "string" ||
            !Number.isSafeInteger(item.focos_dentro) || item.focos_dentro <= 0 ||
            item.focos_dentro > cell.atual) ||
          new Set(cell.territorios.map((item) => item.id)).size !== cell.territorios.length ||
          cell.territorios.filter((item) => item.id.startsWith("municipios:"))
            .reduce((sum, item) => sum + item.focos_dentro, cell.focos_sem_municipio) !== cell.atual ||
          (["atipico", "atipico_recorde"].includes(cell.veredito) && cell.limite === null)) {
        throw new Error("Registro de célula inválido no produto territorial.");
      }
      const amazonMembership = cell.territorios.find((item) => item.id === "amazonia_legal");
      if ((amazonMembership?.focos_dentro || 0) !== cell.atual) {
        throw new Error("A atribuição regional da célula não coincide com o total atual.");
      }
      cellMap.set(cell.id, cell);
    }
    for (const area of cellsData.areas || []) {
      if (!area || !Number.isSafeInteger(area.id) || !Array.isArray(area.celulas) ||
          area.celulas.length < 3 || area.numero_celulas !== area.celulas.length ||
          !Number.isSafeInteger(area.atual) || !Number.isFinite(area.excesso) ||
          !area.geometria || !["Polygon", "MultiPolygon"].includes(area.geometria.type) ||
          !area.persistencia || !(area.municipios === null || Array.isArray(area.municipios)) ||
          area.celulas.some((coordinates) => !Array.isArray(coordinates) || coordinates.length !== 2 ||
            !coordinates.every(Number.isSafeInteger) || !cellMap.has(`${coordinates[0]}_${coordinates[1]}`))) {
        throw new Error("Área local inválida no produto de células.");
      }
    }
    const territoryMap = new Map();
    for (const territory of territoriesData.territorios) {
      if (!territory || typeof territory.id !== "string" || territoryMap.has(territory.id) ||
          typeof territory.nome !== "string" || typeof territory.tipo !== "string" ||
          !(territory.pai === null || typeof territory.pai === "string") ||
          !["anomalias", "recordes", "analisados", "areas"].every((key) =>
            Number.isSafeInteger(territory[key]) && territory[key] >= 0) ||
          !Array.isArray(territory.celulas_em_anomalia) ||
          new Set(territory.celulas_em_anomalia).size !== territory.celulas_em_anomalia.length ||
          territory.celulas_em_anomalia.length !== territory.anomalias ||
          territory.recordes !== territory.celulas_em_anomalia.filter((id) =>
            cellMap.get(id)?.veredito === "atipico_recorde").length ||
          territory.celulas_em_anomalia.some((id) => !cellMap.has(id) ||
            !["atipico", "atipico_recorde"].includes(cellMap.get(id).veredito) ||
            !cellMap.get(id).territorios.some((item) => item.id === territory.id))) {
        throw new Error("Registro territorial inválido no produto publicado.");
      }
      for (let index = 1; index < territory.celulas_em_anomalia.length; index += 1) {
        const previous = cellMap.get(territory.celulas_em_anomalia[index - 1]);
        const current = cellMap.get(territory.celulas_em_anomalia[index]);
        const difference = (previous.atual - previous.limite) - (current.atual - current.limite);
        if (difference < 0) throw new Error("Ordenação das anomalias territoriais inválida.");
      }
      territoryMap.set(territory.id, territory);
    }
    for (const cell of cellMap.values()) {
      for (const membership of cell.territorios) {
        if (!territoryMap.has(membership.id) ||
            (["atipico", "atipico_recorde"].includes(cell.veredito) &&
              !territoryMap.get(membership.id).celulas_em_anomalia.includes(cell.id))) {
          throw new Error("Vínculo de célula e território inconsistente.");
        }
      }
    }
    return cellMap;
  }

  function setAnomalyTerritoryStatus(message, error = false) {
    const status = $("anomaly-territory-status");
    status.textContent = message;
    status.classList.toggle("error", error);
    $("anomaly-territory-content").hidden = true;
    for (const id of ["anomaly-territory-anomalies", "anomaly-territory-records",
      "anomaly-territory-analyzed", "anomaly-territory-areas"]) {
      $(id).textContent = "—";
    }
    for (const id of ["anomaly-where-list", "anomaly-where-extra",
      "anomaly-major-list", "anomaly-areas-list"]) $(id).replaceChildren();
  }

  function createAnomalyRankingItem(titleText, detailText, metricText, action, verdict) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "anomaly-ranking-item";
    if (verdict) button.dataset.verdict = verdict;
    const text = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = titleText;
    const detail = document.createElement("small");
    detail.textContent = detailText;
    text.append(title, detail);
    const metric = document.createElement("b");
    metric.textContent = metricText;
    button.append(text, metric);
    button.addEventListener("click", action);
    return button;
  }

  function createAnomalyWhereRankingItem(titleText, detailText, metricText, index, value, maxValue, label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "territory-rank-item anomaly-where-item";
    button.style.setProperty("--bar-width", `${maxValue ? 100 * value / maxValue : 0}%`);
    button.setAttribute("aria-label", label);
    const position = document.createElement("span");
    position.className = `territory-rank-position${index < 3 ? " top" : ""}`;
    position.textContent = String(index + 1).padStart(2, "0");
    position.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "territory-rank-name";
    name.textContent = titleText;
    const detail = document.createElement("small");
    detail.textContent = detailText;
    name.append(detail);
    const values = document.createElement("span");
    values.className = "territory-rank-values";
    const count = document.createElement("strong");
    count.className = "territory-rank-count";
    count.textContent = metricText;
    const arrow = document.createElement("span");
    arrow.className = "territory-rank-arrow";
    arrow.textContent = "›";
    arrow.setAttribute("aria-hidden", "true");
    values.append(count, arrow);
    const track = document.createElement("span");
    track.className = "territory-rank-track";
    track.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "territory-rank-bar";
    track.append(bar);
    button.append(position, name, values, track);
    button.addEventListener("click", action);
    return button;
  }

  function anomalySummary(cellsData, territoriesData, cellsById) {
    const selection = fires.getTerritorySelection();
    const ids = selection.kind === "amazonia" ? ["amazonia_legal"] :
      selection.ids.map((id) => `${selection.kind}:${id}`);
    const territories = ids.map((id) => territoriesData.territorios.find((item) => item.id === id));
    if (!ids.length || territories.some((territory) => !territory)) {
      throw new Error("O recorte territorial selecionado não está no produto publicado.");
    }
    const anomalyIds = new Set(territories.flatMap((item) => item.celulas_em_anomalia));
    const orderedIds = [...anomalyIds].sort((firstId, secondId) => {
      const first = cellsById.get(firstId);
      const second = cellsById.get(secondId);
      const difference = (second.atual - second.limite) - (first.atual - first.limite);
      if (difference) return difference;
      const [firstQ, firstR] = firstId.split("_").map(Number);
      const [secondQ, secondR] = secondId.split("_").map(Number);
      return firstQ - secondQ || firstR - secondR;
    });
    const recordCount = orderedIds.filter((id) => cellsById.get(id).veredito === "atipico_recorde").length;
    const analyzed = territories.reduce((sum, item) => sum + item.analisados, 0);
    const areas = Array.isArray(cellsData.areas)
      ? cellsData.areas.filter((area) => area.celulas.some(([q, r]) => anomalyIds.has(`${q}_${r}`)))
      : null;
    const areaCount = areas ? areas.length : territories.length === 1 ? territories[0].areas : null;
    const whereKind = selection.kind === "amazonia" ? "ESTADOS" :
      selection.kind === "estados" ? "MUNICÍPIOS" : "HEXÁGONOS";
    const whereItems = whereKind === "HEXÁGONOS" ? orderedIds.map((id) => cellsById.get(id)) :
      territoriesData.territorios.filter((item) => item.anomalias > 0 && ids.includes(item.pai) &&
        item.tipo === (whereKind === "ESTADOS" ? "estados" : "municipios"))
        .sort((a, b) => b.anomalias - a.anomalias || a.nome.localeCompare(b.nome, "pt-BR"));
    return { selection, territories, orderedIds, recordCount, analyzed, areas, areaCount, whereKind, whereItems };
  }

  function openAnomalyHexagon(id) {
    const values = lookup.get(id);
    if (!values || !anomalyCellsById.has(id)) {
      setAnomalyTerritoryStatus(`O hexágono ${id} não está disponível na camada carregada.`, true);
      return;
    }
    const [q, r] = id.split("_").map(Number);
    const [longitude, latitude] = projection.forward(hexCenter(q, r, cellSide));
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
      setAnomalyTerritoryStatus("Não foi possível calcular a posição do hexágono selecionado.", true);
      return;
    }
    map.flyTo([latitude, longitude], Math.max(map.getZoom(), 8), { animate: false });
    selectHex({ id, values, q, r });
  }

  function anomalyUnavailableMessage(data) {
    if (data.motivo) return data.motivo;
    if (data.estado === "cobertura_incompleta") {
      return "Sem veredito: a fonte não cobre todo o período selecionado.";
    }
    if (data.estado === "aguardando_passagens") {
      return "A análise parcial aguarda passagens suficientes.";
    }
    return "A análise não está disponível para este período.";
  }

  async function renderAnomalyCardSeries(cards, cellsData) {
    try {
      const series = await getAnomalySeries(cellsData.janela_dias);
      for (const [id, card] of cards) {
        if (anomalyCellsData !== cellsData || !card.item.isConnected) continue;
        try {
          const points = anomalySeriesPoints(series, id, cellsData, anomalyCellsById.get(id));
          card.button.prepend(...dailyBackground(points.atual));
          card.status.textContent = "Soma móvel · últimos 30 dias";
        } catch (error) {
          card.status.textContent = `Minissérie indisponível: ${error.message}`;
        }
      }
    } catch (error) {
      if (error.name === "AbortError" || anomalyCellsData !== cellsData) return;
      for (const [, card] of cards) {
        if (card.item.isConnected) card.status.textContent = `Minissérie indisponível: ${error.message}`;
      }
    }
  }

  function createAnomalyMajorCard(id, cell, index, days) {
    const item = document.createElement("div");
    item.className = "priority-area-item anomaly-major-card";
    item.dataset.verdict = cell.veredito;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "territory-rank-item priority-area-button";
    button.id = `anomaly-major-header-${index}`;
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", `anomaly-major-details-${index}`);
    const name = document.createElement("span");
    name.className = "priority-area-name";
    name.textContent = `Célula N° ${id}`;
    const count = document.createElement("strong");
    count.className = "priority-area-count";
    count.textContent = number.format(cell.atual);
    const countLabel = document.createElement("span");
    countLabel.className = "priority-area-count-label";
    countLabel.textContent = `Focos · ${days} ${days === 1 ? "dia" : "dias"}`;
    const status = document.createElement("span");
    status.className = "priority-area-location";
    status.textContent = "Carregando minissérie…";
    const verdict = document.createElement("span");
    verdict.className = "priority-area-trend";
    verdict.textContent = cell.veredito === "atipico_recorde" ? "Recorde" : "Em anomalia";
    const chevron = document.createElement("span");
    chevron.className = "priority-area-chevron";
    chevron.textContent = "+";
    chevron.setAttribute("aria-hidden", "true");
    button.append(name, count, status, countLabel, verdict, chevron);
    const panel = document.createElement("div");
    panel.className = "priority-area-details";
    panel.id = `anomaly-major-details-${index}`;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-labelledby", button.id);
    panel.inert = true;
    panel.append(document.createElement("div"));
    item.append(button, panel);
    button.addEventListener("click", () => {
      if (expandedAnomalyCard?.item === item) {
        clearSelection();
        anomalyMajorCards.get(id)?.button.focus();
      } else {
        openAnomalyHexagon(id);
      }
    });
    return { item, button, panel, status };
  }

  function renderAnomalyTerritoryPanel() {
    if (!anomalyCellsData || !anomalyTerritoriesData) {
      setAnomalyTerritoryStatus(anomalyProductsError
        ? `Não foi possível carregar os produtos territoriais: ${anomalyProductsError}`
        : "Carregando produtos de células e territórios…", Boolean(anomalyProductsError));
      return;
    }
    if (anomalyCellsData.estado !== "disponivel") {
      setAnomalyTerritoryStatus(anomalyUnavailableMessage(anomalyCellsData));
      return;
    }
    try {
      const { selection, territories, orderedIds, recordCount, analyzed, areas, areaCount, whereKind, whereItems } =
        anomalySummary(anomalyCellsData, anomalyTerritoriesData, anomalyCellsById);
      const name = selection.kind === "amazonia" ? "Amazônia Legal" :
        territories.length === 1 ? territories[0].nome : selection.name;
      $("anomaly-territory-name").textContent = name;
      $("anomaly-territory-anomalies").textContent = number.format(orderedIds.length);
      $("anomaly-territory-records").textContent = number.format(recordCount);
      $("anomaly-territory-analyzed").textContent = `${number.format(analyzed)} células analisadas`;
      $("anomaly-territory-areas").textContent = areaCount === null ? "—" : number.format(areaCount);
      const overlapNote = $("anomaly-territory-overlap-note");
      overlapNote.hidden = territories.length === 1;
      overlapNote.textContent = territories.length === 1 ? "" :
        "Soma de células analisadas nos recortes selecionados; células em divisas podem aparecer mais de uma vez.";

      const whereList = $("anomaly-where-list");
      const whereExtra = $("anomaly-where-extra");
      whereList.replaceChildren();
      whereExtra.replaceChildren();
      const whereMore = $("anomaly-where-more");
      const whereStatus = $("anomaly-where-status");
      $("anomaly-where-kind").textContent = whereKind;
      if (selection.kind === "amazonia" || selection.kind === "estados") {
        whereStatus.textContent = whereItems.length
          ? `${number.format(whereItems.length)} ${whereItems.length === 1 ? (whereKind === "ESTADOS" ? "estado" : "município") : whereKind.toLowerCase()} com células em anomalia.`
          : `Nenhum ${whereKind === "ESTADOS" ? "estado" : "município"} com células em anomalia neste recorte.`;
        const maxAnomalies = whereItems[0]?.anomalias || 0;
        whereItems.forEach((item, index) => {
          const records = `${number.format(item.recordes)} ${item.recordes === 1 ? "recorde" : "recordes"}`;
          const row = createAnomalyWhereRankingItem(item.nome, records, `${number.format(item.anomalias)} cel.`,
            index, item.anomalias, maxAnomalies,
            `${item.nome}: posição ${index + 1}, ${number.format(item.anomalias)} ${item.anomalias === 1 ? "célula" : "células"} em anomalia, ${records}.`,
            () => fires.selectTerritory(item.tipo, item.id.slice(item.tipo.length + 1)));
          (index < 6 ? whereList : whereExtra).append(row);
        });
        whereMore.hidden = whereItems.length <= 6;
        if (!whereMore.hidden) $("anomaly-where-more-label").textContent = `Ver todos (${number.format(whereItems.length)})`;
      } else {
        whereStatus.textContent = whereItems.length
          ? `${number.format(whereItems.length)} células em anomalia no recorte. Barras: excesso de focos sobre o limite.`
          : "Nenhuma célula em anomalia neste recorte.";
        const maxExcess = whereItems[0] ? whereItems[0].atual - whereItems[0].limite : 0;
        whereItems.forEach((cell, index) => {
          const verdict = cell.veredito === "atipico_recorde" ? "Recorde" : "Em anomalia";
          const row = createAnomalyWhereRankingItem(cell.id, verdict,
            `${number.format(cell.atual)} / ${number.format(cell.limite)}`, index,
            cell.atual - cell.limite, maxExcess,
            `Hexágono ${cell.id}: posição ${index + 1}, ${verdict}, ${number.format(cell.atual)} focos, limite ${number.format(cell.limite)}.`,
            () => openAnomalyHexagon(cell.id));
          (index < 6 ? whereList : whereExtra).append(row);
        });
        whereMore.hidden = whereItems.length <= 6;
        if (!whereMore.hidden) $("anomaly-where-more-label").textContent = `Ver todos (${number.format(whereItems.length)})`;
      }

      const majorSection = $("anomaly-major-section");
      const majorList = $("anomaly-major-list");
      if (expandedAnomalyCard) {
        closeAnomalyCard();
        selectedHex = null;
        selectedAnomalyCellId = null;
        anomalyDetailRequest += 1;
        $("anomaly-hexagon-view").hidden = true;
        $("anomaly-territory-view").hidden = false;
        for (const prefix of ["anomaly-annual", "anomaly-daily"]) {
          historyCharts.get(prefix)?.destroy();
          historyCharts.delete(prefix);
        }
        if (map.hasLayer(hexLayer)) hexLayer.schedule();
      }
      anomalyMajorCards.clear();
      majorList.replaceChildren();
      majorSection.hidden = selection.kind !== "amazonia" && selection.kind !== "estados";
      if (!majorSection.hidden) {
        for (const [index, id] of orderedIds.slice(0, 5).entries()) {
          const cell = anomalyCellsById.get(id);
          const card = createAnomalyMajorCard(id, cell, index, anomalyCellsData.janela_dias);
          anomalyMajorCards.set(id, card);
          majorList.append(card.item);
        }
        if (anomalyMajorCards.size) renderAnomalyCardSeries([...anomalyMajorCards], anomalyCellsData);
        if (!orderedIds.length) {
          const empty = document.createElement("p");
          empty.className = "status-message";
          empty.textContent = "Nenhuma célula em anomalia neste recorte.";
          majorList.append(empty);
        }
      }

      const areaDetails = $("anomaly-areas-details");
      const areaList = $("anomaly-areas-list");
      areaList.replaceChildren();
      areaDetails.hidden = !areas?.length;
      if (areas) {
        for (const area of areas) {
          areaList.append(createAnomalyRankingItem(
            `Área ${area.id} · ${number.format(area.numero_celulas)} células`,
            `${number.format(area.atual)} focos · excesso ${number.format(area.excesso)}`,
            "Ver",
            () => {
              const layer = L.geoJSON({ type: "Feature", geometry: area.geometria, properties: {} });
              map.fitBounds(layer.getBounds(), { padding: [35, 35], maxZoom: 10 });
            },
          ));
        }
      }
      $("anomaly-territory-status").classList.remove("error");
      $("anomaly-territory-status").textContent = "";
      $("anomaly-territory-content").hidden = false;
    } catch (error) {
      setAnomalyTerritoryStatus(`Não foi possível apresentar o recorte territorial: ${error.message}`, true);
    }
  }

  async function readAnomalyProducts(days, signal) {
    const [cellsData, territoriesData] = await Promise.all(["celulas", "territorios"].map(async (product) => {
      const response = await fetch(`./data/live/anomalia_${product}_${localMode}_${days}d.json`, {
        cache: "no-store", signal,
      });
      if (!response.ok) throw new Error(`Produtos territoriais indisponíveis (HTTP ${response.status}).`);
      return response.json();
    }));
    const cellsById = validateAnomalyProducts(cellsData, territoriesData, days, localMode);
    return { cellsData, territoriesData, cellsById };
  }

  async function getAnomalyReport() {
    const days = Number(buttons.find((button) => button.getAttribute("aria-pressed") === "true").dataset.days);
    const { cellsData, territoriesData, cellsById } = anomalyCellsData?.janela_dias === days
      ? { cellsData: anomalyCellsData, territoriesData: anomalyTerritoriesData, cellsById: anomalyCellsById }
      : await readAnomalyProducts(days);
    const period = `${formatDate(cellsData.periodo_inicio)} a ${formatDate(cellsData.periodo_fim)}`;
    if (cellsData.estado !== "disponivel") return { period, days, error: anomalyUnavailableMessage(cellsData) };
    const summary = anomalySummary(cellsData, territoriesData, cellsById);
    summary.major = summary.orderedIds.slice(0, 5).map((id) => cellsById.get(id));
    const territoryById = new Map(territoriesData.territorios.map((item) => [item.id, item]));
    const cellPlaces = (item) => item.territorios.filter((entry) => entry.id.startsWith("municipios:"))
      .sort((first, second) => second.focos_dentro - first.focos_dentro)
      .flatMap((entry) => {
        const territory = territoryById.get(entry.id);
        return territory ? [{ name: territory.nome, state: territory.pai?.split(":")[1] || null, count: entry.focos_dentro }] : [];
      });
    summary.places = Object.fromEntries(summary.orderedIds.slice(0, 12).map((id) => [id, cellPlaces(cellsById.get(id))]));
    const cell = cellsById.get(selectedAnomalyCellId);
    if (!cell) return { period, days, ...summary };
    const detail = { cell, places: cellPlaces(cell), years: [...cellsData.anos, Number(cellsData.periodo_fim.slice(0, 4))] };
    try {
      const series = await getAnomalySeries(days);
      detail.points = anomalySeriesPoints(series, cell.id, cellsData, cell);
      detail.dates = series.datas;
    } catch (error) {
      detail.error = `Série diária indisponível: ${error.message}`;
    }
    return { period, days, ...summary, detail };
  }

  async function loadAnomalyProducts(days, request) {
    try {
      const { cellsData, territoriesData, cellsById } = await readAnomalyProducts(days, request.signal);
      if (request !== activeRequest) return;
      anomalyCellsData = cellsData;
      anomalyTerritoriesData = territoriesData;
      anomalyCellsById = cellsById;
      anomalyProductsError = null;
      $("period-label").textContent = cellsData.estado === "disponivel"
        ? `${formatDate(cellsData.periodo_inicio)} a ${formatDate(cellsData.periodo_fim)} · 10:00–22:00 · Manaus`
        : formatDate(cellsData.periodo_fim);
      if (cellsData.estado === "disponivel") {
        const entries = cellsData.celulas.map((cell) => {
          const [q, r] = cell.id.split("_").map(Number);
          const [lon, lat] = projection.forward(hexCenter(q, r, cellSide));
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
            throw new Error("Erro na projeção da grade local.");
          }
          return { q, r, lon, lat, values: cell };
        });
        lookup = new Map(cellsData.celulas.map((cell) => [cell.id, cell]));
        hexLayer.setEntries(entries);
        renderAnomalyAreas(cellsData.areas || []);
      } else {
        lookup = new Map();
        hexLayer.setEntries([], false, anomalyUnavailableMessage(cellsData));
        renderAnomalyAreas([]);
      }
      renderAnomalyTerritoryPanel();
      if (selectedAnomalyCellId) renderAnomalyHexagon(selectedAnomalyCellId);
    } catch (error) {
      if (error.name === "AbortError" || request !== activeRequest) return;
      anomalyCellsData = null;
      anomalyTerritoriesData = null;
      anomalyCellsById = new Map();
      lookup = new Map();
      hexLayer.setEntries(null, true);
      areaLayer.clearLayers();
      anomalyProductsError = error.message;
      setAnomalyTerritoryStatus(`Não foi possível carregar os produtos territoriais: ${error.message}`, true);
      if (selectedAnomalyCellId) {
        $("anomaly-hexagon-status").textContent = `Não foi possível carregar os dados da célula: ${error.message}`;
        $("anomaly-hexagon-status").classList.add("error");
        $("anomaly-hexagon-content").hidden = true;
      }
    }
  }

  function makeAnomalyTable(headers, rows) {
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const label of headers) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      head.append(cell);
    }
    const body = table.createTBody();
    for (const values of rows) {
      const row = body.insertRow();
      for (const value of values) row.insertCell().textContent = String(value);
    }
    return table;
  }

  function updateAnomalyHexTerritoryCount(id) {
    if (!anomalyCellsData || !anomalyCellsById.has(id)) return;
    const selection = fires.getTerritorySelection();
    const territoryIds = selection.kind === "amazonia" ? ["amazonia_legal"] :
      selection.ids.map((territoryId) => `${selection.kind}:${territoryId}`);
    const cell = anomalyCellsById.get(id);
    const counts = new Map(cell.territorios.map((item) => [item.id, item.focos_dentro]));
    const total = territoryIds.reduce((sum, territoryId) => sum + (counts.get(territoryId) || 0), 0);
    const overlaps = territoryIds.length > 1 && (selection.kind === "ucs" || selection.kind === "tis");
    $("anomaly-hexagon-territory-count").textContent = overlaps
      ? `Focos nos recortes selecionados: ${number.format(total)} (soma pode incluir sobreposição)`
      : `Focos no recorte atual: ${number.format(total)}`;
    const name = selection.kind === "amazonia" ? "Amazônia Legal" :
      selection.ids.length === 1
        ? anomalyTerritoriesData?.territorios.find((item) => item.id === territoryIds[0])?.nome || selection.name
        : selection.name;
    $("anomaly-hexagon-back").textContent = `‹ Voltar ao ${name || "território"}`;
  }

  function renderAnomalyAnnualChart(cell, id) {
    const prefix = "anomaly-annual";
    const chartError = $(`${prefix}-chart-error`);
    const values = $(`${prefix}-values`);
    historyCharts.get(prefix)?.destroy();
    historyCharts.delete(prefix);
    chartError.hidden = true;
    chartError.textContent = "";
    const currentYear = Number(anomalyCellsData.periodo_fim.slice(0, 4));
    const years = [...anomalyCellsData.anos, currentYear];
    const counts = [...cell.historico, cell.atual];
    const limitLine = years.map(() => cell.limite);
    const medianLine = years.map(() => cell.mediana);
    values.replaceChildren(makeAnomalyTable(
      ["Ano", "Focos no período", "Limite", "Mediana"],
      years.map((year, index) => [
        year,
        number.format(counts[index]),
        cell.limite === null ? "Indisponível" : number.format(cell.limite),
        cell.mediana === null ? "Indisponível" : number.format(cell.mediana),
      ]),
    ));
    if (typeof Chart === "undefined") {
      chartError.textContent = "Gráfico indisponível neste navegador; consulte os valores anuais.";
      chartError.hidden = false;
      return;
    }
    try {
      const chart = new Chart($(`${prefix}-chart`), {
        type: "bar",
        data: {
          labels: years,
          datasets: [
            { label: "Focos", data: counts, backgroundColor: years.map((year) =>
              year === currentYear ? "#ff5252" : "#65717d"), order: 2 },
            { type: "line", label: "Limite", data: limitLine, borderColor: "#fbbf24",
              backgroundColor: "#fbbf24", pointRadius: 0, borderWidth: 2, spanGaps: false, order: 1 },
            { type: "line", label: "Mediana", data: medianLine, borderColor: "#bb91d8",
              backgroundColor: "#bb91d8", pointRadius: 0, borderWidth: 2, borderDash: [5, 4],
              spanGaps: false, order: 1 },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: "#a7b3c2", maxRotation: 45 }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: "#a7b3c2" }, grid: { color: "#30363d" } },
          },
        },
      });
      historyCharts.set(prefix, chart);
    } catch (error) {
      chartError.textContent = `Não foi possível desenhar o gráfico anual: ${error.message}`;
      chartError.hidden = false;
    }
  }

  function validateAnomalySeries(data, days) {
    if (!data || ![1, 2].includes(data.versao) || data.modo !== "completo" ||
        data.janela_dias !== days || typeof data.estado !== "string") {
      throw new Error("Formato ou versão da série de 30 dias inválido.");
    }
    if (data.estado !== "disponivel") {
      if (data.datas !== null || data.celulas !== null) {
        throw new Error("Série indisponível contém valores inesperados.");
      }
      return;
    }
    if (!Array.isArray(data.datas) || data.datas.length !== 30 ||
        !data.celulas || typeof data.celulas !== "object" || Array.isArray(data.celulas)) {
      throw new Error("Estrutura da série de 30 dias inválida.");
    }
    const dates = data.datas.map((day) => {
      formatDate(day);
      return Date.parse(`${day}T00:00:00Z`);
    });
    if (dates.some((day, index) => !Number.isFinite(day) ||
        (index > 0 && day - dates[index - 1] !== 86400000))) {
      throw new Error("Datas da série de 30 dias inválidas.");
    }
    for (const values of Object.values(data.celulas)) {
      if (!values || !Array.isArray(values.atual) || !Array.isArray(values.limite) ||
          values.atual.length !== data.datas.length || values.limite.length !== data.datas.length ||
          values.atual.some((value) => !Number.isSafeInteger(value) || value < 0) ||
          values.limite.some((value) => value !== null &&
            (!Number.isSafeInteger(value) || value < 1))) {
        throw new Error("Valores da série diária inválidos.");
      }
    }
  }

  function getAnomalySeries(days) {
    let promise = anomalySeriesCache.get(days);
    if (!promise) {
      const request = activeRequest;
      promise = (async () => {
        const response = await fetch(`./data/live/anomalia_serie_30d_${days}d.json`, {
          cache: "no-store", signal: request?.signal,
        });
        if (!response.ok) throw new Error(`Série indisponível (HTTP ${response.status}).`);
        const series = await response.json();
        validateAnomalySeries(series, days);
        return series;
      })();
      anomalySeriesCache.set(days, promise);
      promise.catch(() => {
        if (anomalySeriesCache.get(days) === promise) anomalySeriesCache.delete(days);
      });
    }
    return promise;
  }

  function anomalySeriesPoints(series, id, cellsData, cell) {
    if (series.estado !== "disponivel") {
      throw new Error(series.motivo || "Série de 30 dias indisponível.");
    }
    const points = series.celulas[id];
    if (!points) throw new Error(`A série não contém a célula ${id}.`);
    if (!cell || series.datas[series.datas.length - 1] !== cellsData.periodo_fim ||
        points.atual[points.atual.length - 1] !== cell.atual ||
        points.limite[points.limite.length - 1] !== cell.limite) {
      throw new Error("O último ponto da série não coincide com o produto de células.");
    }
    return points;
  }

  async function renderAnomalyDailyChart(id, requestId) {
    const prefix = "anomaly-daily";
    const chartError = $(`${prefix}-chart-error`);
    const values = $(`${prefix}-values`);
    historyCharts.get(prefix)?.destroy();
    historyCharts.delete(prefix);
    chartError.hidden = true;
    chartError.textContent = "";
    values.replaceChildren();
    try {
      const days = anomalyCellsData.janela_dias;
      const series = await getAnomalySeries(days);
      if (requestId !== anomalyDetailRequest || id !== selectedAnomalyCellId) return;
      const points = anomalySeriesPoints(series, id, anomalyCellsData, anomalyCellsById.get(id));
      const dates = [...series.datas];
      const actual = [...points.atual];
      const limits = [...points.limite];
      values.replaceChildren(makeAnomalyTable(
        ["Data", "Focos", "Limite"],
        dates.map((day, index) => [
          formatDate(day), number.format(actual[index]),
          limits[index] === null ? "Indisponível" : number.format(limits[index]),
        ]),
      ));
      if (typeof Chart === "undefined") {
        chartError.textContent = "Gráfico indisponível neste navegador; consulte os valores diários.";
        chartError.hidden = false;
        return;
      }
      const chart = new Chart($(`${prefix}-chart`), {
        type: "line",
        data: {
          labels: dates.map((day) => formatDate(day)),
          datasets: [
            { label: "Focos", data: actual, borderColor: "#ff5252", backgroundColor: "rgba(255,82,82,.18)",
              pointRadius: 1.5, borderWidth: 2, fill: true, tension: 0 },
            { label: "Limite", data: limits, borderColor: "#fbbf24", backgroundColor: "#fbbf24",
              pointRadius: 0, borderWidth: 2, spanGaps: false, tension: 0 },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: { legend: { display: false } },
          scales: {
            x: {
              ticks: {
                color: "#a7b3c2", maxTicksLimit: 8, maxRotation: 0,
                callback(value) { return this.getLabelForValue(value).slice(0, 5); },
              },
              grid: { display: false },
            },
            y: { beginAtZero: true, ticks: { color: "#a7b3c2" }, grid: { color: "#30363d" } },
          },
        },
      });
      historyCharts.set(prefix, chart);
    } catch (error) {
      if (error.name === "AbortError" || requestId !== anomalyDetailRequest) return;
      chartError.textContent = `Série de 30 dias indisponível: ${error.message}`;
      chartError.hidden = false;
    }
  }

  function renderAnomalyHexagon(id) {
    selectedAnomalyCellId = id;
    const requestId = ++anomalyDetailRequest;
    const status = $("anomaly-hexagon-status");
    const content = $("anomaly-hexagon-content");
    status.classList.remove("error");
    content.hidden = true;
    if (!anomalyCellsData || !anomalyTerritoriesData) {
      status.textContent = "Carregando os dados do hexágono…";
      return;
    }
    if (anomalyCellsData.estado !== "disponivel") {
      status.textContent = anomalyCellsData.motivo || "Análise indisponível para este período.";
      return;
    }
    const cell = anomalyCellsById.get(id);
    if (!cell) {
      status.textContent = `O hexágono ${id} não existe no produto territorial carregado.`;
      status.classList.add("error");
      return;
    }
    const mapCell = lookup.get(id);
    if (mapCell && (mapCell.atual !== cell.atual || mapCell.veredito !== cell.veredito ||
        mapCell.mediana !== cell.mediana || mapCell.maximo !== cell.maximo ||
        JSON.stringify(mapCell.historico) !== JSON.stringify(cell.historico))) {
      status.textContent = "Os produtos do mapa e do hexágono não correspondem; atualize os dados publicados.";
      status.classList.add("error");
      return;
    }
    $("anomaly-hexagon-id").textContent = id;
    $("anomaly-hexagon-period").textContent =
      `${formatDate(anomalyCellsData.periodo_inicio)} a ${formatDate(anomalyCellsData.periodo_fim)}`;
    const verdicts = {
      atipico: "Em anomalia",
      atipico_recorde: "Recorde",
      normal: "Normal",
      sem_historico: "Sem histórico suficiente",
    };
    const verdict = $("anomaly-hexagon-verdict");
    verdict.textContent = verdicts[cell.veredito];
    verdict.parentElement.dataset.verdict = cell.veredito;
    $("anomaly-hexagon-current").textContent = number.format(cell.atual);
    $("anomaly-hexagon-limit").textContent = cell.limite === null ? "Indisponível" : number.format(cell.limite);
    $("anomaly-hexagon-median").textContent = cell.mediana === null ? "Indisponível" : number.format(cell.mediana);
    updateAnomalyHexTerritoryCount(id);
    const explanation = cell.limite === null
      ? `Sem histórico suficiente para calcular o limite (${cell.anos_validos} anos válidos).`
      : cell.veredito === "atipico" || cell.veredito === "atipico_recorde"
        ? `${number.format(cell.atual)} focos atingem ou superam o limite de ${number.format(cell.limite)}. ` +
          `Supera ${cell.superados} de ${cell.anos_validos} anos válidos; empates não contam.` +
          (cell.veredito === "atipico_recorde" ? " É recorde para o período." : "")
        : `Não está em anomalia: ${number.format(cell.atual)} focos, abaixo do limite de ${number.format(cell.limite)}. ` +
          `Supera ${cell.superados} de ${cell.anos_validos} anos válidos; empates não contam.`;
    $("anomaly-hexagon-explanation").textContent = explanation;
    status.textContent = "";
    content.hidden = false;
    renderAnomalyAnnualChart(cell, id);
    renderAnomalyDailyChart(id, requestId);
  }

  fires.onSelectionChange(() => {
    renderAnomalyTerritoryPanel();
    if (selectedAnomalyCellId) updateAnomalyHexTerritoryCount(selectedAnomalyCellId);
  });

  prioritizeHexClicks(map, () => analysisVisible && analysisOpacity > 0 && map.hasLayer(hexLayer), hexAtLocation, selectHex, () => {
    clearSelection();
  });

  async function loadPeriod(days) {
    if (activeRequest) activeRequest.abort();
    anomalySeriesCache.clear();
    const request = new AbortController();
    activeRequest = request;
    anomalyCellsData = null;
    anomalyTerritoriesData = null;
    anomalyCellsById = new Map();
    anomalyProductsError = null;
    renderAnomalyTerritoryPanel();
    for (const button of buttons) {
      const selected = Number(button.dataset.days) === days;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    clearSelection();
    lookup = new Map();
    hexLayer.setEntries(null);
    areaLayer.clearLayers();
    $("period-label").textContent = "Carregando…";
    loadAnomalyProducts(days, request);
  }
  for (const button of buttons) button.addEventListener("click", () => loadPeriod(Number(button.dataset.days)));
  let anomalyLoaded = false;
  for (const mode of ["fires", "anomaly", "thermal", "priority", "air"]) {
    $(`mode-${mode}`).addEventListener("click", () => {
      const anomaly = mode === "anomaly";
      const thermalMode = mode === "thermal";
      const priorityMode = mode === "priority";
      const airMode = mode === "air";
      $("fire-panel").hidden = mode !== "fires";
      $("anomaly-panel").hidden = !anomaly;
      $("thermal-panel").hidden = !thermalMode;
      $("priority-panel").hidden = !priorityMode;
      $("air-panel").hidden = !airMode;
      const statistics = $("territory-statistics");
      const countSection = $("thermal-count-section");
      if (thermalMode) {
        $("thermal-panel").insertBefore(statistics, $("thermal-trend-section"));
        statistics.insertBefore(countSection, $("territory-list"));
      } else if (anomaly) {
        $("anomaly-panel").insertBefore(statistics, $("anomaly-territory-view"));
      } else if (priorityMode) {
        $("priority-panel").insertBefore(statistics, $("priority-list-heading").closest("section"));
      } else {
        $("fire-panel").insertBefore(statistics, $("trend-heading").closest("section"));
      }
      $("thermal-territory-legend").hidden = !thermalMode;
      $("thermal-territory-info").hidden = !thermalMode;
      $("fire-territory-info").hidden = mode !== "fires";
      $("territory-statistics").hidden = anomaly;
      $("priority-territory-info").hidden = !priorityMode;
      $("air-map-legend").hidden = !airMode;
      $("fire-map-legend").hidden = mode !== "fires";
      $("anomaly-map-legend").hidden = !anomaly;
      $("thermal-map-legend").hidden = !thermalMode;
      $("priority-map-legend").hidden = !priorityMode;
      for (const name of ["fires", "anomaly", "thermal", "priority", "air"]) {
        const active = name === mode;
        $(`mode-${name}`).classList.toggle("active", active);
        $(`mode-${name}`).setAttribute("aria-pressed", String(active));
      }
      fires.setMode(mode);
      thermal.setVisible(thermalMode);
      countSection.hidden = !thermalMode;
      priority.setVisible(priorityMode);
      airQuality.setVisible(airMode);
      layersManager.setTerritorialMode(mode);
      if (anomaly) {
        hexLayer.addTo(map);
        areaLayer.addTo(map);
        if (!anomalyLoaded) { anomalyLoaded = true; loadPeriod(7); }
        requestAnimationFrame(() => {
          historyCharts.get("anomaly-annual")?.resize();
          historyCharts.get("anomaly-daily")?.resize();
        });
      } else if (map.hasLayer(hexLayer)) {
        clearSelection();
        map.removeLayer(hexLayer);
        map.removeLayer(areaLayer);
      }
    });
  }
}

try {
  init();
} catch (error) {
  $("fires-status").classList.add("error");
  $("fires-status").textContent = error.message;
  $("territory-status").classList.add("error");
  $("territory-status").textContent = "Mapa indisponível. Verifique a conexão e recarregue.";
  $("period-label").textContent = "Indisponível";
  $("anomaly-territory-status").classList.add("error");
  $("anomaly-territory-status").textContent = error.message;
  $("map-hint").textContent = "Mapa indisponível. Verifique a conexão e recarregue.";
  $("map-hint").hidden = false;
}
