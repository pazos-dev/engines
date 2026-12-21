# @pazos-dev/billing-postgres

Adaptador PostgreSQL del motor comercial Billing: schema `billing` con migraciones versionadas, RLS
forzada, repositorios, consultas y Unit of Work. Usa `@pazos-dev/billing-core` y `@pazos-dev/money`.

En T5.1 el paquete sólo deja el scaffold publicable: el barril de `src/index.ts` no expone todavía
símbolos y `tests/public-api.test.mjs` fija esa superficie vacía. Schema, migraciones, RLS y
repositorios se agregan en las tasks T5.2+ del [plan](../../odd/tasks/billing.md).

El contrato completo, el esquema previsto y las decisiones aprobadas están en la
[README del motor](../../README.md).
