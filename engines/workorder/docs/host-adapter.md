# WorkOrder — contratos de adaptación del host

Fija lo que el host hace alrededor del motor. **No declara una integración real**: WorkOrder no
importa otros motores, no habla con un broker ni trae workers. El catálogo de eventos está en el
[README](../README.md#eventos-del-outbox).

## Responsabilidades del host

| Tema | Lo que hace el host |
| --- | --- |
| Identidad y permisos | Autentica, arma `CompanyScope(companyId, actorId)` y autoriza cada comando. En particular: `reopenOrder`, `readSecret`, `closeOrder`, `authorizeLines` / `rejectLines`, `correctTime` |
| Garantía antes de reabrir | Si la orden tiene garantía vigente no se reabre: el reclamo va a Warranty y el retrabajo es una orden nueva con `originalOrderId` (S31). El motor no lo puede saber |
| Reingreso | Registra `recordReentry` cuando lo entregado vuelve, con quién lo trajo, antes de trabajar sobre ello, guardar su clave o entregarlo de nuevo. El motor no puede saber si volvió: el host comprueba la recepción física y el permiso |
| Reemplazo o parte | Declara `replacesItem` en cada salida con entradas de origen: si es el equipo o una parte. De eso dependen el reingreso y el borrado de la clave |
| Reloj | Inyecta un único `Clock` para todo el backend |
| Cifrado | Implementa `SecretCipher`, custodia las claves y puede autenticar el contexto `{ companyId, orderId, itemId }` |
| Ids opacos | Valida `partyId`, `actorId`, `technicianId`, `serviceId`, `materialRef`, `attachmentIds`, `quoteRef`; copia los snapshots |
| Documentos | Guarda los binarios; el motor solo conserva ids |
| Preventivo | Programa `generateDue` e informa lecturas |
| Outbox | Corre el coordinador, enruta por topic y deduplica con un inbox durable |
| Idempotencia | Purga las claves vencidas (`expires_at`, 30 días) con un rol que pueda borrar bajo RLS; el motor no las purga |
| Avisos y calendario laboral | Notificaciones, horarios, feriados y huecos libres |

## Stock (Inventory)

El motor no mueve stock.

| Evento | Acción del host |
| --- | --- |
| `material-fact-recorded` `used` / `discarded` | Consumir en Inventory, una vez por `factId` |
| `material-fact-recorded` `returned` | Revertir ese consumo |
| `output-to-stock` | Dar ingreso a la salida, una vez por `(workOrderId, outputId)` |
| `order-closed` (`turned_into_parts`, `retained_*`) | Registrar lo que corresponda a la salida que lo tiene de origen |

Si Inventory rechaza un consumo definitivamente, el host registra el hecho compensatorio con
`recordMaterialFact` (vale también con la orden cerrada). Los materiales previstos no generan hechos.

## Facturación (Billing / Treasury)

WorkOrder no guarda importes. El host presupuesta y factura con sus motores; `quoteRef` de la
autorización es la referencia opaca al presupuesto. Billing **no debe volver a consumir** en stock un
material ya consumido por su `factId`. El pago y la condición para entregar los controla el host:
`recordHandover` solo registra quién entrega y quién recibe.

## Warranty

Según [`engines/warranty/docs/host-adapter.md`](../../warranty/docs/host-adapter.md): una reparación
aprobada no está ejecutada; cada avance de WorkOrder, parcial o final, se traduce a un
`confirmExecution`. El vínculo entre la línea de resolución de Warranty y la línea de la orden es un
mapeo **del host**.

| Campo de `confirmExecution` | De dónde sale |
| --- | --- |
| `executionId` | `executionId` del evento `workorder.execution-recorded` (estable y opaco) |
| `claimId` | Mapeo del host orden ↔ reclamo |
| `lineId` | Línea de la **resolución de Warranty**, mapeada desde `(workOrderId, lineId)`; no es el `lineId` de WorkOrder |
| `quantity` | `quantity` del evento (texto decimal), solo si ambas miden lo mismo (ver abajo) |
| `occurredAt` | `effectiveAt` del evento |
| `reference` | `{ source: "workorder", resourceType: "work-order", resourceId: workOrderId }` |
| `actorId` | No viaja en el evento: `ExecutionQueries.getExecution(…, executionId).actorId`, o el proceso del host |
| `expectedVersion` | Versión vigente del reclamo (`getClaim`) al armar el primer envío |
| `idempotencyKey` | Estable por ejecución, por ejemplo `workorder:<executionId>` |

- Antes de **crear** trabajo desde `warranty.claim-approved` o `warranty.resolution-revised`, el host
  reconcilia revisión y `pendingQuantity`; `0` no genera trabajo.
- Nunca usar `workOrderId + línea + cantidad` como identidad: dos parciales iguales son dos
  ejecuciones.
- **Cantidades:** WorkOrder admite avances decimales; Warranty exige exactamente `1` en un sujeto
  por unidad y no deja superar la cantidad aprobada. Si una reparación unitaria se registró en
  avances (`0.5` + `0.5`), el host los acumula y confirma **una** unidad, con un `executionId` propio
  y durable, guardando la correlación con las ejecuciones de origen.
- **Respuesta incierta:** el host guarda el DTO completo que envió y lo reenvía idéntico. La huella de
  Warranty incluye `expectedVersion`, así que cambiarlo con la misma `idempotencyKey` da conflicto de
  idempotencia. Si hace falta otra versión, se reconcilia y se usa otra clave, sin cambiar
  `executionId` ni los datos del hecho.
- Reintentar el mismo `executionId` con los mismos datos no duplica; con datos distintos Warranty
  falla con `ExecutionFactConflictError`.

## Catalog, Party y Valuation

- **Catalog**: el host copia nombre, variante y tiempo en `service.snapshot` y los repuestos en
  `materials`. La referencia es opcional: una línea se puede cargar a mano.
- **Party**: `partyId` + snapshot del cliente al recibir el trabajo.
- **Valuation**: repartir el costo de una entrada entre sus salidas no está resuelto por este motor
  (ver [pendientes](readiness.md#pendientes)).

## Desorden y reintentos

El outbox es at-least-once y sin orden global: deduplicar por `(producer, messageId, consumidor,
empresa)` y por la clave de negocio (`executionId`, `factId`), y reconsultar el estado antes de una
acción física o monetaria. Contrato común: [`docs/outbox-inbox.md`](../../../docs/outbox-inbox.md).
