# @pazos-dev/warranty-core

Núcleo embebible del motor de garantías Warranty: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. En T10.1 es sólo un scaffold: el barril público todavía no exporta símbolos
de runtime ni contrato de dominio.

- Dependencia autorizada: `@pazos-dev/money` para cantidades exactas (`Decimal`) a partir de T10.2.
- La superficie pública (dominio, DTO, puertos, comandos, consultas, eventos y errores) se agrega
  por task según [`odd/tasks/warranty.md`](../../odd/tasks/warranty.md); no se adelanta dominio,
  errores ni puertos en T10.1.

## Tests

`node:test` sobre `dist/` (`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/warranty-core run build
pnpm --filter @pazos-dev/warranty-core run test
```

El hub del motor y los contratos transversales están en el
[README de Warranty](../../README.md).
