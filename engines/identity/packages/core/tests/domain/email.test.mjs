import assert from "node:assert/strict";
import test from "node:test";

import { Email, EmailError } from "../../dist/index.js";

test("an email is normalized to trimmed lower case", () => {
  assert.equal(new Email("  Ana.Perez@Example.COM ").value, "ana.perez@example.com");
});

test("two emails that normalize to the same value are equal", () => {
  assert.ok(new Email("A@Example.com").equals(new Email(" a@example.COM ")));
  assert.ok(!new Email("a@example.com").equals(new Email("b@example.com")));
});

test("an email without the shape of an address is rejected", () => {
  for (const value of [
    "",
    "   ",
    "ana",
    "ana@",
    "@example.com",
    "ana@example",
    "an a@example.com",
    "ana@example..com",
    "ana@.example.com",
    ".ana@example.com",
    "ana.@example.com",
  ]) {
    assert.throws(
      () => new Email(value),
      (error) => {
        assert.ok(error instanceof EmailError);
        assert.equal(error.name, "InvalidEmailError");
        return true;
      },
    );
  }
});

test("an email with an internationalized or literal domain is accepted", () => {
  assert.equal(new Email("Ana@München.DE").value, "ana@münchen.de");
  assert.equal(new Email("ana@[127.0.0.1]").value, "ana@[127.0.0.1]");
});

test("an email longer than the address limit is rejected", () => {
  const local = "a".repeat(250);
  assert.throws(
    () => new Email(`${local}@example.com`),
    (error) => {
      assert.equal(error.name, "EmailTooLongError");
      return true;
    },
  );
});
