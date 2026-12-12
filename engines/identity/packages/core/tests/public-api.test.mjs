import assert from "node:assert/strict";
import test from "node:test";

import * as identity from "../dist/index.js";

// La lista crece con cada tarea: un simbolo exportado sin declarar aca rompe esta prueba.
test("the package exposes exactly the intended public surface", () => {
  assert.deepEqual(Object.keys(identity).toSorted(), [
    "Company",
    "CompanyError",
    "CompanyId",
    "CompanyIdError",
    "DomainError",
    "Email",
    "EmailError",
    "Slug",
    "SlugError",
    "User",
    "UserError",
    "UserId",
    "UserIdError",
  ]);
});
