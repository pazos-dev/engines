import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(packageRoot, "tests", "fixtures", "iso4217-list-one.xml");
const committedCatalog = join(packageRoot, "src", "currency", "currency-catalog.ts");
const generator = join(packageRoot, "scripts", "sync-iso4217.mjs");

test("RG01: regenerating the catalog from the same ISO 4217 XML reproduces the committed file byte for byte", () => {
  const directory = mkdtempSync(join(tmpdir(), "money-iso4217-"));
  try {
    const output = join(directory, "currency-catalog.ts");

    execFileSync(process.execPath, [generator, "--input", fixture, "--output", output], {
      encoding: "utf8",
    });

    assert.equal(readFileSync(output, "utf8"), readFileSync(committedCatalog, "utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("RG02: the offline fixture is the exact XML declared by the committed catalog provenance", () => {
  const declared = /SHA-256 del XML de origen: ([0-9a-f]{64})/.exec(
    readFileSync(committedCatalog, "utf8"),
  )?.[1];
  const actual = createHash("sha256").update(readFileSync(fixture)).digest("hex");

  assert.ok(declared, "the committed catalog must declare the source XML SHA-256");
  assert.equal(actual, declared);
});
