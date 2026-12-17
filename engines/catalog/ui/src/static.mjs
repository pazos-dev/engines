// Archivos públicos servidos por whitelist: sin path traversal ni recursos externos.
import { readFile } from "node:fs/promises";

const PUBLIC_DIR = new URL("../public/", import.meta.url);
const TEXT_HTML = "text/html; charset=utf-8";
const TEXT_JAVASCRIPT = "text/javascript; charset=utf-8";
const TEXT_CSS = "text/css; charset=utf-8";

export const PUBLIC_FILES = new Map([
  ["/", { file: "index.html", contentType: TEXT_HTML }],
  ["/app.js", { file: "app.js", contentType: TEXT_JAVASCRIPT }],
  ["/api.js", { file: "api.js", contentType: TEXT_JAVASCRIPT }],
  ["/client.js", { file: "client.js", contentType: TEXT_JAVASCRIPT }],
  ["/views.js", { file: "views.js", contentType: TEXT_JAVASCRIPT }],
  ["/store.js", { file: "store.js", contentType: TEXT_JAVASCRIPT }],
  ["/serviceForm.js", { file: "serviceForm.js", contentType: TEXT_JAVASCRIPT }],
  ["/queries.js", { file: "queries.js", contentType: TEXT_JAVASCRIPT }],
  ["/styles.css", { file: "styles.css", contentType: TEXT_CSS }],
]);

export async function readPublicFile(pathname) {
  const entry = PUBLIC_FILES.get(pathname);

  if (entry === undefined) {
    return null;
  }

  const content = await readFile(new URL(entry.file, PUBLIC_DIR), "utf8");

  return { content, contentType: entry.contentType };
}
