# Warranty — contratos de adaptación y traducción del host (T10.14)

Este documento fija el contrato entre Warranty y el host para los hechos públicos de reclamos,
resoluciones, ejecuciones y terminación de cobertura, y la traducción esperada hacia/desde
WorkOrder, Billing y Documents. **No declara una integración real**: Warranty no importa paquetes de
otros motores, no habla con un broker ni incluye workers de entrega. El host es dueño del
enrutamiento `topic → consumidores`, de la autenticación/permisos, de la traducción de comandos y
del wiring real. Los tests usan el adaptador en memoria y PostgreSQL real con contratos/fakes, no
servicios externos.

## Catálogo de eventos v1 (producer `warranty`)

Todos los mensajes se escriben en el outbox transaccional (`warranty.outbox_message` en PostgreSQL)
en la misma unidad de trabajo que el hecho de dominio; rollback y replay idempotente no dejan
mensajes nuevos. El payload tiene `payloadVersion: 1`, es mínimo (sin agregado serializado ni
`companyId`; la empresa vive en la fila/RLS) y los IDs/claves son determinísticos. Los eventos de
garantía existentes (`warranty.grant-registered`, `warranty.grant-activated`,
`warranty.grant-cancelled`, `warranty.coverage-transferred`) se mantienen sin cambios.

| Tópico | Disparador | Campos clave del payload | Semántica y reglas |
| --- | --- | --- | --- |
| `warranty.claim-opened` | `openClaim` creado | `claimId`, `grantId`, `counterpartyId`, `quantity`, `status: "open"`, `version`, `actorId`, `openedAt`, `relatedClaimId?`, `evidenceDocumentIds?` | Alta efectiva; `messageId = claim-opened:<claimId>`, key `claim:<claimId>:opened`. `evidenceDocumentIds` son IDs opacos ordenados. No emite en replay ni en errores. |
| `warranty.claim-approved` | `approveClaim` | `claimId`, `grantId`, `status: "approved"`, `version`, `resolutionRevision`, `lines` (solo líneas efectivas `{lineId,kind,quantity,effect}`), `reservedQuantity`, `actorId`, `recordedAt` | `messageId = claim-approved:<claimId>:<version>`, key `claim:<claimId>:approved:<version>`. Aprobar una reparación **no** significa que esté ejecutada ni completada; no emite `execution-confirmed` ni `claim-resolved`. |
| `warranty.claim-rejected` | `rejectClaim` | `claimId`, `grantId`, `status: "rejected"`, `version`, `resolutionRevision`, `actorId`, `reason?`, `closedAt` | `messageId = claim-rejected:<claimId>:<version>`, key `claim:<claimId>:rejected:<version>`. Terminal, sin ejecución ni reservas. |
| `warranty.claim-cancelled` | `cancelClaim` | `claimId`, `grantId`, `status: "cancelled"`, `version`, `actorId`, `reason?`, `closedAt` | `messageId = claim-cancelled:<claimId>:<version>`, key `claim:<claimId>:cancelled:<version>`. Libera reservas pendientes según dominio; no revive cobertura irreversible. |
| `warranty.claim-resolved` | Transición a `resolved` (`confirmExecution`, `confirmReplacement`, `reviseResolution` que completa pendientes; la confirmación inmediata aprobado→resuelto emite `cause: "execution"`) | `claimId`, `grantId`, `status: "resolved"`, `version`, `resolutionRevision`, `closedAt`, `actorId`, `cause` (`execution` \| `replacement` \| `resolution-revised`), `executionId?` | `messageId = claim-resolved:<claimId>:<version>`, key `claim:<claimId>:resolved:<version>`. Exactamente una transición por versión resultante; si la ejecución/reemplazo también resolvió, se emiten ambos hechos (`execution-confirmed` + `claim-resolved`) sin duplicar en replay. |
| `warranty.resolution-revised` | `reviseResolution` creado | `claimId`, `claimStatus`, `version`, `revision`, `lines` (`lineId`, `kind`, `quantity`, `effect`, `executedQuantity`, `pendingQuantity`, `description?`), `effectiveQuantity`, `allRejected`, `actorId`, `reason`, `recordedAt` | `messageId = claim-resolution-revised:<claimId>:<revision>`, key `claim:<claimId>:resolution:<revision>`. `claimStatus` y `version` son los del reclamo resultante tras la revisión; en cada línea `executedQuantity` suma las ejecuciones confirmadas del reclamo/línea y `pendingQuantity = max(quantity - executedQuantity, 0)` (rechazadas: `0`/`0`). Conserva historial inmutable de revisiones. |
| `warranty.execution-confirmed` | `confirmExecution` o `confirmReplacement` confirmados | `executionId`, `claimId`, `grantId`, `resolutionRevision`, `lineId`, `kind`, `effect`, `quantity`, `reference` (`{source,resourceType,resourceId}`), `occurredAt`, `recordedAt`, `actorId?`, `process?`, `claimStatus`, `claimVersion`; en reemplazo además `successorGrantId`, `transferId` | `messageId = claim-execution-confirmed:<executionId>`, key `execution:<executionId>:confirmed`. Hecho confirmado una sola vez por ejecución; nunca se emite en `startExecution` ni en `approveClaim`. Consumidores fuera de orden usan `claimVersion`, revisión, `occurredAt` y `recordedAt`. |
| `warranty.coverage-terminated` | `confirmExecution` con efecto `terminate` (refund terminate u other terminate) | `grantId`, `claimId`, `executionId`, `kind`, `effect: "terminate"`, `quantity`, `occurredAt`, `recordedAt`, `actorId` | `messageId = coverage-terminated:<executionId>`, key `execution:<executionId>:coverage-terminated`. Usa solo el `executionId` opaco (no concatena `grantId` y `executionId`), por lo que IDs opacos con `:` no colisionan; `grantId` sigue en el payload. No se emite para `preserve`/`transfer` ni por aprobación. Idempotente por hecho de ejecución; una misma ejecución no duplica el evento. |

Notas de alcance:

- `startClaimReview` y `startExecution` no emiten eventos propios en T10.14; el estado se consulta por
  queries y los hechos relevantes son la apertura/decisión/ejecución confirmada. No se inventan
  tópicos adicionales en esta task.
- Los nombres de tópico v1 no cambian; `claimStatus`/`version` y `executedQuantity`/`pendingQuantity`
  en `warranty.resolution-revised`, y `commercialFact` en `confirmReplacement`, son adiciones
  compatibles dentro de `payloadVersion: 1`. Un consumidor que reciba un mensaje v1 histórico sin
  esos campos debe reconsultar el estado vigente antes de disparar una acción externa.
- Los eventos describen hechos, no órdenes de mando: el host decide qué acción externa disparar.
- El sobre outbox (`messageId`, `topic`, `companyId`, `aggregateId`, `idempotencyKey`,
  `payloadVersion`, `payload`) sigue el contrato transversal `docs/outbox-inbox.md`; el coordinador
  de outbox es quien crea entregas por consumidor y aplica lease/backoff/requeue.

## Consumo de `warranty.resolution-revised` (revisión y ejecución)

Los consumidores que disparan trabajo externo (por ejemplo órdenes técnicas o entregas) **deben**
usar `claimStatus`/`version` del reclamo resultante y, por línea, `executedQuantity`/
`pendingQuantity` además de `quantity`, `kind` y `effect` del evento. `pendingQuantity = 0` (o línea
`reject`) significa que **no se debe disparar** trabajo nuevo para esa línea; una línea con
`pendingQuantity > 0` en reclamo no terminal puede requerir acción por la cantidad pendiente, nunca
por la ya ejecutada. `claimStatus: "resolved"`/terminal no dispara trabajo nuevo. Si las entregas
pueden llegar fuera de orden, el consumidor debe reconciliar antes de actuar: reconsultar
`getClaim`/`getResolution`/`getClaimExecutions` y comparar `version`/`revision`/`recordedAt`,
ignorando eventos más viejos que el estado confirmado. El payload es mínimo (sin agregado ni
`companyId`) y determinístico para la misma revisión y ejecuciones.

## Contrato con WorkOrder

- Una línea de resolución `repair` aprobada (`warranty.claim-approved`) **no es una reparación
  completada**. Aprobar solo reserva cobertura; el reclamo no pasa a `resolved` ni se emite
  `warranty.execution-confirmed` hasta que el host confirme la ejecución.
- WorkOrder ejecuta la reparación. Warranty solo registra la referencia opaca
  `{source: "workorder", resourceType: "work-order", resourceId}` al llamar `confirmExecution`; no
  conoce estados, técnicos ni repuestos de WorkOrder y no lo importa.
- El host traduce la finalización (total o parcial) de WorkOrder a `confirmExecution` con
  `expectedVersion`, `lineId`, `quantity` ejecutada, `occurredAt` real, `reference` opaca,
  `executionId`, `actorId`/`process` e `idempotencyKey`. Si quedan líneas efectivas pendientes, el
  reclamo sigue `inExecution`; recién al completar todas pasa a `resolved` y emite
  `claim-resolved`.
- **Identidad de ejecución**: `reference` `{source: "workorder", resourceType: "work-order",
  resourceId: "<workOrderId>"}` identifica la orden de trabajo, no una ejecución parcial. La
  identidad durable de cada ejecución parcial/entrega es `executionId` (ID opaco estable, distinto
  de `workOrderId`, de `lineId` y de la cantidad) más `idempotencyKey` para el replay del comando.
  Una misma orden puede tener dos confirmaciones parciales con igual `lineId` y `quantity` si
  `executionId` difiere; solo la referencia `repair` `workorder`/`work-order` puede repetirse y `refund-confirmation`/`evidence` son de uso único por empresa entre reclamos. El host **debe** suministrar `executionId` obligatorio y estable en cada `confirmExecution`; nunca debe usar `workOrderId + línea + cantidad` como identidad.
- Ejemplo para dos parciales de 2 sobre la misma orden:
  `executionId: "wo-100#partial-1"` / `executionId: "wo-100#partial-2"`, ambos con
  `reference.resourceId: "wo-100"`, `lineId: "1"`, `quantity: "2"`, `occurredAt` real e
  `idempotencyKey` distintas (`"workorder:wo-100:partial-1"` y `"...:partial-2"`). La primera deja
  el reclamo `inExecution`; la segunda lo resuelve si era la última cantidad pendiente.
- Reintento y conflicto por `executionId`: mismo `executionId` con el mismo payload/fecha/referencia
  es replay idempotente (no inserta otra ejecución ni otro `execution-confirmed`/`coverage-terminated`),
  incluso con otra `idempotencyKey`; mismo `executionId` con payload, cantidad, línea, fecha o
  referencia distinta falla con `ExecutionFactConflictError` sin escribir. Antes de reintentar una
  acción física el host reconcilia si WorkOrder ya la completó usando su `executionId`/referencia.
- No hay integración real con WorkOrder en este monorepo: solo contrato y tests/fakes.

## Contrato con Billing

- La confirmación de un reembolso externo usa la referencia opaca
  `{source: "billing", resourceType: "refund-confirmation", resourceId}` al llamar
  `confirmExecution`; Warranty registra el hecho y no calcula ni mueve dinero, impuestos,
  facturas, notas ni reembolsos.
- `kind: "refund"` con `effect: "preserve"` conserva cobertura; con `effect: "terminate"` consume la
  reserva y registra terminación de cobertura, emitiendo `warranty.coverage-terminated`. El estado
  `terminated` de la garantía es un hecho explícito consultable (distinto de anulación o reemplazo).
- El host es responsable de traducir los hechos públicos de Warranty hacia Billing/Inventory (por
  ejemplo, efectos comerciales o de stock derivados) con un consumidor inbox durable por empresa.
  Warranty nunca emite factura ni movimiento de stock; no debe haber doble facturación ni doble
  movimiento: el host enruta una sola vez por consumidor y deduplica por `messageId`/clave de
  negocio durable y por la identidad comercial estable, no solo por TTL de idempotencia.
- El consumo de hechos de entrada de Billing (`billing.warranty-grant-requested`) mantiene su
  contrato v1 (`WarrantyFactCommands.consumeBillingFact`) para entregas/recepciones normales; los
  hechos de factura/activación siguen siendo contratos explícitos del host
  (`activateFromInvoiceFact`, `activateFromActivationFact`) porque Billing no los emite hoy.
  Warranty no importa Billing.
- **Entrega de reemplazo vs hecho genérico (correlación durable)**: Billing puede emitir
  `billing.warranty-grant-requested` para la entrega física de un reemplazo mientras el host también
  ejecuta `confirmReplacement`. Cada flujo es idempotente por separado, pero sin correlación se
  crearían dos garantías para el mismo producto. La clave comercial estable es
  `{producer, factKind, factId, sourceDocumentId?, sourceLineId?, unitId?}`:
  - `factKind` es el `eventKind` de Billing (`product-delivery`, `service-delivery`,
    `goods-receipt`); `factId` es `deliveryId`/`receiptId`; `sourceDocumentId`/`sourceLineId`/
    `unitId` salen del mismo payload (`unitId = unitIds[0]` solo si tracking `unit`).
  - El host **debe enrutar** un hecho Billing de entrega de reemplazo a `confirmReplacement`, **no**
    a `consumeBillingFact`/`registerGrant`, y debe pasar esa misma identidad en
    `ConfirmReplacementInput.commercialFact` junto con la referencia opaca
    `{source: "host", resourceType: "replacement-delivery", resourceId}`.
  - Warranty valida `commercialFact` como `GrantSourceFact` (coincidencia de unidad con el sujeto
    sucesor y contrato de referencia de reemplazo) y lo persiste en `sourceFact` de la garantía
    sucesora. El índice único parcial `grants_source_fact_key` por
    `(empresa, producer, factKind, factId, coalesce(sourceLineId), coalesce(sourceUnitId))` es la
    garantía durable de que no existan dos garantías para ese hecho comercial.
  - `confirmReplacement` sin `commercialFact` sigue permitido para flujos manuales/no Billing, pero
    el host **debe** suministrarlo siempre que Billing pueda emitir el hecho genérico de esa
    entrega; sin él no existe correlación cross-flow.

  Algoritmo de correlación y reconciliación:

  | Situación | Resultado en Warranty | Acción del host |
  | --- | --- | --- |
  | Hecho Billing es entrega de reemplazo | El host lo detecta por contexto de reclamo/resolución `replacement` o por su mapeo de entregas | No llamar a `consumeBillingFact`/`registerGrant`; llamar a `confirmReplacement` con `commercialFact` igual a la clave Billing y la referencia de entrega |
  | `confirmReplacement` ya confirmado y luego llega el hecho Billing genérico con la misma clave | `consumeBillingFact`/`registerGrant` encuentra el sucesor por `sourceFact`, el fingerprint semántico difiere y falla con `IdempotencyError` `IDEMPOTENCY_KEY_CONFLICT`; rollback total: no crea otra garantía, no emite otro `warranty.grant-registered` ni registra inbox nuevo | Registrar la correlación con la garantía sucesora/transferencia existente, descartar el ruteo genérico y no facturar ni mover stock dos veces; reintentar por el flujo de reemplazo solo si falta un hecho propio |
  | Hecho Billing genérico llegó primero y luego se intenta `confirmReplacement` con la misma clave | `confirmReplacement` detecta la garantía existente por `sourceFact` y falla con `ClaimReplacementCommercialFactConflictError`; rollback total: no crea ejecución, transferencia, sucesora ni eventos | Reconciliar la garantía genérica ya creada (que es inmutable), no reintentar a ciegas ni ejecutar dos efectos comerciales/físicos; corregir el enrutamiento para futuras entregas y compensar según reglas del host |
  | Reintento de `confirmReplacement` / `confirmExecution` | Mismo `idempotencyKey` (mismo payload) es replay exacto; mismo `executionId` con mismo payload es replay sin duplicar eventos; mismo `executionId` con otro payload/referencia falla con `ExecutionFactConflictError` | Deduplicar con el `messageId`/clave estable y reconciliar con el sistema externo antes de reintentar efectos monetarios o físicos |
  | Hecho Billing normal (no reemplazo) | `consumeBillingFact` mantiene el contrato v1 y crea una sola garantía `billing` | Flujo normal sin `commercialFact` |

  Para correlacionar una entrega ya confirmada, el host puede buscar la garantía por su
  `sourceFact` (por ejemplo `GrantQueries.listGrants({ origin: "replacement" })` y comparar
  `sourceFact`, o su propio mapeo incremental por `messageId`/clave comercial). Nunca debe inferir
  la correlación solo por documento o por `workOrderId + cantidad`.

- **Sin doble factura/stock**: Warranty emite hechos (`grant-registered`, `coverage-transferred`,
  `execution-confirmed`, `claim-resolved`), no órdenes comerciales. El host debe consumirlos con un
  inbox durable por consumidor, deduplicar por `messageId` y por la clave comercial/`executionId`
  estable, y aplicar a lo sumo un efecto de facturación/stock por entrega de reemplazo.
- No hay integración real con Billing en este monorepo: solo contrato, fixtures y fakes.

## Contrato con Documents

- La evidencia de Warranty almacena solo IDs opacos (`EvidenceReference.documentId`, más tipo,
  descripción opcional y auditoría). `warranty.claim-opened` expone únicamente
  `evidenceDocumentIds`; no hay binarios, OCR, firma ni autenticación documental.
- El host valida acceso, permisos y tenencia de cada `documentId` antes de aceptar comandos o
  entregar contenido a un consumidor; Documents conserva binarios y metadatos. Warranty no consulta
  ni importa Documents y nunca dereferencia un documento.
- Retirar o agregar evidencia mueve el historial auditado del reclamo y su versión, pero no borra
  archivos ni invalida IDs ya emitidos.

## Desorden, reintentos y reconciliación

- **Outbox at-least-once, sin orden global**: los mensajes pueden entregarse repetidos o fuera de
  orden entre tópicos y consumidores. Los consumidores deben deduplicar en un inbox durable por
  `(producer, messageId, consumer, empresa)` y por clave de negocio permanente; el outbox de
  Warranty no promete orden entre mensajes ni reintentos con la misma secuencia.
- **Reconstrucción con IDs y versiones**: usar `claimId`/`grantId`/`executionId`/`transferId`,
  `version`/`claimVersion`, `resolutionRevision`, `occurredAt` y `recordedAt` para decidir el estado
  aplicable; no asumir que la llegada define el orden de los hechos. Para acciones externas,
  reconsultar el estado vigente antes de disparar (en particular `claimStatus`/`version` y
  `pendingQuantity` de `resolution-revised`; `pendingQuantity = 0` no dispara).
- **Versión desconocida**: un `payloadVersion` no soportado es un error permanente del consumidor
  (no reintentar indefinidamente); una dependencia externa pendiente (por ejemplo una confirmación
  que aún no existe o datos maestros faltantes) se reintenta del lado del host.
- **Lease/backoff/requeue** son responsabilidad del coordinador de outbox existente; las
  entregas `pending`/`processing`/`failed` se recuperan por reintento con backoff o `requeue`
  manual, sin prometer orden.
- **Sin re-ejecución ciega**: antes de reintentar una acción monetaria o física, reconciliar por
  identificador estable (referencia de ejecución, `messageId`, `idempotencyKey`) contra el sistema
  externo. Una compensación o corrección posterior es responsabilidad del host; Warranty registra
  hechos explícitos y no deshace acciones externas por sí solo.
- **Sin integraciones reales**: este documento fija contratos, no un broker ni workers. El host
  debe implementar el enrutamiento, los consumidores inbox, los reintentos y el wiring real.
