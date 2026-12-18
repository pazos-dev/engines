# money

Responsabilidad: adaptar el dominio de Contabilidad al kernel monetario compartido `@pazos-dev/money`
(`packages/money`), que es la única implementación de la aritmética monetaria del monorepo.
Especificación desde la raíz: `docs/specs/money.md`.
Ubicación: `packages/core/src/core/domain/shared/money/`. Es la capa de Contabilidad sobre el kernel, no un
contexto acotado: no tiene agregado propio y no lo posee ningún dominio del negocio. `entries` y la capa de
aplicación lo importan por su barrel.
Estado: implementado y probado. Criterios M01-M15 e IC01-IC14 por `packages/core/tests/domain/shared/money/money.test.mjs`
y `packages/core/tests/domain/shared/money/currency-catalog.test.mjs`; redondeo, factor exacto y reparto (RD01-RD20) por
`packages/core/tests/domain/shared/money/rounding.test.mjs`, con la especificación en `docs/specs/rounding.md`.

Procedencia (T13): la aritmética, la validación y el catálogo viven en `@pazos-dev/money`. Acá quedan los
re-exports directos (`Currency`, `MoneyError`, `RoundingMode`, `DEFAULT_ROUNDING_MODE`, catálogo ISO 4217 y
los DTOs) y adaptadores finos para `Money` y `ExchangeRate`, porque el kernel usa `Decimal` como factor y el
contrato público de Contabilidad usa `MoneyFactor` (con `numerator`/`denominator` y el código estable
`INVALID_FACTOR`). Las pruebas de paridad viven en `packages/core/tests/domain/shared/money/kernel-parity.test.mjs`.

Archivos:

- `index.ts` — barrel público del concepto; el resto de archivos es interno.
- `currency.ts` — re-exporta `Currency` del kernel: objeto de valor inmutable con `code` y `scale`; para un
  código ISO con unidad menor decimal la escala es la oficial y no la elige el llamador, y un código ausente
  del catálogo se acepta como moneda propia con la escala declarada.
- `money.ts` — adaptador fino sobre `Money` del kernel: importe en unidades mínimas `bigint` junto a su
  moneda, con `MoneyFactor` como factor de `multiply` y el resto de la aritmética delegada.
- `factor.ts` — `MoneyFactor`, adaptador local sobre `Decimal` del kernel: `numerator`/`denominator` en
  potencias de diez, tope de 12 decimales y rechazo `INVALID_FACTOR`; nunca pasa por coma flotante.
- `exchange-rate.ts` — adaptador fino sobre `ExchangeRate` del kernel: tasa exacta de una moneda a otra con
  `MoneyFactor` y `ExchangeRateJSON`.
- `rounding-mode.ts` — re-exporta `RoundingMode` (`HALF_UP`, `HALF_EVEN`, `DOWN`) y el modo por defecto,
  `HALF_UP`.
- `currency-catalog.ts` — re-exporta el catálogo ISO 4217 del kernel y `IsoCurrencyEntry`. El generador
  `sync:iso4217` vive en `packages/money`; acá no hay copia ni script duplicado.
- `money-errors.ts` — re-exporta `MoneyError` del kernel y declara la unión local `MoneyErrorCode` con los
  siete códigos estables de Contabilidad (sin `INVALID_DECIMAL`, que el kernel usa para `Decimal` y el
  adaptador traduce a `INVALID_FACTOR`).
- `dto/currency-dto.ts` y `dto/money-dto.ts` — re-exportan `CurrencyJSON` y `MoneyJSON`, las representaciones
  serializadas que cruzan el límite.

La carpeta queda plana, sin `value-objects/`, `types/` ni `errors/`: son valores, un modo de redondeo y su
error, así que esas carpetas no separarían nada y producirían rutas como `value-objects/money.ts`. Sólo `dto/` se mantiene, porque
separa datos de comportamiento y eso sigue siendo cierto en un kernel. Las carpetas por naturaleza son de los
contextos acotados, que sí mezclan agregado, valores, tipos y errores.

Sin dependencias de Node, HTTP, base de datos, framework o aplicación.
No usa coma flotante ni convierte importes por `number`; JSON intercambia `minorUnits` como cadena entera.
El catálogo ya no es una puerta cerrada: fija la escala oficial de los códigos que publica, y un
código ausente se acepta como moneda propia. Por eso una moneda retirada del ISO sigue siendo legible,
con la escala que se persistió: ver la regla 13 en `docs/specs/currency-catalog.md`.
