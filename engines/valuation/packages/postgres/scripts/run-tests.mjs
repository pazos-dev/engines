import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { ensureTestDatabase } from "./ensure-test-database.mjs";

function discover(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? discover(file) : file.endsWith(".test.mjs") ? [file] : [];
  });
}

const files = discover("tests").toSorted();
if (files.length === 0) {
  console.error("PENDIENTE: no hay pruebas en tests/. Sin pruebas, el paquete no esta verificado.");
  process.exitCode = 1;
} else {
  const database = await ensureTestDatabase();
  try {
    // Una sola base para todo el paquete: cada archivo parte el schema `valuation` desde cero con
    // las migraciones, asi que dos archivos a la vez se pisarian entre ellos. El orden serial es
    // parte del examen.
    const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], {
      stdio: "inherit",
      env: { ...process.env, VALUATION_TEST_DATABASE_URL: database.url },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    await database.dispose();
  }
}
