# WorkOrder — motor de órdenes de trabajo

Motor multiempresa del ERP modular. Una orden es una **transformación**: recibe cosas (entradas), les
aplica un trabajo (líneas, pasos, materiales, diagnóstico, tiempo y turnos) y devuelve resultados
(salidas). No maneja precios ni cobros, stock, garantías, archivos ni permisos: el host coordina.

| Documento                                          | Contenido                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| Este README                                        | Modelo, estados, superficie pública, errores, eventos, PostgreSQL y roles |
| [`docs/integrator.md`](docs/integrator.md)         | Cómo instanciarlo y usarlo                                                |
| [`docs/host-adapter.md`](docs/host-adapter.md)     | Responsabilidades del host y contratos con otros motores                  |
| [`docs/readiness.md`](docs/readiness.md)           | Evidencia S17–S33, límites y pendientes                                   |
| [`odd/tasks/workorder.md`](odd/tasks/workorder.md) | Specs S17–S33, diseño R1–R8, tasks y Log                                  |

## Paquetes

| Paquete                                                        | Ruta                | Rol                                                                       |
| -------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------- |
| [`@pazos-dev/workorder-core`](packages/core/README.md)         | `packages/core`     | Dominio, aplicación CQRS, puertos y adaptador en memoria                  |
| [`@pazos-dev/workorder-postgres`](packages/postgres/README.md) | `packages/postgres` | Adaptador PostgreSQL: migraciones, RLS, repositorios y entrega del outbox |

Los dos están en `0.1.0`. El core depende solo de `@pazos-dev/money` (cantidades `Decimal`); el
adaptador, del core y de `pg`.

## Modelo

| Concepto           | Qué es                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orden              | De `customer` (`partyId` opaco + snapshot) o `internal`; el tipo no cambia. Número `OT-n` desde 1000, correlativo por empresa, inmutable (puede haber huecos). `revision` para concurrencia |
| Ingreso            | Agrupa órdenes de cliente recibidas juntas                                                                                                                                                  |
| Entrada (item)     | Cosa recibida: `kind`, `label`, identificadores, atributos libres, destino previsto, origen opcional (salida de otra orden). Sin entradas la orden exige descripción y lugar                |
| Línea              | Trabajo: descripción, cantidad `Decimal`, servicio opcional con snapshot, pasos, responsables, materiales previstos, entradas sobre las que trabaja                                         |
| Autorización       | Decisión sobre pares (línea, revisión), sin importes. En internas nace sola                                                                                                                 |
| Ejecución          | Avance inmutable de una línea (`executionId`, cantidad, fecha efectiva, autor, `lineRevision` y `authorizationId` que la cubrían)                                                           |
| Hecho material     | `used`, `discarded`, `returned` o `rejected`, inmutable (`factId`); los dos últimos indican el consumo que revierten (`reversesFactId`)                                                     |
| Salida (output)    | Resultado: `kind`, `label`, descripción, identificadores, atributos, entradas de origen, destino y `replacesItem` (es el equipo o es una parte)                                              |
| Destino            | `returned_repaired`, `returned_unrepaired`, `to_stock`, `turned_into_parts`, `scrap`, `retained_sale`, `retained_abandonment`. Las internas no devuelven ni retienen                        |
| Reingreso          | Lo entregado que volvió: cosas, quién las trajo (`broughtBy`), quién las recibió (actor) e instante. Inmutable                                                                             |
| Nota / diagnóstico | Versionados; corregir crea una versión; adjuntos por id opaco                                                                                                                               |
| Clave del equipo   | Cifrada por puerto del host, una por entrada, fuera del agregado                                                                                                                            |
| Plantilla          | Líneas con pasos, materiales y duración estimada; versionada; la orden copia                                                                                                                |
| Tiempo             | Cronómetro o carga manual por técnico y línea; las correcciones se agregan                                                                                                                  |
| Turno              | Técnico, `[from, to)`, lugar, orden o línea; sin superposición por técnico                                                                                                                  |
| Plan preventivo    | Genera órdenes por calendario y/o uso cuando el host lo pide                                                                                                                                |
| Plazo              | `promisedAt` obligatorio; `remainingMs` se calcula contra el reloj; reprogramar exige motivo                                                                                                |

## Ciclo de vida de la orden

El estado técnico (`technicalStatus`) **se deriva de las líneas y no se guarda**. Con esta
precedencia:

| Líneas                         | Estado        |
| ------------------------------ | ------------- |
| ninguna                        | `open`        |
| todas `cancelled`              | `cancelled`   |
| todas las no canceladas `done` | `done`        |
| alguna `in_progress`           | `in_progress` |
| alguna `on_hold`               | `on_hold`     |
| alguna `done`                  | `in_progress` |
| resto                          | `open`        |

Cierre, entrega, reingreso y reapertura son hechos aparte:

| Paso       | Comando                           | Exige                                                                                                                                                                                                                                                                          |
| ---------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Apertura   | `openOrder`                       | `promisedAt` no anterior a la apertura                                                                                                                                                                                                                                         |
| Cierre     | `closeOrder`                      | Estado `done` o `cancelled` (sin líneas, un motivo); cronómetros cortados; toda entrada y salida con destino; lo que queda en el taller (`to_stock`, `turned_into_parts`, `retained_*`) con una salida que lo tenga de origen. Cancela los turnos programados que no empezaron |
| Entrega    | `recordHandover`                  | Orden de cliente cerrada; solo cosas devueltas; parcial; una vez por cosa y cierre                                                                                                                                                                                             |
| Reapertura | `reopenOrder`                     | Motivo; conserva ejecuciones, entregas, autorizaciones y número                                                                                                                                                                                                                |
| Reingreso  | `recordReentry`                   | Cosas distintas que estén afuera y `broughtBy`; vale con la orden abierta o cerrada. No publica eventos                                                                                                                                                                        |
| Retrabajo  | `openOrder` con `originalOrderId` | Original cerrada de la empresa y del mismo cliente                                                                                                                                                                                                                             |

Cerrada, la orden rechaza cambios de trabajo. Sigue admitiendo hechos materiales, notas, entregas,
`removeSecret`, `readSecret`, `correctTime`, `completeAppointment`, `cancelAppointment` y la
reapertura y `recordReentry`. Una orden cerrada no está vencida ni tiene `remainingMs`.

El motivo de un destino es obligatorio si difiere de lo previsto, si vuelve sin reparar o si alguna
línea que trabaja sobre la cosa no terminó. Una unidad que fue a stock ya no cambia de
destino ([una unidad, un lugar](#una-unidad-un-lugar-s35)).

## Trazabilidad (S36)

- `used` y `discarded` consumen. `returned` es una **devolución física**: el material volvió.
  `rejected` es la compensación de un consumo que **Inventory rechazó**: nunca ocurrió físicamente y
  no hay nada que reponer.
- `returned` y `rejected` exigen `reversesFactId`: un `used` o `discarded` de la misma orden, línea,
  material y unidad. `used` y `discarded` no lo llevan (`InvalidMaterialReversalError`).
- Solo se puede rechazar un consumo **ya publicado** (la línea quedó `done` o `cancelled` después de
  registrarlo): Inventory no puede rechazar lo que no recibió. Antes, `rejected` falla con
  `InvalidMaterialReversalError` y no cambia nada; un consumo mal cargado que todavía no salió se
  compensa con `returned` solo si el material volvió, o se rechaza una vez publicado.
- `returned` sí vale sobre un consumo sin publicar: las dos cosas pasaron. Al publicar la línea salen
  ambos, primero el consumo, y el neto en stock es el correcto; omitirlos borraría hechos reales.
- La compensación de un consumo ya publicado sale enseguida, aunque la línea se haya reabierto y no
  haya vuelto a terminar; lo demás espera a que quede `done` o `cancelled`.
- Lo devuelto más lo rechazado contra un consumo nunca lo supera (`ReturnExceedsConsumptionError`),
  tampoco bajo concurrencia: la orden se bloquea y exige `expectedRevision`.
- Las devoluciones guardadas antes de la migración `0010` no tienen referencia. No cuentan contra un
  consumo en particular; las limita el consumo neto de la línea, que sigue sin poder ser negativo.
  Repetir su `factId` con los mismos datos, sin referencia, sigue devolviendo `replayed`; un hecho
  nuevo la exige.
- Cada ejecución guarda la revisión de alcance de la línea y la autorización que la cubría (en una
  orden interna, la que nació con la revisión). Un replay devuelve la cobertura guardada.

## Reingreso (S35)

Reabrir sirve para correcciones. Una cosa está **afuera** desde que se entrega hasta que se registra
su reingreso. El ciclo se puede repetir y no se borra ninguna entrega.

Toda salida con entradas de origen declara `replacesItem`: `true` si **es el equipo** (lo reemplaza),
`false` si es una **parte o subproducto**. Sin entradas de origen no puede reemplazar nada (se omite o
es `false`).

- Entregar un reemplazo deja afuera también sus entradas y borra sus claves. Reingresarlo las
  devuelve; reingresar una entrada no devuelve la salida.
- Entregar una parte no saca sus entradas ni borra claves.
- Un reemplazo no se entrega mientras alguna de sus entradas esté afuera (`ThingNotReenteredError`),
  aunque sea una salida recién agregada.
- Una entrega nombra cada unidad física una sola vez: una entrada junto con su reemplazo, o dos
  reemplazos de la misma entrada, fallan con `InvalidHandoverError`.

Con una cosa afuera, fallan con `ThingNotReenteredError`:

- Entregarla de nuevo (en el mismo cierre, la misma cosa sigue dando `AlreadyHandedOverError`).
- `setSecret` sobre una entrada afuera.
- `recordDestination` con un destino nuevo dentro del taller (`to_stock`, `turned_into_parts`,
  `scrap`, `retained_*`) sobre la cosa afuera, o sobre una salida que reemplaza a una entrada afuera.
  Registrar una devolución, o repetir el destino que ya tiene, no lo exige.
- Trabajar en una línea cuyos `itemIds` incluyan una entrada afuera: `startLine`, `resumeLine` (si
  vuelve a `in_progress`), `recordExecution`, `completeLine`, `startTimer`, `resumeTimer`.
- Con la orden abierta, un hecho material `used` o `discarded` en esas líneas.
- En una línea sin `itemIds`, lo mismo, pero solo si **nada** queda en el taller: todas las entradas
  y salidas están afuera. Un reemplazo de una entrada afuera tampoco cuenta como presente; una parte o
  una salida sin origen que no se entregó, sí.

No lo exigen: agregar, autorizar, cancelar, poner en espera o cambiar líneas (alcance, entradas,
responsables, pasos y su marca), destinos previstos y salidas, notas, turnos, `pauseTimer`, `stopTimer`,
`addManualTime`, `correctTime`, la reversión de material (`returned`, `rejected`), los consumos que llegan tarde
con la orden **cerrada** (R5) ni `removeSecret`.

## Una unidad, un lugar (S35)

Una **unidad física** son las entradas y las salidas que las reemplazan (`replacesItem: true`); una
salida que reemplaza varias entradas las une en una sola unidad. Cada **parte** o salida sin origen es
otra unidad. Los lugares son: el cliente (`returned_*`), el taller (`to_stock`, `retained_*`),
repuestos (`turned_into_parts`) y descarte (`scrap`).

| Camino                       | Regla                                                                                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cierre                       | Todas las representaciones en el mismo lugar (`PendingDestinationError`) y a lo sumo una salida de la unidad a stock (`OutputAlreadyStockedError`). Se rechaza antes de publicar nada |
| Fue a stock                  | Una salida publicada, o una entrada destinada a stock en un cierre. Desde ahí la unidad no cambia de destino ni de plan, ni recibe otro reemplazo (`OutputAlreadyStockedError`), aun reabierta |
| Entrega                      | Solo cosas devueltas, así que lo que fue a stock no sale por ninguna representación (`NotReturnableError`). Una unidad física, una vez por entrega (`InvalidHandoverError`)          |
| Reingreso                    | Solo de lo entregado: de lo que fue a stock no hay nada afuera (`ThingNotOutError`)                                                                                                 |
| `turned_into_parts`, `scrap` | Lugares propios: nada del reemplazo puede ir a stock ni volver al cliente en el mismo cierre. Sin publicación, se corrigen reabriendo. Lo aprovechado se declara como parte            |
| `retained_*`                 | Queda en el taller: compatible con `to_stock`, no con devolver, repuestos ni descarte. Mientras no vaya a stock, se corrige reabriendo                                              |
| Origen en otra orden         | Una salida entra como cosa una sola vez (S34). Dónde está la cosa de otra orden lo controla el host                                                                                 |

Las salidas no se quitan: con dos reemplazos de una misma unidad, esa unidad ya no puede ir a stock.

## Encadenado

`origin: { orderId, outputId }` apunta a una salida de otra orden de la empresa, desde una entrada o
desde un hecho material.

- **Como cosa, una sola vez (S34).** Usar de nuevo la salida como origen de una entrada (al abrir o con
  `addItem`, en la misma orden o en otra) falla con `OriginAlreadyUsedError`, también bajo
  concurrencia. Plantillas y preventivo no declaran origen: el `subject` de un plan lo ignora.
- **El reclamo no se libera**, aun si la orden que la recibió se cancela sin transformarla: la cosa
  sigue dentro de esa orden, que le registra un destino, y la cadena continúa solo por sus salidas
  (agregar una con la entrada de origen).
- **Como material se repite**: las cantidades las controla Inventory.
- **La disponibilidad es del host.** El motor no comprueba que la orden de origen esté cerrada ni que
  la cosa siga en el taller (sin entregar, o reingresada): eso lo verifica el host antes de encadenar,
  como cosa o como material ([contrato](docs/host-adapter.md#responsabilidades-del-host)).

## Estados de una línea

| Estado        | Pasa a (comando)                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `pending`     | `authorized` (`authorizeLines`), `cancelled` (`cancelLine`, `rejectLines`)                        |
| `authorized`  | `in_progress` (`startLine`), `on_hold` (`holdLine`), `pending` (cambio de alcance), `cancelled`   |
| `in_progress` | `done` (`recordExecution`, `completeLine`), `on_hold`, `pending` (cambio de alcance), `cancelled` |
| `on_hold`     | el estado del que salió (`resumeLine`), `pending`, `cancelled`                                    |
| `done`        | `pending` (`changeLineScope`), solo en una orden reabierta                                        |
| `cancelled`   | ninguno                                                                                           |

- El alcance es servicio, descripción, cantidad, materiales previstos (`changeLineScope`) y las cosas
  sobre las que trabaja (`setLineItems`); cambiarlo sube la revisión de la línea y la devuelve a
  `pending`. Responsables, pasos y consumos no la cambian.
- Las cosas de una línea se comparan como conjunto: repetir las mismas, en cualquier orden, no cambia
  la línea ni su revisión. Agregar, quitar o asignar las primeras sí.
- **Trabajo registrado** en una línea es cualquiera de: cantidad ejecutada, consumo neto de material,
  un paso del checklist marcado, o tiempo: un cronómetro corriendo o en pausa, o una carga cortada
  (cronómetro o manual) que cuente tiempo. Una carga corregida a ningún período no cuenta.
- Una línea con trabajo registrado no cambia de cosas (`InvalidLineTransitionError`): el trabajo sobre
  otra cosa es una línea nueva. Las salidas explícitas quedan auditadas: desmarcar el paso
  (`checkLineStep`), corregir el tiempo cargado por error (`correctTime`, sobre una carga cortada) o
  devolver el consumo. Lo ejecutado no se deshace. Una línea `done` fuera de una orden reabierta da
  `LineRequiresReopeningError`; reabierta tampoco, porque ya se ejecutó.
- Una línea sin cosas abarca toda la orden. Al agregar una cosa (`addItem`), la que ya está
  `authorized`, `on_hold`, `in_progress` o `done`, o tiene trabajo registrado, queda atada a las cosas
  que había, sin cambiar de estado ni de revisión: la autorización cubre lo mismo que antes y la cosa
  nueva necesita su propia línea. Una `pending` o `cancelled` sin trabajo sigue abarcando todo.
- Si la orden no tenía cosas (trabajo en el lugar), no hay a qué atar: la primera cosa es alcance
  nuevo. Las líneas sin trabajo suben de revisión y vuelven a `pending` (las `cancelled` no cambian);
  con trabajo registrado en alguna, se rechaza con `InvalidLineTransitionError`.
- En órdenes internas cada revisión nace `authorized`.
- `done` exige que las ejecuciones alcancen la cantidad; nunca la superan.
- Al quedar `done` o `cancelled` (`recordExecution`, `completeLine`, `cancelLine`, `rejectLines`), sus
  cronómetros corriendo o en pausa se cortan en la misma transacción, con la hora del backend y el
  actor; el historial registra `stop-timer` con `cause: "line-finished"` y el tiempo se puede
  corregir.

## Comandos y consultas

Todas son funciones estáticas `(unitOfWork, scope, input…)`. Los comandos exigen `actorId` en el
`CompanyScope` e `idempotencyKey` (salvo `readSecret`); los que mutan una orden, además
`expectedRevision`.

| Concepto           | Comandos                                                                                                                                                                   | Consultas                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Órdenes e ingresos | `WorkOrderCommands`: `openIntake`, `openOrder`, `addItem`, `addLine`, `reschedule`                                                                                         | `WorkOrderQueries`: `getOrder`, `getOrderByNumber`, `listOrders`, `history`, `intakeHistory`, `waitedTime` |
| Líneas             | `WorkOrderCommands`: `startLine`, `completeLine`, `holdLine`, `resumeLine`, `cancelLine`, `changeLineScope`, `setLineItems`, `assignLine`, `setLineSteps`, `checkLineStep` | (en la orden)                                                                                              |
| Autorizaciones     | `AuthorizationCommands`: `authorizeLines`, `rejectLines`                                                                                                                   | `AuthorizationQueries.listAuthorizations`                                                                  |
| Ejecuciones        | `ExecutionCommands.recordExecution`                                                                                                                                        | `ExecutionQueries`: `getExecution`, `listExecutions`                                                       |
| Materiales         | `MaterialCommands.recordMaterialFact`                                                                                                                                      | `MaterialQueries.listMaterialFacts`                                                                        |
| Notas              | `NoteCommands`: `addNote`, `correctNote`                                                                                                                                   | `NoteQueries`: `getNote`, `listNotes`                                                                      |
| Salidas y destinos | `OutputCommands`: `addOutput`, `changePlannedDestination`, `recordDestination`                                                                                             | (en la orden)                                                                                              |
| Cierre             | `ClosingCommands`: `closeOrder`, `recordHandover`, `recordReentry`, `reopenOrder`                                                                                                         | (en la orden)                                                                                              |
| Clave del equipo   | `SecretCommands`: `setSecret`, `removeSecret`, `readSecret`                                                                                                                | —                                                                                                          |
| Plantillas         | `TemplateCommands`: `createTemplate`, `reviseTemplate`, `retireTemplate`, `applyTemplate`                                                                                  | `TemplateQueries`: `getTemplate`, `listTemplates`, `templateHistory`                                       |
| Tiempo             | `TimeCommands`: `startTimer`, `pauseTimer`, `resumeTimer`, `stopTimer`, `addManualTime`, `correctTime`                                                                     | `TimeQueries`: `getTimeEntry`, `listTimeEntries`, `orderTime`, `technicianTime`                            |
| Turnos             | `AppointmentCommands`: `scheduleAppointment`, `rescheduleAppointment`, `completeAppointment`, `cancelAppointment`                                                          | `AppointmentQueries`: `getAppointment`, `listAppointments`                                                 |
| Preventivo         | `PreventiveCommands`: `createPlan`, `revisePlan`, `deactivatePlan`, `recordReading`, `generateDue`                                                                         | `PreventiveQueries`: `getPlan`, `listPlans`, `listOccurrences`, `planHistory`                              |

Los listados paginados (`listOrders`, `listTemplates`, `listTimeEntries`, `listAppointments`,
`listPlans`, `listOccurrences`) usan cursor opaco: 50 por defecto, 100 como máximo, `total` opcional.

## Puertos

| Puerto                                   | Quién lo implementa              | Nota                                                                                           |
| ---------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `WorkOrderUnitOfWork` (`run`, `runRead`) | Adaptador (memoria o PostgreSQL) | Entrega `WorkOrderTransaction` acotada a la empresa                                            |
| `WorkOrderTransaction`                   | Adaptador                        | Repositorios, `numbers`, `history`, `outbox`, `idempotency`, `secrets`, `clock`, `idGenerator` |
| `Clock` (`now()`)                        | Host                             | Reloj único del backend; obligatorio                                                           |
| `IdGenerator` (`newId()`)                | Host                             | Opcional en los dos adaptadores                                                                |
| `SecretCipher` (`encrypt`, `decrypt`)    | Host                             | Recibe `{ companyId, orderId, itemId }`; se pasa a `setSecret` y `readSecret`                  |

## Errores

Los del **core** extienden `DomainError` (los de aplicación, vía `ApplicationError`) y se distinguen
por `name`; `IdempotencyError`, `OutboxError` y `PaginationError` traen además `code`. Los del
**adaptador PostgreSQL**, `WorkOrderPostgresError` y `WorkOrderMigrationError`, extienden `Error`
directamente (el de migraciones trae `code`): un `instanceof DomainError` no los atrapa.

| Concepto                                        | `name`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ámbito y cliente                                | `InvalidCompanyIdError`, `InvalidActorIdError`, `InvalidCustomerError`, `ActorRequiredError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Orden                                           | `InvalidOrderIdError`, `InvalidOrderNumberError`, `InvalidStoredOrderError`, `InvalidOrderTypeError`, `InvalidOrderCustomerError`, `OrderIntakeMismatchError`, `OrderWithoutItemsError`, `InvalidOrderTextError`, `InvalidOrderActorError`, `InvalidOrderInstantError`, `OrderPromisedBeforeOpeningError`, `OrderReasonError`, `DuplicateOrderItemError`, `UnknownOrderItemError`, `DuplicateOrderLineError`, `UnknownOrderLineError`, `InvalidOrderLineError`, `StaleOrderRevisionError`, `DuplicateOrderOutputError`, `UnknownOrderOutputError`, `InvalidOrderTargetError`, `OrderNotFoundError`, `IntakeNotFoundError`, `OrderNumberImmutableError`, `OrderNumberTakenError`, `IdTakenError`, `InvalidOrderQueryError` |
| Ingreso y entrada                               | `InvalidIntakeError`, `InvalidIntakeReceiptError`, `InvalidItemIdError`, `InvalidItemKindError`, `InvalidItemLabelError`, `InvalidItemIdentifierError`, `InvalidItemAttributeError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Salidas, cierre y entrega                       | `InvalidOutputIdError`, `InvalidOutputError`, `InvalidDestinationError`, `InvalidOutputOriginError`, `DestinationNotAllowedError`, `OutputAlreadyStockedError`, `OrderClosedError`, `OrderNotClosedError`, `OrderNotFinishedError`, `OpenTimersError`, `PendingDestinationError`, `MissingOutputError`, `HandoverNotAllowedError`, `InvalidHandoverError`, `NotReturnableError`, `AlreadyHandedOverError`, `ThingNotReenteredError`, `ThingNotOutError`, `InvalidReentryError`, `OriginalOrderNotFoundError`, `OriginalOrderNotClosedError`, `OriginalOrderMismatchError`, `OriginNotFoundError`, `OriginAlreadyUsedError`                                                                                                                                                                                               |
| Líneas                                          | `InvalidLineIdError`, `InvalidLineDescriptionError`, `InvalidLineQuantityError`, `InvalidLineInstantError`, `InvalidLineServiceError`, `InvalidLineTemplateError`, `InvalidLineScopeError`, `InvalidLineStepError`, `UnknownLineStepError`, `InvalidLineAssigneeError`, `LineReasonError`, `InvalidLineTransitionError`, `LineRequiresReopeningError`, `ExecutionExceedsTargetError`, `TargetNotReachedError`, `TargetBelowExecutedError`                                                                                                                                                                                                                                                                                 |
| Autorización                                    | `InvalidAuthorizationIdError`, `InvalidAuthorizationError`, `InvalidAuthorizationLinesError`, `InvalidAuthorizationInstantError`, `AuthorizationReasonError`, `StaleLineRevisionError`, `InternalOrderDecisionError`, `AuthorizationOrderMismatchError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Ejecuciones y materiales                        | `InvalidExecutionIdError`, `InvalidExecutionError`, `ExecutionFactConflictError`, `InvalidMaterialFactIdError`, `InvalidPlannedMaterialError`, `InvalidMaterialFactError`, `InvalidMaterialReversalError`, `ReturnExceedsConsumptionError`, `UncoveredExecutionError`, `MaterialFactConflictError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Notas                                           | `InvalidNoteIdError`, `InvalidNoteKindError`, `InvalidNoteTargetError`, `InvalidNoteTextError`, `InvalidNoteAttachmentError`, `InvalidNoteActorError`, `InvalidNoteInstantError`, `StaleNoteVersionError`, `NoteNotFoundError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Clave del equipo                                | `InvalidSecretError`, `SecretNotFoundError`, `SecretCipherError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Plantillas                                      | `InvalidTemplateIdError`, `InvalidTemplateNameError`, `InvalidTemplateLinesError`, `InvalidTemplateDurationError`, `InvalidTemplateActorError`, `InvalidTemplateInstantError`, `UnknownTemplateVersionError`, `InvalidTemplateLineIdsError`, `TemplateRetiredError`, `StaleTemplateVersionError`, `TemplateNotFoundError`                                                                                                                                                                                                                                                                                                                                                                                                 |
| Tiempo                                          | `InvalidTimeEntryIdError`, `InvalidTimeEntryError`, `InvalidTimePeriodError`, `InvalidTimeTransitionError`, `TimeEntryNotStoppedError`, `TimeCorrectionReasonError`, `InvalidStoredTimeEntryError`, `LineNotTimeableError`, `StaleTimeEntryVersionError`, `TimeEntryNotFoundError`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Turnos                                          | `InvalidAppointmentIdError`, `InvalidAppointmentError`, `InvalidAppointmentPeriodError`, `AppointmentNotScheduledError`, `AppointmentReasonError`, `OverlappingAppointmentError`, `InvalidStoredAppointmentError`, `StaleAppointmentVersionError`, `AppointmentNotFoundError`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Preventivo                                      | `InvalidPreventivePlanIdError`, `InvalidPreventivePlanNameError`, `InvalidPreventiveTriggerError`, `InvalidCalendarTriggerError`, `InvalidTimeZoneError`, `InvalidUsageTriggerError`, `InvalidPromiseDelayError`, `InvalidUsageReadingError`, `UsageReadingBelowLastError`, `UsageCountOutOfRangeError`, `UsageNotTrackedError`, `UsageUnitChangedError`, `InvalidPreventiveActorError`, `InvalidPreventiveInstantError`, `InactivePreventivePlanError`, `StalePreventivePlanVersionError`, `PreventiveOccurrenceTakenError`, `PreventivePlanNotFoundError`                                                                                                                                                               |
| Idempotencia, outbox y páginas                  | `InvalidIdempotencyKeyError`, `IdempotencyKeyConflictError`, `IdempotencyInProgressError`, `IdempotencyRecordIncompleteError`, `InvalidOutboxPayloadError`, `InvalidOutboxRequestError`, `OutboxDuplicateMessageError`, `InvalidPageLimitError`, `InvalidPageCursorError`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Adaptador PostgreSQL (`WorkOrderPostgresError`) | `CompanyScopeRequiredError`, `CompanyScopeMismatchError`, `InvalidStoredValueError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`WorkOrderMigrationError` trae `code`: `MIGRATION_CHECKSUM_MISMATCH`, `MIGRATION_MISSING`,
`MIGRATION_INVALID_FILE`, `MIGRATION_MISSING_UP`, `MIGRATION_MISSING_DOWN`.

## Eventos del outbox

Producer `workorder`, `payloadVersion: 1` (también dentro del payload), escritos en la misma
transacción que el hecho. `aggregateId` es la orden; `messageId` e `idempotencyKey` son el mismo
arreglo JSON determinista. El payload no lleva `companyId`.

| Topic                              | Cuándo                                                                                           | Payload (además de `payloadVersion`)                                                                                                                                   | Identidad                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `workorder.execution-recorded`     | Cada ejecución, parcial o final                                                                  | `executionId`, `workOrderId`, `lineId`, `quantity`, `effectiveAt`, `lineRevision`, `authorizationId`                                                                   | `["execution", executionId, "recorded"]`     |
| `workorder.material-fact-recorded` | Una vez por hecho: al quedar la línea `done` o `cancelled`; `returned` y `rejected` de un consumo ya publicado, enseguida (también con la línea reabierta) | `factId`, `workOrderId`, `lineId`, `kind`, `materialRef`, `unit`, `quantity`, `recordedAt`, `reversesFactId?` (en `returned` y `rejected`), `origin?` (`orderId`, `outputId`)                                                            | `["material-fact", factId, "recorded"]`      |
| `workorder.order-closed`           | Cada cierre                                                                                      | `workOrderId`, `number`, `type`, `partyId?`, `outcome`, `closedAt`, `reason?`, `items[]` (`itemId`, `destination`), `outputs[]` (`outputId`, `destination`, `itemIds`, `replacesItem`) | `["order", orderId, "closed", n]`            |
| `workorder.order-handed-over`      | Cada entrega                                                                                     | `workOrderId`, `handoverId`, `partyId?`, `things[]` (`kind`, `id`), `receivedBy`, `handedOverBy`, `handedOverAt`                                                       | `["order", orderId, "handover", handoverId]` |
| `workorder.output-to-stock`        | Al cerrar, una sola vez por salida enviada a stock, y una por unidad                             | `workOrderId`, `outputId`, `kind`, `label`, `description`, `identifiers`, `attributes`, `itemIds`, `replacesItem`                                                      | `["output", orderId, outputId, "to-stock"]`  |

Las cantidades viajan como texto decimal y los instantes como ISO 8601. WorkOrder solo produce: no
tiene inbox.

## PostgreSQL

`runWorkOrderMigrations(ownerPool)` aplica, con bloqueo consultivo y checksum, en el schema
`workorder` (libro `workorder.schema_migrations`). `rollbackLastWorkOrderMigration` revierte la
última, para desarrollo y tests.

| Migración                 | Agrega                                                                                | `down`                                        |
| ------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------- |
| `0001_init`               | Contador, ingresos, órdenes y partes, notas, historial, idempotencia, RLS             | Borra lo creado                               |
| `0002_records_and_outbox` | Autorizaciones, ejecuciones, hechos materiales, outbox y rol `erp_outbox_coordinator` | Borra lo creado                               |
| `0003_device_access`      | Claves cifradas                                                                       | Borra la tabla                                |
| `0004_work_templates`     | Plantillas y origen en las líneas                                                     | Se niega si hay plantillas o esos datos       |
| `0005_time_tracking`      | Tiempo y correcciones                                                                 | Se niega si hay tiempo                        |
| `0006_appointments`       | Turnos, `btree_gist` y exclusión por técnico                                          | Se niega si hay turnos; no borra la extensión |
| `0007_preventive_plans`   | Planes, versiones, lecturas y ocurrencias                                             | Se niega si hay planes                        |
| `0008_unique_item_origin` | Índice único: una salida entra como cosa una vez (el `up` se niega si ya hay repetidas) | Borra el índice                               |
| `0009_order_reentries`    | Reingresos y `order_outputs.replaces_item` (las anteriores con origen: `true`)                                                                | Se niega si hay reingresos o partes declaradas |
| `0010_traceability`       | `reverses_fact_id`, kind `rejected` y cobertura de las ejecuciones (ver abajo)        | Se niega si hay rechazos o referencias        |
| `0011_stocked_items`      | `order_items.stocked`; marca las entradas con destino `to_stock` registrado antes de un cierre        | Borra la columna; volver a aplicar la repone  |

`0010` completa la cobertura de las ejecuciones anteriores desde el historial (la aprobación anotada
en la revisión de orden previa, sin usar el reloj) y se niega, sin cambiar nada, si alguna no se puede
deducir. Las devoluciones anteriores **no se completan**: una podía cubrir varios consumos. Quedan en
`null`, y un check `NOT VALID` exige la referencia en toda fila nueva. Un hecho pendiente de publicar
sin referencia sale sin `reversesFactId`.

El rol dueño que migra necesita crear el schema y la extensión `btree_gist`, y `CREATEROLE` si
`erp_outbox_coordinator` todavía no existe.

### Roles y permisos

Todas las tablas de negocio tienen `company_id` y RLS `ENABLE` + `FORCE` sobre `app.company_id`. El
rol de aplicación lo crea el host: sin ownership ni `BYPASSRLS`, con `usage` sobre el schema. No
necesita permisos sobre secuencias ni sobre `schema_migrations`.

| Permisos del rol de aplicación   | Tablas                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `select, insert`                 | `intakes`, `order_handovers`, `order_deadline_changes`, `notes`, `note_versions`, `history`, `authorizations`, `executions`, `material_facts`, `outbox_message`, `work_template_versions`, `time_corrections`, `preventive_plan_versions`, `preventive_readings`, `preventive_occurrences`, `order_reentries` |
| `select, insert, update`         | `order_counters`, `orders`, `order_items`, `order_lines`, `order_outputs`, `order_closures`, `idempotency_keys`, `template_counters`, `work_templates`, `time_counters`, `time_entries`, `appointment_counters`, `appointments`, `preventive_counters`, `preventive_plans`                 |
| `select, insert, update, delete` | `device_access`                                                                                                                                                                                                                                                                            |
| ninguno                          | `outbox_delivery`                                                                                                                                                                                                                                                                          |

El coordinador del outbox es un login miembro de `erp_outbox_coordinator`: la migración `0002` le da
`usage` y `select, insert, update` sobre `outbox_message` y `outbox_delivery`, con una política que
ve todas las empresas, y nada sobre las demás tablas.

## Desarrollo

Desde la raíz del monorepo (el core primero: el adaptador compila contra sus declaraciones):

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-core run test
pnpm --filter @pazos-dev/workorder-postgres run build
pnpm --filter @pazos-dev/workorder-postgres run test   # PostgreSQL real
pnpm lint
pnpm format:check
```

Contratos transversales: [estándar de ingeniería](../../docs/engineering-standard.md),
[multiempresa](../../docs/multiempresa.md), [migraciones](../../docs/migraciones.md),
[idempotencia](../../docs/idempotencia.md), [outbox/inbox](../../docs/outbox-inbox.md). Skill local:
[`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md).
