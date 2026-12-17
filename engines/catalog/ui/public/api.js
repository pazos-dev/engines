// Cliente HTTP del playground: JSON robusto, duración de cliente y errores de red.

function roundMs(value) {
  return Math.round(value * 100) / 100;
}

export async function apiRequest(method, path, body) {
  const started = performance.now();
  const init = { method, headers: {} };

  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let response;

  try {
    response = await fetch(path, init);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return {
      method,
      path,
      status: 0,
      ok: false,
      code: "NETWORK_ERROR",
      clientMs: roundMs(performance.now() - started),
      serverMs: null,
      payload: null,
      text: `Error de red: ${message}`,
    };
  }

  const clientMs = roundMs(performance.now() - started);
  const text = await response.text();
  let payload = null;

  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }

  const object = payload !== null && typeof payload === "object" ? payload : null;
  const serverMs = typeof object?.durationMs === "number" ? object.durationMs : null;
  const code = object?.ok === false ? (object.error?.code ?? "ERROR") : null;

  return {
    method,
    path,
    status: response.status,
    ok: response.ok && object?.ok === true,
    code,
    clientMs,
    serverMs,
    payload,
    text,
  };
}
