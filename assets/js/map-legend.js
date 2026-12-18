const instances = new WeakMap();
let nextId = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function colorChannels(color) {
  const probe = element("span");
  probe.style.color = color;
  probe.hidden = true;
  document.body.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const channels = resolved.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length !== 3) throw new Error(`Cor de legenda inválida: ${color}`);
  return channels;
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function segmentColors(color) {
  const base = colorChannels(color);
  const background = [21, 27, 35];
  const mix = (ratio) => base.map((value, i) => Math.round(value * ratio + background[i] * (1 - ratio)));
  const rgb = (values) => `rgb(${values.join(", ")})`;
  const darkText = (luminance(base) + 0.05) / (luminance([17, 24, 32]) + 0.05) >= 4.5;
  let ratio = 0.55;
  if (darkText) {
    while (ratio < 1 && (luminance(mix(ratio)) + 0.05) / (luminance([17, 24, 32]) + 0.05) < 4.5) ratio += 0.01;
  }
  let topRatio = 1;
  while (!darkText && 1.05 / (luminance(base.map((value) => value * topRatio)) + 0.05) < 4.5) topRatio -= 0.01;
  const top = base.map((value) => Math.round(value * topRatio));
  return { top: rgb(top), bottom: rgb(mix(Math.min(1, ratio))), text: darkText ? "#111820" : "#fff" };
}

function createSegment(item) {
  const li = element("li");
  const node = element(item.control ? "button" : "div", "polo-legend__segment");
  if (item.control) {
    node.type = "button";
    node.setAttribute("aria-pressed", String(item.control.pressed !== false));
    if (item.control.id) node.id = item.control.id;
    if (item.control.fireBand) node.dataset.fireBand = item.control.fireBand;
    if (item.control.mode) node.dataset.legendMode = item.control.mode;
    if (item.control.category != null) node.dataset.legendCategory = String(item.control.category);
  }
  node.title = item.fullLabel || item.label;
  node.setAttribute("aria-label", item.fullLabel || item.label);
  const colors = segmentColors(item.color);
  node.style.setProperty("--class-color", item.color);
  node.style.setProperty("--class-top", colors.top);
  node.style.setProperty("--class-bottom", colors.bottom);
  node.style.setProperty("--class-text", colors.text);
  if (item.kind) node.classList.add(`polo-legend__segment--${item.kind}`);
  if (item.kind === "ring") {
    node.append(element("span", "polo-legend__ring", item.label));
  } else {
    if (item.kind === "dot" || item.kind === "opacity-dots") {
      const dots = element("span", "polo-legend__dots");
      dots.setAttribute("aria-hidden", "true");
      for (const opacity of item.kind === "dot" ? [1] : [1, 0.65, 0.35]) {
        const dot = element("i", "polo-legend__dot");
        dot.style.setProperty("--symbol-color", item.symbolColor);
        dot.style.setProperty("--symbol-opacity", opacity);
        if (item.symbolBorder) dot.style.setProperty("--symbol-border", item.symbolBorder);
        dots.append(dot);
      }
      node.append(dots);
    }
    if (item.kind === "perimeter") {
      const symbol = element("i", "polo-legend__perimeter");
      symbol.style.borderColor = item.symbolColor;
      symbol.style.backgroundColor = `rgba(${colorChannels(item.color).join(", ")}, 0.3)`;
      node.style.setProperty("--perimeter-background", `rgba(${colorChannels(item.color).join(", ")}, 0.09)`);
      node.style.setProperty("--perimeter-outline", item.symbolColor);
      symbol.setAttribute("aria-hidden", "true");
      node.append(symbol);
    }
    const text = element("span", "polo-legend__segment-text");
    if (item.overline) text.append(element("span", "polo-legend__overline", item.overline));
    text.append(element("strong", "", item.label));
    if (item.secondary) text.append(element("span", "", item.secondary));
    node.append(text);
  }
  li.append(node);
  return li;
}

export function renderMapLegend(container, config) {
  instances.get(container)?.();
  const root = element("div", "polo-legend");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", `Legenda: ${config.title}`);
  const scroll = element("div", "polo-legend__scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Conteúdo da legenda; use as setas ou deslize para visualizar as classes.");
  const track = element("div", "polo-legend__track");
  const heading = element("div", "polo-legend__heading");
  heading.append(element("strong", "", config.title), element("span", "", config.subtitle));
  track.append(heading);
  if (config.ramp) {
    const continuous = element("div", "polo-legend__continuous");
    continuous.setAttribute("role", "img");
    continuous.setAttribute("aria-label", config.ramp.label);
    const ramp = element("div", "polo-legend__ramp");
    ramp.style.backgroundImage = config.ramp.gradient;
    ramp.setAttribute("aria-hidden", "true");
    const maximum = element("span", "polo-legend__maximum");
    maximum.append(element("strong", "", config.ramp.max), element("span", "", config.ramp.maxNote));
    continuous.append(element("span", "", config.ramp.min), ramp, maximum);
    track.append(continuous);
  } else {
    const scale = element("ul", `polo-legend__scale${config.uniform ? " polo-legend__scale--uniform" : ""}${config.scaleClass ? ` ${config.scaleClass}` : ""}`);
    scale.setAttribute("aria-label", config.scaleLabel || config.title);
    for (const item of config.classes) scale.append(createSegment(item));
    track.append(scale);
  }
  let warning;
  if (config.warning) {
    warning = element("div", "polo-legend__warning");
    warning.title = config.warning.full;
    warning.setAttribute("aria-label", config.warning.full);
    warning.append(element("span", "", "⚠"), element("span", "", config.warning.short));
  }
  scroll.append(track);
  const hint = element("span", "polo-legend__hint", "Deslize →");
  hint.hidden = true;
  hint.setAttribute("aria-hidden", "true");
  const info = element("button", "polo-legend__info");
  const infoIcon = element("img");
  infoIcon.src = new URL("../img/infoicon.png", import.meta.url);
  infoIcon.width = 24;
  infoIcon.height = 24;
  infoIcon.alt = "";
  infoIcon.setAttribute("aria-hidden", "true");
  info.append(infoIcon);
  info.type = "button";
  info.setAttribute("aria-label", `Informações sobre ${config.title}`);
  info.setAttribute("aria-expanded", "false");
  const details = element("div", "polo-legend__details", config.description);
  details.id = `polo-legend-details-${++nextId}`;
  details.tabIndex = 0;
  details.hidden = true;
  info.setAttribute("aria-controls", details.id);
  root.append(scroll);
  if (warning) root.append(warning);
  root.append(hint, info, details);
  container.replaceChildren(root);

  function close() {
    details.hidden = true;
    info.setAttribute("aria-expanded", "false");
  }
  function updateOverflow() {
    const left = scroll.scrollLeft > 1;
    const right = scroll.scrollWidth - scroll.clientWidth - scroll.scrollLeft > 1;
    hint.hidden = !left && !right;
    hint.textContent = left && right ? "← Deslize →" : left ? "← Deslize" : "Deslize →";
    const map = container.closest(".map-area")?.querySelector("#map");
    if (map && !details.hidden) {
      details.style.maxHeight = `${Math.max(0, root.getBoundingClientRect().top - map.getBoundingClientRect().top - 8)}px`;
    }
  }
  function outside(event) { if (!root.contains(event.target)) close(); }
  function keydown(event) {
    if (event.key === "Escape" && !details.hidden) {
      close();
      info.focus();
      event.stopPropagation();
    }
  }
  info.addEventListener("click", () => {
    details.hidden = !details.hidden;
    info.setAttribute("aria-expanded", String(!details.hidden));
    updateOverflow();
  });
  scroll.addEventListener("scroll", updateOverflow, { passive: true });
  scroll.addEventListener("keydown", (event) => {
    if (event.target !== scroll || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    scroll.scrollLeft += event.key === "ArrowRight" ? 120 : -120;
  });
  document.addEventListener("pointerdown", outside);
  document.addEventListener("keydown", keydown);
  const observer = new ResizeObserver(updateOverflow);
  observer.observe(scroll);
  observer.observe(track);
  const map = container.closest(".map-area")?.querySelector("#map");
  if (map) observer.observe(map);
  requestAnimationFrame(updateOverflow);
  instances.set(container, () => {
    observer.disconnect();
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("keydown", keydown);
  });
}
