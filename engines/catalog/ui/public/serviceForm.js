// Formulario de servicio: crear, cargar, actualizar y borrar con revisión esperada.
import { recordLocalError, request, withBusy } from "./client.js";
import { categoryLabel, refreshState } from "./store.js";
import { byId, errorText, setServiceStatus } from "./views.js";

function csvIds(text) {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function selectedSpareCategories() {
  return [...byId("service-spare-categories").selectedOptions].map((option) => option.value);
}

function readVariants() {
  const raw = byId("service-variants").value.trim();

  if (raw === "") {
    return { ok: true, value: null };
  }

  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return {
      ok: false,
      message: `las variantes no son JSON válido: ${error.message}`,
    };
  }
}

function categoryIdOfForm() {
  const categoryId = byId("service-category").value;
  return categoryId === "" ? null : categoryId;
}

function buildCreateInput() {
  const variants = readVariants();

  if (!variants.ok) {
    return variants;
  }

  const id = byId("service-id").value.trim();
  const timeRaw = byId("service-time").value.trim();
  const input = {
    name: byId("service-name").value,
    categoryId: categoryIdOfForm(),
    ...(timeRaw === "" ? {} : { estimatedTimeMin: Number(timeRaw) }),
    ...(variants.value === null ? {} : { variants: variants.value }),
    spareCategoryIds: selectedSpareCategories(),
    sparePartIds: csvIds(byId("service-spare-parts").value),
  };

  if (id !== "") {
    input.id = id;
  }

  return { ok: true, value: input };
}

function buildUpdateInput() {
  const variants = readVariants();

  if (!variants.ok) {
    return variants;
  }

  const timeRaw = byId("service-time").value.trim();

  return {
    ok: true,
    value: {
      name: byId("service-name").value,
      categoryId: categoryIdOfForm(),
      estimatedTimeMin: timeRaw === "" ? null : Number(timeRaw),
      variants: variants.value === null ? [] : variants.value,
      spareCategoryIds: selectedSpareCategories(),
      sparePartIds: csvIds(byId("service-spare-parts").value),
    },
  };
}

function fillServiceForm(service, revision) {
  byId("service-id").value = service.id;
  byId("service-name").value = service.name;
  byId("service-category").value = service.categoryId ?? "";
  byId("service-time").value =
    service.estimatedTimeMin === null ? "" : String(service.estimatedTimeMin);
  byId("service-variants").value =
    service.variants.length === 0 ? "" : JSON.stringify(service.variants, null, 2);

  const spareCategories = new Set(service.spareCategoryIds);
  for (const option of byId("service-spare-categories").options) {
    option.selected = spareCategories.has(option.value);
  }

  byId("service-spare-parts").value = service.sparePartIds.join(", ");
  byId("service-revision").value = String(revision);
}

function rejectLocalJson(message) {
  recordLocalError("InvalidInputError", "INVALID_JSON", message);
  setServiceStatus(`Error local: ${message}`, "error");
}

function missingIdFor(action) {
  const message = `falta el id para ${action} el servicio`;
  recordLocalError("InvalidInputError", "INVALID_BODY", message);
  setServiceStatus(`Escribí un id para ${action}`, "error");
}

async function createService() {
  const input = buildCreateInput();

  if (!input.ok) {
    rejectLocalJson(input.message);
    return;
  }

  await withBusy(byId("service-create"), async () => {
    const result = await request("POST", "/api/services", input.value);

    if (!result.ok) {
      setServiceStatus(errorText(result), "error");
      return;
    }

    const service = result.payload.service;
    byId("service-id").value = service.id;
    byId("service-revision").value = "1";
    setServiceStatus(`Servicio creado: ${service.id} (${categoryLabel(service.categoryId)})`, "ok");
    await refreshState();
  });
}

async function loadService() {
  const id = byId("service-id").value.trim();

  if (id === "") {
    missingIdFor("cargar");
    return;
  }

  await withBusy(byId("service-load"), async () => {
    const result = await request("GET", `/api/services/${encodeURIComponent(id)}`);

    if (!result.ok) {
      setServiceStatus(errorText(result), "error");
      return;
    }

    fillServiceForm(result.payload.service, result.payload.revision);
    setServiceStatus(
      `Cargado ${result.payload.service.id} (revisión ${result.payload.revision})`,
      "ok",
    );
    await refreshState();
  });
}

async function updateService() {
  const id = byId("service-id").value.trim();

  if (id === "") {
    missingIdFor("actualizar");
    return;
  }

  const input = buildUpdateInput();

  if (!input.ok) {
    rejectLocalJson(input.message);
    return;
  }

  const expectedRevision = Number(byId("service-revision").value);

  await withBusy(byId("service-update"), async () => {
    const result = await request("PUT", `/api/services/${encodeURIComponent(id)}`, {
      input: input.value,
      expectedRevision,
    });

    if (!result.ok) {
      setServiceStatus(errorText(result), "error");
      return;
    }

    const service = result.payload.service;
    setServiceStatus(
      `Actualizado ${service.id} (${categoryLabel(service.categoryId)}) ` +
        `con revisión esperada ${expectedRevision}`,
      "ok",
    );
    await refreshState();
  });
}

async function deleteService() {
  const id = byId("service-id").value.trim();

  if (id === "") {
    missingIdFor("borrar");
    return;
  }

  await withBusy(byId("service-delete"), async () => {
    const result = await request("DELETE", `/api/services/${encodeURIComponent(id)}`);

    if (!result.ok) {
      setServiceStatus(errorText(result), "error");
      return;
    }

    setServiceStatus(`Borrado ${result.payload.removed}`, "ok");
    await refreshState();
  });
}

export function bindServiceForm() {
  byId("service-create").addEventListener("click", () => void createService());
  byId("service-load").addEventListener("click", () => void loadService());
  byId("service-update").addEventListener("click", () => void updateService());
  byId("service-delete").addEventListener("click", () => void deleteService());
}
