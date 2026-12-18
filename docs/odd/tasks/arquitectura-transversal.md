# Arquitectura transversal — `docs/**`

Documento de sesión de la tarea T2 del plan maestro `odd/tasks/erp-modular.md`: dejar escritas, con
decisiones cerradas, las convenciones que todo adaptador y el host deben cumplir antes de que exista
el primer motor nuevo. Estado: plan detallado, sin código; es documentación.

## Cómo retomar

- Tarea **T2** · Specs **S12, S15** · Fase 1 · sin dependencias.
- Superficie de edición: `docs/**` (documentos nuevos; `docs/engineering-standard.md` solo se toca para
  agregar enlaces si hace falta). No crea paquetes de infraestructura ni migraciones reales.
- Leer este documento completo hasta `## Log`. Cada documento se escribe en un commit propio.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm lint`, `pnpm format:check` (el Markdown no lo formatea Prettier, pero los comandos del
  repo se corren igual).

## Specs

- **S12** — Tenant y RLS:
  > "Ese contexto debe provenir de una identidad autenticada y autorizada, no directamente de un
  > parámetro confiado del frontend. Y RLS debe aplicarse correctamente incluso cuando se reutilizan
  > conexiones del pool."

- **S15** — Multiempresa y contratos de suscripción desde la primera fase:
  > "Diseñaría el aislamiento multiempresa y los contratos de suscripción desde la primera fase,
  > aunque dejaría la implementación comercial completa de los planes para la última."

## Decisiones heredadas del plan maestro

- **D2** — Empresa como ámbito del adaptador; `CompanyScope` desde la sesión autenticada de Identity; `SET
  LOCAL` por transacción; RLS `ENABLE` + `FORCE` + `WITH CHECK`; `companyId` nunca en DTOs de negocio;
  `actorId` opaco para auditoría; Identity conserva contratos globales.
- **D4** — Outbox/Inbox y coordinador persistente del host; efectos escritos en la transacción del
  hecho; consumidores idempotentes.
- **D14** — SaaS es del host y no se mezcla con la facturación comercial.
- **D16** — Superficie única `docs/**`.
- **D17** — Migraciones versionadas y verificación.

## Entregables y diseño cerrado

### 1. `docs/multiempresa.md` — tenant context y RLS

- El host resuelve `CompanyScope { companyId, actorId? }` desde la sesión autenticada de Identity y lo
  entrega al adaptador; nunca se toma un `companyId` de un parámetro confiado del frontend.
- El adaptador se construye con ese ámbito; todo acceso a datos ocurre dentro de una unidad de trabajo
  que, al abrir la transacción y sobre la conexión ya tomada del pool, ejecuta
  `SELECT set_config('app.current_company', $1, true)` (transacción-local: al terminar no queda
  residuo en la conexión reutilizada).
- Toda tabla de negocio: `company_id text not null`; claves, índices y únicos lo incluyen; RLS con
  `ENABLE` + `FORCE ROW LEVEL SECURITY` y política `USING` **y** `WITH CHECK` contra
  `current_setting('app.current_company', true)`; el rol de la aplicación no es owner ni
  `BYPASSRLS`.
- Excepción declarada: las tablas globales de Identity (usuarios, compañías, membresías entre
  empresas) usan sus propios contratos.
- Tests obligatorios que el documento exige a cada adaptador: dos empresas sembradas, lecturas y
  escrituras cruzadas denegadas, alternancia de empresas sobre una misma conexión del pool, y trabajo
  de background con su tenant en el job.

### 2. `docs/outbox-inbox.md` — outbox/inbox durable

- Entrega **al menos una vez**, sin broker; la tabla de outbox vive en el schema del productor (el
  primero es Billing) y la fila se escribe en la misma transacción que el hecho.
- Columnas mínimas: `id`, `company_id`, `topic`, `aggregate_id`, `payload jsonb` con
  `payloadVersion`, `idempotency_key`, `status` (`pending | processing | done | failed`), `attempts`,
  `available_at`, `locked_by`, `locked_until`, `last_error`, timestamps.
- El coordinador persistente del host reclama con `FOR UPDATE SKIP LOCKED` + lease (`locked_until`
  vence si el proceso muere), respeta el tenant de la fila, reintenta con backoff exponencial y manda
  a `failed` tras el máximo configurable (requeue manual).
- No hay orden global garantizado; cada consumidor es idempotente con tabla inbox
  `(company_id, consumer, message_id)` escrita en la misma transacción que su efecto.
- El productor no espera al consumidor; nunca se borra la fila de outbox antes de `done`.

### 3. `docs/idempotencia.md` — claves idempotentes

- Tabla `(scope, operation, key)` con `scope` = empresa (o ledger en Contabilidad),
  `request_fingerprint` textual canónico y `result_ref`/resultado serializado; la fila se escribe en la
  misma transacción que el efecto.
- Misma clave + mismo fingerprint devuelve el mismo resultado sin re-ejecutar; misma clave +
  fingerprint distinto falla con `IDEMPOTENCY_KEY_CONFLICT`; si la transacción falla no queda registro.
- Operaciones obligatorias: emitir comprobante, postear asiento, consumir reserva/registrar
  movimiento y crear garantía desde outbox.

### 4. `docs/migraciones.md` — migraciones versionadas

- Cada paquete `*-postgres` versiona su schema con archivos SQL
  `NNNN_nombre.up.sql` / `NNNN_nombre.down.sql` (o el equivalente que fije el repo), una tabla de
  versiones por schema, el schema SQL siempre en el repo y un runner idempotente.
- Prohibido `DROP SCHEMA` en el camino productivo; el schema de tests se crea desde cero con las
  mismas migraciones. Las migraciones son responsabilidad del adaptador que las posee, no del host.

### 5. `docs/saas-contracts.md` — contratos SaaS de fase 1

- Entidades: `Plan` (features + límites), `Subscription` (empresa, plan, estado, vigencia), `Feature`
  (clave y descripción), `Entitlement` (features efectivas + límites resueltos por empresa, con
  override opcional), `UsageLimit` y `UsageRecord` (métrica, período, consumido),
  `TenantConfiguration` (configuración operativa por empresa: país fiscal, moneda, zona horaria; la
  resuelve el host, los motores no la leen) y `Provisioning` (pasos idempotentes de alta: empresa en
  Identity, membresía owner, settings y semillas por dominio; estados
  `active | suspended | cancelled`).
- Contrato de consumo:
  `puede(company, permission) = tienePermiso(company, permission) AND entitlementHabilitado`;
  Identity recibe el cupo de plazas por su `SeatLimitReader`; los motores nunca conocen planes,
  suscripciones ni proveedores de pago.
- Sin implementación y sin proveedor de pagos.

## Tasks

- **T2.1** · S12 · worker · `docs(architecture): define tenant context and row level security` —
  `docs/multiempresa.md` con el contrato completo y los tests obligatorios.
- **T2.2** · S12 · worker · `docs(architecture): define durable outbox, inbox and idempotency` —
  `docs/outbox-inbox.md` y `docs/idempotencia.md` enlazados.
- **T2.3** · S15 · worker · `docs(architecture): define versioned postgres migrations` —
  `docs/migraciones.md` con formato de archivos, runner y regla de no `DROP SCHEMA`.
- **T2.4** · S15 · worker · `docs(architecture): define saas contracts and provisioning` —
  `docs/saas-contracts.md` con entidades, contrato de consumo, cupos y provisioning; sin
  implementación.

## Verificación

- Revisión de `pnpm lint` y `pnpm format:check`.
- Coherencia textual con las `D` del plan maestro y con `engines/*/AGENTS.md`; cada documento enlaza
  a los otros cuando comparte concepto (tenant/outbox/idempotencia/migraciones).
- Sin código, paquetes nuevos ni migraciones reales en esta tarea.

## Abiertos

- No hay decisiones de producto abiertas para T2. El catálogo inicial de planes y features es de la
  fase 6 (T11).

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno; el texto completo y las decisiones de arquitectura
  están en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
