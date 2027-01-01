# @pazos-dev/treasury-postgres

Adaptador PostgreSQL del motor de tesorería Treasury: schema `treasury` con migraciones versionadas,
RLS forzada por empresa, sesión/UoW transaccional compartida y repositorios que implementan los
puertos de `@pazos-dev/treasury-core`. Usa `@pazos-dev/treasury-core` y `pg`; no importa el paquete
de otro motor.

## Superficie

`TreasuryDb.connect(config, options)` / `TreasuryDb.fromSession(session, options)` exponen:

- `session`: `PgSession` con transacciones acotadas por `CompanyScope` (`app.company_id`
  transaccional con `set_config(..., true)`). Las transacciones anidadas con la misma empresa y el
  mismo modo se unen a la exterior; cambiar de empresa por dentro falla con
  `CompanyScopeMismatchError` y cruzar lectura (`readTransaction`/`runRead`) y escritura
  (`transaction`/`run`) falla con `TransactionModeConflictError`. Una conexión reutilizada del pool no
  conserva el ámbito después de commit o rollback, y una tarea asíncrona que sobrevive a su
  transacción recibe `TransactionClosedError` al consultar o abrir otra desde ese contexto.
- `unitOfWork`: `PgUnitOfWork` que implementa `SettlementUnitOfWork` y entrega una
  `SettlementTransaction` con repositorios de cuentas, pagos, cobros, imputaciones, anulaciones,
  conciliaciones, claves idempotentes, outbox, `clock` e `idGenerator`. El host puede pasar reloj y
  generador deterministas en `options`.
- `close()`: cierra el pool propio cuando se creó con `connect`.

También exporta `loadTreasuryMigrations`, `runTreasuryMigrations`,
`rollbackLastTreasuryMigration`, `TreasuryMigrationError`, `TreasuryPostgresError`,
`encodeMinorUnits`/`decodeMinorUnits` y `encodeDecimal`/`decodeDecimal`.

Los importes se guardan como `BIGINT` de unidades menores y las monedas como código + escala; los
tipos de cambio congelados usan `NUMERIC` validado contra `Decimal` del kernel; las fechas de
calendario usan `DATE` y los instantes `TIMESTAMPTZ`. Las entidades se rehidratan construyéndolas de
nuevo, nunca con casts.

## Schema y migraciones

Las migraciones viven en `migrations/NNNN_nombre.{up,down}.sql` y se aplican con bloqueo consultivo,
checksum SHA-256 y registro en `treasury.schema_migrations` (`docs/migraciones.md`):

| Versión | Nombre | Contenido |
| --- | --- | --- |
| `0001` | `init` | `accounts`, `payments`, `receipts`, `allocations`, `cancellations`, `reconciliations`, `idempotency_keys` y `outbox_message` con PK/unique/FK compuestas por `company_id`, checks de estados/importes/monedas, triggers de inmutabilidad y tope de imputación, y RLS `ENABLE` + `FORCE` |
| `0002` | `derived_balance_view` | función `treasury.derived_balance_minor` y vista `treasury.derived_balances` del saldo derivado (DT5), sin tabla de saldo |

- **Concurrencia de imputaciones**: el repositorio bloquea la fila del pago/cobro (`FOR UPDATE`) y
  toma bloqueos consultivos por origen y obligación en orden determinista antes de validar; la base
  repite el cálculo en el trigger `allocations_enforce_limits` como última barrera, incluso para
  escrituras directas concurrentes. Las anulaciones y conciliaciones tienen unique por objetivo para
  impedir duplicados bajo carrera.
- **Idempotencia**: `treasury.idempotency_keys` sigue `docs/idempotencia.md`
  (`INSERT ... ON CONFLICT DO NOTHING` + resolución por fingerprint dentro de la transacción del
  efecto; `complete` condicional a `claim_id`).
- **Outbox**: `treasury.outbox_message` guarda `payload` JSONB con `payloadVersion` entero positivo
  obligatorio y único por `(company_id, topic, idempotency_key)`; se escribe en la misma transacción
  del hecho (DT6).
- **Saldo derivado (DT5)**: `treasury.derived_balances` expone por obligación la foto persistida en
  las imputaciones menos las imputaciones activas (no anuladas). Como las notas son propiedad de
  Billing, la función `treasury.derived_balance_minor(company, obligation, amount, noteAmounts)`
  recibe las notas para aplicar la misma regla del core sin duplicar esa verdad en Treasury. La vista
  usa `security_invoker = true` para respetar RLS.

## RLS y multiempresa

Todas las tablas de negocio tienen `company_id NOT NULL`, claves y FKs compuestas por empresa y
política `tenant_isolation` con `USING`/`WITH CHECK` contra `current_setting('app.company_id', true)`.
Sin ámbito fijado, las lecturas devuelven cero filas y las escrituras se rechazan. Las migraciones
corren con un rol owner; el rol de aplicación no es owner ni tiene `BYPASSRLS` y sólo recibe
`SELECT`/`INSERT`/`UPDATE`/`DELETE` sobre su schema (`docs/multiempresa.md`). El rol dedicado
`erp_outbox_coordinator` existe sin privilegios ni `BYPASSRLS` y tiene una política permisiva sólo
sobre `treasury.outbox_message`.

## Tests

Corren contra PostgreSQL real con el rol de aplicación:

```bash
pnpm --filter @pazos-dev/treasury-core run build
pnpm --filter @pazos-dev/treasury-postgres run build
pnpm --filter @pazos-dev/treasury-postgres run test
```

Con `TREASURY_TEST_DATABASE_URL` usan ese servidor sólo como administrador para crear una base
temporal `treasury_test_*`; sin la variable levantan un clúster descartable en `tmpdir` con un puerto
libre (requiere `initdb` y `pg_ctl` en el `PATH`). La base temporal y el rol de aplicación único se
eliminan al terminar. La suite es serial (`--test-concurrency=1`) porque cada archivo parte el schema
`treasury` desde cero.

Cubre: migraciones up/down/checksum/rollback y bloqueo; RLS (sin contexto, empresas cruzadas,
conexión reutilizada, rollback, FK cruzada, rol real y coordinador); paridad entre el adaptador en
memoria y PostgreSQL; concurrencia de imputaciones, idempotencia y conciliación; outbox atómico;
idempotencia replay/conflicto; vista de saldo derivado; y superficie pública del paquete.
El hub del motor está en el [README de Treasury](../../README.md).
