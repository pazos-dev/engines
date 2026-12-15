import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  DEFAULT_MAX_CONCURRENCY,
  MAX_PASSWORD_LENGTH,
  PasswordHasherError,
  ScryptPasswordHasher,
} from "../dist/index.js";

const FAST = { N: 1024, r: 8, p: 1, keyLength: 64, maxConcurrency: 2 };

function fastHasher(options = FAST) {
  return new ScryptPasswordHasher(options);
}

function reencodeParts(hash, overrides) {
  const parts = hash.split("$");
  for (const [index, value] of Object.entries(overrides)) {
    parts[Number(index)] = value;
  }
  return parts.join("$");
}

function flipLastCharacter(value) {
  return value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
}

test("defaults encode scrypt with the measured parameters and a 16-byte salt", async () => {
  const hasher = new ScryptPasswordHasher();

  assert.equal(hasher.algorithm, "scrypt");
  assert.equal(hasher.N, 32768);
  assert.equal(hasher.r, 8);
  assert.equal(hasher.p, 1);
  assert.equal(hasher.keyLength, 64);
  assert.equal(hasher.maxConcurrency, DEFAULT_MAX_CONCURRENCY);

  const hash = await hasher.hash("correct horse battery staple");
  const parts = hash.split("$");

  assert.equal(parts.length, 6);
  assert.deepEqual(parts.slice(0, 4), ["scrypt", "32768", "8", "1"]);
  assert.equal(Buffer.from(parts[4], "base64url").length, 16);
  assert.equal(Buffer.from(parts[5], "base64url").length, 64);
  assert.ok(hash.length >= 32 && hash.length <= 512);
  assert.doesNotMatch(hash, /\s/);
  assert.equal(await hasher.verify("correct horse battery staple", hash), true);
});

test("roundtrip verify accepts the right password and rejects a wrong one", async () => {
  const hasher = fastHasher();
  const hash = await hasher.hash("s3cret-passphrase");

  assert.equal(await hasher.verify("s3cret-passphrase", hash), true);
  assert.equal(await hasher.verify("s3cret-passphrasf", hash), false);
});

test("the same password gets a fresh independent salt every time", async () => {
  const hasher = fastHasher();
  const [first, second] = await Promise.all([
    hasher.hash("same password"),
    hasher.hash("same password"),
  ]);

  const firstSalt = first.split("$")[4];
  const secondSalt = second.split("$")[4];
  assert.notEqual(firstSalt, secondSalt);
  assert.notEqual(first, second);
  assert.equal(await hasher.verify("same password", first), true);
  assert.equal(await hasher.verify("same password", second), true);
});

test("verify returns false for malformed or tampered stored hashes instead of throwing", async () => {
  const hasher = fastHasher();
  const valid = await hasher.hash("secret");
  const parts = valid.split("$");

  const malformed = [
    "",
    "not-a-hash",
    "scrypt$1024$8$1$only-five-parts",
    "scrypt$not-a-number$8$1$" + parts[4] + "$" + parts[5],
    "scrypt$1023$8$1$" + parts[4] + "$" + parts[5],
    "scrypt$1024$8$1$!!!not-base64url!!!$" + parts[5],
    "argon2id$1024$8$1$" + parts[4] + "$" + parts[5],
    reencodeParts(valid, { 5: flipLastCharacter(parts[5]) }),
    reencodeParts(valid, { 4: flipLastCharacter(parts[4]) }),
    reencodeParts(valid, { 1: "2048" }),
    reencodeParts(valid, { 0: "scryptx" }),
  ];

  for (const stored of malformed) {
    assert.equal(await hasher.verify("secret", stored), false, `expected false for ${stored}`);
  }
});

test("verify recomputes with the stored parameters, not the current ones", async () => {
  const producer = new ScryptPasswordHasher({ N: 1024, r: 4, p: 2, keyLength: 32 });
  const verifier = new ScryptPasswordHasher({ N: 2048, r: 8, p: 1, keyLength: 64 });
  const hash = await producer.hash("parametros guardados");

  const parts = hash.split("$");
  assert.deepEqual(parts.slice(0, 4), ["scrypt", "1024", "4", "2"]);
  assert.equal(Buffer.from(parts[5], "base64url").length, 32);
  assert.equal(await verifier.verify("parametros guardados", hash), true);
});

test("needsRehash flags malformed, non-scrypt and weaker parameters only", async () => {
  const current = new ScryptPasswordHasher({ N: 4096, r: 4, p: 2, keyLength: 64 });
  const weaker = new ScryptPasswordHasher({ N: 1024, r: 4, p: 2, keyLength: 64 });
  const weakerHash = await weaker.hash("weaker");
  const currentHash = await current.hash("current");

  assert.equal(current.needsRehash(currentHash), false);
  assert.equal(current.needsRehash(weakerHash), true);
  assert.equal(current.needsRehash(reencodeParts(currentHash, { 2: "2" })), true);
  assert.equal(current.needsRehash(reencodeParts(currentHash, { 3: "1" })), true);
  assert.equal(current.needsRehash(reencodeParts(currentHash, { 1: "8192" })), false);
  assert.equal(current.needsRehash("garbage"), true);
  assert.equal(
    current.needsRehash("argon2id$4096$4$2$" + currentHash.split("$").slice(4).join("$")),
    true,
  );
});

test("decoyHash has the current shape and cost and never verifies", async () => {
  const hasher = fastHasher();
  const decoy = await hasher.decoyHash();
  const secondDecoy = await hasher.decoyHash();
  const parts = decoy.split("$");

  assert.deepEqual(parts.slice(0, 4), ["scrypt", "1024", "8", "1"]);
  assert.equal(Buffer.from(parts[4], "base64url").length, 16);
  assert.equal(Buffer.from(parts[5], "base64url").length, 64);
  assert.equal(hasher.needsRehash(decoy), false);
  assert.notEqual(decoy, secondDecoy);
  assert.equal(await hasher.verify("cualquier contrasena", decoy), false);
  assert.equal(await hasher.verify("otra contrasena", decoy), false);
});

test("hash and verify enforce the plain password rules and the 512-character limit", async () => {
  const hasher = fastHasher();
  const atLimit = "a".repeat(MAX_PASSWORD_LENGTH);
  const hash = await hasher.hash(atLimit);

  assert.equal(MAX_PASSWORD_LENGTH, 512);
  assert.equal(await hasher.verify(atLimit, hash), true);

  const tooLong = "a".repeat(MAX_PASSWORD_LENGTH + 1);
  for (const operation of [() => hasher.hash(tooLong), () => hasher.verify(tooLong, hash)]) {
    await assert.rejects(operation, (error) => {
      assert.ok(error instanceof PasswordHasherError);
      assert.equal(error.name, "PasswordHasherError");
      assert.equal(error.code, "PASSWORD_TOO_LONG");
      assert.match(error.message, /512/);
      return true;
    });
  }

  for (const invalid of ["", "   ", 42]) {
    await assert.rejects(
      () => hasher.hash(invalid),
      (error) => {
        assert.ok(error instanceof PasswordHasherError);
        assert.equal(error.code, "PASSWORD_INVALID");
        return true;
      },
    );
  }
});

test("constructor rejects invalid scrypt parameters and concurrency limits", () => {
  const invalidOptions = [
    { N: 1000 },
    { N: 1 },
    { r: 0 },
    { p: 0 },
    { keyLength: 8 },
    { maxConcurrency: 0 },
    { maxConcurrency: 1.5 },
  ];

  for (const options of invalidOptions) {
    assert.throws(
      () => new ScryptPasswordHasher(options),
      (error) => error instanceof PasswordHasherError && error.code === "INVALID_OPTIONS",
    );
  }
});

test("hash is asynchronous and does not block the event loop", async () => {
  const hasher = new ScryptPasswordHasher();
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 10);

  try {
    const hash = await hasher.hash("event loop");
    assert.equal(typeof hash, "string");
  } finally {
    clearInterval(timer);
  }

  assert.ok(ticks >= 1, `expected event-loop ticks during scrypt, got ${ticks}`);
});

test("bounded concurrency queues derivations beyond the configured limit", async () => {
  const hasher = new ScryptPasswordHasher({
    N: 32768,
    r: 8,
    p: 1,
    keyLength: 64,
    maxConcurrency: 1,
  });
  const warm = await hasher.hash("warm-up");
  assert.equal(typeof warm, "string");

  const singleStart = performance.now();
  await hasher.hash("single");
  const singleMs = performance.now() - singleStart;

  const start = performance.now();
  const hashes = await Promise.all([hasher.hash("one"), hasher.hash("two")]);
  const elapsed = performance.now() - start;

  assert.equal(hashes.length, 2);
  assert.ok(
    elapsed >= singleMs * 1.5,
    `two queued derivations (${elapsed.toFixed(1)} ms) should take about twice one (${singleMs.toFixed(1)} ms)`,
  );
});
