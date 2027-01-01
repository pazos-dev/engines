# @pazos-dev/workorder-core

Núcleo embebible del motor de órdenes de trabajo WorkOrder: dominio puro y aplicación CQRS, sin
framework, I/O, reloj ni base de datos.

- `WorkOrderCommands`: abrir ingreso y orden (número correlativo por empresa desde `OT-1000`), agregar
  cosas y líneas, reprogramar el plazo y operar líneas por nombre (iniciar, poner en espera, retomar,
  cancelar, completar, cambiar alcance, cosas, responsables y pasos). El alcance de una línea incluye los
  materiales previstos; `completeLine` solo cierra una línea cuyas ejecuciones ya alcanzan la cantidad.
- `AuthorizationCommands` / `AuthorizationQueries`: autorización o rechazo del cliente por línea y
  revisión, sin importes. La aprobación exige la línea `pending`; el rechazo vale también en
  `authorized`, `in_progress` y `on_hold`, y la deja `cancelled` con su motivo.
- `ExecutionCommands` / `ExecutionQueries`: avances inmutables con `executionId` del host; exigen la
  línea `in_progress`, no superan la cantidad y la dejan `done` al alcanzarla. Se consultan por
  `executionId`.
- `MaterialCommands` / `MaterialQueries`: hechos `used`, `discarded`, `returned` y `rejected` con `factId` del host,
  en cualquier estado de la línea. `returned` (el material volvió) y `rejected` (Inventory rechazó el
  consumo) exigen `reversesFactId`, un `used` o `discarded` de la misma línea, material y unidad, y
  entre los dos no lo superan. `rejected` exige además que ese consumo ya esté publicado. No mueven stock. Cada ejecución guarda `lineRevision` y
  `authorizationId`.
- Mismo `executionId` o `factId` con los mismos datos repite el resultado (con la orden vigente, aunque
  cambie la clave); con otros datos es conflicto.
- Outbox (producer `workorder`, `payloadVersion: 1`), en la misma unidad de trabajo:
  `workorder.execution-recorded` en cada ejecución (`executionId`, `workOrderId`, `lineId`, `quantity`,
  `effectiveAt`, `lineRevision`, `authorizationId`) y `workorder.material-fact-recorded` (`factId`, `workOrderId`, `lineId`, `kind`,
  `materialRef`, `unit`, `quantity`, `recordedAt`, y `reversesFactId` y `origin` si los tiene) una sola vez por hecho: al quedar la línea `done` o
  `cancelled` los pendientes, y enseguida la compensación de un consumo ya publicado. Además `workorder.order-closed` (uno por
  cierre, con el destino de cada cosa), `workorder.order-handed-over` (uno por entrega) y
  `workorder.output-to-stock` (una sola vez por salida enviada a stock, y una por unidad física; después la unidad no cambia de
  destino).
- `NoteCommands` / `NoteQueries`: notas y diagnósticos versionados de una orden, con adjuntos opacos y
  destino opcional (una línea o una cosa). Viven fuera del agregado: no cambian la orden ni su revisión.
  `correctNote` exige `expectedVersion` y crea una versión nueva con el contenido completo (omitir
  `attachmentIds` la deja sin adjuntos); nada se edita ni se borra. El hecho queda en el historial de
  la orden.
- `OutputCommands`: salidas (`addOutput`, o `outputs` al abrir) con tipo (`kind`), etiqueta (`label`),
  descripción, identificadores, atributos, entradas de origen (ninguna si es algo nuevo) y destino
  previsto. Cada entrada también declara el suyo (`plannedDestination`), al abrir o con `addItem`.
  `changePlannedDestination` (con motivo) cambia el previsto y `recordDestination` registra el real de
  cada entrada o salida: `returned_repaired`, `returned_unrepaired`, `to_stock`, `turned_into_parts`,
  `scrap`, `retained_sale`, `retained_abandonment`. El motivo es obligatorio si difiere de lo previsto,
  vuelve sin reparar o alguna línea que trabaja sobre la cosa no terminó. Las órdenes internas no
  devuelven ni retienen.
- `ClosingCommands`: `closeOrder` exige finalización `done` o `cancelled` (sin líneas, un motivo), los
  cronómetros cortados, todas las entradas y salidas con destino y, para lo que queda en el taller (`to_stock`,
  `turned_into_parts`, `retained_*`), una salida que lo tenga como origen. Si después de registrar un
  destino queda trabajo sin terminar sobre la cosa (una línea agregada y cancelada), hay que registrarlo
  de nuevo con motivo, salvo en lo que ya fue a stock. Las entradas y sus reemplazos cierran en el mismo lugar
  ([reglas](../../README.md#una-unidad-un-lugar-s35)). `recordHandover` entrega por
  cosa lo devuelto de una orden de cliente cerrada (`receivedBy`; entrega el actor), una vez por cierre.
  Una salida con `itemIds` declara `replacesItem`: solo un reemplazo saca sus entradas y borra sus
  claves; una parte no. Lo entregado queda afuera hasta `recordReentry` (`things`, `broughtBy`; recibe el actor): sin eso no
  se trabaja sobre ello, no se guarda su clave ni se entrega de nuevo (S35,
  [reglas](../../README.md#reingreso-s35)).
  `reopenOrder` exige motivo y conserva todo; la garantía y el permiso los controla el host. Cerrada, la
  orden solo admite hechos de material (correcciones), notas y lo que indican tiempo y agenda. Reabierta, una línea `done` puede cambiar
  de alcance.
- Retrabajo (S31): `originalOrderId` al abrir liga la orden nueva, de forma inmutable, a una orden
  cerrada de la empresa (si es de cliente, del mismo `partyId`); se filtra por él. La garantía la
  controla el host.
- Plazo (S33): una orden cerrada no está vencida ni tiene `remainingMs`, y los filtros `overdue` y
  `maxRemainingMs` la dejan afuera; al reabrirla el plazo vuelve a contar.
- Encadenado: `origin: { orderId, outputId }` en una entrada o en un hecho material, apuntando a una
  salida existente de otra orden de la empresa. Como **cosa**, una salida entra una sola vez (S34):
  usarla de nuevo en una entrada, de la misma orden o de otra, falla con `OriginAlreadyUsedError`,
  también bajo concurrencia. El reclamo es permanente, aun si la orden que la recibió se cancela: la
  cosa sigue en esa orden y la cadena continúa solo por sus salidas. Como origen de material se repite;
  las cantidades las controla Inventory.
- `TemplateCommands` / `TemplateQueries` (S25): plantillas de trabajo por empresa con nombre y líneas
  (descripción, cantidad, servicio opcional, pasos, materiales previstos y `estimatedMinutes` por
  línea), sin importes. `createTemplate`; `reviseTemplate` (contenido completo, exige
  `expectedVersion`) crea una versión nueva y las anteriores quedan; `retireTemplate` la retira sin
  borrarla: sigue legible y ya no se revisa ni se aplica. Se listan por orden de creación con cursor y
  filtro `retired`, y tienen historial propio (`templateHistory`).
- Aplicar una plantilla: `template: { templateId, version?, lineIds? }` en `openOrder`, o
  `TemplateCommands.applyTemplate` sobre una orden abierta (exige `expectedRevision`). Sin `version`
  copia la vigente; sin `lineIds` los genera el motor (si se dan, uno por línea y en orden). La orden
  copia el contenido, con los pasos sin hacer, y no cambia si la plantilla cambia; cada línea copiada
  informa `template: { templateId, version }` y su `estimatedMinutes`. En órdenes de cliente nacen
  `pending`; en internas, autorizadas. `addLine` no admite declarar ese origen.
- `TimeCommands` / `TimeQueries` (S26): tiempo por técnico (`technicianId` opaco) y línea.
  `startTimer`, `pauseTimer`, `resumeTimer` y `stopTimer` miden con el reloj del backend; un
  cronómetro cortado no se reanuda. `addManualTime` carga un período ya trabajado (`from` < `to`, no
  futuro). `correctTime` (con motivo, solo cargas cortadas) agrega un ajuste con sus períodos, que
  reemplazan a lo que cuenta sin borrar lo medido; una lista vacía anula la carga. Un técnico puede
  tener varios cronómetros a la vez, incluso sobre la misma línea, y las horas se superponen.
  - No son cambios de la orden: no piden ni suben su revisión. Cambiar una carga exige su
    `expectedVersion`. El hecho queda en el historial de la orden.
  - Una línea `done` o `cancelled` no inicia ni reanuda cronómetros; se le puede cargar tiempo a
    mano.
  - Cuando una línea queda `done` o `cancelled` (`recordExecution`, `completeLine`, `cancelLine`,
    `rejectLines`), sus cronómetros corriendo o en pausa se cortan en la misma transacción, con la
    hora del backend y el actor. El historial registra `stop-timer` con `cause: "line-finished"`, y la
    carga cortada se puede corregir. Pausar o poner en espera la línea no los toca.
  - `closeOrder` rechaza (`OpenTimersError`) cronómetros corriendo o en pausa. Cerrada, la orden solo
    admite correcciones; al reabrirla los cortados siguen cortados y se pueden iniciar nuevos.
  - Totales: `orderTime` (orden, por línea y por técnico) y `technicianTime` (todas las órdenes),
    contando lo que corre. `getTimeEntry` y `listTimeEntries` (cursor; filtros `orderId`, `lineId`,
    `technicianId`, `open`).
- `AppointmentCommands` / `AppointmentQueries` (S27): turnos con técnico (`technicianId` opaco),
  `[from, to)` con `from` < `to`, lugar y orden (o una línea suya). `scheduleAppointment`,
  `rescheduleAppointment` (período y, opcional, lugar), `completeAppointment` y `cancelAppointment`
  (con motivo). Realizado y cancelado son finales.
  - Dos turnos no cancelados del mismo técnico no se pisan, en toda la empresa y también bajo
    concurrencia (`OverlappingAppointmentError`); uno termina justo cuando empieza el otro sí se
    admite. Un realizado sigue bloqueando.
  - No son cambios de la orden: no piden ni suben su revisión; cambiar un turno exige su
    `expectedVersion`. El hecho queda en el historial de la orden.
  - `closeOrder` cancela en la misma transacción los turnos programados que todavía no empezaron
    (motivo `the order was closed`). Los ya empezados o pasados quedan programados y, aun con la
    orden cerrada, se pueden marcar realizados o cancelar; no se programan ni reprograman. Reabrir
    no revive los cancelados.
  - Programar no rechaza fechas pasadas y no calcula horarios laborales, feriados ni huecos libres.
  - `getAppointment` y `listAppointments` (cursor, en orden de creación; filtros `orderId`, `lineId`,
    `technicianId`, `status` y el rango `from`/`to`, que incluye los turnos que lo pisan).
- `PreventiveCommands` / `PreventiveQueries` (S28): planes de mantenimiento preventivo por empresa.
  - `createPlan` / `revisePlan` (contenido completo, exige `expectedVersion`) / `deactivatePlan`.
    Un plan es de cliente o interno, sobre una cosa (`subject`, datos de la entrada con su
    `plannedDestination`) o sobre `description` + `place`, opcionalmente con una plantilla
    (`template: { templateId, version? }`, sin `version` copia la vigente al generar), y con
    `promiseAfterMinutes`: la entrega prometida de cada orden generada se cuenta desde que se genera.
    Se valida con las mismas reglas que la orden que va a abrir.
  - `calendar: { startDate, every, unit: "day" | "month", timeZone }`: vence en `startDate` y cada
    `every` días o meses, desde las 00:00 locales de la zona. Los meses conservan el día ancla y caen
    en el último día si el mes es más corto.
  - `usage: { every, unit, startAt? }` (`Decimal`): vence en `startAt + k * every`.
    `recordReading` informa lecturas; una menor que la última se rechaza
    (`UsageReadingBelowLastError`) y una igual se admite. La unidad de un plan no cambia.
  - `generateDue({ idempotencyKey, planId })`: el motor no tiene reloj propio, el host pide generar
    con el reloj inyectado. Abre como mucho una orden, que agrupa todos los vencimientos atrasados de
    calendario y de uso; cada disparador deja su propia ocurrencia apuntando a esa orden (`covered`
    cuenta los suyos). Si los umbrales cruzados superan `Number.MAX_SAFE_INTEGER`, falla
    (`UsageCountOutOfRangeError`) y no consume nada. Sin nada vencido, o con el plan desactivado,
    devuelve listas vacías y no deja historial. Cada vencimiento o umbral cubierto es permanente: no
    se vuelve a generar al repetir el comando, con cualquier clave, ni al revisar el plan. Si la
    plantilla se retiró, falla y no consume nada.
  - `getPlan` y `listPlans` (cursor; filtro `active`) informan `lastReading`, `lastDueDate` y
    `lastThreshold`; `listOccurrences` (cursor) relaciona cada vencimiento con su orden;
    `planHistory` es el historial del plan. La orden generada anota el plan en su historial
    (`generate-preventive`).
- `WorkOrderQueries`: orden por id o número, listado con filtros y cursor, historial de orden e ingreso
  y tiempo esperado.
- Cada comando exige `idempotencyKey` y el `actorId` del `CompanyScope` que arma el host; toda mutación
  de una orden exige `expectedRevision`. Estado, historial y clave quedan en una sola unidad de trabajo.
- El host inyecta el reloj único del backend. `createMemoryWorkOrderStore({ clock })` es el adaptador
  en memoria; PostgreSQL está en `@pazos-dev/workorder-postgres`.
- Dependencia autorizada: `@pazos-dev/money` para las cantidades exactas (`Decimal`). El motor no guarda
  dinero.
- Estados, errores y eventos están en el [README del motor](../../README.md); el plan, en
  [`odd/tasks/workorder.md`](../../odd/tasks/workorder.md).

## Tests

`node:test` sobre `dist/` (`tests/`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-core run test
```

El hub del motor y los contratos transversales están en el
[README de WorkOrder](../../README.md).

## Reconstrucción

`WorkOrder.rehydrate(estado)` reconstruye una orden guardada para un adaptador persistente. Recibe
datos planos (`StoredOrderDto`), los pasa por las mismas entidades y objetos de valor que la creación
y rechaza con `InvalidStoredOrderError` lo que el dominio no podría haber producido.
