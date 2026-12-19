import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the published domain and application surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "DomainError",
    "FiscalAddress",
    "FiscalIdentification",
    "InMemoryPartyRepository",
    "Party",
    "PartyApplicationError",
    "PartyCommands",
    "PartyError",
    "PartyId",
    "PartyQueries",
    "foldPartyName",
  ]);
});
