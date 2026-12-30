# @pazos-dev/treasury-core

Núcleo embebible del motor de tesorería Treasury: dominio puro y aplicación CQRS, sin framework,
I/O, reloj ni base de datos. En T8.1 es sólo un scaffold: el barril público todavía no exporta
símbolos de runtime ni contrato de dominio.

- Dependencia autorizada: `@pazos-dev/money` para importes (`Money`), tipos de cambio (`ExchangeRate`)
  y montos exactos (`Decimal`) a partir de T8.2.
- La superficie pública (dominio, DTO, puertos, comandos, consultas, eventos y errores) se agrega
  por task según [`odd/tasks/treasury.md`](../../odd/tasks/treasury.md); no se adelanta dominio,
  errores ni puertos en T8.1.

## Tests

`node:test` sobre `dist/` (`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/treasury-core run build
pnpm --filter @pazos-dev/treasury-core run test
```

El hub del motor y los contratos transversales están en el
[README de Treasury](../../README.md).
