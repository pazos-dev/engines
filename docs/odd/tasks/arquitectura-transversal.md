# Arquitectura transversal — `docs/**`

Documento de sesión de la tarea T2 del plan maestro `odd/tasks/erp-modular.md`: dejar escritas, con
decisiones cerradas, las convenciones que todo adaptador y el host deben cumplir antes de que exista
el primer motor nuevo. Estado: plan detallado, sin código; es documentación.

## Cómo retomar

- Tarea **T2** · Specs **S12, S15** · Fase 1 · sin dependencias.
- Superficie de edición: `docs/**` (documentos nuevos; `docs/engineering-standard.md` solo se toca para
  agregar enlaces si hace falta). Excepción declarada: la línea de T2 en el tablero `odd/tasks/estado.md`
  (regla 7 del tablero) y el issue espejo [#58](https://github.com/pazos-dev/engines/issues/58). No crea
  paquetes de infraestructura ni migraciones reales.
- Leer este documento completo hasta `## Log`. Cada documento se escribe en un commit propio sobre la
  rama `docs/arquitectura-transversal`; el cierre es una PR a `main`, nunca commits directos a `main`.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm lint`, `pnpm format:check` (el Markdown no lo formatea Prettier, pero los comandos del
  repo se corren igual). Los gates no prueban la arquitectura; los mecanismos se verifican con los
  tests obligatorios que cada documento exige cuando el adaptador los implemente.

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

**Precisiones de la revisión del 2026-12-18** (ver `## Log`, L2), que refinan D2, D4 y D17 sin
contradecirlas: FK compuestas por empresa, ciclo de vida del adaptador, rol dedicado del coordinador
para RLS, entregas por consumidor y `claim_id`, protocolo concurrente de idempotencia, checksum y
bloqueo de migraciones con `down` opcional, y `Tenant` separado de `Company` en el contrato SaaS.

## Entregables y diseño cerrado

### 1. `docs/multiempresa.md` — tenant context y RLS

- El host resuelve `CompanyScope { companyId, actorId? }` desde la sesión autenticada de Identity y lo
  entrega al adaptador; nunca se toma un `companyId` de un parámetro confiado del frontend.
- **Ciclo de vida del adaptador**: el pool es uno y se comparte por proceso; el adaptador (o su unidad
  de trabajo) se construye con el `CompanyScope` de la operación y no se reutiliza como singleton entre
  empresas. El contexto de empresa vive solo dentro de la unidad de trabajo.
- Todo acceso a datos ocurre dentro de una unidad de trabajo que, al abrir la transacción y sobre la
  conexión ya tomada del pool, fija el ámbito transacción-local con la variable `app.company_id` que ya
  usan Inventory y Catalog: `SELECT set_config('app.company_id', $1, true)` o
  `SET LOCAL app.company_id = '<companyId>'` (en `REPEATABLE READ` conviene `SET LOCAL`, que no toma
  snapshot; transacción-local: al terminar no queda residuo en la conexión reutilizada, ni tras commit
  ni tras rollback). Nunca se configura `app.company_id` a nivel de sesión. Sin ámbito fijado,
  `current_setting('app.company_id', true)` es NULL o vacío y la política deniega por defecto.
- Toda tabla de negocio: `company_id text not null`; claves primarias y restricciones de unicidad
  incluyen `company_id`; las relaciones entre tablas de negocio usan FK compuestas
  `(company_id, x_id) REFERENCES padre (company_id, id)` para impedir referencias cruzadas entre
  empresas (la verificación de integridad referencial de PostgreSQL no está sujeta a RLS); los índices
  que exigen las constraints incluyen `company_id`, y el resto de los índices se decide por consulta y
  benchmark, sin regla de que todos lideren con `company_id`.
- RLS con `ENABLE` + `FORCE ROW LEVEL SECURITY` y política `USING` **y** `WITH CHECK` contra
  `current_setting('app.company_id', true)`; el rol de la aplicación no es owner ni `BYPASSRLS`.
- Excepción declarada: las tablas globales de Identity (usuarios, compañías, membresías entre
  empresas) usan sus propios contratos.
- **Acceso entre empresas**: solo el rol dedicado del coordinador de outbox, con grants limitados a las
  tablas de outbox y una política permisiva dirigida a ese rol (`TO <rol_coordinador>`), nunca
  `BYPASSRLS` y sin tocar los permisos del rol de la aplicación. Ver `docs/outbox-inbox.md`.
- Tests obligatorios que el documento exige a cada adaptador, todos con el rol real de la aplicación
  (no superusuario ni owner):
  - dos empresas sembradas: lecturas y escrituras cruzadas denegadas;
  - consulta sin contexto de empresa: denegada por defecto;
  - alternancia de empresas sobre una misma conexión del pool;
  - alternancia de empresas sobre la misma conexión después de un rollback;
  - insert con `company_id` ajeno: rechazado por `WITH CHECK`;
  - relación cruzada entre empresas: rechazada por la FK compuesta;
  - trabajo de background con su tenant en el job.
- RLS es defensa en profundidad: no reemplaza la autorización ni la prevención de inyección SQL.

### 2. `docs/outbox-inbox.md` — outbox/inbox durable

- Entrega **al menos una vez**, sin broker; la tabla de outbox vive en el schema del productor (el
  primero es Billing) y la fila se escribe en la misma transacción que el hecho.
- Columnas mínimas de `outbox_message`: `producer`, `id`, `company_id`, `topic`, `aggregate_id`,
  `payload jsonb` con `payloadVersion`, `idempotency_key` (identifica el hecho, no el documento; único
  por `(company_id, topic, idempotency_key)`), `status` (`pending | processing | done | failed`) y
  timestamps. Los campos de reclamación viven solo en las entregas.
- **Entregas por consumidor y enrutamiento del host**: el productor declara solo el topic; el host es
  dueño del enrutamiento `topic → consumidores` y el coordinador reparte cada mensaje `pending` una
  sola vez creando `outbox_delivery (company_id, producer, message_id, consumer, status, attempts,
  available_at, locked_by, locked_until, claim_id, last_error, timestamps)`. El estado `done` de la
  fila de outbox se alcanza solo cuando todas sus entregas están `done`, recalculado con la fila padre
  bloqueada para que finalizaciones simultáneas no se pisen; el fallo de un consumidor no bloquea a
  los demás y se reintenta por separado.
- El coordinador persistente del host reclama entregas con `FOR UPDATE SKIP LOCKED` + lease
  (`locked_until` vence si el proceso muere). Cada reclamación tiene un `claim_id` único; el worker
  renueva el lease mientras trabaja y toda actualización de estado se condiciona a `claim_id` y lease
  vigente (si perdió la reclamación, no marca `done`). Reintenta con backoff exponencial y manda a
  `failed` tras el máximo configurable (requeue manual); `attempts` se incrementa al reclamar, así que
  las muertes de worker con lease vencido también cuentan para el máximo.
- **Coordinador y RLS**: el coordinador conecta con el rol dedicado (solo grants sobre las tablas de
  outbox y política permisiva para ese rol, nunca `BYPASSRLS`). Lee `company_id` de la fila, arma el
  `CompanyScope` de la fila y se lo entrega al adaptador consumidor, que abre su transacción con
  `app.company_id` para esa empresa; un consumidor nunca procesa una fila de otra empresa.
- No hay orden global garantizado; cada consumidor es idempotente con tabla inbox
  `(company_id, producer, consumer, message_id)` escrita en la misma transacción que su efecto.
- El productor no espera al consumidor; nunca se borra la fila de outbox antes de `done`.
- **Consistencia entre motores**: el outbox garantiza la persistencia y la entrega, no atomicidad
  entre motores. La política de reintento, compensación o cancelación de un flujo que cruza motores es
  del coordinador de procesos del host y la decide el flujo de negocio (Billing la documenta en T5.4).

### 3. `docs/idempotencia.md` — claves idempotentes

- Tabla `(scope, operation, key)` con `scope` = empresa (o `empresa:ledger` en Contabilidad si el
  ledger es único por empresa), `request_fingerprint` textual canónico, `status` (`in_progress |
  completed`), `result_ref`/resultado serializado, `operation_id` (id permanente del efecto externo),
  `claim_id` (worker que reclama), `claimed_at`, `created_at`, `completed_at`, `expires_at`;
  restricción única `(scope, operation, key)`. La fila se escribe en la misma transacción que el
  efecto.
- **Protocolo concurrente**: la clave se reclama con `INSERT ... ON CONFLICT DO NOTHING` dentro de la
  transacción del efecto (nunca `if (!exists) execute`). Si el primero todavía no commiteó, el
  `INSERT` del segundo espera sobre el índice único; al commit del primero el segundo ve la fila
  `completed`: con el mismo fingerprint devuelve el resultado sin re-ejecutar, con fingerprint
  distinto falla con `IDEMPOTENCY_KEY_CONFLICT`. Si el primero hace rollback no queda registro y el
  segundo ejecuta.
- Misma clave + mismo fingerprint devuelve el mismo resultado sin re-ejecutar; misma clave +
  fingerprint distinto falla con `IDEMPOTENCY_KEY_CONFLICT`; si la transacción falla no queda registro.
  La colisión de clave (`IDEMPOTENCY_KEY_CONFLICT`) es un error distinto y no se confunde con un fallo
  operativo (que hace rollback y permite reintentar).
- Operaciones con efectos externos en dos fases (p. ej. el puerto fiscal): la fila se reclama
  commiteada como `in_progress` con `operation_id` (id permanente del efecto externo, igual en todos
  los reintentos) y `claim_id` (worker que reclama, cambia al recuperar). El sistema externo recibe
  `operation_id`; ante un resultado externo desconocido se reconcilia por consulta antes de
  re-ejecutar (D11). La clave se completa a `completed` en la transacción del efecto condicionada al
  `claim_id` vigente; una clave `in_progress` más vieja que el timeout puede reclamarse conservando
  `operation_id`.
- **Fingerprint canónico**: serialización canónica del request (claves ordenadas, sin espacios,
  formato numérico fijo, UTF-8) y SHA-256 en hexadecimal; el canonicalizador se documenta y se prueba
  que dos serializaciones equivalentes den el mismo hash.
- **Conservación**: los resultados se conservan N días configurables (por defecto 30) con limpieza de
  filas `completed` vencidas; una clave vencida se puede re-ejecutar. Los `in_progress` vencidos se
  liberan.
- Contrato reutilizable, no implementación compartida: cada adaptador implementa su persistencia
  siguiendo el contrato, sin obligar a una librería común.
- Operaciones obligatorias: emitir comprobante, postear asiento, consumir reserva/registrar movimiento
  y crear garantía desde outbox.
- Tests obligatorios: concurrencia real con dos conexiones sobre la misma clave (un solo efecto),
  misma clave y mismo fingerprint devuelve el resultado, fingerprint distinto conflictúa, rollback
  libera la clave, `in_progress` vencido es reintentable.

### 4. `docs/migraciones.md` — migraciones versionadas

- Cada paquete `*-postgres` versiona su schema con archivos SQL `NNNN_nombre.up.sql` y, cuando
  corresponde, `NNNN_nombre.down.sql`. El `down` es opcional: las operaciones destructivas pueden ser
  solo hacia adelante y el documento de la migración define el procedimiento de recuperación (refina
  D17).
- Tabla de versiones por schema `<schema>.schema_migrations (version, name, checksum, applied_at,
  applied_by)`; checksum SHA-256 del archivo verificado en cada corrida: una migración ya aplicada que
  cambió es un error. Las migraciones publicadas no se modifican.
- Bloqueo para impedir ejecución simultánea (`pg_advisory_lock` con clave derivada del schema) y
  runner idempotente que aplica las pendientes en orden. Cada migración corre en una transacción
  cuando PostgreSQL lo permite; las no transaccionales (p. ej. `CREATE INDEX CONCURRENTLY`) declaran
  postcondición, procedimiento de recuperación seguro y verificable y test de fallo y recuperación, y
  el runner no las registra si el efecto es incierto.
- Prohibido `DROP SCHEMA` en el camino productivo; el schema de tests se crea desde cero con las
  mismas migraciones y se agrega un test de actualización desde la versión anterior con datos de
  prueba. El schema SQL vive en el repo. Las migraciones son responsabilidad del adaptador que las
  posee; el host coordina la ejecución sin apropiarse de ellas.

### 5. `docs/saas-contracts.md` — contratos SaaS de fase 1

- **`Tenant` y `Company`**: el `Tenant` es el cliente del SaaS que contrata; la `Company` es la unidad
  operativa, ámbito de los motores y de RLS. La `Subscription` pertenece al `Tenant`; en fase 1 el
  alta crea un `Tenant` con una `Company`, y el contrato deja lugar a un tenant con varias empresas
  (grupo) sin cambiar de entidades.
- Entidades: `Plan` (features + límites), `Subscription` (tenant, plan, estado
  `active | suspended | cancelled`, vigencia), `Feature` (clave y descripción), `Entitlement`
  (features efectivas + límites resueltos por empresa, con override opcional), `UsageLimit` y
  `UsageRecord` (métrica, período, consumido), `TenantConfiguration` (configuración operativa por
  empresa: país fiscal, moneda, zona horaria; la resuelve el host, los motores no la leen) y
  `Provisioning` (pasos idempotentes de alta: tenant y empresa en Identity, membresía owner, settings
  y semillas por dominio; estados `pending | processing | completed | failed`).
- **Cupos atómicos**: la verificación y el registro del consumo van en la misma unidad de trabajo que
  el efecto del motor (transacción compartida D5/D17), con la fila de `UsageRecord`/`Entitlement`
  bloqueada (o `UPDATE` condicional `consumed + n <= limit`): si el motor falla, el rollback revierte
  el consumo; los límites absolutos se liberan al borrar el recurso y los de período no; un replay
  idempotente no vuelve a consumir. Dos solicitudes simultáneas no superan el cupo.
- **Provisioning concurrente**: reclamo atómico con lease, `claim_id`, `attempts` y `locked_until` con
  el mismo patrón del outbox (no un mecanismo nuevo), pasos idempotentes con identificadores
  estables; el máximo de intentos cuenta también las muertes de worker.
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
  `docs/saas-contracts.md` con entidades, contrato de consumo, cupos y provisioning; sin implementación.

## Verificación

- Revisión de `pnpm lint` y `pnpm format:check`.
- Coherencia textual con las `D` del plan maestro y con `engines/*/AGENTS.md`; cada documento enlaza
  a los otros cuando comparte concepto (tenant/outbox/idempotencia/migraciones).
- Sin código, paquetes nuevos ni migraciones reales en esta tarea.
- Los gates no demuestran la corrección de la arquitectura: cada mecanismo se verifica con los tests
  obligatorios del documento cuando el adaptador lo implemente (T3.4, T5.8, T6.1, etc.).

## Abiertos

- No hay decisiones de producto abiertas para T2. El catálogo inicial de planes y features es de la
  fase 6 (T11).

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno; el texto completo y las decisiones de arquitectura
  están en `odd/tasks/erp-modular.md` (`## Log`, L1–L5).
- **L2** — Revisión del plan recibida del dueño (2026-12-18). Correcciones pedidas antes de aprobar T2
  (verbatim):

  | Prioridad | Corrección                                                                                                 |
  | --------- | ---------------------------------------------------------------------------------------------------------- |
  |           | Resolver cómo el coordinador Outbox accede a eventos protegidos por RLS.                                   |
  |           | Garantizar integridad referencial entre registros de la misma empresa.                                     |
  |           | Definir idempotencia frente a solicitudes concurrentes.                                                    |
  |           | Definir entregas a múltiples consumidores y recuperación de fallos parciales.                              |
  |           | Definir el ciclo de vida del contexto de empresa.                                                          |
  |           | Separar estados de Provisioning y suscripción.                                                             |
  |           | Mejorar las convenciones de migraciones.                                                                   |
  |           | Definir la relación entre tenant y empresa.                                                                |
  |           | Aclarar que el tablero odd/tasks/estado.md es una excepción a la restricción de editar únicamente docs/**. |

  Y: "También preferiría que el trabajo terminase en una PR, en lugar de directamente en `main`, ya
  que estos documentos van a gobernar el desarrollo de todos tus motores."

  Resultado: todas aceptadas y plegadas al diseño de arriba; ajustes propios: los índices ordinarios
  no se obligan a liderar con `company_id`, el `down.sql` queda opcional (forward-only documentado) y
  `Tenant` se incorpora al contrato SaaS como documento, sin implementación.
- **L3** — Segunda revisión del dueño sobre la PR #72 (2026-12-18): «Requiere ajustes». Correcciones
  pedidas antes del merge (verbatim): «P1. El contexto multiempresa no coincide con los motores
  existentes», «P2. La idempotencia de operaciones externas puede duplicar efectos», «P3. Los límites
  de la suscripción deben ser atómicos con la operación», «P4. Hay que perfeccionar el contrato
  Outbox/Inbox», «P5. Provisioning necesita garantizar concurrencia», «P6. Migraciones no
  transaccionales». Resultado: las seis plegadas a los documentos en el commit de ajustes; la PR sigue
  abierta hasta la aprobación del dueño.
