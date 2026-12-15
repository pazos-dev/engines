import assert from "node:assert/strict";
import test from "node:test";

import * as identityNode from "../dist/index.js";

test("the package exposes exactly the intended public surface", () => {
  assert.deepEqual(Object.keys(identityNode).toSorted(), [
    "CryptoTokenGenerator",
    "DEFAULT_MAX_CONCURRENCY",
    "MAX_PASSWORD_LENGTH",
    "PasswordHasherError",
    "ScryptPasswordHasher",
  ]);
});
