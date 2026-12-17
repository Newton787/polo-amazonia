const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN = 30;
const TOP = 80;
const BOTTOM = HEIGHT - 40;
export const PAGE_SPACE = BOTTOM - TOP;
export const CONTENT = WIDTH - 2 * MARGIN;
export const INK = "#182738";
export const GRAY = "#506174";
export const RED = "#ad0000";
export const BAR = "#db4144";
export const REFERENCE = "#7b8a9a";
export const LIGHT = "#f2f5f8";
const GRID = "#dce3ea";
const WHITE = "#ffffff";
const colors = new Map();

function color(hex) {
  if (!colors.has(hex)) {
    colors.set(hex, window.PDFLib.rgb(...hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16) / 255)));
  }
  return colors.get(hex);
}

export async function createReportLayout(pdf, logo, name) {
  const regular = await pdf.embedFont(window.PDFLib.StandardFonts.Helvetica);
  const bold = await pdf.embedFont(window.PDFLib.StandardFonts.HelveticaBold);
  const pages = [];
  let page;
  let top = TOP;
  let y = 0;
  let commands = [];

  // Long values shrink down to 8 pt; beyond that they are cut with an ellipsis instead of becoming illegible.
  function text(value, x, dy, size = 10, fill = INK, heavy = false, align = "left", maxWidth = CONTENT) {
    const font = heavy ? bold : regular;
    let string = String(value).normalize("NFC").replace(/\s+/g, " ").replaceAll("−", "-").trim();
    let fontSize = size;
    if (font.widthOfTextAtSize(string, size) > maxWidth) {
      fontSize = Math.max(Math.min(size, 8), size * maxWidth / font.widthOfTextAtSize(string, size));
      if (font.widthOfTextAtSize(string, fontSize) > maxWidth) {
        while (string.length > 1 && font.widthOfTextAtSize(`${string}…`, fontSize) > maxWidth) string = string.slice(0, -1).trimEnd();
        string += "…";
      }
    }
    const width = font.widthOfTextAtSize(string, fontSize);
    const left = MARGIN + x - width * (align === "right" ? 1 : align === "center" ? .5 : 0);
    const baseline = y + dy + size * .8;
    commands.push(() => page.drawText(string, {
      x: left, y: HEIGHT - top - baseline, size: fontSize, font, color: color(fill),
    }));
    return width;
  }

  function measure(value, size = 10, heavy = false) {
    return (heavy ? bold : regular).widthOfTextAtSize(String(value).normalize("NFC").replace(/\s+/g, " ").trim(), size);
  }

  function rect(x, dy, width, height, fill, border, borderWidth = .8) {
    const start = y + dy;
    commands.push(() => page.drawRectangle({
      x: MARGIN + x, y: HEIGHT - top - start - height, width, height, color: fill ? color(fill) : undefined,
      ...(border ? { borderColor: color(border), borderWidth } : {}),
    }));
  }

  function line(x1, y1, x2, y2, stroke, thickness = 1, dashArray) {
    const start = y + y1;
    const end = y + y2;
    commands.push(() => page.drawLine({
      start: { x: MARGIN + x1, y: HEIGHT - top - start },
      end: { x: MARGIN + x2, y: HEIGHT - top - end },
      color: color(stroke), thickness, dashArray,
    }));
  }

  // One continuous path keeps vertices and dash patterns intact across segments.
  function polyline(points, stroke, thickness = 1, dashArray) {
    const start = y;
    const path = points.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(2)} ${py.toFixed(2)}`).join(" ");
    commands.push(() => page.drawSvgPath(path, {
      x: MARGIN, y: HEIGHT - top - start, borderColor: color(stroke), borderWidth: thickness, borderDashArray: dashArray,
    }));
  }

  function image(source, x, dy, width, height) {
    const start = y + dy;
    commands.push(() => page.drawImage(source, {
      x: MARGIN + x, y: HEIGHT - top - start - height, width, height,
    }));
  }

  function advance(height) {
    y += height;
  }

  function wrap(value, size, heavy) {
    const font = heavy ? bold : regular;
    const rows = [];
    let row = "";
    for (const word of value.trim().split(/\s+/)) {
      const next = row ? `${row} ${word}` : word;
      if (row && font.widthOfTextAtSize(next, size) > CONTENT) {
        rows.push(row);
        row = word;
      } else row = next;
    }
    return [...rows, row];
  }

  function paragraph(value, size = 10.5, fill = INK, heavy = false) {
    for (const row of wrap(value, size, heavy)) {
      text(row, 0, 0, size, fill, heavy);
      advance(size * 1.36);
    }
    advance(5);
  }

  function paragraphHeight(value, size = 10.5, heavy = false) {
    return wrap(value, size, heavy).length * size * 1.36 + 5;
  }

  function heading(title, subtitle = "") {
    rect(0, 0, CONTENT, 1.1, RED);
    const used = text(title, 0, 8, 15, RED, true);
    if (subtitle) text(subtitle, CONTENT, 12, 8.7, GRAY, true, "right", CONTENT - used - 12);
    advance(32);
  }

  function metrics(items) {
    const step = (CONTENT + 7) / items.length;
    items.forEach(([label, value], index) => {
      const x = index * step;
      rect(x, 0, step - 7, 51, LIGHT);
      text(label, x + 9, 7, 9, GRAY, true, "left", step - 25);
      text(value, x + 9, 21, 20, INK, true, "left", step - 25);
    });
    advance(60);
  }

  // Height left for the block being composed; when less than `minimum` remains, the block starts a new page.
  function remaining(minimum = 0) {
    const here = (pages.length ? BOTTOM - top : PAGE_SPACE) - y;
    return here >= minimum ? here : PAGE_SPACE - y;
  }

  // Queue a complete figure with its interpretation before choosing a page.
  function commit() {
    if (y > PAGE_SPACE) throw new Error("Um bloco do relatório ultrapassou a área útil da página.");
    if (!pages.length || top + y > BOTTOM) {
      pages.push([]);
      top = TOP;
    }
    pages.at(-1).push({ commands, height: y });
    top += y + 16;
    commands = [];
    y = 0;
  }

  function finish() {
    const last = pages.at(-1);
    const previous = pages.at(-2);
    const area = BOTTOM - TOP;
    const filled = (blocks) => blocks.reduce((sum, block) => sum + block.height + 16, 0);
    // Move one block only when the previous page stays more than half full.
    if (last.length === 1 && previous?.length > 1 && last[0].height < area / 3 &&
        last[0].height + previous.at(-1).height + 16 <= area &&
        filled(previous.slice(0, -1)) > area / 2) {
      last.unshift(previous.pop());
    }
    pages.forEach((blocks, index) => {
      page = pdf.addPage([WIDTH, HEIGHT]);
      top = TOP;
      for (const block of blocks) {
        for (const draw of block.commands) draw();
        top += block.height + 16;
      }
      top = 0;
      rect(-MARGIN, 9, WIDTH, 48, RED);
      rect(CONTENT - 119, 6, 119, 55, WHITE);
      image(logo, CONTENT - 114, 7, 109, 109 * logo.height / logo.width);
      text("Relatório territorial", 0, 14, 20, WHITE);
      text(name, 0, 36, 13, WHITE, false, "left", CONTENT - 132);
      rect(0, HEIGHT - 29, CONTENT, .6, GRID);
      text("POLO AMAZÔNIA   /   MONITORAMENTO TERRITORIAL", 0, HEIGHT - 21, 8, GRAY, true);
      text(`${index + 1} / ${pages.length}`, CONTENT, HEIGHT - 22, 9, GRAY, true, "right");
      rect(-MARGIN, HEIGHT - 3, WIDTH, 3, RED);
      for (const draw of commands) draw();
      commands = [];
    });
  }

  return { text, measure, rect, line, polyline, image, advance, paragraph, paragraphHeight, heading, metrics, remaining, commit, finish };
}

// Charts with bars show counts: integer ticks start at zero and lines are clipped to the axis.
export function plot(doc, {
  labels, values = [], series = [], unit, partial, height = 116, colors, borders, barLabel, swatches,
  integer = Boolean(barLabel), floor = Boolean(barLabel),
}) {
  const lines = series.filter((item) => item.values.some(Number.isFinite))
    .map((item, index) => ({ ...item, stroke: item.color || (index ? "#20718a" : INK) }));
  const all = [...values, ...lines.flatMap((item) => item.values)].filter(Number.isFinite);
  if (!all.length) {
    doc.paragraph("Não há valores disponíveis para o gráfico neste período.", 10, GRAY);
    return;
  }
  const lowest = floor ? 0 : Math.min(0, ...all);
  const span = Math.max(1, ...all) - lowest;
  const power = 10 ** Math.floor(Math.log10(span / 4));
  const factors = integer && power < 10 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  const step = Math.max(integer ? 1 : 0, factors.find((factor) => factor * power >= span / 4) * power);
  const min = Math.floor(lowest / step) * step;
  const max = Math.ceil(Math.max(...all, 1) / step) * step;
  const left = 38;
  const dx = (CONTENT - left - 10) / labels.length;
  const x = (index) => left + (index + .5) * dx;
  const y = (value) => height * (max - Math.max(min, value)) / (max - min);
  const width = Math.min(24, dx * .65);
  const partialBar = partial && values.at(-1) > 0;
  const hatched = (start, top, w, h) => {
    doc.rect(start, top, w, h, WHITE, BAR, .9);
    for (let d = 3; d < w + h; d += 3) {
      const a = Math.max(0, d - h);
      const b = Math.min(w, d);
      doc.line(start + a, top + d - a, start + b, top + d - b, BAR, .7);
    }
  };
  let cursor = 0;
  for (const item of swatches || (barLabel ? [{ fill: BAR, label: barLabel }] : [])) {
    doc.rect(cursor, 2, 9, 8, item.fill, item.border, .7);
    cursor += 26 + doc.text(item.label, cursor + 14, 1, 9, INK, true);
  }
  if (partialBar) {
    hatched(cursor, 2, 9, 8);
    cursor += 26 + doc.text("Parcial", cursor + 14, 1, 9, INK);
  }
  for (const item of lines) {
    doc.line(cursor, 6, cursor + 15, 6, item.stroke, 1.6, item.dash);
    cursor += 34 + doc.text(item.label, cursor + 20, 1, 9, INK);
  }
  doc.text(unit, CONTENT, 1, 8.5, GRAY, false, "right", Math.max(40, CONTENT - cursor - 8));
  doc.advance(25);
  for (let i = 0; i <= Math.round((max - min) / step); i++) {
    const tick = min + i * step;
    doc.line(left, y(tick), CONTENT, y(tick), tick === 0 ? "#9eabb8" : GRID, .65);
    doc.text(tick.toLocaleString("pt-BR"), left - 6, y(tick) - 4, 8.5, GRAY, false, "right", left - 7);
  }
  const interval = Math.ceil(labels.length / 8);
  labels.forEach((label, i) => {
    const value = values[i];
    const start = x(i) - width / 2;
    if (Number.isFinite(value)) {
      const last = partial && i === values.length - 1;
      const h = value > 0 ? Math.max(last ? 2.5 : 1, y(0) - y(value)) : 0;
      if (last && h) hatched(start, y(0) - h, width, h);
      else if (h) doc.rect(start, y(0) - h, width, h, colors?.[i] || BAR, borders?.[i], .7);
    } else if (barLabel) doc.text("—", x(i), y(0) - 10, 8, GRAY, true, "center");
    if ((labels.length - 1 - i) % interval === 0) {
      doc.text(label, x(i), height + 6, 8.4, GRAY, false, "center", Math.min(dx * interval, 58));
    }
  });
  const runs = (item) => item.values.reduce((result, value, i) => {
    if (!Number.isFinite(value)) result.push([]);
    else result.at(-1).push([x(i), y(value)]);
    return result;
  }, [[]]).filter((run) => run.length);
  for (const item of lines.filter((line) => !line.dash)) {
    for (const run of runs(item)) if (run.length > 1) doc.polyline(run, WHITE, 2.6);
  }
  for (const item of lines) {
    for (const run of runs(item)) {
      if (run.length > 1) doc.polyline(run, item.stroke, 1.6, item.dash);
      else doc.rect(run[0][0] - 1.5, run[0][1] - 1.5, 3, 3, item.stroke);
    }
  }
  doc.advance(height + 25);
}
