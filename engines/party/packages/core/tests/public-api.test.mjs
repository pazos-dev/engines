import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the published domain surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "DomainError",
    "FiscalAddress",
    "FiscalIdentification",
    "Party",
    "PartyError",
    "PartyId",
  ]);
});
