import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Superficie pública del kernel: el paquete publica un único barril raíz y las pruebas hablan solo con él.
const expectedValueExports = [
  "Currency",
  "DEFAULT_ROUNDING_MODE",
  "Decimal",
  "ExchangeRate",
  "ISO_4217_PUBLISHED",
  "Money",
  "MoneyError",
  "listIsoCurrencies",
  "listIsoCurrenciesWithoutMinorUnit",
  "money",
];

test("API: el paquete publica exactamente su superficie de valores y ningún export default", async () => {
  const barrel = await import("../dist/index.js");

  assert.deepEqual(Object.keys(barrel).toSorted(), expectedValueExports.toSorted());
  assert.ok(!("default" in barrel), "el barril no debe publicar export default");
});

test("API: el objeto money agrupa toda la superficie de valores del kernel", async () => {
  const barrel = await import("../dist/index.js");
  const { money } = barrel;
  const expected = {
    Currency: barrel.Currency,
    DEFAULT_ROUNDING_MODE: barrel.DEFAULT_ROUNDING_MODE,
    Decimal: barrel.Decimal,
    ExchangeRate: barrel.ExchangeRate,
    ISO_4217_PUBLISHED: barrel.ISO_4217_PUBLISHED,
    Money: barrel.Money,
    MoneyError: barrel.MoneyError,
    listIsoCurrencies: barrel.listIsoCurrencies,
    listIsoCurrenciesWithoutMinorUnit: barrel.listIsoCurrenciesWithoutMinorUnit,
  };

  assert.equal(Object.isFrozen(money), true);
  assert.deepEqual(Object.keys(money).toSorted(), Object.keys(expected).toSorted());
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(money[name], value, `money.${name} debe referenciar el export del paquete`);
  }
});

// Un tipo se borra en runtime: se fija contra la declaración que emite el build, donde tiene que estar.
test("API: el barril publica sus tipos en la declaración emitida", () => {
  const declaration = readFileSync(new URL("../dist/index.d.ts", import.meta.url), "utf8");
  const exportedTypes = [...declaration.matchAll(/export type \{([^}]*)\} from/g)].flatMap(
    (match) =>
      match[1]
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
  );

  for (const type of [
    "CurrencyJSON",
    "ExchangeRateJSON",
    "IsoCurrencyEntry",
    "MoneyErrorCode",
    "MoneyJSON",
    "RoundingMode",
  ]) {
    assert.ok(exportedTypes.includes(type), `el barril debe exportar el tipo ${type}`);
  }
});
