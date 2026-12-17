// Utilidades HTTP: cuerpo JSON acotado, respuestas uniformes y mapeo de errores.
import { invalidBodyError, invalidJsonError } from "./errors.mjs";

export const MAX_BODY_BYTES = 1024 * 1024;

export function elapsedMsSince(started) {
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  return Math.round(ms * 100) / 100;
}

async function readBody(request, limit = MAX_BODY_BYTES) {
  return await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    request.on("data", (chunk) => {
      if (settled) {
        return;
      }
      size += chunk.length;
      if (size > limit) {
        fail(invalidBodyError(`el cuerpo supera ${limit} bytes`));
        return;
      }
      chunks.push(chunk);
    });

    request.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    request.on("error", (error) => fail(error));
  });
}

export function parseJsonText(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw invalidJsonError(`JSON inválido: ${error.message}`);
  }
}

export async function readJsonBody(request) {
  const value = parseJsonText(await readBody(request));

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidBodyError("el cuerpo tiene que ser un objeto JSON");
  }

  return value;
}

export function statusFor(error) {
  if (error !== null && typeof error === "object") {
    if (Number.isInteger(error.status)) {
      return error.status;
    }
    if (typeof error.code === "string") {
      return error.code.endsWith("_NOT_FOUND") ? 404 : 400;
    }
  }

  return 500;
}

export function errorBody(error, durationMs) {
  const named = error instanceof Error && error.name !== "";
  const coded = error !== null && typeof error === "object" && typeof error.code === "string";

  return {
    ok: false,
    durationMs,
    error: {
      name: named ? error.name : "Error",
      code: coded ? error.code : "UNEXPECTED",
      message: error instanceof Error ? error.message : String(error),
    },
  };
}

export function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);

  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

export function sendStatic(response, { content, contentType }) {
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(content),
    "Cache-Control": "no-store",
  });
  response.end(content);
}
