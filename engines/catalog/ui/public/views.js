// Render de la interfaz: estado, selects, resultados de consultas y log.

export const byId = (id) => document.getElementById(id);

export function errorText(result) {
  const error = result.payload?.error;

  return error === undefined
    ? `Error ${result.status}: ${result.text}`
    : `${error.code}: ${error.message}`;
}

export function formatMs(value) {
  if (value === null || value === undefined) {
    return "–";
  }

  return `${Number(value).toFixed(2)} ms`;
}

function categoryOptions(categories) {
  return categories.map((category) => ({
    value: category.id,
    label: `${category.name} (${category.id})`,
  }));
}

function fillSelect(select, options) {
  const previous = select.value;

  select.replaceChildren(
    ...options.map((option) => {
      const element = document.createElement("option");
      element.value = option.value;
      element.textContent = option.label;
      return element;
    }),
  );

  if (options.some((option) => option.value === previous)) {
    select.value = previous;
  }
}

function fillMultiSelect(select, categories) {
  const selected = new Set([...select.selectedOptions].map((option) => option.value));

  select.replaceChildren(
    ...categories.map((category) => {
      const element = document.createElement("option");
      element.value = category.id;
      element.textContent = `${category.name} (${category.id})`;
      element.selected = selected.has(category.id);
      return element;
    }),
  );
}

export function renderState(state) {
  byId("company-name").textContent = String(state.company);
  byId("count-services").textContent = String(state.counts.services);
  byId("count-categories").textContent = String(state.counts.categories);
  byId("count-attributes").textContent = String(state.counts.attributes);
  byId("count-articles").textContent = String(state.counts.articles);

  const label = state.backend === "postgres" ? "Postgres" : "Memoria";
  const catalog = state.catalogName === undefined ? "" : ` · catálogo ${state.catalogName}`;
  byId("backend-info").textContent = `Backend: ${label}${catalog}`;
  byId("backend-select").value = state.backend;

  fillSelect(byId("service-category"), [
    { value: "", label: "Todo el catálogo (null)" },
    ...categoryOptions(state.categories),
  ]);
  fillMultiSelect(byId("service-spare-categories"), state.categories);
  fillSelect(byId("offered-category"), [
    { value: "", label: "Elegí una categoría" },
    ...categoryOptions(state.categories),
  ]);
}

function logEntryElement(entry) {
  const node = document.createElement("article");
  node.className = `log-entry ${entry.ok ? "ok" : "error"}`;

  const head = document.createElement("div");
  head.className = "log-head";

  const title = document.createElement("strong");
  title.textContent = `${entry.method} ${entry.path}`;

  const badge = document.createElement("span");
  badge.className = `badge ${entry.ok ? "ok" : "error"}`;
  const status = entry.status === 0 ? "" : ` · ${entry.status}`;
  badge.textContent = entry.ok ? `ok${status}` : `error · ${entry.code ?? "ERROR"}${status}`;

  const timing = document.createElement("span");
  timing.className = "hint";
  timing.textContent = `cliente ${formatMs(entry.clientMs)} · server ${formatMs(entry.serverMs)}`;

  head.append(title, badge, timing);

  const pre = document.createElement("pre");
  pre.textContent =
    entry.payload === null || entry.payload === undefined
      ? entry.text
      : JSON.stringify(entry.payload, null, 2);

  node.append(head, pre);
  return node;
}

export function renderLog(entries) {
  const container = byId("log-entries");

  if (entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = "Todavía no hay respuestas.";
    container.replaceChildren(empty);
    return;
  }

  container.replaceChildren(...entries.map(logEntryElement));
}

function timeLabel(minutes) {
  return minutes === null || minutes === undefined ? "sin estimación" : `${minutes} min`;
}

function serviceItemElement(service) {
  const item = document.createElement("li");
  item.className = "item";

  const title = document.createElement("strong");
  title.textContent = `${service.id} · ${service.name}`;

  const category = service.categoryId === null ? "Todo el catálogo" : service.categoryId;
  const detail = document.createElement("span");
  detail.textContent =
    `categoría: ${category} · variantes: ${service.variants.length} · ` +
    `tiempo: ${timeLabel(service.estimatedTimeMin)}`;

  item.append(title, detail);
  return item;
}

export function renderServiceItems(listId, summaryId, payload) {
  const list = byId(listId);
  const summary = byId(summaryId);

  if (payload === null || payload === undefined || payload.ok !== true) {
    const code = payload?.error?.code ?? "ERROR";
    const message = payload?.error?.message ?? "sin respuesta del servidor";
    summary.textContent = `Error ${code}: ${message}`;
    list.replaceChildren();
    return;
  }

  summary.textContent =
    `total ${payload.total} · nextCursor ${payload.nextCursor ?? "—"} · ` +
    `${payload.items.length} en esta página`;

  list.replaceChildren(...payload.items.map(serviceItemElement));
}

export function renderResolution(payload) {
  const container = byId("resolve-result");

  if (payload === null || payload === undefined) {
    container.className = "result";
    container.textContent = "";
    return;
  }

  if (payload.ok !== true) {
    const code = payload.error?.code ?? "ERROR";
    const message = payload.error?.message ?? "sin respuesta del servidor";
    container.className = "result error";
    container.textContent = `${code}: ${message}`;
    return;
  }

  const variant = payload.variant;
  const lines = [
    `servicio: ${payload.service.id} · ${payload.service.name}`,
    variant === null
      ? "variante: ninguna (servicio general)"
      : `variante: ${variant.id} · ${variant.name} (especificidad ${variant.specificity})`,
    `tiempo efectivo: ${timeLabel(payload.estimatedTimeMin)}`,
  ];

  container.className = "result ok";
  container.textContent = lines.join("\n");
}

export function renderSeedResult(payload, text) {
  const container = byId("seed-result");

  if (payload === null || payload === undefined || payload.ok !== true) {
    const code = payload?.error?.code ?? "ERROR";
    const message = payload?.error?.message ?? text ?? "sin respuesta del servidor";
    container.className = "result error";
    container.textContent = `Error ${code}: ${message}`;
    return;
  }

  const samples = payload.sampleIds ?? [];
  const sampleText = samples.length === 0 ? "" : ` · muestra: ${samples.join(", ")}`;
  container.className = "result ok";
  container.textContent =
    `sembrado: ${payload.kind} × ${payload.amount} en ${formatMs(payload.durationMs)}` + sampleText;
}

export function setServiceStatus(text, kind = null) {
  const node = byId("service-status");
  node.className = kind === null ? "result" : `result ${kind}`;
  node.textContent = text;
}
