import {
  canvasBytes, captureExpandedMap, captureLegend, exportAreaDimensions, loadLogo, mapTitles, prepareGeoPdfLibraries,
} from "./geopdf.js?v=12";
import { formatDateTime, getTimeZone } from "./time-zone.js";
import { BAR, CONTENT, GRAY, INK, LIGHT, RED, REFERENCE, createReportLayout, plot } from "./report-layout.js?v=4";
import { PM25_CATEGORIES } from "./cams-air-quality.js?v=35";

const MAP_HEIGHT = 332;
const LEGEND_WIDTH = 640;
// Minimum excess over the historical median for each anomaly window (scripts/anomalia_local.py).
const ANOMALY_EXCESS = { 1: 3, 3: 5, 7: 7, 15: 10, 30: 15 };
const AIR_OUTLINES = { bom: "#15803d", moderado: "#a16207", ruim: "#c2410c", "muito-ruim": "#b91c1c", pessimo: "#7e22ce" };
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hundredth = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (value) => Number.isFinite(value) ? number.format(value) : "—";
// Averages below one keep two decimals so the printed value reproduces the percentage next to it.
const average = (value) => value > 0 && value < 1 ? hundredth.format(value) : value > 0 && value < 10 ? decimal.format(value) : count(Math.round(value));
const date = (iso) => iso.slice(0, 10).split("-").reverse().join("/");
const hour = (time) => formatDateTime(time, { hour: "2-digit", minute: "2-digit" });
const variation = (value) => value.replace(/^[▲▼•]\s*/, "");
const focusCount = (value) => `${count(value)} ${value === 1 ? "foco" : "focos"}`;
const placeName = (place) => `${place.name}${place.state ? ` (${place.state})` : ""}`;
// Municipalities of the report's own states come first; hidden ones from other states are named by UF.
const municipalityList = (items = [], limit = 2, preferred = []) => {
  const ordered = [...items].sort((a, b) => preferred.includes(b.state) - preferred.includes(a.state));
  const shown = ordered.slice(0, limit);
  const states = [...new Set(shown.map((item) => item.state).filter(Boolean))];
  const hidden = [...new Set(ordered.slice(limit).map((item) => item.state).filter(Boolean))].sort();
  const names = shown.map((item) => states.length > 1 ? placeName(item) : item.name);
  const rest = items.length - names.length;
  const others = hidden.some((state) => !states.includes(state)) ? ` (${hidden.join(", ")})` : "";
  return names.length ? `${names.join(", ")}${states.length === 1 ? ` (${states[0]})` : ""}${rest > 0 ? ` e mais ${rest}${others}` : ""}` : "Município não identificado";
};
const trendText = (area) => {
  const label = { aumentando: "Aumento", reduzindo: "Redução", estavel: "Estável", nova_atividade: "Nova atividade" }[area.trendKind] || area.trend;
  const change = Number.isFinite(area.change) ? ` (${area.change > 0 ? "+" : ""}${number.format(area.change)}%)` : "";
  return `${label}: de ${count(area.previous)} para ${count(area.latest)}${change}`;
};
const cellPlace = (id, places) => {
  const [first, ...others] = places || [];
  return {
    name: first ? placeName(first) : `Célula ${id}`,
    note: first ? `célula ${id}${others.length ? ` · +${others.length} ${others.length === 1 ? "município" : "municípios"}` : ""}` : "",
  };
};
const territoryNames = {
  amazonia: "Amazônia Legal", estados: "Estados", municipios: "Municípios",
  ucs: "Unidades de conservação", tis: "Terras indígenas",
};
const scopeNames = {
  amazonia: "Panorama regional", estados: "Panorama estadual", municipios: "Município",
  ucs: "Unidade de conservação", tis: "Terra indígena",
};

function overview(doc, fires, map, legend, mode) {
  const { kind, name, sensors, total, ranking, rankingKind, updated, bands } = fires;
  const scope = ranking.length > 1 && kind === rankingKind ? territoryNames[kind] : scopeNames[kind];
  const context = [scope, fires.sphere, fires.states?.join(" e ") ||
    (kind === "municipios" ? fires.stateScope : null)].filter(Boolean).join("  /  ");
  doc.text(context.toLocaleUpperCase("pt-BR"), 0, 0, 9, RED, true, "left", CONTENT - 170);
  doc.text(`Gerado em ${formatDateTime(Date.now())}`, CONTENT, 0, 8.8, GRAY, false, "right");
  doc.advance(15);
  doc.paragraph(name, name.length > 45 ? 16 : 22, INK, true);
  doc.paragraph(`Mapa: ${mode}`, 10, GRAY);
  doc.image(map, 0, 0, CONTENT, MAP_HEIGHT);
  doc.advance(MAP_HEIGHT + 6);
  const legendHeight = Math.min(96, legend.height * CONTENT / legend.width);
  doc.image(legend, 0, 0, legendHeight * legend.width / legend.height, legendHeight);
  doc.advance(legendHeight);
  doc.commit();

  doc.heading("Focos de calor", updated ? `ATÉ ${formatDateTime(updated)}` : "");
  if (fires.error) doc.paragraph(fires.error);
  if (total != null && bands.length) {
    doc.metrics([...sensors.map((sensor) => [sensor.name, count(sensor.count)]), ["Total no recorte", count(total)]]);
    doc.paragraph("Focos por idade na última atualização · faixas sem sobreposição", 9.5, GRAY, true);
    const width = CONTENT / bands.length;
    bands.forEach((band, i) => {
      const x = i * width;
      doc.rect(x, 0, width - 4, 2.5, band.color);
      doc.text(band.label, x, 8, 9, GRAY);
      doc.text(count(band.count), x, 21, 12, INK, true);
    });
    doc.advance(38);
    if (fires.stale) doc.paragraph("Atualização atrasada. As faixas terminam na última atualização disponível.", 9.5, RED);
    const leader = ranking[0];
    if (!total) {
      doc.paragraph("Não houve detecções nas faixas selecionadas. Isso não confirma a ausência de fogo.");
    } else if (ranking.length > 1 && leader.count > 0) {
      const second = ranking[1];
      doc.paragraph(`${leader.name} concentrou ${focusCount(leader.count)} (${leader.percent} do total)` +
        (second.count > 0 ? `; ${second.name}, ${focusCount(second.count)} (${second.percent}).` : "."));
    } else {
      const recent = bands.find((band) => band.count > 0);
      const location = { municipios: "no município", ucs: "na unidade de conservação", tis: "na terra indígena" };
      const scope = fires.states && fires.stateScope ? `, no recorte de ${fires.stateScope}` : "";
      const sensor = sensors.find((item) => item.count === total);
      doc.paragraph(`${sensor ? `O ${sensor.name} registrou` : "Houve"} ${focusCount(total)} ${location[kind] || "no território"}${scope}. ` +
        (recent ? `Faixa mais recente com registros: ${recent.label} (${focusCount(recent.count)}). ` : "") +
        "O total de detecções não mede a área queimada.");
    }
    const gap = total && bands.some((band) => !band.count)
      ? " Faixas sem registros podem refletir apenas a falta de passagem dos satélites de órbita polar no período." : "";
    doc.paragraph(`Dados provisórios.${gap} A série diária e as comparações mensais a seguir usam apenas o NOAA-20 como sensor atual.`, 9, GRAY);
  }
  doc.commit();
}

function ranking(doc, fires) {
  const { ranking: rows, rankingKind, total } = fires;
  if (rows.length < 2 || !total) return;
  const shown = rows.slice(0, 10);
  const name = territoryNames[rankingKind].toLowerCase();
  const withFires = rows.filter((row) => row.count > 0).length;
  const label = name.toLocaleUpperCase("pt-BR");
  doc.heading("Distribuição dos focos", withFires < rows.length ? `${count(withFires)} DE ${count(rows.length)} ${label} COM FOCOS` : `${count(rows.length)} ${label}`);
  const top = shown.filter((row) => row.count > 0);
  const topTotal = top.reduce((sum, row) => sum + row.count, 0);
  if (top.length > 1 && top.length < withFires) {
    const article = ["ucs", "tis"].includes(rankingKind) ? "As" : "Os";
    doc.paragraph(`${article} ${top.length} ${name} com mais registros somam ${focusCount(topTotal)}, ` +
      `${number.format(Math.round(1000 * topTotal / total) / 10)}% do total do recorte.`);
  }
  doc.paragraph("As barras comparam as contagens. Os percentuais indicam a participação no total do recorte.", 9.5, GRAY);
  const max = shown[0].count;
  shown.forEach((row, index) => {
    const long = row.name.length > 35;
    if (index % 2 === 0) doc.rect(0, 0, CONTENT, long ? 31 : 23, LIGHT);
    doc.text(String(index + 1).padStart(2, "0"), 6, 7, 8.5, GRAY);
    doc.text(row.name, 26, 6, 10, INK, index < 3, "left", long ? CONTENT - 144 : 179);
    const start = long ? 26 : 215;
    if (max) doc.rect(start, long ? 21 : 8, (CONTENT - 108 - start) * row.count / max, 6, BAR);
    doc.text(count(row.count), CONTENT - 62, 6, 10, INK, true, "right");
    doc.text(row.percent, CONTENT - 6, 6, 9.5, GRAY, false, "right");
    doc.advance(long ? 32 : 24);
  });
  if (["ucs", "tis"].includes(rankingKind)) {
    doc.paragraph("Em territórios sobrepostos, uma detecção pode aparecer em mais de uma linha.", 9, GRAY);
  }
  doc.commit();
}

function evolution(doc, trend) {
  doc.heading("Evolução dos focos", "NOAA-20   /   SÉRIE DIÁRIA UTC");
  const { days, meanDays, selectedDays, changes } = trend;
  const notes = [];
  if (trend.error) doc.paragraph(trend.error);
  if (days.length) {
    const last = days.at(-1);
    const complete = days.filter((day) => !day.partial);
    const reference = complete.at(-1);
    const peak = complete.reduce((best, day) => !best || day.value > best.value ? day : best, null);
    if (peak?.value) {
      doc.paragraph(`Entre os dias completos, a maior contagem foi de ${focusCount(peak.value)} em ${date(peak.date)}.` +
        (reference?.mean != null ? ` Até ${date(reference.date)}, último dia completo, a média móvel de ${meanDays} dias ` +
          `era de ${count(reference.mean)} focos por dia.` : ""));
    } else if (complete.length) doc.paragraph("O NOAA-20 não registrou focos nos dias completos exibidos.");
    plot(doc, {
      labels: days.map((day) => date(day.date).slice(0, 5)), values: days.map((day) => day.value),
      series: [{ label: `Média móvel de ${meanDays} dias`, values: days.map((day) => day.mean) }],
      unit: "Dia UTC", barLabel: "Focos diários", partial: last.partial, height: 112,
    });
    notes.push((last.partial ? `O dia ${date(last.date)} ainda está incompleto` +
      (last.value ? " (barra hachurada)" : " e ainda não tem registros") +
      (last.mean != null ? "; a média móvel desse dia inclui apenas a parte já registrada. " : ". ") : "") +
      "Cada barra soma todas as passagens do NOAA-20 em um dia UTC (das 20h às 20h em Manaus). " +
      "A distribuição mensal e a anomalia consideram só as detecções das 10h às 22h de Manaus; por isso, os totais das seções não coincidem.");
  }
  if (changes.length) {
    notes.push("Cada cartão compara dois períodos consecutivos de igual duração (24 horas móveis ou dias completos) e mostra os totais " +
      "do anterior para o atual. Estável: de -15% a +15%. “Novo”: período anterior sem focos.");
  }
  if (notes.length) doc.paragraph(notes.join(" "), 9, GRAY);
  if (changes.length) {
    const known = (item) => Number.isFinite(item.current) && Number.isFinite(item.previous);
    const none = (item) => item.current === 0 && item.previous === 0;
    // A rounded ±15% would contradict the stability note; show the decimal that decided the class.
    const amountOf = (item) => {
      const text = variation(item.texto);
      if (item.tipo === "estavel" || !known(item) || !item.previous || !/^[+-]15%$/.test(text)) return text;
      const percent = 100 * (item.current - item.previous) / item.previous;
      return `${percent > 0 ? "+" : ""}${decimal.format(percent)}%`;
    };
    const height = changes.some(known) ? 50 : 41;
    const width = (CONTENT + 5) / changes.length;
    for (const [i, item] of changes.entries()) {
      const x = i * width;
      const amount = amountOf(item);
      doc.rect(x, 0, width - 5, height, LIGHT);
      if (item.days === selectedDays) doc.rect(x, 0, width - 5, 2, RED);
      doc.text(item.days === 1 ? "24 horas" : `${item.days} dias`, x + 8, 6, 9, GRAY);
      doc.text(none(item) ? "Sem focos" : amount, x + 8, 19, 12, INK, true, "left", width - 17);
      const label = { alta: "Alta", queda: "Queda", estavel: "Estável" }[item.tipo];
      if (label && !none(item) && amount.length < 8) doc.text(label, x + width - 13, 22, 8, GRAY, false, "right");
      if (known(item) && !none(item)) {
        doc.text(`de ${count(item.previous)} para ${count(item.current)}`, x + 8, 35, 8, GRAY, false, "left", width - 17);
      }
    }
    doc.advance(height + 7);
    const selected = changes.find((item) => item.days === selectedDays);
    if (selected && selected.tipo !== "indisponivel") {
      const [period, before] = selectedDays === 1 ? ["Nas últimas 24 horas", "nas 24 horas anteriores"] :
        [`Nos últimos ${selectedDays} dias completos`, `nos ${selectedDays} dias anteriores`];
      const amount = amountOf(selected);
      const values = known(selected) ? ` (de ${count(selected.previous)} para ${focusCount(selected.current)})` : "";
      const reading = amount === "Novo" ? `houve ${known(selected) ? focusCount(selected.current) : "detecções"} após um período sem registros` :
        selected.tipo === "estavel" ? `a contagem ficou estável: ${amount}${values}` :
          `a contagem ${selected.tipo === "alta" ? "subiu" : "caiu"} ${amount.replace(/^[+-]/, "")}${values} em relação ao período anterior`;
      doc.paragraph(none(selected) ? `O NOAA-20 não registrou focos ${period.toLowerCase()} nem ${before}.` : `${period}, ${reading}.`, 10, INK, true);
    }
  }
  doc.commit();
}

function monthly(doc, data) {
  const { rows, year, end, error } = data;
  doc.heading("Distribuição mensal", year ? `NOAA-20   /   ${year}   ·   MÉDIA DE 2012 A ${year - 1}` : "");
  if (error) doc.paragraph(error);
  if (rows.length) {
    const peak = rows.filter((row) => !row.partial && row.value != null)
      .reduce((best, row) => !best || row.value > best.value ? row : best, null);
    if (peak?.value) {
      const comparison = peak.reference === "Novo" ? " A média histórica desse mês é zero." :
        peak.reference === "—" ? "" : peak.reference === "0%" ? " O valor ficou próximo da média histórica." :
          ` O total ficou ${peak.reference.slice(1)} ${peak.reference.startsWith("-") ? "abaixo" : "acima"} da média histórica de ${peak.name}.`;
      doc.paragraph(`Entre os meses encerrados, ${peak.name} teve a maior contagem: ${focusCount(peak.value)}.${comparison}`);
    }
    const max = Math.max(1, ...rows.flatMap((row) => [row.value, row.average]));
    doc.text("Mês", 6, 1, 9, GRAY, true);
    for (const [x, label, fill] of [[308, String(year), BAR], [374, "Média", REFERENCE]]) {
      const used = doc.text(label, x, 1, 9, GRAY, true, "right");
      doc.rect(x - used - 12, 2, 8, 7, fill);
    }
    doc.text("vs. mês ant.", 453, 1, 9, GRAY, true, "right");
    doc.text("vs. média", CONTENT - 6, 1, 9, GRAY, true, "right");
    doc.advance(14);
    // 0 against 0 has no meaningful variation; the source text "0%" would read as "stable".
    const flat = (first, second) => first === 0 && second === 0;
    let dashes = false;
    rows.forEach((row, i) => {
      if (i % 2 === 0) doc.rect(0, 0, CONTENT, 18, LIGHT);
      doc.text(row.name[0].toUpperCase() + row.name.slice(1), 6, 5, 9.7, INK, row.partial);
      if (row.partial) doc.text("parcial", 62, 6, 8, RED, true);
      const bar = (value, top, fill) => {
        if (value > 0) doc.rect(94, top, Math.max(2.5, 156 * value / max), 5, fill);
        else if (value === 0) doc.rect(94, top, 1, 5, "#9eabb8");
      };
      bar(row.value, 4, BAR);
      bar(row.average, 11, REFERENCE);
      const previous = i && flat(row.value, rows[i - 1].value) ? "—" : row.previous;
      const reference = flat(row.value, row.average) ? "—" : row.reference;
      dashes ||= previous === "—" && row.previous !== "—" || reference === "—" && row.reference !== "—";
      doc.text(count(row.value), 308, 5, 9.7, INK, true, "right");
      doc.text(row.average == null ? "—" : `${average(row.average)}${row.incomplete ? "*" : ""}`, 374, 5, 9.5, GRAY, false, "right");
      doc.text(previous, 453, 5, 9.5, INK, false, "right", 69);
      doc.text(reference, CONTENT - 6, 5, 9.5, INK, true, "right", 68);
      doc.advance(18);
    });
    doc.advance(5);
    doc.paragraph(`Até ${formatDateTime(end)}. O mês parcial é comparado a meses completos. ` +
      "Referência das 10h às 22h de Manaus: NPP-375 até 2020 e NOAA-20 desde 2021. Os sensores não são equivalentes." +
      (dashes ? " “—”: sem focos nos dois valores." : "") +
      (rows.some((row) => row.incomplete) ? " * Média com menos anos." : ""), 9, GRAY);
  }
  doc.commit();
}

function thermal(doc, data) {
  const series = !data.error && !data.historyError ? data.slots : null;
  const blank = series?.length && series.every((slot) => slot.count === 0);
  const chartHours = series && !blank ? series.length : null;
  doc.heading("Anomalia térmica", `GOES-19   /   TOTAIS EM 72 H${chartHours ? `   ·   GRÁFICO DE ${chartHours} H` : ""}`);
  if (data.error) {
    doc.paragraph(data.error);
  } else {
    doc.metrics([["Ativas na hora mais recente", count(data.active)], ["Detectadas em 72 horas", count(data.total)]]);
    doc.paragraph(`Janela encerrada em ${formatDateTime(data.end)}. O GOES-19 identifica anomalias de temperatura da superfície, não incêndios individuais.` +
      (data.stale ? " Varredura atrasada; a atividade atual pode ser diferente." : "") +
      (data.missingScans ? ` Histórico incompleto: ${count(data.missingScans)} ${data.missingScans === 1 ? "varredura ausente" : "varreduras ausentes"} em 144 horas.` : ""), 9.5, GRAY);
    if (data.historyError) doc.paragraph(data.historyError);
    else {
      const { slots, change } = data;
      const missing = slots.filter((slot) => slot.count == null).length;
      const zero = !missing && slots.every((slot) => slot.count === 0);
      if (!zero) {
        plot(doc, {
          labels: slots.map((slot) => slots.length > 24
            ? formatDateTime(slot.start, { day: "2-digit", month: "2-digit", hour: "2-digit" }) : hour(slot.start)),
          values: slots.map((slot) => slot.count),
          series: [{ label: "Média móvel de 4 h", values: data.means },
            { label: "Tendência linear", values: data.trend, dash: [4, 3] }],
          unit: `${slots.length} horas · ${getTimeZone()}`, barLabel: "Ativas por hora", partial: true, height: 94,
        });
      }
      const half = slots.length / 2;
      const mean = (part) => {
        const value = part.reduce((sum, slot) => sum + slot.count, 0) / part.length;
        return value > 0 && value < 1 ? hundredth.format(value) : number.format(value);
      };
      const amount = variation(change.text);
      const comparison = missing ? `Sem dados em ${missing} ${missing === 1 ? "hora" : "horas"}. Variação e tendência indisponíveis.` :
        zero ? `Nenhuma anomalia térmica ativa nas ${slots.length} horas mais recentes.` :
        change.kind === "indisponivel" ? "Variação indisponível para esta janela." :
        amount === "Novo" ? `Houve detecções nas ${half} horas mais recentes (média de ${mean(slots.slice(half))} por hora), após ${half} horas sem registros.` :
          `No gráfico de ${slots.length} horas, a média das ${half} horas mais recentes foi de ${mean(slots.slice(half))} anomalias ativas por hora, ` +
          (change.kind === "estavel" ? `igual à das ${half} horas anteriores.` :
            `${amount.replace(/^[+-]/, "")} ${change.kind === "alta" ? "maior" : "menor"} que a das ${half} horas anteriores (${mean(slots.slice(0, half))}).`);
      doc.paragraph(comparison, 10);
      if (!zero && !missing) {
        doc.paragraph("A última hora é parcial (barra hachurada)." + (slots.length < 48
          ? " As anomalias acompanham o ciclo diário de aquecimento; as metades de uma janela curta cobrem horários diferentes do dia." : ""), 9, GRAY);
      }
    }
  }
  doc.commit();
  if (data.selected) {
    const { slots, id } = data.selected;
    doc.heading(`Anomalia selecionada · ${id}`, "GOES-19   /   12 COLETAS");
    plot(doc, {
      labels: slots.map((slot) => hour(slot.interval)), values: slots.map((slot) => slot.normalized),
      series: [{ label: "Média móvel de 40 min", values: slots.map((slot) => slot.mean) }],
      barLabel: "FRP médio normalizado", unit: "% do pico", height: 100,
    });
    doc.paragraph("A potência radiativa do fogo (FRP) é relativa ao maior valor da série. Lacunas indicam coletas sem valor disponível.", 9.5, GRAY);
    doc.commit();
  }
}

function anomaly(doc, data, fires) {
  const span = data.days ? `${data.days} ${data.days === 1 ? "DIA" : "DIAS"}   /   ` : "";
  doc.heading("Anomalia de focos de calor", data.period ? `${span}${data.period}   ·   10H–22H MANAUS` : "NOAA-20");
  if (data.error) doc.paragraph(data.error);
  else {
    const { orderedIds, analyzed, recordCount, areaCount, whereItems, whereKind } = data;
    doc.metrics([["Células em anomalia", count(orderedIds.length)], ["Recordes", count(recordCount)],
      ["Grupos de 3+ células vizinhas", count(areaCount)]]);
    const local = whereKind === "HEXÁGONOS";
    const excess = ANOMALY_EXCESS[data.days];
    doc.paragraph(`Células analisadas: ${count(analyzed)}. ` +
      (orderedIds.length ? "Cada célula é um hexágono de 25 km de lado. Ela entra em anomalia quando a contagem supera ao menos 90% dos anos " +
        `válidos desde 2012 e fica ${excess ? `pelo menos ${focusCount(excess)}` : "uma margem mínima"} acima da mediana histórica do mesmo período; ` +
        "o limite é a menor contagem que cumpre as duas condições. Recorde: supera todos os anos válidos." :
        analyzed ? "Nenhuma célula foi classificada em anomalia no período." : "Sem células analisadas, não há como avaliar a ocorrência de anomalias.") +
      " Referência atual: NOAA-20, das 10h às 22h de Manaus.", 10);
    if (fires.states && fires.stateScope) doc.paragraph("Este produto considera o território completo, sem subdivisão por estado.", 9, GRAY);
    if (data.territories.length > 1) doc.paragraph("A soma de células analisadas pode repetir células de divisa. As células em anomalia são contadas uma única vez.", 9, GRAY);
    if (whereItems.length) {
      const shown = whereItems.slice(0, whereKind === "ESTADOS" ? 9 : 6);
      const value = (row) => local ? row.atual - row.limite : row.anomalias;
      const within = local && data.territories.length === 1;
      const insideCount = (cell) => cell.territorios.find((entry) => entry.id === data.territories[0].id).focos_dentro;
      if (within) {
        const inside = whereItems.reduce((sum, cell) => sum + insideCount(cell), 0);
        const total = whereItems.reduce((sum, cell) => sum + cell.atual, 0);
        const first = shown[0];
        const verb = inside === 1 ? "ficou" : "ficaram";
        // "apenas" is reserved for a minority of the detections inside the territory.
        const share = inside / total < .5 ? `apenas ${focusCount(inside)} ${verb}` :
          `${focusCount(inside)} (${number.format(Math.round(100 * inside / total))}%) ${verb}`;
        if (inside < total && whereItems.length === 1) {
          const place = data.places?.[first.id]?.[0];
          doc.paragraph(`Na célula ${first.id}${place ? `, em ${placeName(place)}` : ""}, a contagem total foi de ${focusCount(first.atual)}, ` +
            `${inside / total < .5 ? "mas " : "dos quais "}${share} dentro do território. O limite histórico de ${focusCount(first.limite)} vale para a célula inteira.`, 10);
        } else if (inside < total) {
          doc.paragraph((inside / total < .5 ? `As ${count(whereItems.length)} células em anomalia somam ${focusCount(total)}, mas ${share}` :
            `Das ${count(total)} detecções nas ${count(whereItems.length)} células em anomalia, ${share}`) +
            " dentro do território. Os limites históricos valem para cada célula inteira.", 10);
        }
      }
      const one = whereItems.length === 1;
      const subject = local ? `${one ? "CÉLULA" : "CÉLULAS"} EM ANOMALIA` :
        `${one ? whereKind.replace(/S$/, "") : whereKind} COM CÉLULAS EM ANOMALIA`;
      doc.text(`${count(whereItems.length)} ${subject}${shown.length < whereItems.length ? `  ·  ${shown.length} ${local ? "MAIORES EXCESSOS" : "PRINCIPAIS"}` : ""}`,
        0, 2, 8.7, GRAY, true, "left", 300);
      doc.text(local ? `Focos na célula  /  limite${within ? "  /  no território" : ""}` :
        "Células em anomalia  /  recordes", CONTENT - 6, 2, 8.7, GRAY, true, "right", CONTENT - 316);
      doc.advance(17);
      shown.forEach((item, index) => {
        const place = local ? cellPlace(item.id, data.places?.[item.id]) : { name: item.nome, note: "" };
        const note = [place.note, local && item.veredito === "atipico_recorde" ? "recorde" : ""].filter(Boolean).join(" · ");
        const height = note ? 28 : 18;
        if (index % 2 === 0) doc.rect(0, 0, CONTENT, height, LIGHT);
        doc.text(place.name, 6, 4, 10, INK, false, "left", 200);
        if (note) doc.text(note, 6, 16, 8.2, GRAY, false, "left", 200);
        if (value(shown[0])) doc.rect(215, 6, Math.max(1, (CONTENT - 108 - 215) * value(item) / value(shown[0])), 6, BAR);
        doc.text(local ? `${count(item.atual)}  /  ${count(item.limite)}${within ? `  /  ${count(insideCount(item))}` : ""}` :
          `${count(item.anomalias)}  /  ${count(item.recordes)}`, CONTENT - 6, 4, 10, INK, true, "right");
        doc.advance(height);
      });
      doc.advance(6);
      doc.paragraph(local ? "As barras mostram quantos focos excederam o limite de cada célula." :
        "Uma célula pode coincidir total ou parcialmente com mais de um território. Por isso, as linhas não devem ser somadas.", 9, GRAY);
    }
  }
  doc.commit();
  if (!data.error && data.whereKind !== "HEXÁGONOS" && data.major.length && !data.detail) {
    doc.paragraph("Células com maior excesso de focos sobre o limite", 11.5, INK, true);
    doc.paragraph("Cada barra mostra o total na célula inteira: cinza até o limite do período e vermelho no que o excede. A marca escura indica o limite.", 9.5, GRAY);
    const scale = 175 / Math.max(...data.major.map((item) => item.atual));
    data.major.forEach((cell, index) => {
      const place = cellPlace(cell.id, data.places?.[cell.id]);
      if (index % 2 === 0) doc.rect(0, 0, CONTENT, 30, LIGHT);
      doc.text(place.name, 6, 5, 9.5, INK, true, "left", 150);
      if (place.note) doc.text(place.note, 6, 17, 8.2, GRAY, false, "left", 150);
      doc.rect(165, 11, scale * Math.min(cell.atual, cell.limite), 8, "#c4ccd5");
      doc.rect(165 + scale * cell.limite, 11, scale * Math.max(0, cell.atual - cell.limite), 8, BAR);
      doc.rect(165 + scale * cell.limite - .6, 8, 1.2, 14, INK);
      doc.text(`${count(cell.atual)} focos  /  limite ${count(cell.limite)}`, 450, 10, 9.5, INK, false, "right", 102);
      doc.text(cell.veredito === "atipico_recorde" ? "Recorde" : "Em anomalia", CONTENT - 6, 10, 9, GRAY, true, "right");
      doc.advance(31);
    });
    doc.commit();
  }
  if (data.detail) {
    const { cell, places, years, points, dates, error } = data.detail;
    const sum = data.days ? `Soma móvel de ${data.days} ${data.days === 1 ? "dia" : "dias"}` : "Soma móvel de focos";
    doc.heading(`Célula ${cell.id}`, `${sum.toLocaleUpperCase("pt-BR")} E HISTÓRICO`);
    if (places?.length) {
      doc.paragraph(`${places.length === 1 ? "Município" : "Municípios"} na célula: ` +
        places.slice(0, 4).map((place) => `${placeName(place)}, ${focusCount(place.count)}`).join("; ") +
        (places.length > 4 ? `; e mais ${places.length - 4}` : "") + ".", 9.5, GRAY);
    }
    if (error) doc.paragraph(error);
    if (points) plot(doc, {
      labels: dates.map((day) => date(day).slice(0, 5)), unit: "Últimos 30 dias", height: 100,
      series: [{ label: sum, values: points.atual, color: BAR },
        { label: "Limite", values: points.limite, color: INK, dash: [3, 2] }],
    });
    plot(doc, {
      labels: years, values: [...cell.historico, cell.atual], unit: "Mesmo período de cada ano", height: 100,
      barLabel: "Focos no mesmo período", colors: years.map((year) => year === years.at(-1) ? BAR : REFERENCE),
      swatches: [{ fill: REFERENCE, label: "Anos anteriores" }, { fill: BAR, label: String(years.at(-1)) }],
      series: [{ label: "Limite", values: years.map(() => cell.limite), color: INK, dash: [3, 2] },
        { label: "Mediana", values: years.map(() => cell.mediana), color: "#80569f", dash: [4, 3] }],
    });
    const surpassed = Number.isFinite(cell.superados) && Number.isFinite(cell.anos_validos)
      ? ` A contagem atual supera ${count(cell.superados)} de ${count(cell.anos_validos)} anos válidos.` : "";
    doc.paragraph(`Célula inteira: ${focusCount(cell.atual)}. ` +
      (cell.limite == null ? "Histórico insuficiente para calcular o limite." : `Limite: ${count(cell.limite)}. Mediana: ${count(cell.mediana)}.${surpassed}`));
    doc.paragraph("O histórico usa o NPP-375 de 2012 a 2020 e o NOAA-20 desde 2021; os sensores não são equivalentes.", 9, GRAY);
    doc.commit();
  }
}

function priority(doc, data, fires) {
  if (data.error) {
    doc.heading("Áreas prioritárias", "EXPERIMENTAL");
    doc.paragraph(data.error);
    doc.commit();
    return;
  }
  const { areas, start, end, stale } = data;
  const last = new Date(Date.parse(end) - 1).toISOString();
  const rowHeight = 55;
  const width = (CONTENT - 9) / 2;
  const textWidth = width - 104;
  let offset = 0;
  do {
    doc.heading(offset ? "Áreas prioritárias · continuação" : "Áreas prioritárias", `EXPERIMENTAL   /   ${date(start)} a ${date(last)} UTC`);
    if (stale && !offset) doc.paragraph("O produto está desatualizado. Os totais referem-se apenas ao período indicado.", 9.5, RED);
    if (!areas.length) doc.paragraph("Não há áreas prioritárias que coincidam, mesmo em parte, com o território neste período. Isso não significa ausência de focos.");
    else {
      if (!offset) {
        const rising = areas.filter((area) => ["aumentando", "nova_atividade"].includes(area.trendKind)).length;
        const risingText = !rising ? "" : areas.length === 1 ? "Ela teve" : rising === 1 ? "Uma delas teve" : `${count(rising)} delas tiveram`;
        const whole = fires.kind === "amazonia";
        doc.paragraph((areas.length === 1
          ? (whole ? "Uma área prioritária foi identificada na Amazônia Legal. " : "Uma área prioritária coincide total ou parcialmente com o território. ")
          : (whole ? `${count(areas.length)} áreas prioritárias foram identificadas na Amazônia Legal e podem se sobrepor. `
            : `${count(areas.length)} áreas prioritárias coincidem total ou parcialmente com o território e podem se sobrepor. `)) +
          (risingText ? `${risingText} aumento ou nova atividade nos três últimos dias completos. ` : "") +
          "Tendência estável: variação de até 20%, para mais ou para menos. " +
          `A contagem de sete dias considera cada área inteira${whole ? "" : ", inclusive a parte fora do recorte"}. A extensão em hectares não indica área queimada.`);
      }
      const note = "Minigráficos: focos por dia UTC na área inteira, com escala própria. Barras vazadas em vermelho: os três dias anteriores; " +
        "barras cheias: os três últimos dias completos usados na tendência; a primeira barra, vazada em cinza, fica fora da comparação.";
      const noteHeight = doc.paragraphHeight(note, 9);
      const space = doc.remaining(rowHeight * 3 + noteHeight);
      const pending = Math.ceil((areas.length - offset) / 2);
      let rows = Math.floor((space - noteHeight) / rowHeight);
      // When the section continues, the closing note moves on and the next page keeps at least two rows.
      if (rows < pending) rows = Math.min(Math.floor(space / rowHeight), pending - 2);
      const group = areas.slice(offset, offset + Math.max(1, rows) * 2);
      group.forEach((area, index) => {
        const x = index % 2 ? width + 9 : 0;
        const rising = ["aumentando", "nova_atividade"].includes(area.trendKind);
        let places = municipalityList(area.municipalities, 2, fires.states);
        if (doc.measure(places, 8.3) > textWidth) places = municipalityList(area.municipalities, 1, fires.states);
        doc.rect(x, 0, width, 52, LIGHT);
        doc.rect(x, 0, 2.2, 52, rising ? RED : "#9eabb8");
        doc.text(`Área ${area.id}`, x + 10, 6, 10, INK, true, "left", textWidth);
        doc.text(places, x + 10, 19, 8.3, GRAY, false, "left", textWidth);
        doc.text(`${focusCount(area.total)}  ·  ${count(area.hectares)} ha`, x + 10, 30, 8.6, INK, false, "left", textWidth);
        doc.text(trendText(area), x + 10, 41, 8.3, rising ? RED : GRAY, rising, "left", textWidth);
        const peak = Math.max(1, ...area.daily);
        const chart = x + width - 84;
        doc.rect(chart - 2, 33.6, 78, .5, "#9eabb8");
        area.daily.forEach((value, i) => {
          if (!value) return;
          const height = Math.max(3, 25 * value / peak);
          if (i > 3) doc.rect(chart + i * 11, 34 - height, 8, height, BAR);
          else doc.rect(chart + i * 11 + .4, 34 - height + .4, 7.2, height - .4, "#ffffff", i ? BAR : "#9eabb8", .8);
        });
        doc.text(date(area.dates[0]).slice(0, 5), chart - 2, 38, 8, GRAY);
        doc.text(date(area.dates.at(-1)).slice(0, 5), chart + 76, 38, 8, GRAY, false, "right");
        if (index % 2 || index === group.length - 1) doc.advance(rowHeight);
      });
      offset += group.length;
      if (offset >= areas.length) doc.paragraph(note, 9, GRAY);
    }
    doc.commit();
  } while (offset < areas.length);
  const selected = areas.find((area) => area.selected);
  if (selected) {
    doc.heading(`Área ${selected.id} · evolução`, "7 DIAS   /   UTC");
    if (selected.municipalities.length) doc.paragraph(municipalityList(selected.municipalities, 6, fires.states), 10, INK, true);
    doc.paragraph(`${trendText(selected)}. Dias ${date(selected.dates[1]).slice(0, 5)} a ${date(selected.dates[3]).slice(0, 5)} comparados a ` +
      `${date(selected.dates[4]).slice(0, 5)} a ${date(selected.dates[6]).slice(0, 5)}. Total em sete dias: ${focusCount(selected.total)}.`, 9.5, GRAY);
    plot(doc, {
      labels: selected.dates.map((day) => date(day).slice(0, 5)),
      values: selected.daily, barLabel: "Focos por dia", unit: "Área inteira", height: 100,
    });
    doc.commit();
  }
}

function airScale(doc) {
  const step = (CONTENT + 6) / PM25_CATEGORIES.length;
  PM25_CATEGORIES.forEach((category, index) => {
    const x = index * step;
    doc.rect(x, 0, step - 6, 30, category.color, AIR_OUTLINES[category.key], .8);
    doc.text(category.label, x + 7, 4, 9, INK, true, "left", step - 20);
    doc.text(`${category.range.replace("≥", "a partir de ").replace("–<", " a <")} µg/m³`, x + 7, 17, 8.2, INK, false, "left", step - 20);
  });
  doc.advance(36);
}

function air(doc, data, attribution) {
  doc.heading("Qualidade do ar", "CAMS GLOBAL   /   PM2,5");
  if (data.error) doc.paragraph(data.error);
  else {
    doc.paragraph(`Último dia completo: ${date(data.date)} (Manaus). O CAMS estima a concentração de partículas finas (PM2,5) em uma grade de cerca de 40 km. Não é uma medição em solo nem uma média do território.`);
    doc.paragraph("Escala de concentração média diária usada no mapa", 9, GRAY, true);
    airScale(doc);
    if (data.location) {
      const { name, coordinates, days, comparison } = data.location;
      doc.paragraph(`Ponto consultado no mapa: ${name}`, 10.5, INK, true);
      doc.paragraph(coordinates, 9, GRAY);
      const present = PM25_CATEGORIES.filter((category) => days.some((day) => day.category?.key === category.key));
      plot(doc, {
        labels: days.map((day) => date(day.date).slice(0, 5)), values: days.map((day) => day.value),
        barLabel: "Concentração média diária", unit: "µg/m³", height: 92,
        colors: days.map((day) => day.category?.color), borders: days.map((day) => AIR_OUTLINES[day.category?.key]),
        swatches: present.map((category) => ({ fill: category.color, border: AIR_OUTLINES[category.key], label: category.label })),
        integer: false, series: [{ label: "Referência OMS 24 h (15 µg/m³)", values: days.map(() => 15), color: INK, dash: [3, 2] }],
      });
      const latest = days.at(-1);
      doc.paragraph(`Último dia: ${latest.category ? `${count(latest.value)} µg/m³ · ${latest.category.label}` : "indisponível"}. ${comparison}.`, 9.5);
      doc.paragraph("A referência da OMS para 24 horas considera o percentil 99 anual; uma comparação diária isolada não determina conformidade. " +
        "A escala Bom–Péssimo do mapa é menos restritiva que essa referência.", 9, GRAY);
    } else {
      doc.paragraph("Para incluir a série diária de PM2,5 de um ponto, ative a camada Qualidade do ar e consulte o ponto no mapa antes de gerar o relatório.", 9.5, GRAY);
    }
    doc.paragraph(data.adjustment, 9.5, GRAY);
  }
  doc.commit();
  doc.heading("Fontes e limites de interpretação");
  doc.paragraph("Focos: INPE / BDQueimadas. Anomalias térmicas: NOAA / GOES-19. Qualidade do ar: Copernicus / CAMS. Os produtos têm períodos e coberturas diferentes. Os dados são provisórios e podem sofrer revisões. A ausência de detecções não confirma ausência de fogo.", 9.5, GRAY);
  doc.paragraph("Períodos: a série diária de focos usa o dia UTC; a anomalia de focos considera as passagens das 10h às 22h de Manaus; as anomalias térmicas seguem o horário local configurado no painel; a qualidade do ar usa o dia de Manaus.", 9.5, GRAY);
  doc.paragraph(`Cartografia: ${attribution}`, 9, GRAY);
  doc.commit();
}

async function buildReportPdf(data, map, legend, logo, mode, attribution) {
  const pdf = await window.PDFLib.PDFDocument.create();
  const brand = document.createElement("canvas");
  brand.width = logo.naturalWidth;
  brand.height = logo.naturalHeight;
  brand.getContext("2d").drawImage(logo, 0, 0);
  const embed = async (canvas) => pdf.embedPng(await canvasBytes(canvas));
  const [mapImage, legendImage, logoImage] = await Promise.all([embed(map), embed(legend), embed(brand)]);
  const doc = await createReportLayout(pdf, logoImage, data.fires.name);
  overview(doc, data.fires, mapImage, legendImage, mode);
  ranking(doc, data.fires);
  evolution(doc, data.fires.trend);
  monthly(doc, data.fires.monthly);
  thermal(doc, data.thermal);
  anomaly(doc, data.anomaly, data.fires);
  priority(doc, data.priority, data.fires);
  air(doc, data.air, attribution);
  doc.finish();
  pdf.setTitle(`POLO Amazônia - relatório territorial - ${data.fires.name}`);
  return pdf.save({ useObjectStreams: false });
}

function selectionKey(selection) {
  const filters = document.querySelectorAll("#territorial-panel [aria-pressed='true'], [data-trend-days][aria-selected='true']");
  return JSON.stringify([selection, document.getElementById("map-place").textContent, getTimeZone(),
    ...[...filters].map((button) => button.id || button.dataset)]);
}

const productNames = {
  thermal: "anomalias térmicas", anomaly: "anomalia de focos", priority: "áreas prioritárias", air: "qualidade do ar",
};

async function readProducts(sources) {
  const products = Object.keys(sources);
  const results = await Promise.allSettled(products.map((key) => sources[key]()));
  const data = Object.fromEntries(results.map((result, index) => {
    const key = products[index];
    if (result.status === "fulfilled") return [key, result.value];
    if (key === "fires") throw result.reason;
    console.error(`Dados indisponíveis para o relatório (${key}):`, result.reason);
    return [key, { error: `Não foi possível obter os dados de ${productNames[key]} no momento da geração (${result.reason.message}). Gere o relatório novamente mais tarde para incluir esta seção.` }];
  }));
  if (!data.anomaly.error && (data.anomaly.selection.kind !== data.fires.kind || data.fires.filteredGroup)) {
    data.anomaly = { period: data.anomaly.period, days: data.anomaly.days, error: "Não há um resultado publicado para essa combinação de filtros territoriais." };
  }
  return data;
}

export function initTerritorialReport(map, button, status, { getSelection, ...sources }) {
  button.addEventListener("click", async () => {
    const report = (message) => { status.textContent = message; status.hidden = false; };
    button.disabled = true;
    let moved = false;
    const markMoved = () => { moved = true; };
    try {
      const key = selectionKey(getSelection());
      report("Preparando dados do território e séries históricas…");
      const [data, logo] = await Promise.all([readProducts(sources), loadLogo(), prepareGeoPdfLibraries()]);
      report("Capturando o mapa da seleção…");
      map.on("movestart zoomstart resize layeradd layerremove", markMoved);
      const dpi = matchMedia("(max-width: 800px)").matches ? 120 : 300;
      const size = exportAreaDimensions(map.getSize(), CONTENT / MAP_HEIGHT, CONTENT, MAP_HEIGHT, dpi);
      const { title: mode } = mapTitles();
      const legend = await captureLegend(Math.max(2, CONTENT * dpi / 72 / LEGEND_WIDTH), LEGEND_WIDTH);
      const { canvas } = await captureExpandedMap(map, size, { omitPopups: true });
      if (moved || key !== selectionKey(getSelection())) throw new Error("O mapa ou os filtros mudaram. Gere o relatório novamente.");
      report("Compondo páginas e gráficos em PDF…");
      const attribution = map.attributionControl.getContainer().innerText;
      const bytes = await buildReportPdf(data, canvas, legend, logo, mode, attribution);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      const slug = data.fires.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      link.download = `polo-relatorio-${slug}-${new Date().toISOString().replace(/[:.]/g, "-")}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      const partial = Object.values(data).some((product) => product.error) ||
        data.fires.trend.error || data.fires.monthly.error || data.thermal.historyError || data.anomaly.detail?.error;
      report(partial ? "Relatório gerado. Há dados indisponíveis; consulte as ressalvas no PDF." : "Relatório gerado.");
    } catch (error) {
      console.error("Erro ao gerar relatório territorial:", error);
      report(`Não foi possível gerar o relatório: ${error.message}`);
    } finally {
      map.off("movestart zoomstart resize layeradd layerremove", markMoved);
      button.disabled = false;
    }
  });
}
