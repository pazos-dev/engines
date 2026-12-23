# Billing — schema PostgreSQL y migraciones

El adaptador `@pazos-dev/billing-postgres` persiste todo el estado en el schema `billing` mediante
migraciones SQL versionadas en `packages/postgres/migrations/NNNN_<nombre>.{up,down}.sql`. El runner
(`runBillingMigrations`) toma un lock consultivo (`billing.schema_migrations`), registra versión,
nombre, checksum SHA-256, fecha y responsable en `billing.schema_migrations`, y falla antes de
aplicar nada si un archivo ya aplicado cambió o desapareció. `rollbackLastBillingMigration` revierte
la última migración aplicada y está pensado para desarrollo/tests, no para producción.

## Reglas transversales

- **Aislamiento por empresa**: toda tabla de negocio tiene `company_id` en su PK o en claves
  compuestas/FK, `ENABLE` + `FORCE ROW LEVEL SECURITY` y política `tenant_isolation`
  (`company_id = current_setting('app.company_id', true)`) para `USING` y `WITH CHECK`. Las FKs entre
  tablas son compuestas e incluyen `company_id` para impedir referencias cruzadas entre empresas.
- **Contexto de empresa**: `PgSession.transaction(CompanyScope, work)` abre la transacción, fija
  `set_config('app.company_id', $1, true)` (ámbito transacción) y confirma o revierte. Una
  transacción anidada con el mismo ámbito se une; un ámbito distinto falla con
  `CompanyScopeError.mismatch`. El rol de aplicación debe ser no dueño y sin `BYPASSRLS` (los grants
  los administra el host según `docs/multiempresa.md`).
- **Rol del coordinador de outbox**: `0001_init` crea `erp_outbox_coordinator` (`NOLOGIN`,
  `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`) si no existe; si el rol ya está
  provisionado por el operador no hace falta privilegio de creación. Tiene `USAGE` sobre el schema
  `billing`, `SELECT/INSERT/UPDATE` sobre `outbox_message` y `outbox_delivery`, y políticas
  permisivas `outbox_coordinator` en ambas tablas. No tiene acceso a tablas de negocio ni a
  `inbox_message`.
- **Formato monetario**: importes en `BIGINT` (`Money.minorUnits`) y tasas/cantidades en `NUMERIC`
  (escala 0..12) sin truncamiento; los codecs `encodeMinorUnits`/`decodeMinorUnits` y
  `encodeDecimal`/`decodeDecimal` validan rango exacto contra BigInt/Decimal de JS.

## Migraciones y tablas

| Migración | Tablas / cambios | Notas |
| --- | --- | --- |
| `0001_init` | `idempotency_keys`, `outbox_message`, `outbox_delivery`, `inbox_message` | PK compuesta `(company_id, scope, operation, key)` en idempotencia (`in_progress`/`completed`, fingerprint, `operation_id`, `claim_id`, resultado JSONB, vencimiento 30 días); outbox con unique `(company_id, topic, idempotency_key)`, `payload` JSONB obligado a objeto con `payloadVersion` entero positivo y estados `pending`/`processing`/`done`/`failed`; `outbox_delivery` con FK compuesta al mensaje, estados, `attempts`, `available_at`, `locked_by`/`locked_until`/`claim_id`/`last_error` e índice de claim `outbox_delivery_claim_idx (company_id, consumer, status, available_at)`; inbox con PK `(company_id, producer, consumer, message_id)`. |
| `0002_configuration` | `tax_definitions`, `rounding_policies` | Versiones inmutables por empresa/código con vigencia `[valid_from, valid_until)`, tratamiento de compra `credit`/`cost`, unicidad de vigencia y política de redondeo por tipo de documento. |
| `0003_quotes_sales` | `quotes`, `quote_lines`, `quote_revisions`, `sales`, `sale_lines` | Presupuestos con revisión optimista e historial; ventas con estados y snapshots congelados; unique parcial de `quote_id` por empresa; índices keyset. |
| `0004_purchases` | `purchases`, `purchase_lines` | Compras con documento de proveedor único por ámbito y líneas con snapshots. |
| `0005_invoices_series` | `document_series`, `invoices`, `invoice_lines`, `invoice_line_sources`, `source_line_usage` | Series por empresa/tipo con numeración `internal`/`external`; facturas de venta y compra; fuentes N:M por línea; unique parcial de comprobante de proveedor; consumo acumulado por línea fuente. |
| `0006_invoice_issuance_obligations` | `payment_obligations` | Obligaciones por cobrar/pagar con cuotas e importes; triggers que sostienen inmutabilidad y transiciones válidas. |
| `0007_fulfillment` | `deliveries`, `delivery_lines`, `sale_line_delivery_totals` | Entregas parciales con cheques de cantidad entera positiva, acumulados bloqueados junto a la venta e índices keyset. |
| `0008_goods_receipts` | `goods_receipts`, `goods_receipt_lines`, `purchase_line_receipt_totals` | Recepciones de compra parciales con el mismo patrón de acumulados bloqueados. |
| `0009_returns_notes` | `returns`, `return_lines`, `sale_line_return_totals`, `purchase_line_return_totals`, `notes`, `note_lines`, `invoice_line_credit_totals` | Devoluciones de cliente/proveedor con acumulados; notas de crédito/débito con líneas, snapshots históricos y acumulado de crédito por línea de factura; triggers de inmutabilidad y límites. |
| `0010_posting_jobs` | `accounting_mapping`, `accounting_mapping_accounts`, `posting_jobs`, `posting_job_lines` | Mapeo contable por empresa (cuentas por rol) y jobs de posteo por hecho económico con identidad `fact_id = document_kind || ':' || document_id`, unique por documento, líneas de asiento y triggers de transición; incluye backfill de documentos ya emitidos con la misma identidad. |
| `0011_fiscal_operations` | `fiscal_settings`, `fiscal_operations` | Configuración fiscal por empresa/tipo (default `not-required`) y operaciones fiscales independientes con estados, evidencia JSONB sin secretos, intentos y número externo asignado una sola vez (trigger acotado); backfill `not-required` de emitidos. |
| `0012_warranty_facts` | `delivery_lines`, `goods_receipt_lines`, `return_lines` (columnas/checks) y función `billing.warranty_unit_ids_valid` | Agrega `unit_ids` JSONB con validación de arreglo no vacío, elementos únicos no vacíos y cardinalidad igual a la cantidad; `delivery_lines.line_kind` (`product`/`service`/`manual-service`) con almacén y lotes obligatorios sólo para productos; `0012.down` restaura `warehouse_id NOT NULL` y es utilizable sólo en dev/test sin entregas de servicios. |

## Notas operativas del schema

- `outbox_message` y `outbox_delivery` son la cola durable; `inbox_message` es el registro de
  deduplicación de consumidores. El despacho de entrega vive en el host (ver
  [`operaciones.md`](operaciones.md)); las tablas no borran mensajes por vencimiento.
- La identidad del hecho contable de posteo es compuesta: `factId = <documentKind>:<documentId>`
  (por ejemplo `sale-invoice:inv-1`), construida por `postingFactId` y reforzada por
  `posting_jobs_fact_identity_check` y el unique `(company_id, document_kind, document_id)`. Así una
  factura y una nota con el mismo id no colisionan en `posting_jobs` ni en `posting_job_lines`; las
  claves de outbox y `entryId` usan ese `factId`. La operación fiscal mantiene
  `operationId = documentId` (`billing.fiscal-authorization-requested`); ese contrato asume ids de
  documento únicos por empresa y queda como punto a revisar si se relaja esa convención.
- Los triggers de inmutabilidad/transición son la última línea de defensa de base de datos; la
  validación de dominio ocurre en el core antes de escribir. No se edita SQL directamente: cualquier
  cambio de schema requiere una migración nueva con su `down` y pruebas de upgrade/down.
