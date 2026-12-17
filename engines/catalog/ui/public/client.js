// Log de respuestas del motor y request con registro uniforme de cada llamada.
import { apiRequest } from "./api.js";
import { renderLog } from "./views.js";

const MAX_LOG_ENTRIES = 100;
const logEntries = [];

function record(entry) {
  logEntries.unshift(entry);

  if (logEntries.length > MAX_LOG_ENTRIES) {
    logEntries.length = MAX_LOG_ENTRIES;
  }

  renderLog(logEntries);
}

export function recordLocalError(name, code, message) {
  record({
    method: "LOCAL",
    path: "(sin request)",
    status: 0,
    ok: false,
    code,
    clientMs: 0,
    serverMs: null,
    payload: { ok: false, error: { name, code, message } },
    text: message,
  });
}

export async function request(method, path, body) {
  const result = await apiRequest(method, path, body);

  record({
    method,
    path,
    status: result.status,
    ok: result.ok,
    code: result.code,
    clientMs: result.clientMs,
    serverMs: result.serverMs,
    payload: result.payload,
    text: result.text,
  });

  return result;
}

export function clearLog() {
  logEntries.length = 0;
  renderLog(logEntries);
}

export function startLog() {
  renderLog(logEntries);
}

export async function withBusy(button, work) {
  button.disabled = true;

  try {
    await work();
  } catch (error) {
    recordLocalError(
      "UnexpectedClientError",
      "UNEXPECTED",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    button.disabled = false;
  }
}
