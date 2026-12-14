import assert from "node:assert/strict";
import test from "node:test";

import { Slug, SlugError } from "../../dist/index.js";

test("a slug is derived from a company name without accents, case or punctuation", () => {
  assert.equal(Slug.fromName("Mi Estudio Contable").value, "mi-estudio-contable");
  assert.equal(Slug.fromName("  Ñandú & Cía.  ").value, "nandu-cia");
  assert.equal(Slug.fromName("Estudio  2026").value, "estudio-2026");
});

test("a name without anything usable has no slug", () => {
  for (const name of ["", "   ", "!!!", "—-—"]) {
    assert.throws(
      () => Slug.fromName(name),
      (error) => {
        assert.ok(error instanceof SlugError);
        assert.equal(error.name, "InvalidSlugError");
        return true;
      },
    );
  }
});

test("an explicit slug is accepted only in its own shape", () => {
  assert.equal(new Slug("  mi-estudio ").value, "mi-estudio");

  for (const value of ["Mi-Estudio", "mi estudio", "-mi", "mi-", "mi--estudio", "mi_estudio"]) {
    assert.throws(
      () => new Slug(value),
      (error) => {
        assert.equal(error.name, "InvalidSlugError");
        return true;
      },
    );
  }
});

test("a slug longer than the limit is rejected", () => {
  assert.throws(
    () => new Slug("a".repeat(64)),
    (error) => {
      assert.equal(error.name, "SlugTooLongError");
      return true;
    },
  );
});

test("every name the company accepts derives a valid slug", () => {
  const manyWords = Array.from({ length: 70 }, (_, index) => `pal${index}`).join(" ");
  const slug = Slug.fromName(manyWords);

  assert.ok(slug.value.length <= 63);
  assert.match(slug.value, /^pal0-pal1/);
  assert.ok(!slug.value.endsWith("-"));
});

test("a single long token is hard-cut to the slug limit", () => {
  assert.equal(Slug.fromName("x".repeat(100)).value, "x".repeat(63));
});

test("a name whose slug fits is not truncated", () => {
  const thirtyTwoWords = Array.from({ length: 32 }, () => "a").join(" ");

  assert.equal(Slug.fromName(thirtyTwoWords).value.length, 63);
});
