import { formatDateTime, getTimeZone, onTimeZoneChange } from "./time-zone.js";
import { initThermalCountTrend, thermalCountAnalysis, thermalCountSeries } from "./thermal-count-trend.js?v=6";

export const THERMAL_LEGEND_COLORS = { active: "var(--brand-highlight)", inactive: "#94a3b8", outline: "#fff3c4" };
const formatNumber = new Intl.NumberFormat("pt-BR");
const formatDecimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const areaKinds = ["estados", "municipios", "ucs", "tis"];
const intervalMs = 10 * 60 * 1000;

async function readData(signal) {
  const response = await fetch("./data/live/anomalia_termica.geojson", { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Dados indisponíveis (HTTP ${response.status}).`);
  const next = await response.json();
  if (next.type !== "FeatureCollection" || !Array.isArray(next.features) || !next.metadata ||
      next.metadata.source !== "NOAA GOES-19 ABI-L2-FDCF" ||
      next.metadata.window_minutes !== 72 * 60 ||
      Number.isNaN(Date.parse(next.metadata.generated_utc)) ||
      Number.isNaN(Date.parse(next.metadata.latest_scan_utc)) ||
      Number.isNaN(Date.parse(next.metadata.window_end_utc)) ||
      (next.metadata.latest_detection_utc !== null && Number.isNaN(Date.parse(next.metadata.latest_detection_utc))) ||
      next.features.some((feature) => {
        const p = feature.properties;
        const coords = feature.geometry?.coordinates;
        return feature.geometry?.type !== "Point" || !Array.isArray(coords) || coords.length !== 2 ||
          !coords.every(Number.isFinite) || Math.abs(coords[0]) > 180 || Math.abs(coords[1]) > 90 ||
          !p || p.satellite !== "GOES-19" || Number.isNaN(Date.parse(p.acq_datetime_utc)) ||
          typeof p.active !== "boolean" ||
          p.active !== (Math.floor(Date.parse(p.acq_datetime_utc) / 3600000) ===
            Math.floor(Date.parse(next.metadata.window_end_utc) / 3600000)) ||
          !Number.isSafeInteger(p.cluster_id) || p.cluster_id < 1 ||
          !Number.isSafeInteger(p.cluster_count) || p.cluster_count < 1 ||
          !Array.isArray(p.interval_frp) || !p.interval_frp.length || p.interval_frp.some((slot) =>
            !/^\d{4}-\d{2}-\d{2}T\d{2}:[0-5]0:00Z$/.test(slot.interval_utc) ||
            Number.isNaN(Date.parse(slot.interval_utc)) ||
            (slot.frp_mean !== null && (!Number.isFinite(slot.frp_mean) || slot.frp_mean < 0)) ||
            !Number.isSafeInteger(slot.frp_count) || slot.frp_count < 0 ||
            !Number.isSafeInteger(slot.detection_count) || slot.detection_count < 1 ||
            slot.frp_count > slot.detection_count || (slot.frp_count === 0) !== (slot.frp_mean === null)) ||
          !p.areas || areaKinds.some((kind) => !Array.isArray(p.areas[kind]));
      }) || (next.features.length && !next.metadata.latest_detection_utc)) {
    throw new Error("Formato dos dados de anomalia térmica inválido.");
  }
  return next;
}

function isStale(metadata) {
  return Date.now() - Date.parse(metadata.latest_scan_utc) > 40 * 60 * 1000;
}

function validHistory(history, latest) {
  const lastHour = Math.floor(Date.parse(latest) / 3600000) * 3600000;
  return Array.isArray(history) && history.length === 72 && Number.isFinite(lastHour) &&
    history.every((sample, index) => {
      if (!sample || Date.parse(sample.hour_utc) !== lastHour - (71 - index) * 3600000) return false;
      return sample.groups === null || (Array.isArray(sample.groups) && sample.groups.every((group) =>
        group && Number.isSafeInteger(group.count) && group.count > 0 && group.areas &&
        areaKinds.every((kind) => Array.isArray(group.areas[kind]) && group.areas[kind].every((id) => typeof id === "string"))));
    });
}

function getHistoryError({ history, metadata }) {
  if (history === undefined) return "Histórico horário indisponível; é necessário atualizar o processamento térmico.";
  if (!validHistory(history, metadata.window_end_utc)) return "Histórico horário indisponível: dados inválidos.";
  return null;
}

function activeCount(features) {
  return features.filter((feature) => feature.properties.active).length;
}

export function thermalInactiveOpacity(detection, latest, windowMinutes) {
  const age = Date.parse(latest) - Date.parse(detection);
  return Math.max(0, Math.min(1, 1 - age / (windowMinutes * 60 * 1000)));
}

export function thermalSeries(intervals, latest) {
  const lastInterval = Math.floor(Date.parse(latest) / intervalMs) * intervalMs;
  const byInterval = new Map(intervals.map((item) => [item.interval_utc, item]));
  const slots = [];
  for (let time = lastInterval - 11 * intervalMs; time <= lastInterval; time += intervalMs) {
    const interval = new Date(time).toISOString().replace(".000Z", "Z");
    const item = byInterval.get(interval);
    slots.push({
      interval, value: item?.frp_mean ?? null, count: item?.frp_count ?? 0,
      detections: item?.detection_count ?? 0,
    });
  }
  const peak = Math.max(0, ...slots.map((slot) => slot.value ?? 0));
  for (const slot of slots) {
    slot.normalized = slot.value === null ? null : peak === 0 ? 0 : slot.value / peak * 100;
    slot.mean = null;
  }
  let start = slots.length;
  while (start > 0 && slots[start - 1].normalized !== null) start--;
  if (slots.length - start >= 2) {
    for (let index = start; index < slots.length; index++) {
      const window = slots.slice(Math.max(start, index - 3), index + 1);
      slots[index].mean = window.reduce((sum, item) => sum + item.normalized, 0) / window.length;
    }
  }
  const means = slots.filter((slot) => slot.mean !== null);
  const first = means[0];
  const last = means[means.length - 1];
  const change = means.length >= 2 && first.mean > 0 ? (last.mean - first.mean) / first.mean * 100 : null;
  return { slots, change, first, last };
}

export function initThermalAnomaly(map, L, territory, imageControl) {
  const countTrend = initThermalCountTrend();
  const status = document.getElementById("thermal-status");
  const total = document.getElementById("thermal-total");
  const grouped = document.getElementById("thermal-grouped");
  const updated = document.getElementById("thermal-updated");
  const territoryStatistics = document.getElementById("territory-statistics");
  const countSection = document.getElementById("thermal-count-section");
  const trendSection = document.getElementById("thermal-trend-section");
  const trendBack = document.getElementById("thermal-trend-back");
  const trendStatus = document.getElementById("thermal-trend-status");
  const trendContent = document.getElementById("thermal-trend-content");
  const chartError = document.getElementById("thermal-chart-error");
  const canvas = document.getElementById("thermal-trend-chart");
  const startDate = document.getElementById("thermal-trend-start-date");
  const endDate = document.getElementById("thermal-trend-end-date");
  const values = document.getElementById("thermal-trend-values");
  const activeColor = getComputedStyle(document.documentElement).getPropertyValue("--brand-highlight").trim();
  const pane = map.createPane("thermalPane");
  pane.style.zIndex = "480";
  const layer = L.layerGroup();
  let visible = false;
  let data = null;
  let request = null;
  let refreshTimer = null;
  let selectedCluster = null;
  let chart = null;
  let popupTimes = [];
  let unsubscribeImage = null;
  let visibleCategories = new Set(["active", "inactive"]);

  const matchesSelection = (areas) => territory.matchesSelection(areas);
  const matchingFeatures = (dataset) => dataset.features.filter((feature) => matchesSelection(feature.properties.areas));

  async function getReportData() {
    const dataset = data ?? await readData();
    const { metadata, history } = dataset;
    const features = matchingFeatures(dataset);
    const end = metadata.window_end_utc;
    const historyError = getHistoryError(dataset);
    const button = document.querySelector('[data-thermal-count-hours][aria-pressed="true"]');
    const hours = Number(button?.dataset.thermalCountHours ?? 24);
    const slots = historyError ? [] : thermalCountSeries(history, end, hours, matchesSelection);
    const cluster = features.find((feature) => feature.properties.cluster_id === selectedCluster)?.properties;
    let selected = null;
    if (cluster) {
      const { slots, change } = thermalSeries(cluster.interval_frp, cluster.acq_datetime_utc);
      selected = { id: cluster.cluster_id, slots, change };
    }
    return {
      active: activeCount(features), total: features.length, end, generated: metadata.generated_utc,
      stale: isStale(metadata), missingScans: metadata.missing_scans,
      slots, ...thermalCountAnalysis(slots), historyError, selected,
    };
  }

  function clearTrend(message = "Selecione uma anomalia no mapa para ver sua evolução.") {
    selectedCluster = null;
    territoryStatistics.hidden = false;
    countSection.hidden = false;
    trendSection.hidden = true;
    if (chart) chart.destroy();
    chart = null;
    trendContent.hidden = true;
    trendStatus.textContent = message;
    values.replaceChildren();
  }

  function showTrend(feature) {
    selectedCluster = feature.properties.cluster_id;
    territoryStatistics.hidden = true;
    countSection.hidden = true;
    trendSection.hidden = false;
    const { slots, change, first, last } = thermalSeries(feature.properties.interval_frp, feature.properties.acq_datetime_utc);
    const dateOptions = { day: "2-digit", month: "2-digit" };
    startDate.textContent = formatDateTime(slots[0].interval, dateOptions);
    endDate.textContent = formatDateTime(slots[slots.length - 1].interval, dateOptions);
    const label = [feature.properties.municipality, feature.properties.state].filter(Boolean).join(" · ") || `Agrupamento ${selectedCluster}`;
    const shortTime = (hour) => formatDateTime(hour, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" });
    const comparison = change === null ? "Variação indisponível: histórico insuficiente ou média inicial zero."
      : `${change > 0 ? "Aumento" : change < 0 ? "Redução" : "Estabilidade"} de ${formatDecimal.format(Math.abs(change))}% · médias de ${shortTime(first.interval)} e ${shortTime(last.interval)} (${getTimeZone()}).`;
    trendStatus.textContent = `${label} · ${comparison}`;
    trendContent.hidden = false;
    values.replaceChildren();
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    for (const text of [`Horário (${getTimeZone()})`, "FRP médio (MW)", "FRP válido / focos", "Normalizado", "Média móvel"]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      header.append(th);
    }
    const body = table.createTBody();
    for (const slot of slots) {
      const row = body.insertRow();
      for (const text of [
        shortTime(slot.interval),
        slot.value === null ? "—" : formatDecimal.format(slot.value),
        `${formatNumber.format(slot.count)} / ${formatNumber.format(slot.detections)}`,
        slot.normalized === null ? "—" : `${formatDecimal.format(slot.normalized)}%`,
        slot.mean === null ? "—" : `${formatDecimal.format(slot.mean)}%`,
      ]) row.insertCell().textContent = text;
    }
    values.append(table);
    canvas.setAttribute("aria-label", `FRP médio por coleta normalizado e média móvel de até 40 minutos para ${label}. ${comparison} Consulte os valores por coleta para detalhes.`);
    if (chart) chart.destroy();
    chart = null;
    chartError.hidden = true;
    if (typeof Chart === "undefined") {
      chartError.textContent = "Gráfico indisponível: não foi possível carregar a biblioteca. Consulte os valores por coleta.";
      chartError.hidden = false;
      return;
    }
    chart = new Chart(canvas, {
      type: "bar",
      data: {
        labels: slots.map((slot) => formatDateTime(slot.interval, { hour: "2-digit", minute: "2-digit" })),
        datasets: [{
          type: "line", label: "Média móvel (40 minutos)", data: slots.map((slot) => slot.mean),
          borderColor: "#fbbf24", borderWidth: 2, pointRadius: 2, pointHoverRadius: 4, tension: .2, order: 1,
        }, {
          type: "bar", label: "FRP médio por coleta normalizado", data: slots.map((slot) => slot.normalized),
          backgroundColor: "rgba(239,68,68,.85)",
          borderRadius: 3, barPercentage: .68, order: 2,
        }],
      },
      plugins: [{
        id: "thermalTrendDates",
        afterDraw: (currentChart) => {
          const labels = currentChart.scales.x.getLabelItems();
          const { ctx } = currentChart;
          ctx.save();
          for (const [date, label, side] of [[startDate, labels[0], -1], [endDate, labels[slots.length - 1], 1]]) {
            ctx.font = label.font.string;
            const width = ctx.measureText(label.label).width;
            const { rotation, translation } = label.options;
            const cos = Math.cos(rotation);
            const sin = Math.sin(rotation);
            const centerX = translation[0] - width / 2 * cos - label.textOffset * sin;
            const centerY = translation[1] - width / 2 * sin + label.textOffset * cos;
            const halfWidth = (width * Math.abs(cos) + label.font.lineHeight * Math.abs(sin)) / 2;
            date.style.left = `${centerX + side * (halfWidth + 4 + date.offsetWidth / 2)}px`;
            date.style.top = `${centerY}px`;
          }
          ctx.restore();
        },
      }],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { left: 10, right: 38 } },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            title: (items) => `${shortTime(slots[items[0].dataIndex].interval)} (${getTimeZone()})`,
            label: (context) => `${context.dataset.label}: ${formatDecimal.format(context.parsed.y)}%`,
          } },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: "#9ca9b9", font: { size: 10 }, minRotation: 60, maxRotation: 60, autoSkip: false } },
          y: { min: 0, max: 100, border: { display: false }, grid: { color: "rgba(255,255,255,.06)" },
            ticks: { color: "#9ca9b9", font: { size: 10 }, callback: (value) => `${value}%` } },
        },
      },
    });
  }

  trendBack.addEventListener("click", () => {
    map.closePopup();
    clearTrend();
    document.getElementById("territory-heading").focus();
  });

  function renderPopupTime(popup) {
    const { date, properties, button, note } = popup;
    const previousNote = note.textContent;
    const time = formatDateTime(properties.acq_datetime_utc, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    date.textContent = `${formatDateTime(properties.acq_datetime_utc)} (${getTimeZone()})`;
    button.textContent = `${popup.imageVisible ? "Ocultar" : "Ativar"} Imagem GOES-19 (${time})`;
    note.textContent = popup.selectedTime == null ? `Sincroniza timeline para ${time}` :
      `Quadro selecionado: ${formatDateTime(popup.selectedTime)} (${getTimeZone()})${popup.selectedTime !== Date.parse(properties.acq_datetime_utc) ? ` · anterior à detecção (${formatDateTime(properties.acq_datetime_utc, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })})` : ""}.`;
    if (note.textContent !== previousNote) popup.instance?.update();
  }

  function renderTimes(features) {
    const latest = data.metadata.latest_detection_utc;
    updated.textContent = latest ? `${formatDateTime(latest)} (${getTimeZone()})` : "Indisponível";
    const stale = isStale(data.metadata);
    status.classList.remove("error");
    const processed = formatDateTime(data.metadata.generated_utc);
    status.textContent = (!latest ? "Nenhuma detecção GOES-19 disponível. " :
      `${features.length ? "Última janela disponível" : "Nenhuma anomalia no recorte selecionado"} · `) +
      `${stale ? "Varredura atrasada: não representa necessariamente atividade atual. " : ""}Dados provisórios NOAA GOES-19; detecções podem chegar com atraso.` +
      (data.metadata.missing_scans ? ` Histórico incompleto: ${data.metadata.missing_scans} varreduras ausentes nas últimas 144 horas.` : "") +
      ` Processado em ${processed} (${getTimeZone()}).`;
    for (const popup of popupTimes) renderPopupTime(popup);
  }

  function createPopup(feature) {
    const p = feature.properties;
    const [lon, lat] = feature.geometry.coordinates;
    const popup = document.createElement("div");
    popup.className = "thermal-popup";
    const header = document.createElement("div");
    header.className = "thermal-popup-header";
    const heading = document.createElement("span");
    heading.textContent = "Anomalia térmica";
    const badge = document.createElement("span");
    badge.className = `thermal-popup-badge ${p.active ? "is-active" : "is-inactive"}`;
    badge.textContent = p.active ? "● ATIVO" : "● INATIVO";
    header.append(heading, badge);
    const location = document.createElement("strong");
    location.className = "thermal-popup-location";
    location.textContent = [p.municipality, p.state].filter(Boolean).join(" - ") || "Localização não informada";
    const coordinates = document.createElement("div");
    coordinates.className = "thermal-popup-coordinates";
    const coords = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "thermal-popup-copy";
    copy.textContent = "⧉";
    copy.setAttribute("aria-label", "Copiar coordenadas");
    const copyStatus = document.createElement("span");
    copyStatus.setAttribute("role", "status");
    let copyTimer;
    copy.addEventListener("click", async () => {
      clearTimeout(copyTimer);
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Área de transferência indisponível neste navegador.");
        await navigator.clipboard.writeText(coords);
        copyStatus.textContent = "Copiado";
        copyTimer = setTimeout(() => { copyStatus.textContent = ""; info.instance?.update(); }, 1500);
      } catch (error) {
        copyStatus.textContent = `Não foi possível copiar: ${error.message}`;
      }
      info.instance?.update();
    });
    coordinates.append(document.createTextNode(coords), copy, copyStatus);
    const time = document.createElement("div");
    time.className = "thermal-popup-time";
    const date = document.createElement("span");
    time.append("Última detecção: ", date);
    const telemetry = document.createElement("div");
    telemetry.className = "thermal-popup-telemetry";
    const frp = document.createElement("strong");
    frp.textContent = Number.isFinite(p.frp) && p.frp >= 0 ? `${formatDecimal.format(p.frp)} MW` : "N/D";
    const slots = thermalSeries(p.interval_frp, p.acq_datetime_utc).slots;
    const detections = slots.filter((slot) => slot.detections > 0).length;
    telemetry.append("FRP: ", frp, ` · ${detections} / 12 coletas (${formatNumber.format(Math.round(detections / 12 * 100))}%)`);
    if (data.metadata.missing_scans) {
      telemetry.append(" · histórico incompleto");
      telemetry.title = "Histórico incompleto: coletas ausentes podem afetar a persistência.";
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thermal-popup-image";
    const zoom = document.createElement("button");
    zoom.type = "button";
    zoom.className = "thermal-popup-zoom";
    zoom.textContent = "⌕  Zoom no Ponto";
    zoom.addEventListener("click", () => {
      map.flyTo([lat, lon], 12, { animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches });
    });
    const note = document.createElement("div");
    note.className = "thermal-popup-note";
    const feedback = document.createElement("div");
    feedback.className = "thermal-popup-feedback";
    feedback.setAttribute("role", "status");
    const info = { date, properties: p, button, note, imageVisible: false, selectedTime: null };
    button.addEventListener("click", async () => {
      button.disabled = true;
      feedback.textContent = "Atualizando imagem GOES-19…";
      info.instance?.update();
      try {
        info.selectedTime = await imageControl.toggleFireTemp(p.acq_datetime_utc);
        feedback.textContent = "";
      } catch (error) {
        info.selectedTime = null;
        feedback.textContent = `Não foi possível sincronizar: ${error.message}`;
      } finally {
        button.disabled = false;
        renderPopupTime(info);
        info.instance?.update();
      }
    });
    popup.append(header, location, coordinates, time, telemetry, button, zoom, note, feedback);
    popupTimes.push(info);
    return { popup, info };
  }

  function render() {
    if (!visible || !data) return;
    layer.clearLayers();
    popupTimes = [];
    const features = matchingFeatures(data);
    const mapFeatures = features.filter((feature) => visibleCategories.has(feature.properties.active ? "active" : "inactive"));
    if (selectedCluster !== null && !mapFeatures.some((feature) => feature.properties.cluster_id === selectedCluster)) {
      clearTrend("A anomalia selecionada não está no recorte. Selecione outro ponto.");
    }
    total.textContent = formatNumber.format(activeCount(features));
    grouped.textContent = formatNumber.format(features.length);
    const historyError = getHistoryError(data);
    if (historyError) countTrend.clear(historyError);
    else countTrend.setData(data.history, data.metadata.window_end_utc, matchesSelection);
    for (const feature of mapFeatures.sort((a, b) => Number(a.properties.active) - Number(b.properties.active))) {
      const p = feature.properties;
      const { popup, info } = createPopup(feature);
      L.circleMarker([feature.geometry.coordinates[1], feature.geometry.coordinates[0]], {
        pane: "thermalPane", className: `thermal-marker ${p.active ? "thermal-marker-active" : "thermal-marker-inactive"}`, bubblingMouseEvents: false,
        radius: 5, stroke: p.active, color: THERMAL_LEGEND_COLORS.outline, weight: 1.5, fillColor: p.active ? activeColor : THERMAL_LEGEND_COLORS.inactive,
        fillOpacity: p.active ? 0.9 : thermalInactiveOpacity(p.acq_datetime_utc, data.metadata.window_end_utc, data.metadata.window_minutes),
      }).bindPopup(popup, { className: "thermal-popup-wrapper", maxWidth: 300, keepInView: true }).on("popupopen", (event) => {
        info.instance = event?.popup;
        unsubscribeImage?.();
        unsubscribeImage = imageControl.onFireTempChange((shown, currentTime) => {
          info.imageVisible = shown;
          if (!shown || (currentTime !== undefined && info.selectedTime !== currentTime)) info.selectedTime = null;
          renderPopupTime(info);
        });
        showTrend(feature);
        if (window.matchMedia("(max-width: 800px)").matches) trendSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }).on("popupclose", () => {
        info.instance = null;
        unsubscribeImage?.();
        unsubscribeImage = null;
        if (selectedCluster === p.cluster_id) clearTrend();
      }).addTo(layer);
    }
    renderTimes(features);
  }

  async function load() {
    if (request) request.abort();
    const current = new AbortController();
    request = current;
    status.textContent = "Carregando anomalias térmicas…";
    status.classList.remove("error");
    try {
      const next = await readData(current.signal);
      if (current !== request) return;
      data = next;
      if (selectedCluster !== null) clearTrend("Dados atualizados. Selecione uma anomalia para ver sua evolução.");
      territory.setThermalFeatures(next.features);
    } catch (error) {
      if (error.name === "AbortError" || current !== request) return;
      data = null;
      territory.setThermalFeatures(null);
      layer.clearLayers();
      clearTrend();
      countTrend.clear("Não foi possível carregar a evolução das anomalias.");
      total.textContent = grouped.textContent = updated.textContent = "—";
      status.classList.add("error");
      status.textContent = `Não foi possível carregar as anomalias térmicas: ${error.message}`;
    }
  }

  territory.onSelectionChange(render);
  onTimeZoneChange(() => {
    if (!visible || !data) return;
    const features = matchingFeatures(data);
    renderTimes(features);
    if (validHistory(data.history, data.metadata.window_end_utc)) {
      countTrend.setData(data.history, data.metadata.window_end_utc, matchesSelection);
    }
    const selected = features.find((feature) => feature.properties.cluster_id === selectedCluster);
    if (selected) showTrend(selected);
  });
  return {
    getReportData,
    setVisibleCategories(categories) {
      visibleCategories = new Set(categories);
      render();
    },
    setVisible(value) {
      if (visible === value) return;
      visible = value;
      if (value) {
        layer.addTo(map);
        load();
        refreshTimer = setInterval(load, 10 * 60 * 1000);
      } else {
        if (request) request.abort();
        clearInterval(refreshTimer);
        data = null;
        territory.setThermalFeatures(null);
        clearTrend();
        countTrend.clear("Carregando evolução das anomalias…");
        if (map.hasLayer(layer)) map.removeLayer(layer);
      }
    },
  };
}
