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
| `warranty.resolution-revised` | `reviseResolution` creado | `claimId`, `revision`, `lines` (`lineId`, `kind`, `quantity`, `effect`, `description?`), `effectiveQuantity`, `allRejected`, `actorId`, `reason`, `recordedAt` | `messageId = claim-resolution-revised:<claimId>:<revision>`, key `claim:<claimId>:resolution:<revision>`. Conserva historial inmutable de revisiones. |
| `warranty.execution-confirmed` | `confirmExecution` o `confirmReplacement` confirmados | `executionId`, `claimId`, `grantId`, `resolutionRevision`, `lineId`, `kind`, `effect`, `quantity`, `reference` (`{source,resourceType,resourceId}`), `occurredAt`, `recordedAt`, `actorId?`, `process?`, `claimStatus`, `claimVersion`; en reemplazo además `successorGrantId`, `transferId` | `messageId = claim-execution-confirmed:<executionId>`, key `execution:<executionId>:confirmed`. Hecho confirmado una sola vez por ejecución; nunca se emite en `startExecution` ni en `approveClaim`. Consumidores fuera de orden usan `claimVersion`, revisión, `occurredAt` y `recordedAt`. |
| `warranty.coverage-terminated` | `confirmExecution` con efecto `terminate` (refund terminate u other terminate) | `grantId`, `claimId`, `executionId`, `kind`, `effect: "terminate"`, `quantity`, `occurredAt`, `recordedAt`, `actorId` | `messageId = coverage-terminated:<grantId>:<executionId>`, key `grant:<grantId>:terminated:<executionId>`. No se emite para `preserve`/`transfer` ni por aprobación. Idempotente por hecho de ejecución; una misma ejecución no duplica el evento. |

Notas de alcance:

- `startClaimReview` y `startExecution` no emiten eventos propios en T10.14; el estado se consulta por
  queries y los hechos relevantes son la apertura/decisión/ejecución confirmada. No se inventan
  tópicos adicionales en esta task.
- Los eventos describen hechos, no órdenes de mando: el host decide qué acción externa disparar.
- El sobre outbox (`messageId`, `topic`, `companyId`, `aggregateId`, `idempotencyKey`,
  `payloadVersion`, `payload`) sigue el contrato transversal `docs/outbox-inbox.md`; el coordinador
  de outbox es quien crea entregas por consumidor y aplica lease/backoff/requeue.

## Contrato con WorkOrder

- Una línea de resolución `repair` aprobada (`warranty.claim-approved`) **no es una reparación
  completada**. Aprobar solo reserva cobertura; el reclamo no pasa a `resolved` ni se emite
  `warranty.execution-confirmed` hasta que el host confirme la ejecución.
- WorkOrder ejecuta la reparación. Warranty solo registra la referencia opaca
  `{source: "workorder", resourceType: "work-order", resourceId}` al llamar `confirmExecution`; no
  conoce estados, técnicos ni repuestos de WorkOrder y no lo importa.
- El host traduce la finalización (total o parcial) de WorkOrder a `confirmExecution` con
  `expectedVersion`, `lineId`, `quantity` ejecutada, `occurredAt` real, `reference` opaca,
  `actorId`/`process` e `idempotencyKey`. Si quedan líneas efectivas pendientes, el reclamo sigue
  `inExecution`; recién al completar todas pasa a `resolved` y emite `claim-resolved`.
- Reintentos y reconciliación se hacen por la referencia estable y el hecho de ejecución
  (identificador de WorkOrder + línea + cantidad), no por reenvío ciego: antes de reintentar una
  acción física el host reconcilia si WorkOrder ya la completó. Una referencia de negocio duplicada
  se rechaza/conflictúa en Warranty; la ejecución confirmada se registra una sola vez.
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
  negocio durable, no solo por TTL de idempotencia.
- El consumo de hechos de entrada de Billing (`billing.warranty-grant-requested`) mantiene su
  contrato v1 (`WarrantyFactCommands.consumeBillingFact`); los hechos de factura/activación siguen
  siendo contratos explícitos del host (`activateFromInvoiceFact`, `activateFromActivationFact`)
  porque Billing no los emite hoy. Warranty no importa Billing.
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
  aplicable; no asumir que la llegada define el orden de los hechos.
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
