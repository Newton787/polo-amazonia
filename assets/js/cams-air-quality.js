import { renderMapLegend } from "./map-legend.js?v=3";

const $ = (id) => document.getElementById(id);

export const PM25_CATEGORIES = [
  { key: "bom", label: "Bom", max: 25, range: "0–<25", color: "#4ade80" },
  { key: "moderado", label: "Moderado", max: 50, range: "25–<50", color: "#facc15" },
  { key: "ruim", label: "Ruim", max: 75, range: "50–<75", color: "#fb923c" },
  { key: "muito-ruim", label: "Muito ruim", max: 125, range: "75–<125", color: "#f87171" },
  { key: "pessimo", label: "Péssimo", max: Infinity, range: "≥125", color: "#d8b4fe" },
];
export const SMOKE_CATEGORIES = [
  { key: "smoke-0", max: 0, label: "0%", fullLabel: "0% dos dias", rgba: [148, 163, 184, 55] },
  { key: "smoke-25", max: 25, label: ">0–<25%", fullLabel: "Mais de 0% a menos de 25% dos dias", rgba: [253, 230, 138, 150] },
  { key: "smoke-50", max: 50, label: "25–<50%", fullLabel: "25% a menos de 50% dos dias", rgba: [251, 146, 60, 190] },
  { key: "smoke-75", max: 75, label: "50–<75%", fullLabel: "50% a menos de 75% dos dias", rgba: [220, 38, 38, 220] },
  { key: "smoke-100", max: Infinity, label: "≥75%", fullLabel: "75% a 100% dos dias", rgba: [126, 34, 206, 235] },
];

function pm25Category(value) {
  if (!Number.isFinite(value) || value < 0) return null;
  return PM25_CATEGORIES.find((category) => value < category.max);
}

export function classifyPm25(value) {
  return pm25Category(value)?.label || "Indisponível";
}

function smokeCategory(value) {
  if (!Number.isFinite(value)) return null;
  return SMOKE_CATEGORIES.find((category, index) => index === 0 ? value <= 0 : value < category.max);
}

function manausParts(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Manaus", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function manausDate(date) {
  const parts = manausParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function camsGridBounds(latitudes, longitudes) {
  if (!Array.isArray(latitudes) || latitudes.length < 2 ||
      !Array.isArray(longitudes) || longitudes.length < 2) {
    throw new Error("Grade CAMS precisa de pelo menos dois pontos em latitude e longitude.");
  }
  const latitudeStep = latitudes[0] - latitudes[1];
  const longitudeStep = longitudes[1] - longitudes[0];
  if (!Number.isFinite(latitudeStep) || !Number.isFinite(longitudeStep) ||
      latitudeStep <= 0 || longitudeStep <= 0) {
    throw new Error("Espaçamento inválido na grade CAMS.");
  }
  return [
    [latitudes[latitudes.length - 1] - latitudeStep / 2, longitudes[0] - longitudeStep / 2],
    [latitudes[0] + latitudeStep / 2, longitudes[longitudes.length - 1] + longitudeStep / 2],
  ];
}

export function initCamsAirQuality(map, L) {
  const pane = map.createPane("camsAirPane");
  pane.style.zIndex = "465";
  pane.style.pointerEvents = "none";
  let index = null;
  let pm25 = null;
  let smoke = null;
  let instant = null;
  let instantError = "Previsão instantânea ainda não publicada.";
  let overlay = null;
  let visible = false;
  let product = "pm25";
  const visibleCategories = new Set([
    ...PM25_CATEGORIES.map((category) => `pm25-${category.key}`),
    ...SMOKE_CATEGORIES.map((category) => category.key),
  ]);
  let windowDays = 3;
  let statePolygons = [];
  let stateFeatures = [];
  let municipalityFeatures = [];
  let hourlyPromise = null;
  let loadPromise = null;
  let loaded = false;
  let mask = null;
  let renderId = 0;
  let renderer = null;
  let readyStatus = "";
  let selectionId = 0;
  let hourlyRenderId = 0;
  let hourlyRefreshTimer = null;
  let hourBoundaryTimer = null;
  let activeHourlyPopup = null;
  let refreshInProgress = false;
  let visibilityGeneration = 0;
  let lastSelection = null;
  let forecastFrames = [];
  let forecastProduct = null;
  let selectedMapTime = null;
  let selectedDailyDate = null;
  let dailyDates = [];
  let dailyMonth = null;
  let automaticMap = true;
  let timeControlDate = null;
  let displayedHour = null;
  let forecastRequestId = 0;

  function adjustmentId(payload) {
    return payload?.adjustment?.id || null;
  }

  function checkAdjustment(payload, productIndex) {
    if (adjustmentId(payload) !== (productIndex.pm25_adjustment?.id || null)) {
      throw new Error("Ajuste de PM2,5 incompatível com o índice CAMS.");
    }
  }

  function adjustedPm25() {
    return Boolean(adjustmentId(pm25));
  }

  function adjustmentNotice(adjusted) {
    return adjusted
      ? "PM2,5 CAMS ajustado globalmente ao PurpleAir; aplicação horária e previsão extrapolam a calibração diária."
      : "PM2,5 CAMS sem ajuste aos sensores.";
  }

  function updateAdjustmentNotice() {
    const text = adjustmentNotice(adjustedPm25());
    $("air-adjustment-status").textContent = text;
    if (activeHourlyPopup) activeHourlyPopup.content.querySelector(".cams-popup-adjustment").textContent = text;
  }

  function ringContainsPoint(ring, longitude, latitude) {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const current = ring[index];
      const before = ring[previous];
      const crosses = (current[1] > latitude) !== (before[1] > latitude);
      if (crosses) {
        const x = (before[0] - current[0]) * (latitude - current[1]) /
          (before[1] - current[1]) + current[0];
        if (x > longitude) inside = !inside;
      }
    }
    return inside;
  }

  function polygonContainsPoint(polygon, longitude, latitude) {
    if (!Array.isArray(polygon) || !Array.isArray(polygon[0])) return false;
    if (!ringContainsPoint(polygon[0], longitude, latitude)) return false;
    for (let index = 1; index < polygon.length; index += 1) {
      if (ringContainsPoint(polygon[index], longitude, latitude)) return false;
    }
    return true;
  }

  function geometryContainsPoint(geometry, longitude, latitude) {
    if (!geometry) return false;
    if (geometry.type === "Polygon") {
      return polygonContainsPoint(geometry.coordinates, longitude, latitude);
    }
    if (geometry.type === "MultiPolygon") {
      return geometry.coordinates.some((polygon) => polygonContainsPoint(polygon, longitude, latitude));
    }
    return false;
  }

  function centerInsideAmazonStates(longitude, latitude) {
    return statePolygons.some((geometry) => geometryContainsPoint(geometry, longitude, latitude));
  }

  function nearestGridIndex(values, latitude, longitude) {
    if (!index || !Array.isArray(values)) return null;
    const latitudes = index.grid.latitudes;
    const longitudes = index.grid.longitudes;
    let row = 0;
    let col = 0;
    let rowDistance = Infinity;
    let colDistance = Infinity;
    for (let indexRow = 0; indexRow < latitudes.length; indexRow += 1) {
      const distance = Math.abs(latitudes[indexRow] - latitude);
      if (distance < rowDistance) { rowDistance = distance; row = indexRow; }
    }
    for (let indexCol = 0; indexCol < longitudes.length; indexCol += 1) {
      const distance = Math.abs(longitudes[indexCol] - longitude);
      if (distance < colDistance) { colDistance = distance; col = indexCol; }
    }
    return { row, col, index: row * longitudes.length + col };
  }

  function findFeatureAt(featureCollection, longitude, latitude) {
    if (!Array.isArray(featureCollection)) return null;
    for (const feature of featureCollection) {
      if (geometryContainsPoint(feature.geometry, longitude, latitude)) return feature;
    }
    return null;
  }

  function stateName(feature) {
    const names = {
      AC: "Acre", AM: "Amazonas", AP: "Amapá", MA: "Maranhão", MT: "Mato Grosso",
      PA: "Pará", RO: "Rondônia", RR: "Roraima", TO: "Tocantins",
    };
    const abbreviation = feature?.properties?.abbrev_state;
    return names[abbreviation] || feature?.properties?.name_state || "Estado não identificado";
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function dailySeries(cell) {
    const days = pm25.days;
    const latest = days[days.length - 1];
    const byDate = new Map(days.map((day) => [day.date, day.values?.[cell.index]]));
    const dates = Array.from({ length: 15 }, (_, offset) => {
      const date = new Date(`${latest.date}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 14 + offset);
      return date.toISOString().slice(0, 10);
    });
    const sevenDays = dates.slice(-7).map((date) => ({ date, value: byDate.get(date) }));
    return { dates, byDate, sevenDays };
  }

  function dailyHistory(cell) {
    const { dates, byDate, sevenDays } = dailySeries(cell);
    const validValue = (value) => Number.isFinite(value) && value >= 0;
    const format = (value) => value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const now = new Date();
    const today = manausDate(now);
    const instantTime = instant ? new Date(instant.time_utc) : null;
    const hasCurrentInstant = instantTime && Number.isFinite(instantTime.getTime()) &&
      instantTime <= now && manausDate(instantTime) === today;
    const instantValue = hasCurrentInstant ? instant.values[cell.index] : null;
    const timeParts = instantTime && Number.isFinite(instantTime.getTime()) ? manausParts(instantTime) : null;
    const instantNote = hasCurrentInstant && validValue(instantValue)
      ? `Hoje: estimativa instantânea às ${timeParts.hour}:${timeParts.minute} (Manaus); não é média diária. Cor apenas indicativa, não é avaliação diária.`
      : `Hoje: estimativa instantânea indisponível.${instantError ? ` ${instantError}` :
        timeParts && !hasCurrentInstant ? ` Última previsão: ${timeParts.day}/${timeParts.month}/${timeParts.year} ${timeParts.hour}:${timeParts.minute} (Manaus).` : ""}`;
    const chartDays = [...sevenDays, { date: today, value: instantValue, instant: true }];
    const max = Math.max(1, ...chartDays.map((day) => validValue(day.value) ? day.value : 0));
    const bars = chartDays.map((day) => {
      const available = validValue(day.value);
      const text = available ? `${format(day.value)} µg/m³` : "indisponível";
      const height = available ? Math.max(2, day.value / max * 100) : 0;
      const barCategory = pm25Category(day.value);
      return `<div class="cams-popup-bar-item" data-category="${barCategory?.key || "indisponivel"}" style="--cams-category:${barCategory?.color || "var(--text-secondary)"}" title="${day.instant ? escapeHtml(instantNote) : day.date}: ${text}"><span>${available ? format(day.value) : "—"}</span><div class="cams-popup-bar-track"><div class="cams-popup-bar${day.instant ? " cams-popup-bar-instant" : ""}" style="height:${height}%"></div></div><small>${day.instant ? "Hoje" : `${day.date.slice(8, 10)}/${day.date.slice(5, 7)}`}</small></div>`;
    }).join("");
    const historyDescription = sevenDays.map((day) =>
      `${day.date}: ${validValue(day.value) ? `${format(day.value)} µg/m³, ${classifyPm25(day.value)}` : "indisponível"}`).join("; ") +
      `; ${instantNote} ${validValue(instantValue) ? `${format(instantValue)} µg/m³, ${classifyPm25(instantValue)}` : ""}`;
    const fifteenValues = dates.map((date) => byDate.get(date)).filter(validValue);
    const summary = fifteenValues.length === 15
      ? `Últimos 15 dias: mín. ${format(Math.min(...fifteenValues))} · máx. ${format(Math.max(...fifteenValues))} · média ${format(fifteenValues.reduce((sum, item) => sum + item, 0) / 15)} µg/m³`
      : `Resumo de 15 dias indisponível (${fifteenValues.length}/15 dias válidos).`;
    return `<div class="cams-popup-history"><span>Últimos 7 dias e hoje (µg/m³)</span><div class="cams-popup-bars" role="img" aria-label="${escapeHtml(historyDescription)}">${bars}</div><small>${escapeHtml(instantNote)}</small><small>${summary}</small></div>`;
  }

  function smokeSummary(cell) {
    const days = pm25.days;
    const latest = days[days.length - 1];
    const dates = Array.from({ length: 15 }, (_, offset) => {
      const date = new Date(`${latest.date}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 14 + offset);
      return date.toISOString().slice(0, 10);
    });
    const format = (value) => value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const window = smoke?.windows?.find((item) => item.days === 5);
    const frequency = window?.frequency_percent?.[cell.index];
    const count = Math.round(frequency / 20);
    const completeSmoke = window?.end === latest.date && window?.start === dates[10] &&
      window?.available_days?.[cell.index] === 5 && Number.isFinite(frequency) &&
      count >= 0 && count <= 5 && Math.abs(frequency - count * 20) < 0.1;
    const smokeText = completeSmoke
      ? `${count} de 5 dias (${format(frequency)}%)`
      : "Indisponível para os mesmos 5 dias";
    return { date: latest.date, text: smokeText };
  }

  function pm25Popup(cell, latitude, longitude, state, municipality) {
    const smokeReading = smokeSummary(cell);
    const coordinates = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
    const container = document.createElement("div");
    container.innerHTML = `<div class="cams-popup cams-pm25-popup" tabindex="0" role="region" aria-label="Consulta de PM2,5" data-category="indisponivel" style="--cams-category:var(--text-secondary)">
      <header class="cams-popup-header"><strong>${escapeHtml(municipality)} · ${escapeHtml(state)}</strong><span>Estimativas horárias · Manaus (UTC-4)</span></header>
      <small class="cams-popup-adjustment"></small>
      <div class="cams-popup-coordinates"><span>Coordenadas do clique</span><div><strong>${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°</strong><button type="button" class="cams-popup-copy" aria-label="Copiar coordenadas do clique" title="Copiar coordenadas do clique">⧉</button></div><span class="cams-popup-copy-status" role="status" aria-live="polite"></span></div>
      <div class="cams-popup-map-time" hidden></div>
      <div class="cams-popup-reading"><span>PM2,5 modelado · média das últimas 12 horas</span><div><b class="cams-hourly-mean">Carregando…</b><span class="cams-popup-category">Indisponível</span></div><small class="cams-hourly-status" role="status">Carregando estimativas horárias…</small></div>
      <div class="cams-popup-hourly"><strong>Últimas 24 horas e previsão · PM2,5</strong><small class="cams-hourly-refresh-status" role="status"></small><div class="cams-hourly-chart"></div></div>
      <div class="cams-popup-smoke"><span>Corredor de fumaça modelado<br><small>OM+BC AOD &gt; 0,15 · 5 dias até ${smokeReading.date}</small></span><b>${smokeReading.text}</b></div>
      <small>Célula CAMS: ${index.grid.latitudes[cell.row].toFixed(1)}°, ${index.grid.longitudes[cell.col].toFixed(1)}° · IFS-COMPO / CAMS Global</small>
    </div>`;
    const copy = container.querySelector(".cams-popup-copy");
    const status = container.querySelector(".cams-popup-copy-status");
    copy.addEventListener("click", async () => {
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Área de transferência indisponível.");
        await navigator.clipboard.writeText(coordinates);
        status.textContent = "Coordenadas copiadas.";
      } catch (error) {
        console.error("Não foi possível copiar as coordenadas.", error);
        status.textContent = "Não foi possível copiar. Selecione as coordenadas manualmente.";
      }
    });
    return container.firstElementChild;
  }

  function dailyReading(latitude, longitude, cell) {
    const days = Array.isArray(pm25?.days) ? pm25.days : [];
    const latest = days[days.length - 1];
    const latestValue = latest?.values?.[cell.index];
    const previousDate = latest ? new Date(`${latest.date}T00:00:00Z`) : null;
    if (previousDate) previousDate.setUTCDate(previousDate.getUTCDate() - 1);
    const previousValue = previousDate
      ? days.find((day) => day.date === previousDate.toISOString().slice(0, 10))?.values?.[cell.index] : null;
    const valid = (value) => Number.isFinite(value) && value >= 0;
    const format = (value) => value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const difference = valid(latestValue) && valid(previousValue) ? latestValue - previousValue : null;
    const change = difference === null ? "Variação em relação ao dia anterior indisponível"
      : `${difference > 0 ? "+" : ""}${format(difference)} µg/m³ em relação ao dia anterior`;
    const reference = valid(latestValue) ? `${format(latestValue / 15)}× referência OMS de 24h (15 µg/m³)` : "Comparação com referência OMS indisponível";
    const coordinates = `${latitude.toFixed(4)}°, ${longitude.toFixed(4)}° · Centro da célula: ${index.grid.latitudes[cell.row].toFixed(1)}°, ${index.grid.longitudes[cell.col].toFixed(1)}°`;
    return { days, latest, latestValue, coordinates, comparison: `${change} · ${reference}` };
  }

  function showLocationDetail(latitude, longitude, cell, state, municipality) {
    const { days, latest, latestValue, coordinates, comparison } = dailyReading(latitude, longitude, cell);
    $("air-location-status").textContent = "";
    $("air-location-detail").hidden = false;
    $("air-location-name").textContent = `${municipality} · ${state}`;
    $("air-location-coordinates").textContent = `Clique: ${coordinates}`;
    $("air-location-value").textContent = Number.isFinite(latestValue) && latestValue >= 0
      ? `${latest.date}: ${latestValue.toFixed(1)} µg/m³ · ${classifyPm25(latestValue)}`
      : `${latest?.date || "Último dia"}: valor indisponível`;
    $("air-location-comparison").textContent = comparison;
    $("air-location-history").innerHTML = dailyHistory(cell);

    const table = $("air-location-values");
    table.replaceChildren();
    days.forEach((day) => {
      const value = day.values?.[cell.index];
      const valid = Number.isFinite(value) && value >= 0;
      const row = document.createElement("tr");
      for (const text of [day.date, valid ? value.toFixed(1) : "Indisponível"]) {
        const td = document.createElement("td");
        td.textContent = text;
        row.appendChild(td);
      }
      table.appendChild(row);
    });
  }

  function loadHourlyPm25() {
    if (!index.products.hourly_pm25) {
      return Promise.reject(new Error("Série horária ainda não publicada."));
    }
    if (!hourlyPromise) {
      const request = (async () => {
        const response = await fetch(`./data/cams_analises/${encodeURIComponent(index.products.hourly_pm25)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`Série horária indisponível (${response.status}).`);
        const payload = await response.json();
        checkAdjustment(payload, index);
        const length = index.grid.latitudes.length * index.grid.longitudes.length;
        const utcHour = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/;
        if (![1, 2].includes(payload.version) || payload.unit !== "µg/m³" ||
            !Array.isArray(payload.frames) || payload.frames.length > (payload.version === 1 ? 24 : 47)) {
          throw new Error("Série horária CAMS inválida.");
        }
        let previous = -Infinity;
        for (const frame of payload.frames) {
          const time = Date.parse(frame.time_utc);
          const cycle = Date.parse(frame.cycle_utc);
          if (!utcHour.test(frame.time_utc) || !utcHour.test(frame.cycle_utc) ||
              !Number.isFinite(time) || !Number.isFinite(cycle) || cycle > time || time <= previous ||
              !Array.isArray(frame.values) || frame.values.length !== length ||
              frame.values.some((value) => value !== null && (!Number.isFinite(value) || value < 0))) {
            throw new Error("Dados horários CAMS inválidos.");
          }
          previous = time;
        }
        return payload;
      })();
      const pending = request.catch((error) => {
        if (hourlyPromise === pending) hourlyPromise = null;
        throw error;
      });
      hourlyPromise = pending;
    }
    return hourlyPromise;
  }

  function forecastLabel(time) {
    const part = manausParts(new Date(time));
    return `${part.day}/${part.month}/${part.year} ${part.hour}:${part.minute}`;
  }

  function mapTime() {
    return automaticMap ? new Date(Math.floor(Date.now() / 3600000) * 3600000).toISOString().replace(".000Z", "Z") : selectedMapTime;
  }

  function selectedForecast() {
    return forecastFrames.find((frame) => frame.time_utc === mapTime() &&
      Date.parse(frame.cycle_utc) <= Date.now() &&
      frame.values.some((value) => Number.isFinite(value))) || null;
  }

  function selectedDaily() {
    const date = selectedDailyDate || dailyDates[dailyDates.length - 1];
    return pm25?.days?.find((day) => day.date === date && dailyDates.includes(date)) || null;
  }

  function adjacentDay(date, direction) {
    return new Date(Date.parse(`${date}T00:00:00Z`) + direction * 86400000).toISOString().slice(0, 10);
  }

  function renderDailyOptions(center = false) {
    const months = [...new Set([...dailyDates.map((date) => date.slice(0, 7)),
      ...(selectedDailyDate ? [selectedDailyDate.slice(0, 7)] : []),
      ...(dailyMonth ? [dailyMonth] : [])])].sort();
    const select = $("air-time-daily-month");
    select.replaceChildren(...months.map((month) => new Option(
      new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" })
        .format(new Date(`${month}-01T00:00:00Z`)), month)));
    select.disabled = !months.length;
    select.value = dailyMonth || "";
    const monthIndex = months.indexOf(dailyMonth);
    $("air-time-previous-month").disabled = monthIndex <= 0;
    $("air-time-next-month").disabled = monthIndex < 0 || monthIndex >= months.length - 1;
    const selected = selectedDailyDate || dailyDates[dailyDates.length - 1];
    $("air-time-previous-days").disabled = !selected || !dailyDates.length ||
      adjacentDay(selected, -1) < dailyDates[0];
    $("air-time-next-days").disabled = !selected || !dailyDates.length ||
      adjacentDay(selected, 1) > dailyDates[dailyDates.length - 1];
    const strip = $("air-time-days");
    const previousScroll = strip.scrollLeft;
    const focused = document.activeElement?.dataset?.airDay;
    strip.replaceChildren();
    if (dailyMonth) {
      const [year, month] = dailyMonth.split("-").map(Number);
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      for (let day = 1; day <= daysInMonth; day += 1) {
        const date = `${dailyMonth}-${String(day).padStart(2, "0")}`;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "air-time-hour";
        button.dataset.airDay = date;
        button.disabled = !dailyDates.includes(date);
        button.classList.toggle("active", date === selected);
        button.setAttribute("aria-pressed", String(date === selected));
        button.setAttribute("aria-label", `${String(day).padStart(2, "0")}/${dailyMonth.slice(5, 7)}/${year} · ${button.disabled ? "indisponível" : "média diária disponível"}`);
        const label = document.createElement("span");
        label.textContent = String(day).padStart(2, "0");
        const note = document.createElement("small");
        note.textContent = button.disabled ? "Sem dados"
          : date === dailyDates[dailyDates.length - 1] ? "Recente"
            : new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
        button.append(label, note);
        strip.appendChild(button);
      }
    }
    strip.scrollLeft = previousScroll;
    const focusedButton = focused && [...strip.children].find((button) => button.dataset.airDay === focused);
    if (focusedButton && !focusedButton.disabled) focusedButton.focus({ preventScroll: true });
    if (center) requestAnimationFrame(() => {
      const target = strip.querySelector(".air-time-hour.active") || strip.querySelector(".air-time-hour:not(:disabled)");
      if (target) strip.scrollLeft = target.offsetLeft - strip.offsetLeft - (strip.clientWidth - target.clientWidth) / 2;
    });
  }

  function updateDailyOptions() {
    const previousLatest = dailyDates[dailyDates.length - 1];
    dailyDates = [...new Set((pm25?.days || [])
      .filter((day) => day.date && Array.isArray(day.values) &&
        day.values.some((value) => Number.isFinite(value) && value >= 0))
      .map((day) => day.date))].sort();
    if (!dailyMonth || (!selectedDailyDate && dailyMonth === previousLatest?.slice(0, 7))) {
      dailyMonth = (selectedDailyDate || dailyDates[dailyDates.length - 1])?.slice(0, 7) || null;
    }
    renderDailyOptions(true);
  }

  function updateMapTimeStatus() {
    const time = mapTime();
    const day = selectedDaily();
    $("air-map-time-status").textContent = time && !selectedForecast()
      ? `Estimativa CAMS indisponível para ${forecastLabel(time)} (Manaus); não há substituição por outro horário.`
      : time ? `${forecastLabel(time)} · ${automaticMap ? "hora atual automática" : "horário selecionado"}. Estimativa modelada; cor indicativa, não é classificação diária.`
        : day ? `Média diária de ${day.date} (Manaus). Estimativa modelada; valores ausentes permanecem indisponíveis.`
          : `Média diária${selectedDailyDate ? ` de ${selectedDailyDate}` : ""} indisponível.`;
  }

  function updatePopupMapTime() {
    if (!activeHourlyPopup) return;
    const { content, cell, popup } = activeHourlyPopup;
    const element = content.querySelector(".cams-popup-map-time");
    const time = mapTime();
    element.hidden = !time && !selectedDailyDate;
    if (time) {
      const frame = selectedForecast();
      const value = frame?.values[cell.index];
      const valid = Number.isFinite(value) && value >= 0;
      const reading = valid ? `${value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} µg/m³ · ${classifyPm25(value)} (faixa indicativa)` : "Indisponível";
      element.textContent = `Mapa · estimativa modelada ${forecastLabel(time)} (Manaus): ${reading}. Não é média diária.`;
    } else if (selectedDailyDate) {
      const value = selectedDaily()?.values?.[cell.index];
      const reading = Number.isFinite(value) && value >= 0
        ? `${value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} µg/m³ · ${classifyPm25(value)}`
        : "Indisponível";
      element.textContent = `Mapa · média diária modelada ${selectedDailyDate} (Manaus): ${reading}.`;
    }
    popup.update();
  }

  function availableForecasts() {
    const now = Date.now();
    return forecastFrames.filter((frame) =>
      Date.parse(frame.cycle_utc) <= now && frame.values.some((value) => Number.isFinite(value)));
  }

  function updateForecastOptions(center = false) {
    const time = mapTime();
    const hourly = Boolean(time);
    const currentHour = Math.floor(Date.now() / 3600000) * 3600000;
    const currentTime = new Date(currentHour).toISOString().replace(".000Z", "Z");
    const currentDate = manausDate(new Date(currentHour));
    if (automaticMap || !timeControlDate) timeControlDate = time ? manausDate(new Date(time)) : currentDate;
    for (const [id, active] of [["air-time-daily", !hourly], ["air-time-hourly", hourly]]) {
      $(id).classList.toggle("active", active);
      $(id).setAttribute("aria-pressed", String(active));
    }
    $("air-time-daily-controls").hidden = hourly;
    $("air-time-hourly-controls").hidden = !hourly;
    $("air-time-now").hidden = automaticMap || !hourly;
    const frames = availableForecasts();
    const frameTimes = frames.map((frame) => Date.parse(frame.time_utc));
    const selectedTime = time ? Date.parse(time) : NaN;
    $("air-time-previous-hours").disabled = !frameTimes.length || !Number.isFinite(selectedTime) ||
      selectedTime - 3600000 < Math.min(...frameTimes);
    $("air-time-next-hours").disabled = !frameTimes.length || !Number.isFinite(selectedTime) ||
      selectedTime + 3600000 > Math.max(...frameTimes);
    const dates = [...new Set([currentDate, timeControlDate, ...frames.map((frame) => manausDate(new Date(frame.time_utc)))])].sort();
    const select = $("air-time-date");
    select.replaceChildren(...dates.map((date) => {
      const [year, month, day] = date.split("-");
      return new Option(`${day}/${month}/${year}`, date);
    }));
    select.value = timeControlDate;
    const dateIndex = dates.indexOf(timeControlDate);
    $("air-time-previous-date").disabled = dateIndex <= 0;
    $("air-time-next-date").disabled = dateIndex >= dates.length - 1;
    const relevant = frames.filter((frame) => manausDate(new Date(frame.time_utc)) === timeControlDate);
    const times = relevant.map((frame) => Date.parse(frame.time_utc));
    if (time && manausDate(new Date(time)) === timeControlDate) times.push(Date.parse(time));
    if (timeControlDate === currentDate) times.push(currentHour);
    const byTime = new Set(relevant.map((frame) => frame.time_utc));
    const strip = $("air-time-hours");
    const previousScroll = strip.scrollLeft;
    const focused = document.activeElement?.dataset?.airTime;
    strip.replaceChildren();
    if (times.length) {
      for (let instant = Math.min(...times); instant <= Math.max(...times); instant += 3600000) {
        const stamp = new Date(instant).toISOString().replace(".000Z", "Z");
        const part = manausParts(new Date(instant));
        const kind = instant === currentHour ? "Atual" : instant > currentHour ? "Prev." : "Pass.";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "air-time-hour";
        button.dataset.airTime = stamp;
        button.disabled = !byTime.has(stamp);
        const active = time === stamp;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
        button.setAttribute("aria-label", `${forecastLabel(stamp)} em Manaus · ${kind}${button.disabled ? " · indisponível" : ""}`);
        const label = document.createElement("span");
        label.textContent = `${part.hour}:${part.minute}`;
        const note = document.createElement("small");
        note.textContent = button.disabled ? "Sem dados" : kind;
        button.append(label, note);
        strip.appendChild(button);
      }
    }
    strip.scrollLeft = previousScroll;
    const focusedButton = focused && [...strip.children].find((button) => button.dataset.airTime === focused);
    if (focusedButton && !focusedButton.disabled) focusedButton.focus({ preventScroll: true });
    if (center && hourly) {
      requestAnimationFrame(() => {
        const selected = strip.querySelector(".air-time-hour.active");
        if (selected) strip.scrollLeft = selected.offsetLeft - strip.offsetLeft - (strip.clientWidth - selected.clientWidth) / 2;
      });
    }
  }

  async function loadForecastOptions() {
    const requestId = ++forecastRequestId;
    const status = $("air-map-time-status");
    const productName = index.products.hourly_pm25;
    status.textContent = "Carregando horários CAMS…";
    try {
      const hourly = await loadHourlyPm25();
      if (requestId !== forecastRequestId || !visible) return;
      forecastFrames = hourly.frames;
      forecastProduct = productName;
      $("air-time-retry").hidden = true;
      updateForecastOptions(true);
      updateMapTimeStatus();
      if (product === "pm25") setProduct(product);
      updatePopupMapTime();
    } catch (error) {
      if (requestId !== forecastRequestId || !visible) return;
      console.error("Não foi possível carregar a previsão para o mapa.", error);
      status.textContent = `Previsão horária indisponível. ${selectedForecast() ? "Exibindo o último dado carregado. " : ""}${error.message}`;
      $("air-time-retry").hidden = false;
    }
  }

  async function renderHourlyPopup(container, cell, currentSelection, popup) {
    const render = ++hourlyRenderId;
    const status = container.querySelector(".cams-hourly-status");
    const chart = container.querySelector(".cams-hourly-chart");
    try {
      const hourly = await loadHourlyPm25();
      if (currentSelection !== selectionId || render !== hourlyRenderId) return false;
      const now = Date.now();
      const end = Math.floor(now / 3600000) * 3600000;
      const byTime = new Map(hourly.frames.filter((frame) => Date.parse(frame.cycle_utc) <= now)
        .map((frame) => [Date.parse(frame.time_utc), frame.values[cell.index]]));
      const points = Array.from({ length: 47 }, (_, i) => {
        const time = end + (i - 23) * 3600000;
        const value = byTime.get(time);
        return { time, value: Number.isFinite(value) && value >= 0 ? value : null };
      });
      const values = points.slice(12, 24).filter((point) => point.value !== null).map((point) => point.value);
      const allValues = points.filter((point) => point.value !== null).map((point) => point.value);
      const futureAvailable = points.slice(24).some((point) => point.value !== null);
      const format = (value) => value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      const average = values.length === 12 ? values.reduce((sum, value) => sum + value, 0) / 12 : null;
      const category = pm25Category(average);
      container.dataset.category = category?.key || "indisponivel";
      container.style.setProperty("--cams-category", category?.color || "var(--text-secondary)");
      container.querySelector(".cams-hourly-mean").innerHTML = average === null
        ? "Indisponível" : `${format(average)} <small>µg/m³</small>`;
      container.querySelector(".cams-popup-category").textContent = category ? `${category.label} · indicativo` : "Indisponível";
      status.textContent = average === null
        ? `Média de 12 horas indisponível (${values.length}/12 estimativas).`
        : "12 estimativas horárias; faixa indicativa, não é avaliação diária.";
      const labels = points.map((point) => {
        const part = manausParts(new Date(point.time));
        return `${part.day}/${part.month} ${part.hour}:${part.minute}`;
      });
      const maximum = Math.max(150, Math.ceil(Math.max(0, ...allValues) / 25) * 25);
      const x = (i) => 30 + i * 270 / 46;
      const y = (value) => 80 - value / maximum * 65;
      const gradientId = `cams-hourly-scale-${currentSelection}-${render}`;
      const stops = PM25_CATEGORIES.map((band, i) => {
        const lower = i ? PM25_CATEGORIES[i - 1].max : 0;
        const upper = Math.min(band.max, maximum);
        return `<stop offset="${100 * lower / maximum}%" stop-color="${band.color}"></stop><stop offset="${100 * upper / maximum}%" stop-color="${band.color}"></stop>`;
      }).join("");
      let path = "", forecast = "";
      let connected = false, forecastConnected = false;
      const dots = [], forecastDots = [];
      points.forEach((point, i) => {
        if (i <= 23) {
          if (point.value === null) connected = false;
          else {
            path += `${connected ? "L" : "M"}${x(i).toFixed(1)} ${y(point.value).toFixed(1)} `;
            dots.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(point.value).toFixed(1)}" r="1.8"></circle>`);
            connected = true;
          }
        }
        if (i >= 23) {
          if (point.value === null) forecastConnected = false;
          else {
            forecast += `${forecastConnected ? "L" : "M"}${x(i).toFixed(1)} ${y(point.value).toFixed(1)} `;
            if (i > 23) forecastDots.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(point.value).toFixed(1)}" r="1.8"></circle>`);
            forecastConnected = true;
          }
        }
      });
      const rows = points.map((point, i) =>
        `<tr><td>${labels[i]}</td><td>${i <= 23 ? "Passado / hora atual" : "Previsão"}</td><td>${point.value === null ? "Indisponível" : format(point.value)}</td></tr>`).join("");
      const nowX = x(23 + (now - end) / 3600000);
      const lastAvailable = [...hourly.frames].reverse().find((frame) =>
        Date.parse(frame.time_utc) <= now && Date.parse(frame.cycle_utc) <= now && Number.isFinite(frame.values[cell.index]));
      const lastInstant = instant && Date.parse(instant.time_utc) <= now && Number.isFinite(instant.values[cell.index]) ? instant : null;
      const last = lastInstant && (!lastAvailable || Date.parse(lastInstant.time_utc) > Date.parse(lastAvailable.time_utc))
        ? lastInstant : lastAvailable;
      const lastTime = last ? manausParts(new Date(last.time_utc)) : null;
      const availability = lastTime
        ? `Última estimativa disponível: ${lastTime.day}/${lastTime.month} ${lastTime.hour}:${lastTime.minute} (Manaus).`
        : "Sem estimativa anterior disponível para esta célula.";
      chart.innerHTML = `<svg class="cams-hourly-svg" viewBox="0 0 310 105" role="img" aria-label="Estimativas modeladas de PM2,5 nas últimas 24 horas e previsões futuras; linha pontilhada marca agora, valores e lacunas na tabela abaixo">
        <defs><linearGradient id="${gradientId}" gradientUnits="userSpaceOnUse" x1="0" y1="80" x2="0" y2="15">${stops}</linearGradient></defs>
        <path class="cams-hourly-grid" d="M30 15H300 M30 47.5H300 M30 80H300"></path>
        <text x="26" y="18" text-anchor="end">${maximum}</text><text x="26" y="83" text-anchor="end">0</text>
        <path class="cams-hourly-line" style="stroke:url(#${gradientId})" d="${path}"></path><path class="cams-hourly-forecast" style="stroke:url(#${gradientId})" d="${forecast}"></path><g class="cams-hourly-dots" style="fill:url(#${gradientId})">${dots.join("")}</g><g class="cams-hourly-forecast-dots" style="stroke:url(#${gradientId})">${forecastDots.join("")}</g>
        <line class="cams-hourly-now" x1="${nowX.toFixed(1)}" y1="12" x2="${nowX.toFixed(1)}" y2="83"></line>
        <text x="${(nowX + 3).toFixed(1)}" y="11">Agora</text>
        <text x="30" y="99">${labels[0]}</text><text x="300" y="99" text-anchor="end">${labels[46]}</text>
      </svg><small>Modelo CAMS · linha contínua: passado; tracejada: previsão. As cores indicam faixas de PM2,5, não classificação diária. Horário de Manaus (UTC-4); não são medições.</small>
      <small>${availability} ${futureAvailable ? "" : "Previsão futura indisponível neste ciclo."}</small>
      <details class="trend-details"><summary>Ver valores horários</summary><table><caption>PM2,5 modelado (µg/m³)</caption><thead><tr><th>Hora em Manaus</th><th>Período</th><th>PM2,5</th></tr></thead><tbody>${rows}</tbody></table></details>`;
      popup.update();
      return true;
    } catch (error) {
      if (currentSelection !== selectionId || render !== hourlyRenderId) return false;
      console.error("Não foi possível carregar a série horária CAMS.", error);
      if (container.querySelector(".cams-hourly-mean").textContent === "Carregando…") {
        container.querySelector(".cams-hourly-mean").textContent = "Indisponível";
      }
      status.textContent = `Série horária indisponível. ${error.message}`;
      popup.update();
      return false;
    }
  }

  function stopHourlyRefresh() {
    activeHourlyPopup = null;
  }

  function advanceClock() {
    if (!visible || !loaded || document.hidden) return;
    const hour = Math.floor(Date.now() / 3600000);
    if (displayedHour !== hour) {
      displayedHour = hour;
      updateForecastOptions(automaticMap);
      if (automaticMap) {
        updateMapTimeStatus();
        if (product === "pm25") setProduct(product);
        updatePopupMapTime();
      }
    }
    const active = activeHourlyPopup;
    if (active && active.hour !== hour) {
      const productName = index.products.hourly_pm25;
      renderHourlyPopup(active.content, active.cell, active.selection, active.popup).then((rendered) => {
        if (rendered && activeHourlyPopup === active) {
          active.hour = hour;
          active.renderedProduct = productName;
        }
      });
    }
  }

  function scheduleHourBoundary() {
    if (hourBoundaryTimer !== null) clearTimeout(hourBoundaryTimer);
    const delay = 3600000 - Date.now() % 3600000 + 50;
    hourBoundaryTimer = setTimeout(() => {
      hourBoundaryTimer = null;
      advanceClock();
      scheduleHourBoundary();
    }, delay);
  }

  async function refreshCams() {
    if (!visible || !loaded || document.hidden) return;
    advanceClock();
    if (refreshInProgress) return;
    refreshInProgress = true;
    const generation = visibilityGeneration;
    try {
      const response = await fetch("./data/cams_analises/indice.json", { cache: "no-store" });
      if (!response.ok) throw new Error(`Índice CAMS indisponível (${response.status}).`);
      const next = await response.json();
      if (!visible || generation !== visibilityGeneration) return;
      if (next.version !== 1 || !next.grid || !["latitudes", "longitudes"].every((key) =>
            Array.isArray(next.grid[key]) && next.grid[key].length === index.grid[key].length &&
            next.grid[key].every((value, i) => value === index.grid[key][i]))) {
        throw new Error("Índice CAMS incompatível com a grade atual; recarregue a página.");
      }
      if (!next.products || !["pm25", "smoke"].every((key) => typeof next.products[key] === "string")) {
        throw new Error("Índice CAMS sem produtos diários.");
      }
      const changed = ["pm25", "smoke", "instant"].filter((key) => next.products[key] !== index.products[key]);
      const replacements = await Promise.all(changed.map(async (key) => {
        if (typeof next.products[key] !== "string") throw new Error(`Produto CAMS ${key} indisponível.`);
        const productResponse = await fetch(`./data/cams_analises/${encodeURIComponent(next.products[key])}`, { cache: "no-store" });
        if (!productResponse.ok) throw new Error(`Produto CAMS ${key} indisponível (${productResponse.status}).`);
        const payload = await productResponse.json();
        if (key === "pm25" || key === "instant") checkAdjustment(payload, next);
        const length = index.grid.latitudes.length * index.grid.longitudes.length;
        if (key === "pm25" && (!Array.isArray(payload.days) || !payload.days.length ||
            payload.days.some((day) => !day.date || !Array.isArray(day.values) || day.values.length !== length))) {
          throw new Error("Produto diário CAMS inválido.");
        }
        if (key === "smoke" && (!Array.isArray(payload.windows) ||
            payload.windows.some((window) => !Array.isArray(window.frequency_percent) || window.frequency_percent.length !== length))) {
          throw new Error("Produto de fumaça CAMS inválido.");
        }
        if (key === "instant" && (payload.version !== 1 || payload.unit !== "µg/m³" ||
            !Number.isFinite(Date.parse(payload.time_utc)) || !Number.isFinite(Date.parse(payload.cycle_utc)) ||
            Date.parse(payload.cycle_utc) > Date.parse(payload.time_utc) ||
            !Array.isArray(payload.values) || payload.values.length !== length)) {
          throw new Error("Produto instantâneo CAMS inválido.");
        }
        return [key, payload];
      }));
      if (!visible || generation !== visibilityGeneration) return;
      if (!changed.includes("pm25")) checkAdjustment(pm25, next);
      if (instant && !changed.includes("instant")) checkAdjustment(instant, next);
      if ((index.pm25_adjustment?.id || null) !== (next.pm25_adjustment?.id || null)) {
        forecastRequestId++;
        forecastFrames = [];
        forecastProduct = null;
        hourlyPromise = null;
        selectionId++;
        hourlyRenderId++;
        stopHourlyRefresh();
        map.closePopup();
      }
      for (const [key, payload] of replacements) {
        if (key === "pm25") {
          pm25 = payload;
          updateDailyOptions();
          if (!mapTime()) updateMapTimeStatus();
        }
        if (key === "smoke") smoke = payload;
        if (key === "instant") { instant = payload; instantError = ""; }
        index.products[key] = next.products[key];
      }
      index.pm25_adjustment = next.pm25_adjustment;
      updateAdjustmentNotice();
      if (changed.length) {
        index.last_complete_day = next.last_complete_day;
        readyStatus = statePolygons.length
          ? `Último dia completo: ${index.last_complete_day}. Grade modelada de 0,4° (~40 km). Máscara fixa: centro da célula dentro da Amazônia Legal.`
          : "Limites estaduais indisponíveis. A máscara fixa impede a exibição das células até a leitura dos nove estados.";
        if (changed.includes(product)) setProduct(product);
        if (lastSelection) showLocationDetail(...lastSelection);
        if (changed.includes("pm25")) updatePopupMapTime();
      }
      const active = activeHourlyPopup;
      const hourlyChanged = next.products.hourly_pm25 !== index.products.hourly_pm25;
      if (hourlyChanged) {
        index.products.hourly_pm25 = next.products.hourly_pm25;
        hourlyPromise = null;
      }
      if (hourlyChanged || forecastProduct !== index.products.hourly_pm25) {
        await loadForecastOptions();
        if (!visible || generation !== visibilityGeneration) return;
      }
      if (active && activeHourlyPopup === active) {
        if (changed.includes("pm25") || changed.includes("smoke")) {
          const reading = smokeSummary(active.cell);
          active.content.querySelector(".cams-popup-smoke small").textContent = `OM+BC AOD > 0,15 · 5 dias até ${reading.date}`;
          active.content.querySelector(".cams-popup-smoke b").textContent = reading.text;
        }
        const hour = Math.floor(Date.now() / 3600000);
        if (hourlyChanged || changed.includes("instant") || next.products.hourly_pm25 !== active.renderedProduct || hour !== active.hour) {
          const rendered = await renderHourlyPopup(active.content, active.cell, active.selection, active.popup);
          if (rendered && activeHourlyPopup === active) {
            active.hour = hour;
            active.renderedProduct = next.products.hourly_pm25;
          }
        }
        active.content.querySelector(".cams-hourly-refresh-status").textContent = "";
      }
      $("air-status").textContent = readyStatus;
      $("air-status").classList.remove("error");
    } catch (error) {
      if (!visible || generation !== visibilityGeneration) return;
      console.error("Não foi possível atualizar os produtos CAMS.", error);
      $("air-status").textContent = `${readyStatus} Não foi possível verificar atualizações; exibindo os dados disponíveis.`;
      $("air-status").classList.add("error");
      if (activeHourlyPopup) activeHourlyPopup.content.querySelector(".cams-hourly-refresh-status").textContent =
        "Não foi possível verificar atualizações; exibindo os dados disponíveis.";
    } finally {
      refreshInProgress = false;
      if (visible && generation !== visibilityGeneration) queueMicrotask(refreshCams);
    }
  }

  function showLocationPopup(event) {
    if (!visible || !index) return;
    const latitude = event.latlng.lat;
    const longitude = event.latlng.lng;
    if (latitude < -60 || latitude > 20 || longitude < -95 || longitude > -25) return;
    let values;
    let label;
    if (product === "pm25") {
      values = mapTime() ? pm25?.days?.[pm25.days.length - 1]?.values : selectedDaily()?.values;
      label = "PM2,5";
    } else {
      values = smoke?.windows?.find((item) => item.days === windowDays)?.frequency_percent;
      label = `Corredor de fumaça · ${windowDays} dias`;
    }
    const cell = nearestGridIndex(values, latitude, longitude);
    if (!cell || !Array.isArray(values)) return;
    const stateFeature = findFeatureAt(stateFeatures, longitude, latitude);
    if (!stateFeature) return;
    const municipalityFeature = findFeatureAt(municipalityFeatures, longitude, latitude);
    const municipality = municipalityFeature?.properties?.name_muni || "Município não identificado";
    const state = stateName(stateFeature);
    stopHourlyRefresh();
    const currentSelection = ++selectionId;
    if (product === "pm25") {
      lastSelection = [latitude, longitude, cell, state, municipality];
      showLocationDetail(...lastSelection);
    }
    const value = values[cell.index];
    if (product !== "pm25" && !Number.isFinite(value)) {
      map.closePopup();
      return;
    }
    const content = product === "pm25"
      ? pm25Popup(cell, latitude, longitude, state, municipality)
      : `<div class="cams-popup"><strong>${escapeHtml(state)}</strong><span>${escapeHtml(municipality)}</span><div>${escapeHtml(label)}: <b>${value.toFixed(1)}%</b></div><small>Célula CAMS mais próxima: ${index.grid.latitudes[cell.row].toFixed(1)}°, ${index.grid.longitudes[cell.col].toFixed(1)}°</small></div>`;
    const popup = L.popup({
      closeButton: true,
      className: `cams-popup-wrapper${product === "pm25" ? " cams-pm25-popup-wrapper" : ""}`,
      maxWidth: 350,
      autoPanPadding: [12, 12],
    })
      .setLatLng(event.latlng)
      .setContent(content)
      .openOn(map);
    if (product === "pm25") {
      const active = { content, cell, selection: currentSelection, popup, hour: null, renderedProduct: null };
      activeHourlyPopup = active;
      popup.on("remove", () => { if (activeHourlyPopup === active) stopHourlyRefresh(); });
      updateAdjustmentNotice();
      updatePopupMapTime();
      renderHourlyPopup(content, cell, currentSelection, popup);
      refreshCams();
    }
  }

  map.on("click", showLocationPopup);

  function renderCanvas(values) {
    const currentRender = ++renderId;
    if (overlay) map.removeLayer(overlay);
    overlay = null;
    if (!visible || !index || !values?.length) return;
    if (readyStatus) $("air-status").textContent = `${readyStatus} Desenhando camada…`;
    $("air-status").classList.remove("error");
    const latitudes = index.grid.latitudes;
    const longitudes = index.grid.longitudes;
    const total = latitudes.length * longitudes.length;
    if (!mask) mask = new Uint8Array(total);
    if (!renderer) renderer = L.canvas({ pane: "camsAirPane" });
    const layer = L.layerGroup().addTo(map);
    overlay = layer;
    let position = 0;
    function renderBatch() {
      if (!visible || currentRender !== renderId) return;
      try {
        const deadline = performance.now() + 8;
        do {
          const row = Math.floor(position / longitudes.length);
          const col = position % longitudes.length;
          const value = values[position];
          const category = product === "pm25" ? pm25Category(value) : null;
          const smoke = product === "smoke" ? smokeCategory(value) : null;
          const color = smoke?.rgba ?? [0, 0, 0, 0];
          const categoryId = category ? `pm25-${category.key}` : smoke?.key;
          if (categoryId && visibleCategories.has(categoryId)) {
            const latitude = latitudes[row];
            const longitude = longitudes[col];
            if (!mask[position]) {
              mask[position] = statePolygons.length && centerInsideAmazonStates(longitude, latitude) ? 2 : 1;
            }
            if (mask[position] === 2) {
              const rect = L.rectangle([
                [latitude - 0.2, longitude - 0.2],
                [latitude + 0.2, longitude + 0.2],
              ], {
                pane: "camsAirPane",
                renderer,
                interactive: false,
                stroke: false,
                fill: true,
                fillColor: category ? category.color : `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
                fillOpacity: category ? 0.85 : color[3] / 255,
              });
              rect.addTo(layer);
            }
          }
          position += 1;
        } while (position < total && performance.now() < deadline);
        if (position < total) requestAnimationFrame(renderBatch);
        else if (readyStatus) $("air-status").textContent = readyStatus;
      } catch (error) {
        map.removeLayer(layer);
        overlay = null;
        $("air-status").textContent = "Não foi possível exibir a camada CAMS no mapa.";
        $("air-status").classList.add("error");
        console.error("Erro ao desenhar a camada CAMS.", error);
      }
    }
    requestAnimationFrame(renderBatch);
  }

  function updateLegend() {
    const legend = $("air-map-legend-content");
    if (!legend) return;
    if (product === "pm25") {
      renderMapLegend(legend, {
        title: "QUALIDADE DO AR", subtitle: `PM2,5 (µg/m³) · CAMS${adjustedPm25() ? " ajustado" : ""}`,
        description: mapTime()
          ? `Estimativa horária CAMS${adjustedPm25() ? " ajustada globalmente (extrapolação de calibração diária)" : ""} para ${forecastLabel(mapTime())} (Manaus); cores indicativas, não classificação diária nem medição no ponto.`
          : `Concentração média diária de PM2,5 (µg/m³) · estimativa CAMS Global${adjustedPm25() ? " ajustada globalmente ao PurpleAir" : ""}. Grade modelada de 0,4° (~40 km), não é medição no ponto. Dias incompletos e valores indisponíveis não são zero.`,
        scaleLabel: "Níveis de PM2,5 em µg/m³", uniform: true,
        classes: PM25_CATEGORIES.map((category) => ({
          label: category.label, secondary: category.range, color: category.color,
          fullLabel: `${category.label}: ${category.range.replace("<", "menos de ")} µg/m³`,
          control: {
            mode: "air", category: `pm25-${category.key}`,
            pressed: visibleCategories.has(`pm25-${category.key}`),
          },
        })),
      });
    } else {
      renderMapLegend(legend, {
        title: "CORREDOR DE FUMAÇA", subtitle: `Frequência · ${windowDays} dias · CAMS`,
        description: "Frequência de corredor modelado na janela selecionada · CAMS Global. Percentual de dias com média de matéria orgânica e carbono negro acima de 0,15 de espessura óptica; não comprova trajetória ou origem da fumaça.",
        classes: SMOKE_CATEGORIES.map(({ key, rgba, label, fullLabel }) => ({
          color: `rgb(${rgba.slice(0, 3).join(", ")})`, label, fullLabel,
          control: { mode: "air", category: key, pressed: visibleCategories.has(key) },
        })),
      });
    }
    for (const button of legend.querySelectorAll("button[data-legend-mode='air']")) {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const category = button.dataset.legendCategory;
        if (visibleCategories.has(category)) visibleCategories.delete(category);
        else visibleCategories.add(category);
        button.setAttribute("aria-pressed", String(visibleCategories.has(category)));
        setProduct(product);
      });
    }
  }

  function setProduct(next) {
    if (product !== next) {
      selectionId += 1;
      stopHourlyRefresh();
      map.closePopup();
    }
    product = next === "smoke" ? "smoke" : "pm25";
    $("air-product-pm25").classList.toggle("active", product === "pm25");
    $("air-product-pm25").setAttribute("aria-pressed", String(product === "pm25"));
    $("air-product-smoke").classList.toggle("active", product === "smoke");
    $("air-product-smoke").setAttribute("aria-pressed", String(product === "smoke"));
    $("air-window-section").hidden = product !== "smoke";
    $("air-location-section").hidden = product !== "pm25";
    $("air-map-time-section").hidden = product !== "pm25";
    updateLegend();
    if (product === "pm25") {
      const day = selectedDaily();
      const time = mapTime();
      $("air-period").textContent = time ? `${forecastLabel(time)} · Manaus`
        : day ? `${day.date} · Manaus` : selectedDailyDate ? `${selectedDailyDate} · indisponível` : "Média indisponível";
      renderCanvas(time ? selectedForecast()?.values : day?.values);
    } else {
      const window = smoke?.windows?.find((item) => item.days === windowDays);
      const end = window?.end || pm25?.days?.[pm25.days.length - 1]?.date;
      $("air-period").textContent = end ? `${end} · Manaus` : "Carregando…";
      renderCanvas(window?.frequency_percent);
    }
  }

  function setWindow(days) {
    windowDays = days;
    for (const button of document.querySelectorAll("[data-air-window]")) {
      const selected = Number(button.dataset.airWindow) === days;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    if (product === "smoke") {
      setProduct(product);
    }
  }

  async function readIndex() {
    const response = await fetch("./data/cams_analises/indice.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Índice CAMS indisponível (${response.status}).`);
    return response.json();
  }

  async function getReportData() {
    if (loadPromise) await loadPromise;
    const source = loaded ? index : await readIndex();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(source.last_complete_day) || !source.products?.pm25) {
      throw new Error("Índice CAMS sem referência diária válida.");
    }
    const info = {
      date: source.last_complete_day,
      adjustment: adjustmentNotice(Boolean(source.pm25_adjustment?.id)),
    };
    if (visible && loaded && product === "pm25" && lastSelection) {
      const [latitude, longitude, cell, state, municipality] = lastSelection;
      const { coordinates, comparison } = dailyReading(latitude, longitude, cell);
      info.location = {
        name: `${municipality} · ${state}`,
        coordinates: `Coordenadas: ${coordinates}`,
        comparison,
        days: dailySeries(cell).sevenDays.map(({ date, value }) => {
          const category = pm25Category(value);
          return { date, value: category ? value : null, category };
        }),
      };
    }
    return info;
  }

  async function load() {
    $("air-status").textContent = "Carregando análises CAMS…";
    $("air-status").classList.remove("error");
    try {
      const [nextIndex, statesResponse, municipalitiesResponse] = await Promise.all([
        readIndex(),
        fetch("./data/live/limites_estados.geojson", { cache: "no-store" }),
        fetch("./data/live/limites_municipios.geojson", { cache: "no-store" }),
      ]);
      index = nextIndex;
      if (statesResponse.ok) {
        const statesPayload = await statesResponse.json();
        stateFeatures = Array.isArray(statesPayload.features)
          ? statesPayload.features.filter((feature) => feature?.geometry)
          : [];
        statePolygons = stateFeatures.map((feature) => feature.geometry);
      } else {
        stateFeatures = [];
        statePolygons = [];
      }
      if (municipalitiesResponse.ok) {
        const municipalitiesPayload = await municipalitiesResponse.json();
        municipalityFeatures = Array.isArray(municipalitiesPayload.features)
          ? municipalitiesPayload.features.filter((feature) => feature?.geometry)
          : [];
      } else {
        municipalityFeatures = [];
      }
      const [pm25Response, smokeResponse] = await Promise.all([
        fetch(`./data/cams_analises/${encodeURIComponent(index.products.pm25)}`, { cache: "no-store" }),
        fetch(`./data/cams_analises/${encodeURIComponent(index.products.smoke)}`, { cache: "no-store" }),
      ]);
      if (!pm25Response.ok || !smokeResponse.ok) throw new Error("Produtos CAMS indisponíveis.");
      pm25 = await pm25Response.json();
      checkAdjustment(pm25, index);
      updateDailyOptions();
      smoke = await smokeResponse.json();
      if (index.products.instant) {
        try {
          const response = await fetch(`./data/cams_analises/${encodeURIComponent(index.products.instant)}`, { cache: "no-store" });
          if (!response.ok) throw new Error(`Produto instantâneo indisponível (${response.status}).`);
          const payload = await response.json();
          checkAdjustment(payload, index);
          const time = Date.parse(payload.time_utc);
          const cycle = Date.parse(payload.cycle_utc);
          const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
          if (payload.version !== 1 || payload.unit !== "µg/m³" ||
              !utcTimestamp.test(payload.time_utc) || !utcTimestamp.test(payload.cycle_utc) || !Number.isFinite(time) ||
              !Number.isFinite(cycle) || cycle > time || !Array.isArray(payload.values) ||
              payload.values.length !== index.grid.latitudes.length * index.grid.longitudes.length) {
            throw new Error("Produto instantâneo CAMS inválido.");
          }
          instant = payload;
          instantError = "";
        } catch (error) {
          instant = null;
          instantError = "Falha ao carregar o produto instantâneo.";
          console.error(error);
        }
      }
      const day = pm25.days[pm25.days.length - 1];
      $("air-period").textContent = `${day.date} · Manaus`;
      readyStatus = statePolygons.length
        ? `Último dia completo: ${index.last_complete_day}. Grade modelada de 0,4° (~40 km). Máscara fixa: centro da célula dentro da Amazônia Legal.`
        : "Limites estaduais indisponíveis. A máscara fixa impede a exibição das células até a leitura dos nove estados.";
      $("air-status").textContent = readyStatus;
      loaded = true;
      updateAdjustmentNotice();
      $("air-time-controls").disabled = false;
      updateForecastOptions(true);
      setProduct(product);
      if (visible) loadForecastOptions();
    } catch (error) {
      $("air-status").textContent = "Não foi possível carregar os produtos CAMS locais.";
      $("air-status").classList.add("error");
      console.error(error);
    }
  }

  $("air-product-pm25").addEventListener("click", () => setProduct("pm25"));
  $("air-product-smoke").addEventListener("click", () => setProduct("smoke"));
  function chooseMapTime(value) {
    const now = new Date(Math.floor(Date.now() / 3600000) * 3600000).toISOString().replace(".000Z", "Z");
    automaticMap = value === "auto" || value === now;
    selectedMapTime = value === "daily" || automaticMap ? null : value;
    const selected = mapTime();
    timeControlDate = selected ? manausDate(new Date(selected)) : null;
    displayedHour = Math.floor(Date.now() / 3600000);
    updateForecastOptions(true);
    updateMapTimeStatus();
    setProduct(product);
    updatePopupMapTime();
    if (automaticMap && forecastProduct !== index?.products.hourly_pm25) loadForecastOptions();
  }
  $("air-time-daily").addEventListener("click", () => {
    chooseMapTime("daily");
    renderDailyOptions(true);
  });
  function chooseDailyDate(date) {
    selectedDailyDate = date === dailyDates[dailyDates.length - 1] ? null : date;
    dailyMonth = date.slice(0, 7);
    renderDailyOptions(true);
    updateMapTimeStatus();
    setProduct(product);
    updatePopupMapTime();
  }
  $("air-time-days").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-air-day]");
    if (!button || button.disabled) return;
    chooseDailyDate(button.dataset.airDay);
  });
  $("air-time-daily-month").addEventListener("change", (event) => {
    dailyMonth = event.target.value;
    renderDailyOptions(true);
  });
  for (const [id, direction] of [["air-time-previous-month", -1], ["air-time-next-month", 1]]) {
    $(id).addEventListener("click", () => {
      const select = $("air-time-daily-month");
      select.selectedIndex += direction;
      select.dispatchEvent(new Event("change"));
    });
  }
  $("air-time-hourly").addEventListener("click", () => chooseMapTime("auto"));
  $("air-time-now").addEventListener("click", () => chooseMapTime("auto"));
  $("air-time-retry").addEventListener("click", loadForecastOptions);
  function enableStripDragging(strip) {
    let drag = null;
    let suppressClick = false;
    function clearDrag() {
      drag = null;
      strip.classList.remove("is-dragging");
    }
    strip.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "mouse" || !event.isPrimary || event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, scroll: strip.scrollLeft, dragging: false };
    });
    window.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (!(event.buttons & 1)) {
        clearDrag();
        return;
      }
      const distance = event.clientX - drag.x;
      if (!drag.dragging && Math.abs(distance) >= 6) {
        drag.dragging = true;
        strip.setPointerCapture(event.pointerId);
        strip.classList.add("is-dragging");
      }
      if (drag.dragging) {
        event.preventDefault();
        strip.scrollLeft = drag.scroll - distance;
      }
    });
    for (const type of ["pointerup", "pointercancel"]) {
      window.addEventListener(type, (event) => {
        if (!drag || event.pointerId !== drag.id) return;
        if (drag.dragging && type === "pointerup") {
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 0);
        }
        clearDrag();
      });
    }
    strip.addEventListener("lostpointercapture", (event) => {
      if (drag?.id === event.pointerId) clearDrag();
    });
    window.addEventListener("blur", clearDrag);
    strip.addEventListener("dragstart", (event) => event.preventDefault());
    strip.addEventListener("click", (event) => {
      if (suppressClick && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  const hourStrip = $("air-time-hours");
  enableStripDragging(hourStrip);
  enableStripDragging($("air-time-days"));
  hourStrip.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-air-time]");
    if (button && !button.disabled) chooseMapTime(button.dataset.airTime);
  });
  $("air-time-date").addEventListener("change", (event) => {
    const date = event.target.value;
    const frames = availableForecasts().filter((frame) => manausDate(new Date(frame.time_utc)) === date);
    const current = mapTime();
    const targetHour = current ? Number(manausParts(new Date(current)).hour) : 0;
    if (frames.length) {
      frames.sort((a, b) => Math.abs(Number(manausParts(new Date(a.time_utc)).hour) - targetHour) -
        Math.abs(Number(manausParts(new Date(b.time_utc)).hour) - targetHour));
      chooseMapTime(frames[0].time_utc);
    } else if (date === manausDate(new Date())) {
      chooseMapTime("auto");
    } else {
      timeControlDate = date;
      updateForecastOptions();
      updateMapTimeStatus();
    }
  });
  for (const [id, direction] of [["air-time-previous-date", -1], ["air-time-next-date", 1]]) {
    $(id).addEventListener("click", () => {
      const select = $("air-time-date");
      select.selectedIndex += direction;
      select.dispatchEvent(new Event("change"));
    });
  }
  for (const [id, direction] of [["air-time-previous-hours", -1], ["air-time-next-hours", 1]]) {
    $(id).addEventListener("click", () => {
      const time = mapTime();
      if (time) chooseMapTime(new Date(Date.parse(time) + direction * 3600000).toISOString().replace(".000Z", "Z"));
    });
  }
  for (const [id, direction] of [["air-time-previous-days", -1], ["air-time-next-days", 1]]) {
    $(id).addEventListener("click", () => {
      const selected = selectedDailyDate || dailyDates[dailyDates.length - 1];
      if (selected) chooseDailyDate(adjacentDay(selected, direction));
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (visible && !document.hidden) {
      advanceClock();
      refreshCams();
    }
  });
  for (const button of document.querySelectorAll("[data-air-window]")) {
    button.addEventListener("click", () => setWindow(Number(button.dataset.airWindow)));
  }

  return {
    getReportData,
    setVisibleCategories(categories) {
      visibleCategories.clear();
      for (const category of categories) visibleCategories.add(category);
      setProduct(product);
    },
    setVisible(value) {
      const next = Boolean(value);
      if (visible === next) return;
      visible = next;
      visibilityGeneration += 1;
      if (!visible) {
        forecastRequestId++;
        if (forecastProduct !== index?.products.hourly_pm25) {
          $("air-map-time-status").textContent = "A previsão será verificada ao reabrir a análise.";
        }
        stopHourlyRefresh();
        if (hourlyRefreshTimer !== null) clearInterval(hourlyRefreshTimer);
        if (hourBoundaryTimer !== null) clearTimeout(hourBoundaryTimer);
        hourlyRefreshTimer = null;
        hourBoundaryTimer = null;
        renderId += 1;
        if (overlay) map.removeLayer(overlay);
        overlay = null;
        if (readyStatus) $("air-status").textContent = readyStatus;
      } else if (loaded) {
        displayedHour = null;
        setProduct(product);
        scheduleHourBoundary();
        hourlyRefreshTimer = setInterval(refreshCams, 10 * 60 * 1000);
        refreshCams();
      } else if (!loadPromise) {
        loadPromise = load().finally(() => {
          loadPromise = null;
          if (visible && loaded && hourlyRefreshTimer === null) {
            scheduleHourBoundary();
            hourlyRefreshTimer = setInterval(refreshCams, 10 * 60 * 1000);
          }
        });
      }
    },
    setOpacity(value) {
      pane.style.opacity = String(value);
    },
  };
}
