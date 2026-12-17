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
];

test("API: el paquete publica exactamente su superficie de valores y ningún export default", async () => {
  const barrel = await import("../dist/index.js");

  assert.deepEqual(Object.keys(barrel).toSorted(), expectedValueExports.toSorted());
  assert.ok(!("default" in barrel), "el barril no debe publicar export default");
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
