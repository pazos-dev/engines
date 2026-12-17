// Servidor HTTP local: estáticos por whitelist, API JSON y respuestas uniformes.
import { createServer } from "node:http";

import { BackendManager } from "./backend.mjs";
import { methodNotAllowedError, routeNotFoundError } from "./errors.mjs";
import { elapsedMsSince, errorBody, sendJson, sendStatic, statusFor } from "./http.mjs";
import * as routes from "./routes.mjs";
import { PUBLIC_FILES, readPublicFile } from "./static.mjs";

const STATIC_PATHS = new Set(PUBLIC_FILES.keys());
const SERVICE_PREFIX = "/api/services/";

const API_ROUTES = new Map([
  ["/api/state", new Map([["GET", routes.getState]])],
  ["/api/backend", new Map([["POST", routes.changeBackend]])],
  ["/api/reset", new Map([["POST", routes.resetBackend]])],
  ["/api/seed", new Map([["POST", routes.seedData]])],
  [
    "/api/services",
    new Map([
      ["GET", routes.searchServices],
      ["POST", routes.createService],
    ]),
  ],
  ["/api/offered", new Map([["GET", routes.offeredServices]])],
  ["/api/resolve", new Map([["POST", routes.resolveVariant]])],
]);

const SERVICE_ID_ROUTES = new Map([
  ["GET", routes.getService],
  ["PUT", routes.updateService],
  ["DELETE", routes.removeService],
]);

function serviceIdOf(pathname) {
  if (!pathname.startsWith(SERVICE_PREFIX)) {
    return null;
  }

  const raw = pathname.slice(SERVICE_PREFIX.length);

  if (raw === "" || raw.includes("/")) {
    return null;
  }

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function dispatch(manager, request) {
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const { pathname } = url;

  if (STATIC_PATHS.has(pathname)) {
    if (method !== "GET") {
      throw methodNotAllowedError(method, pathname);
    }

    return { file: await readPublicFile(pathname) };
  }

  const id = serviceIdOf(pathname);

  if (id !== null) {
    const handler = SERVICE_ID_ROUTES.get(method);

    if (handler === undefined) {
      throw methodNotAllowedError(method, pathname);
    }

    return { body: await handler(manager, { request, url, id }) };
  }

  const route = API_ROUTES.get(pathname);

  if (route !== undefined) {
    const handler = route.get(method);

    if (handler === undefined) {
      throw methodNotAllowedError(method, pathname);
    }

    return { body: await handler(manager, { request, url, id: null }) };
  }

  throw routeNotFoundError(method, pathname);
}

export async function handleRequest(manager, request, response) {
  const started = process.hrtime.bigint();
  request.on("error", () => {});
  response.on("error", () => {});

  try {
    const outcome = await dispatch(manager, request);

    if (outcome.file !== undefined && outcome.file !== null) {
      sendStatic(response, outcome.file);
      return;
    }

    sendJson(response, 200, { ok: true, durationMs: elapsedMsSince(started), ...outcome.body });
  } catch (error) {
    const durationMs = elapsedMsSince(started);
    request.resume();

    if (!response.headersSent) {
      sendJson(response, statusFor(error), errorBody(error, durationMs));
    } else if (!response.writableEnded) {
      response.end();
    }
  }
}

export async function createUiServer({ port, target, company }) {
  const manager = new BackendManager({ companyId: company });
  await manager.start(target);

  const server = createServer((request, response) => {
    handleRequest(manager, request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      }
      response.end();
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return { server, manager };
}
