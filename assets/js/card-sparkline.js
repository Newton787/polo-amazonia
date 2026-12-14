let gradientSequence = 0;

export function dailyBackground(values) {
  const namespace = "http://www.w3.org/2000/svg";
  const create = (name) => document.createElementNS(namespace, name);
  const svg = create("svg");
  svg.classList.add("priority-area-background");
  svg.setAttribute("viewBox", "0 0 600 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const gradient = create("linearGradient");
  const gradientId = `card-spark-gradient-${++gradientSequence}`;
  gradient.setAttribute("id", gradientId);
  gradient.setAttribute("x1", "0");
  gradient.setAttribute("y1", "0");
  gradient.setAttribute("x2", "0");
  gradient.setAttribute("y2", "1");
  for (const [offset, opacity] of [["0%", ".12"], ["100%", "0"]]) {
    const stop = create("stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", "currentColor");
    stop.setAttribute("stop-opacity", opacity);
    gradient.append(stop);
  }
  const definitions = create("defs");
  definitions.append(gradient);
  const max = Math.max(0, ...values);
  const points = values.map((value, i) => `${8 + i * 584 / Math.max(1, values.length - 1)},${max ? 90 - value / max * 80 : 90}`).join(" ");
  const area = create("polygon");
  area.setAttribute("points", `8,100 ${points} 592,100`);
  area.setAttribute("fill", `url(#${gradientId})`);
  area.classList.add("priority-spark-fill");
  const line = create("polyline");
  line.classList.add("priority-spark-line");
  line.setAttribute("points", points);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  line.setAttribute("pathLength", "1");
  svg.append(definitions, area, line);
  const dot = document.createElement("span");
  dot.className = "priority-spark-dot";
  dot.setAttribute("aria-hidden", "true");
  const y = max ? 90 - values[values.length - 1] / max * 80 : 90;
  dot.style.bottom = `${44 * (1 - y / 100)}%`;
  return [svg, dot];
}
