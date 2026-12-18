# `@pazos-dev/money`

Kernel monetario compartido entre los motores: conceptos y aritmética exacta, sin decisiones de
negocio.

Librería pura e independiente: sin dependencias de ejecución, sin base de datos, sin reloj ni acceso a
red, determinista. Sabe redondear y repartir dinero, pero no decide en qué momento una factura o un
documento necesita redondearse ni cómo distribuir los costos de una compra: esas decisiones pertenecen
a los motores que la consumen. Los importes y factores nunca pasan por `number`.

- Plan, specs y evidencia: [`odd/tasks/money-kernel.md`](./odd/tasks/money-kernel.md)
- Procedencia: extraído del módulo `shared/money` de Contabilidad
  (`engines/contability/packages/core/src/core/domain/shared/money/`) y de sus vectores de prueba.
  Contabilidad adopta este kernel en T13; `MoneyFactor` queda allí como adaptador sobre `Decimal`.

## Uso

El objeto `money` agrupa toda la superficie de valores del kernel para invocarla desde un solo
objeto; los mismos símbolos siguen exportados con nombre desde la raíz del paquete.

```js
import { money } from "@pazos-dev/money";

const uyu = money.Currency.create("UYU", 2);
const total = money.Money.fromDecimal("10.25", uyu).multiply(
  money.Decimal.fromDecimal("0.21"),
  "HALF_UP",
);
total.toDecimal(); // "2.15"
```

Los tipos (`RoundingMode`, `CurrencyJSON`, `MoneyJSON`, `ExchangeRateJSON`, `MoneyErrorCode`,
`IsoCurrencyEntry`) se importan con `import type`: no existen en runtime.

## Superficie pública

Todo se exporta desde el barril raíz; los tipos viven en las declaraciones que emite el build.

### Objeto `money`

`money` es un objeto congelado con toda la superficie de valores: `Currency`, `Decimal`,
`Money`, `ExchangeRate`, `MoneyError`, `DEFAULT_ROUNDING_MODE`, `ISO_4217_PUBLISHED`,
`listIsoCurrencies` y `listIsoCurrenciesWithoutMinorUnit`. Sirve para invocar el kernel desde un
solo objeto: `money.Money.fromDecimal("10.25", money.Currency.create("UYU", 2))`.

### `Currency`

Valor inmutable `{ code, scale }`.

- `Currency.create(code, scale)`: `code` son tres letras mayúsculas `A-Z`; `scale` es un entero
  0..6. Un código ISO 4217 con unidad menor decimal fija la escala oficial (no se elige). Un código
  ISO sin unidad menor decimal se rechaza con su propio motivo. Cualquier otro código bien formado es
  moneda propia y el llamador declara su escala.
- `Currency.fromJSON(value)` / `toJSON()`: `CurrencyJSON { code, scale }`; la reconstrucción
  exige ambos campos y valida las mismas reglas que `create`.
- `equals(other)`: mismo código y misma escala.

### Catálogo ISO 4217

Generado desde la lista oficial por `scripts/sync-iso4217.mjs` (`pnpm --filter @pazos-dev/money run
sync:iso4217`; `--input <archivo.xml>` usa una copia descargada y `--output <archivo.ts>` escribe en
otra ruta). La cabecera del generado lleva la fecha de publicación y el SHA-256 de la fuente como
procedencia, y la regeneración desde el mismo XML sale idéntica byte a byte: lo verifica offline
`tests/catalog-regeneration.test.mjs` con `tests/fixtures/iso4217-list-one.xml`.

- `ISO_4217_PUBLISHED`: fecha de publicación de la lista incorporada.
- `listIsoCurrencies()`: entradas `{ code, scale }` de las monedas ISO con unidad menor decimal,
  ordenadas por código.
- `listIsoCurrenciesWithoutMinorUnit()`: códigos ISO sin unidad menor decimal, ordenados.

### `Decimal`

Decimal exacto inmutable: coeficiente `bigint` y escala 0..12.

- `Decimal.fromDecimal(text)`: patrón estricto; sin espacios, prefijos de signo, ceros a la
  izquierda, exponentes ni comas; máximo 12 decimales. Solo acepta `string` (números y floats se
  rechazan con `INVALID_DECIMAL`).
- `toDecimal()`: literal exacto que conserva la escala de origen (`"0.210"` vuelve `"0.210"`).
- `add(other)` / `subtract(other)`: alinean escalas al máximo; resultado exacto.
- `multiply(other)`: producto exacto; la escala es la suma de escalas, se quitan ceros finales solo
  si hace falta para entrar en el tope de 12 y, si igual no entra, se rechaza con `INVALID_DECIMAL`.
- `divide(other, targetScale, mode?)`: división con un solo redondeo a `targetScale`; divisor cero
  es `DIVISION_BY_ZERO`.
- `round(scale, mode?)`, `negate()`, `compare(other)`, `equals(other)` (por valor: `0.10`
  igual a `0.1`). `coefficient` y `scale` exponen la representación exacta.

### `RoundingMode`

`"HALF_UP" | "HALF_EVEN" | "DOWN"`; `DEFAULT_ROUNDING_MODE = "HALF_UP"`. El redondeo es simétrico
por magnitud y conserva el signo: en empate `HALF_UP` se aleja del cero, `HALF_EVEN` redondea solo
si el cociente truncado es impar y `DOWN` trunca hacia cero. El modo es opcional en las operaciones
con fracción y nunca se deduce de la moneda. El kernel no decide el momento del redondeo de un
documento fiscal: eso es política del motor que lo consume.

### `Money`

Valor inmutable `{ minorUnits: bigint, currency: Currency }`; la escala es siempre
`currency.scale` (no se duplica).

- `Money.fromMinorUnits(value, currency)`.
- `Money.fromDecimal(text, currency)`: estricto; rechaza más decimales que la escala aunque sean
  ceros y cualquier texto inválido.
- `Money.fromJSON(value)` / `toJSON()`: `MoneyJSON { minorUnits: string, currency:
  CurrencyJSON }`; `minorUnits` es un entero canónico en texto, nunca un `number`.
- `add(other)` / `subtract(other)`: misma moneda; si no, `CURRENCY_MISMATCH`.
- `multiply(factor: Decimal, mode?)`: producto exacto y un solo redondeo al final a la escala de la
  moneda receptora; el resultado conserva la moneda del receptor y no convierte entre monedas.
- `divide(divisor: bigint, mode?)`: divisor entero (nunca `Money`); un solo redondeo.
- `allocate(parts | weights)`: partes iguales (entero positivo) o pesos `bigint` positivos, con
  un máximo de 10 000 partes o pesos por reparto (más que eso es `INVALID_MONEY`); mayor residuo
  con empate por orden de entrada; la suma es exacta.
- `compare(other)`, `equals(other)`, `toDecimal()` (cadena con exactamente `currency.scale`
  decimales).

### `ExchangeRate`

Valor inmutable `{ from, to, factor: Decimal }` con factor estrictamente positivo y monedas
distintas. No tiene fecha, fuente ni historial: se elige por operación y se guarda junto a la línea
que la usó.

- `convert(amount: Money, mode?)`: convierte un importe de `from` a `to` con un único redondeo a
  la escala de la moneda destino (modo opcional, `DEFAULT_ROUNDING_MODE` por defecto). Un importe
  que no es `Money` es `INVALID_MONEY`; uno de otra moneda o escala que `from` es
  `CURRENCY_MISMATCH`. Devuelve un `Money` nuevo en `to` y no muta el importe ni la tasa.
  `Money.multiply` sigue manteniendo la moneda y la escala del receptor: no convierte entre monedas.
- `equals(other)` compara por valor y `toJSON()` devuelve `ExchangeRateJSON { from, to, factor }`
  con el factor como texto.

### Serialización

JSON y texto son los únicos bordes. Los importes se serializan como `minorUnits` en texto entero
canónico y los factores como literal decimal; nunca `number`.

### Errores

`MoneyError` extiende `Error` con un `code` estable: `INVALID_CURRENCY`, `INVALID_MONEY`,
`INVALID_DECIMAL`, `CURRENCY_MISMATCH`, `INVALID_FACTOR`, `DIVISION_BY_ZERO`,
`INVALID_ROUNDING_MODE`, `INVALID_EXCHANGE_RATE`. Sus constructores con nombre son métodos
estáticos (`MoneyError.invalidMoney(...)`, `MoneyError.invalidDecimal(...)`, etc.).
`INVALID_FACTOR` se conserva para el adaptador `MoneyFactor` de Contabilidad (T13); el kernel no
exporta `MoneyFactor`.

## Estructura

`src/` agrupa por concepto, con un barril `index.ts` por carpeta y las reglas de validación en
`rules.ts` junto a su value object:

| Carpeta | Contenido |
| --- | --- |
| `src/currency/` | `Currency`, `CurrencyRules`, catálogo ISO 4217 generado y `CurrencyJSON`. |
| `src/decimal/` | `Decimal` y `DecimalRules` (gramática y escala). |
| `src/money/` | `Money`, `MoneyRules` y `MoneyJSON`. |
| `src/exchange-rate/` | `ExchangeRate` y `ExchangeRateRules`. |
| `src/errors/` | `MoneyError` con constructores con nombre y `MoneyErrorCode`. |
| `src/shared/` | Helpers internos: gramática decimal, formato escalado, `RoundingRules` y descripción de valores. |
| `src/kernel.ts` | Objeto congelado `money` que agrupa la superficie pública de valores. |

Las reglas validan y fallan con el error del concepto; los value objects no mutan y los guards de
operando viven dentro de su propia clase para no crear ciclos de imports. El barril raíz
`src/index.ts` es la única superficie pública; los helpers de `shared` y las clases de reglas no se
re-exportan desde la raíz.

## Desarrollo

```sh
pnpm --filter @pazos-dev/money run build      # tsc -p tsconfig.build.json
pnpm --filter @pazos-dev/money run typecheck  # tsc --noEmit
pnpm --filter @pazos-dev/money run test       # node --test sobre tests/*.test.mjs contra dist/
pnpm --filter @pazos-dev/money run sync:iso4217
```

El build va antes de las pruebas: los tests importan la superficie pública desde `dist/index.js`.
Desde la raíz del repositorio los gates son `pnpm check`, `pnpm lint` y `pnpm format:check`.
Las pruebas siguen la convención de `tests/README.md`.
