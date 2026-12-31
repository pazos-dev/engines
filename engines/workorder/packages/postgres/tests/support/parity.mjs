import assert from "node:assert/strict";

import { withDatabase } from "./database.mjs";
import { memoryEnvironment, postgresEnvironment } from "./environment.mjs";

/** Corre el escenario en memoria y en PostgreSQL y exige el mismo resultado observable. */
export async function parity(scenario) {
  const expected = await scenario(memoryEnvironment());
  await withDatabase(async ({ app }) => {
    assert.deepEqual(await scenario(postgresEnvironment(app)), expected);
  });
  return expected;
}

export const failure = (operation) =>
  operation.then(
    () => assert.fail("expected a rejection"),
    (error) => error.name,
  );
