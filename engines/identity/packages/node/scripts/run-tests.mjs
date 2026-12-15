import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function discover(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? discover(file) : file.endsWith(".test.mjs") ? [file] : [];
  });
}

// Cero archivos es un fallo y no un pase: un paquete sin pruebas deja la suite verde sin probar
// nada, que es peor que una prueba en rojo.
const files = discover("tests").toSorted();
if (files.length === 0) {
  console.error(
    "PENDIENTE: no hay pruebas del paquete. Implementar T6 de identity-production-audit.md.",
  );
  process.exitCode = 1;
} else {
  const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
