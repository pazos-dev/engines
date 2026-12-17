// Consultas de servicios: búsqueda, ofrecidos a categoría y resolución de variante.
import { recordLocalError, request, withBusy } from "./client.js";
import { refreshState } from "./store.js";
import { byId, renderResolution, renderServiceItems } from "./views.js";

function queryParams(pairs) {
  const params = new URLSearchParams();

  for (const [key, value] of pairs) {
    if (value !== "") {
      params.set(key, value);
    }
  }

  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

async function searchServices() {
  await withBusy(byId("search-button"), async () => {
    const path =
      "/api/services" +
      queryParams([
        ["text", byId("search-text").value],
        ["limit", byId("search-limit").value.trim()],
        ["cursor", byId("search-cursor").value.trim()],
      ]);
    const result = await request("GET", path);

    renderServiceItems("search-items", "search-summary", result.payload);

    if (result.ok) {
      await refreshState();
    }
  });
}

async function offeredServices() {
  await withBusy(byId("offered-button"), async () => {
    const path =
      "/api/offered" +
      queryParams([
        ["categoryId", byId("offered-category").value],
        ["limit", byId("offered-limit").value.trim()],
        ["cursor", byId("offered-cursor").value.trim()],
      ]);
    const result = await request("GET", path);

    renderServiceItems("offered-items", "offered-summary", result.payload);

    if (result.ok) {
      await refreshState();
    }
  });
}

async function resolveVariant() {
  await withBusy(byId("resolve-button"), async () => {
    const serviceId = byId("resolve-service").value.trim();
    const rawValues = byId("resolve-values").value.trim();
    let values = [];

    if (rawValues !== "") {
      try {
        values = JSON.parse(rawValues);
      } catch (error) {
        const message = `los valores no son JSON válido: ${error.message}`;
        recordLocalError("InvalidInputError", "INVALID_JSON", message);
        renderResolution({ ok: false, error: { code: "INVALID_JSON", message } });
        return;
      }
    }

    const result = await request("POST", "/api/resolve", { serviceId, values });

    renderResolution(
      result.payload ?? {
        ok: false,
        error: { code: "NETWORK_ERROR", message: result.text },
      },
    );

    if (result.ok) {
      await refreshState();
    }
  });
}

export function bindQueries() {
  byId("search-button").addEventListener("click", () => void searchServices());
  byId("offered-button").addEventListener("click", () => void offeredServices());
  byId("resolve-button").addEventListener("click", () => void resolveVariant());
}
