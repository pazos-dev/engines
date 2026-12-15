import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { CryptoTokenGenerator } from "../dist/index.js";

function sha256Base64Url(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

test("issue returns a 256-bit base64url token and its matching sha-256 digest", async () => {
  const generator = new CryptoTokenGenerator();
  const { token, tokenHash } = await generator.issue();

  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.equal(Buffer.from(token, "base64url").length, 32);
  assert.equal(token.length, 43);
  assert.match(tokenHash, /^[A-Za-z0-9_-]+$/);
  assert.equal(tokenHash.length, 43);
  assert.equal(tokenHash, sha256Base64Url(token));
  assert.ok(tokenHash.length >= 32 && tokenHash.length <= 512);
  assert.doesNotMatch(tokenHash, /\s/);
});

test("hash is deterministic, fast and matches the digest returned by issue", async () => {
  const generator = new CryptoTokenGenerator();
  const issued = await generator.issue();

  const first = await generator.hash(issued.token);
  const second = await generator.hash(issued.token);

  assert.equal(first, issued.tokenHash);
  assert.equal(second, issued.tokenHash);
  assert.notEqual(await generator.hash(`${issued.token}x`), issued.tokenHash);
});

test("issued tokens are unique and independent across instances", async () => {
  const first = new CryptoTokenGenerator();
  const second = new CryptoTokenGenerator();

  const issued = await Promise.all([
    ...Array.from({ length: 50 }, () => first.issue()),
    ...Array.from({ length: 50 }, () => second.issue()),
  ]);

  const tokens = new Set(issued.map((entry) => entry.token));
  const hashes = new Set(issued.map((entry) => entry.tokenHash));

  assert.equal(tokens.size, 100);
  assert.equal(hashes.size, 100);
  for (const entry of issued) {
    assert.equal(entry.tokenHash, await first.hash(entry.token));
    assert.equal(entry.tokenHash, sha256Base64Url(entry.token));
  }
});

test("two immediate issues never repeat even without a new clock tick", async () => {
  const generator = new CryptoTokenGenerator();
  const first = await generator.issue();
  const second = await generator.issue();

  assert.notEqual(first.token, second.token);
  assert.notEqual(first.tokenHash, second.tokenHash);
});

test("hash does not truncate or normalize distinct token inputs", async () => {
  const generator = new CryptoTokenGenerator();

  assert.notEqual(await generator.hash("token"), await generator.hash("token "));
  assert.notEqual(await generator.hash("token"), await generator.hash("Token"));
  assert.equal(await generator.hash(""), sha256Base64Url(""));
});
