# @pazos-dev/valuation-core

Núcleo embebible del motor de valoración y costos Valuation: dominio puro y aplicación CQRS, sin
framework, I/O, reloj ni base de datos. En T7.1 es sólo un scaffold: el barril público todavía no
exporta símbolos de runtime ni contrato de dominio.

- Dependencia autorizada: `@pazos-dev/money` para importes totales (`Money`) y costos
  unitarios/cantidades exactas (`Decimal`) a partir de T7.2.
- La superficie pública (dominio, DTO, puertos, comandos, consultas, eventos y errores) se agrega
  por task según [`odd/tasks/valuation.md`](../../odd/tasks/valuation.md); no se adelanta dominio,
  errores ni puertos en T7.1.

## Tests

`node:test` sobre `dist/` (`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/valuation-core run build
pnpm --filter @pazos-dev/valuation-core run test
```

El hub del motor y los contratos transversales están en el
[README de Valuation](../../README.md).
