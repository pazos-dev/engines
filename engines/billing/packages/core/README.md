# @pazos-dev/billing-core

Núcleo embebible del motor comercial Billing: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. Todo importe, tasa y reparto usa `@pazos-dev/money`.

En T5.1 el paquete sólo deja el scaffold publicable: el barril de `src/index.ts` no expone todavía
símbolos y `tests/public-api.test.mjs` fija esa superficie vacía. Dominio, comandos, consultas y
puertos se agregan en las tasks T5.2+ del [plan](../../odd/tasks/billing.md).

El contrato completo, las decisiones aprobadas y los módulos previstos están en la
[README del motor](../../README.md).
