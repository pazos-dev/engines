# @pazos-dev/billing-core

Núcleo embebible del motor comercial Billing: dominio puro y aplicación CQRS, sin framework, I/O,
reloj ni base de datos. Todo importe, tasa y reparto usa `@pazos-dev/money`.

En T5.2 el paquete expone el contexto multiempresa y los contratos de los primitivos durables:

- `CompanyScope` (empresa opaca y actor opcional, inmutable) con `CompanyScopeError`.
- `DomainError` / `ApplicationError` como raíces de errores del core.
- `UnitOfWork` acotado por `CompanyScope`.
- Puertos y errores de `IdempotencyStore`, `OutboxStore` e `InboxStore`.

`tests/public-api.test.mjs` fija la superficie pública. Los comandos y consultas comerciales llegan
en las tasks T5.3+ del [plan](../../odd/tasks/billing.md).

El contrato completo, las decisiones aprobadas y los módulos previstos están en la
[README del motor](../../README.md).
