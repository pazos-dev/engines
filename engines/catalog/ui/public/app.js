// Playground de servicios: backend, siembra, wiring de la pantalla y arranque.
import { clearLog, request, startLog, withBusy } from "./client.js";
import { bindQueries } from "./queries.js";
import { bindServiceForm } from "./serviceForm.js";
import { refreshState, useState } from "./store.js";
import { byId, renderSeedResult } from "./views.js";

async function changeBackend() {
  await withBusy(byId("backend-button"), async () => {
    const result = await request("POST", "/api/backend", {
      backend: byId("backend-select").value,
    });

    if (result.ok) {
      useState(result.payload);
    }
  });
}

async function resetData() {
  await withBusy(byId("reset-button"), async () => {
    const result = await request("POST", "/api/reset");

    if (result.ok) {
      useState(result.payload);
    }
  });
}

async function seed() {
  await withBusy(byId("seed-button"), async () => {
    const result = await request("POST", "/api/seed", {
      kind: byId("seed-kind").value,
      amount: Number(byId("seed-amount").value),
    });

    renderSeedResult(result.payload, result.text);

    if (result.ok) {
      useState(result.payload.state);
    }
  });
}

function wireEvents() {
  byId("backend-button").addEventListener("click", () => void changeBackend());
  byId("reset-button").addEventListener("click", () => void resetData());
  byId("seed-button").addEventListener("click", () => void seed());
  byId("log-clear").addEventListener("click", clearLog);
  bindServiceForm();
  bindQueries();
}

function init() {
  wireEvents();
  startLog();
  void refreshState();
}

init();
