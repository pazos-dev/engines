# @pazos-dev/workorder-core

Núcleo embebible del motor de órdenes de trabajo WorkOrder: dominio puro y aplicación CQRS, sin
framework, I/O, reloj ni base de datos. En T9.1 es sólo un scaffold: el barril público todavía no
exporta símbolos de runtime ni contrato de dominio.

- Dependencia autorizada: `@pazos-dev/money` para las cantidades exactas (`Decimal`) de líneas,
  ejecuciones y materiales. El motor no guarda dinero.
- La superficie pública (dominio, DTO, puertos, comandos, consultas, eventos y errores) se agrega
  por task según [`odd/tasks/workorder.md`](../../odd/tasks/workorder.md); no se adelanta dominio,
  errores ni puertos en T9.1.

## Tests

`node:test` sobre `dist/` (`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-core run test
```

El hub del motor y los contratos transversales están en el
[README de WorkOrder](../../README.md).
