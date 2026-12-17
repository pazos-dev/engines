// Estado global de la UI: backend activo, conteos y catálogos base.
import { request } from "./client.js";
import { renderState } from "./views.js";

let state = null;

export function useState(payload) {
  state = payload;
  renderState(payload);
}

export async function refreshState() {
  const result = await request("GET", "/api/state");

  if (result.ok && result.payload !== null) {
    useState(result.payload);
  }

  return result;
}

export function categoryLabel(categoryId) {
  if (categoryId === null) {
    return "todo el catálogo";
  }

  const category = state?.categories.find((item) => item.id === categoryId);

  return category === undefined ? categoryId : category.name;
}
