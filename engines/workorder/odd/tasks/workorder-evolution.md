# WorkOrder — evolución del dominio (T14)

Plan de la evolución pedida por el dueño sobre el motor ya mergeado (T9, [workorder.md](workorder.md)).
Estado: **plan en revisión, sin código**. Implementar recién con la PR del plan aprobada.

## Cómo retomar

- Specs S37–S51 y reglas R9–R16. Lo que no se modifica acá sigue rigiendo en `workorder.md`.
- Superficie: `engines/workorder/**`. Ningún motor importa a otro; cada motor funciona solo.
- Skill obligatoria: `engines/workorder/.agents/skills/pragmatic-engineering/SKILL.md`.
- Leer hasta `## Log`. El pedido completo del dueño está en `L1`.

## Relevamiento

| Pedido | Hoy | Cambio |
| --- | --- | --- |
| §2 Catálogo y líneas | Referencia opcional, snapshot, líneas manuales, sin precios | Ninguno |
| §3 Cuatro dimensiones | Solo `technicalStatus` (`open, in_progress, on_hold, done, cancelled`) y `closed` | Nuevo |
| §4 `rejected` / `cancelled` | El rechazo termina en `cancelled` | Cambia |
| §5 Diagnóstico | Nota `diagnosis` versionada con adjuntos, por línea o entrada | Tipo de línea y resultado estructurado |
| §6 Flujo configurable | Plantillas versionadas de líneas, copiadas por línea | Etapas, requisitos y flujo congelado en la orden |
| §7 Recepción e inspección | `Intake` mínimo; entradas con identificadores y atributos | Notas tipadas con inspección |
| §8 Adjuntos | `attachmentIds` solo en notas | También en controles de calidad |
| §9 Acceso al equipo | Cifrado, lectura auditada, borrado al entregar; sin tipo | Agregar tipo |
| §10 Técnicos | Responsables por línea, tiempo, agenda | Responsable de la orden y motivo de reasignación |
| §11 Prioridad y esperas | `promisedAt`, reprogramación; motivo de espera libre | Prioridad, urgencia, códigos de espera |
| §12 Calidad | Solo pasos de línea | Nuevo |
| §15 Dos modos | Un solo modelo; listados devuelven órdenes completas | Vista resumida para listados |

### Contratos de otros motores (comprobados)

| Motor | Lo que hay | Consecuencia |
| --- | --- | --- |
| Catalog | Servicios y variantes; nada de diagnóstico ni calidad | El tipo de línea es de WorkOrder |
| Billing | `Quote`: `draft, sent, accepted, rejected, expired, cancelled`; **sin eventos** y sin referencia a líneas externas; aceptación total | El host informa a WorkOrder; el vínculo línea ↔ presupuesto vive en WorkOrder; una aprobación parcial exige que el host revise el presupuesto en Billing |
| Inventory | Reservas y movimientos por `reference` opaca | Sin cambios; sigue sin ligar devoluciones a su movimiento |
| Identity | `UserId` opaco; permisos registrados por el host | Las excepciones y lecturas sensibles las autoriza el host |
| Warranty | El host traduce `execution-recorded` | Sin cambios de contrato; las líneas de diagnóstico y calidad no se traducen |
| Documents | **No existe** como motor (T12.1 pendiente) | Solo ids opacos; el host comprueba propiedad y empresa |

## Specs

- **S37** — Cuatro dimensiones independientes más un estado principal derivado.
  > "Evitar una única máquina de estados que mezcle responsabilidades incompatibles."
- **S38** — Presupuestos: WorkOrder guarda referencias y revisiones de alcance.
  > "Crear un presupuesto no equivale a autorizar el trabajo."
- **S39** — Estados de línea: `pending, authorized, in_progress, on_hold, done, rejected, cancelled`.
  > "Si el cliente retira una autorización después de haberse iniciado el trabajo, conservar las ejecuciones, consumos y autorizaciones históricas."
- **S40** — Tipo de línea `diagnosis, work, quality_control`.
- **S41** — Diagnóstico en tres dimensiones, varios por orden y por dispositivo, con resultado
  estructurado (reparable, no reparable, falla no encontrada, requiere pruebas), mediciones,
  conclusiones y trabajos recomendados. Sin precios.
- **S42** — Flujo configurable por plantilla, con requisitos, excepciones justificadas y versión
  congelada. > "No construir un motor BPMN ni un diseñador genérico de workflows."
- **S43** — Inspección de recepción y de entrega por dispositivo, sin sobrescribir evidencia.
- **S44** — Registros tipados: notas generales, de falla reportada, de diagnóstico y de control de
  calidad; las inspecciones de recepción y de entrega son la entidad `Inspection` (R12).
- **S45** — Adjuntos por id opaco en notas, diagnósticos, inspecciones y controles.
- **S46** — Tipo de acceso: PIN, contraseña, patrón, otro.
- **S47** — Responsable general con historial, motivo, autor y fecha.
- **S48** — Prioridad (baja, normal, alta, crítica), urgencia derivada y motivos de espera
  estructurados con historial.
- **S49** — Control de calidad por trabajo o dispositivo; uno obligatorio impide cerrar; uno fallido
  exige retrabajo sin borrar historia.
- **S50** — Un solo modelo para modo sencillo y avanzado.
- **S51** — Migración sin pérdida; lo ya implementado sigue funcionando.

## Decisiones

### R9 — Dimensiones (todas derivadas, ninguna se guarda)

| Dimensión | Valores | Se deriva de |
| --- | --- | --- |
| Técnica | `received, diagnosing, in_progress, on_hold, quality_control, completed` | Estados y tipos de línea, requisitos |
| Autorización | `not_required, unquoted, quoted, awaiting_approval, approved, partially_approved, rejected` | Revisión vigente de cada línea, presupuestos y decisiones |
| Administrativa | `open, closed, cancelled` | Cierres y reaperturas |
| Custodia | `none, in_custody, partially_delivered, delivered` | Entradas, entregas, reingresos y envíos a stock |

**Técnica.** Líneas *vigentes* son las que no están `rejected` ni `cancelled`. *Iniciada* es la que
alguna vez pasó a `in_progress`. Se aplica la primera fila que se cumple:

| # | Condición | Estado |
| --- | --- | --- |
| 1 | Sin líneas, y la orden no está cerrada | `received` |
| 2 | Algún control de calidad `in_progress` | `quality_control` |
| 3 | Alguna `work` `in_progress` | `in_progress` |
| 4 | Alguna `diagnosis` `in_progress` | `diagnosing` |
| 5 | Alguna vigente `on_hold` (haya empezado o no) | `on_hold` |
| 6 | Todas las `work` y `diagnosis` vigentes `done` y un control obligatorio sin resultado vigente | `quality_control` |
| 7 | Todas las vigentes `done`, o ninguna vigente habiendo líneas, u orden cerrada | `completed` |
| 8 | Alguna vigente iniciada o `done` | `in_progress` |
| 9 | Resto (solo `pending` / `authorized` sin iniciar) | `received` |

Finalización técnica (`completed`) y **posibilidad de cierre** son cosas distintas: cerrar sigue
exigiendo además destinos, cronómetros cortados y requisitos del flujo. Un trabajo adicional
`pending` saca a la orden de `completed` (fila 8).

**Autorización.** `not_required`: ninguna línea requiere aprobación comercial (orden interna o solo
líneas autorizadas por el flujo). `unquoted`: la orden está vacía o hay trabajo que requiere
presupuesto y no lo tiene. Se calcula sobre las líneas no canceladas y su revisión vigente, sin contar las autorizadas por
el flujo (R13). Las órdenes internas son
`not_required`. Primera fila que se cumple:

| Condición | Estado |
| --- | --- |
| Sin líneas | `unquoted` |
| Todas rechazadas | `rejected` |
| Hay aprobadas y ninguna sin decidir: con alguna rechazada / sin ninguna | `partially_approved` / `approved` |
| Alguna sin decidir cubierta por un presupuesto enviado | `awaiting_approval` |
| Alguna sin decidir cubierta por un presupuesto preparado | `quoted` |
| Resto | `unquoted` |

`additionalPending` es verdadero cuando ya hay alguna aprobada y queda otra sin decidir.

**Custodia**, por **unidad física**, con la agrupación que ya usa el motor (entradas y las salidas que
las reemplazan cuentan una vez; cada parte es otra unidad). Cada unidad está en uno de tres lugares:

- **con el cliente:** entregada y sin reingreso;
- **en el taller:** todo lo demás que siga existiendo, incluido lo enviado a stock o retenido;
- **desaparecida:** descartada, o transformada (en su lugar cuentan sus partes).

La dimensión se deriva solo sobre las que no desaparecieron: ninguna entregada y ninguna en el taller
→ `none`; ninguna entregada → `in_custody`; entregadas y quedan otras en el taller →
`partially_delivered`; entregadas y no queda ninguna en el taller → `delivered`. Un reingreso o una
reapertura recalculan.

**Administrativa:** `cancelled` es un hecho explícito (`cancelOrder`, con motivo y autor): cancela las
líneas no terminadas y marca la orden; los destinos y el cierre se siguen exigiendo. Un rechazo total
o una ejecución parcial **no** cancelan por sí solos.

Estado principal, primera condición: administrativa `cancelled` y custodia distinta de `delivered` →
`cancelled`; custodia `delivered` → `delivered`; cerrada con algo devolvible en custodia →
`ready_for_delivery`; cerrada → `closed` (destinos internos); `awaiting_approval` → ídem; resto → la
técnica. Se devuelve junto a las cuatro dimensiones.

Con la orden cancelada y sin cerrar:

| Operación | |
| --- | --- |
| Agregar o cambiar líneas, iniciar o ejecutar trabajo, presupuestar, autorizar | Prohibida |
| Registrar destinos, cerrar, entregar, reingresar, cortar o corregir tiempos, compensar materiales | Permitida |

`reactivateOrder`, con motivo y autor, la devuelve a abierta (decisión del dueño). Las líneas
canceladas no reviven: se agregan nuevas.

### R10 — Presupuestos

Comando `recordQuote`: `quoteRef` opaco, `quoteRevision` (la del sistema comercial, porque Billing
conserva el mismo `Quote.id` al revisar), pares (línea, revisión) sin importes y, si corresponde,
`supersedes`: las propuestas que reemplaza. La identidad es (`quoteRef`, `quoteRevision`). Estados:
`prepared → sent`, y `withdrawn` desde cualquiera de los dos. Para cada (línea, revisión) vale la
propuesta no retirada y **no reemplazada** más reciente. Una propuesta reemplazada no recupera
vigencia aunque se retire la que la reemplazó. Cambiar el alcance deja sin efecto el presupuesto de
esa línea. **Retirar un presupuesto no revoca una autorización ya registrada.** La decisión sigue
siendo `authorizeLines` / `rejectLines`, que puede citar la propuesta.

### R11 — Estados y tipos de línea

- `rejected` es terminal y solo lo produce una decisión del cliente; `cancelled` es terminal y solo
  una cancelación operativa. Ambos guardan motivo, autor y fecha.
- El rechazo se acepta desde `pending, authorized, in_progress, on_hold`. La línea conserva
  ejecuciones, consumos, autorizaciones y tiempos, y registra `afterStart`.
- Ambos cortan cronómetros, publican lo pendiente y quedan fuera de la finalización.
- Cambiar las entradas de una línea es un cambio de alcance: sube la revisión, vuelve a `pending` y
  exige autorización; no se permite con trabajo ya ejecutado o consumos (se agrega otra línea). Los
  requisitos del flujo se comprueban al iniciar, reanudar y ejecutar. Al agregar un equipo, las líneas
  «para toda la orden» ya comprometidas quedan fijadas a los que cubrían (decisión del dueño). Se
  corrige en `main` en PR aparte, antes de T14.
- `kind` se fija al crear la línea. Cada tipo exige autorización como hoy (R2), salvo que el flujo
  permita diagnosticar sin ella (R13).

### R12 — Notas, diagnóstico e inspección

**Notas** (`Note`, versionada, inmutable, con adjuntos): `note` (general), `reported_fault`,
`diagnosis`, `quality_control`. `diagnosis` admite un bloque opcional con `outcome`,
`measurements[{label, value, unit}]`, `conclusions` y `recommendedWork`.

**Inspección**, entidad propia (decisión del dueño): `Inspection` con etapa `intake | delivery`,
objetivo (recepción: una entrada; entrega: una entrada o una salida), `condition`, `accessories`,
`damages`, `observations`, `checklist[{id, label, result, remark}]` copiado del flujo, adjuntos,
inspector y fecha. Es versionada: corregir agrega una versión y nada se borra. Comandos
`recordInspection` y `correctInspection`; consultas `getInspection` y `listInspections`. Cubre los
tipos de nota «inspección de recepción» y «de entrega» del pedido, que no se duplican como notas. Los
identificadores del equipo siguen en la entrada.

Cada inspección guarda el **ciclo de custodia** que cubre (1 más los reingresos de esa unidad). Solo
la del ciclo vigente satisface un requisito; las anteriores se conservan.

### R13 — Flujo configurable

La plantilla suma `workflow`: `workType` (texto) y requisitos `required | optional` para
`intakeInspection`, `diagnosis`, `qualityControl` y `deliveryInspection`. La orden **copia** el bloque
con `templateId` y versión (uno por orden, fijado al abrir o antes de iniciar una línea).

El flujo suma `diagnosisWithoutAuthorization` (por defecto `false`, decisión del dueño). Con `true`,
las líneas `diagnosis` de la orden nacen autorizadas por el flujo: queda un registro de autorización
de origen `workflow` con plantilla y versión, así se mantiene R2 y la trazabilidad de la ejecución.
No cuenta como aprobación del cliente en la dimensión de autorización, y las condiciones de cobro que
el cliente deba aceptar las maneja el host.
Mientras el flujo lo permita, **cada revisión** de una línea `diagnosis` recibe su autorización de
origen `workflow`: al crearla, al cambiar su alcance y al aplicar el flujo sobre diagnósticos
`pending` ya existentes. Las autorizaciones de revisiones anteriores se conservan y no valen para la
vigente.

| Requisito | Bloquea |
| --- | --- |
| Inspección de recepción | Iniciar cualquier línea |
| Diagnóstico terminado y con informe final | Iniciar, reanudar o ejecutar una línea `work` |
| Control aprobado y vigente | Cerrar |
| Inspección de entrega | Registrar la entrega de esa cosa |

**Informe obligatorio.** Con diagnóstico `required`, una línea `diagnosis` no pasa a `done` sin un
informe **final** (nota `diagnosis` con `outcome`, marcada como final) ligado a esa línea y a sus
entradas; vale la última versión. Registrar la ejecución que alcanza la cantidad **no** la completa si
falta el informe: la línea queda `in_progress` y pasa a `done` al finalizarlo (excepción a R14 y a la
finalización automática, solo cuando el flujo exige diagnóstico). Sin ese requisito, `Line.execute` no
cambia. **Cualquier resultado** permite seguir (decisión del dueño): qué
hacer con `not_repairable`, `no_fault_found` o `needs_more_tests` lo decide el negocio.

**Cobertura.** El diagnóstico se exige **por entrada**: una línea `work` solo inicia si cada entrada
sobre la que trabaja tiene un `diagnosis` terminado; sin entradas, basta uno de la orden. Agregar un
equipo vuelve a exigirlo para él. La inspección de recepción es por entrada; la de entrega, por
**cosa entregada** (entrada o salida). El control de calidad cubre el alcance que declara. Si la plantilla lo exige,
cerrar pide resultados `passed` vigentes que **en conjunto** cubran todas las líneas `work` con
trabajo ejecutado y las cosas sobre las que se ejecutó y vuelven al cliente o van a stock; un control
parcial satisface solo su parte, salvo excepción auditada. Lo devuelto **sin ningún trabajo ejecutado**
(rechazado antes de empezar o sin trabajo) no exige control: le corresponde la inspección de entrega si
el flujo la pide. Una reparación parcial rechazada después de empezar **sí** exige control sobre lo
hecho.

**Checklists.** El bloque `workflow` lleva listas configurables
`checklists[{id, stage, itemKind?, items[{id, label}]}]`; se copian con la plantilla y la inspección o
el control responde sobre esa copia.

Excepción: `waiveRequirement` con requisito, alcance (orden, entrada o cosa), motivo y autor,
auditada; vale solo para ese alcance y el permiso lo controla el host. Sin flujo aplicado todo es
opcional y el comportamiento actual no cambia.

### R14 — Control de calidad

Línea `quality_control` que declara su alcance (líneas `work`, entradas o cosas; cubrir una cosa
incluye las líneas `work` sobre ella), más `recordQualityResult`, hecho
inmutable: `passed | failed`, checklist, observaciones, adjuntos, técnico, fecha y la revisión y las
ejecuciones de cada línea cubierta.

- Una línea de control **no se completa por ejecución**: no admite `recordExecution` y queda
  **exceptuada de R4** (cantidad objetivo): pasa a `done` solo con un `passed` vigente. `Line.execute`
  y R4 no cambian para `work` ni `diagnosis`, salvo el diagnóstico obligatorio sin informe (R13).
- `failed` la deja `in_progress`. El retrabajo es una línea `work` nueva, que el control pasa a
  cubrir; después se registra otro resultado.
- Si cambia o se ejecuta trabajo cubierto después de un `passed`, el resultado queda **sin vigencia** y
  la línea vuelve sola a `authorized`, también en una orden abierta (excepción a R1, solo para
  controles). Nada se borra.

### R15 — Técnicos, prioridad, urgencia y esperas

- `responsibleId` en la orden, con historial `{from, to, reason, actor, at}`. Reasignar una línea
  también pide motivo. Asignar no da acceso a la clave del equipo.
- `priority`: `low, normal, high, critical` (por defecto `normal`); cada cambio, con motivo.
- Urgencia: derivada del tiempo restante con umbrales que **el host pasa en la consulta** según la
  empresa; no se guarda ni corre ningún proceso.
- Cada periodo de espera guarda `code` (`waiting_part, waiting_customer, waiting_authorization,
  waiting_supplier, other`), texto, autor, desde y hasta.

### R16 — Acceso al equipo y eventos

- `device_access` suma `kind` (`pin, password, pattern, other`), que no es secreto. Las reglas de
  cifrado, lectura y borrado no cambian.
- Evento nuevo `workorder.line-closed`: línea, tipo, revisión de alcance, estado final, cantidad
  ejecutada y `afterStart`. Identidad: (orden, línea, revisión, número de finalización), así una
  línea reabierta y terminada de nuevo publica otro hecho y un reintento no.
- `workorder.execution-recorded` suma `lineKind`, para que el host no traduzca a Warranty
  diagnósticos ni controles. Los demás eventos solo agregan campos.

### Modo sencillo y avanzado (S50)

No hay cambios de dominio. Se agrega `listOrderSummaries`: número, cliente, dimensiones, estado
principal, prioridad y plazo, sin líneas ni materiales. Evita además leer órdenes completas para un
listado (T9.19: 685 ms para 20 órdenes de 500 líneas).

### Decisiones del plan original que cambian

| Antes | Ahora |
| --- | --- |
| S21: las etapas del negocio son etiquetas del host | Los requisitos de etapa son del motor (R13); las etiquetas libres siguen siendo del host |
| R1: estados `open … cancelled`, derivación única | Cuatro dimensiones (R9) |
| R2 y L16: el rechazo deja la línea `cancelled` | Queda `rejected` |
| S23: notas y diagnósticos | Cuatro tipos de nota, bloque de diagnóstico y entidad `Inspection` |
| S25: la plantilla copia líneas | También copia el flujo |
| S26, S32, S33 | Suman responsable, tipo de acceso, prioridad y códigos de espera |

## Compatibilidad y migración

Migraciones nuevas desde `0012`; las publicadas no se tocan. El `down` se rechaza si hay datos nuevos.

| Dato existente | Queda como |
| --- | --- |
| Líneas | `kind = work` |
| Línea `cancelled` cuya **última** decisión de la revisión vigente es `rejected` | `rejected` |
| `started` / `afterStart` | Se recupera del historial (`start-line`); si el historial no alcanza queda `unknown`, no falso |
| Resto de las `cancelled` | `cancelled` |
| Periodos de espera (abiertos y cerrados) | `code = other`; texto solo donde el historial lo conserva; no se inventan autores |
| Notas `note` y `diagnosis` | Mismo tipo, sin bloque estructurado |
| Órdenes | `priority = normal`, sin responsable ni flujo |
| Claves guardadas | `kind = other` |
| Plantillas | Sin flujo |

Cambios que rompen el contrato (el motor todavía no tiene host): `technicalStatus` cambia de valores,
el rechazo produce `rejected`, poner en espera exige `code` y reasignar exige motivo.

**Custodia de equipos reemplazados:** las reglas de T9.17–T9.20 no cambian. Límite que sigue: el motor
no puede verificar `replacesItem`. **Compensaciones tras reapertura:** hoy las de consumos ya
publicados salen de inmediato; se cubre con pruebas de migración. Inventory y Valuation siguen sin
ligar una devolución a su movimiento.

## Invariantes y contratos afectados

| Concepto | Nuevo o cambiado |
| --- | --- |
| Entidades | `Line` (kind, estados, esperas), `WorkOrder` (flujo, presupuestos, responsable, prioridad, excepciones), `Note` (tipos y bloques), `WorkTemplate` (flujo), `QualityResult` e `Inspection` (nuevas) |
| Objetos de valor | `LineKind, LineStatus, WaitCode, Priority, WorkflowRequirements, QuoteReference, DiagnosisReport, SecretKind, OrderDimensions` |
| Comandos | `cancelOrder, reactivateOrder, recordQuote, updateQuote, cancelLine` (motivo), `holdLine` (código), `applyWorkflow, waiveRequirement, recordQualityResult, recordInspection, correctInspection, assignResponsible, changePriority, setSecret` (tipo); cambian `addLine, assignLine, addNote, correctNote, createTemplate, reviseTemplate` |
| Consultas | `listOrderSummaries`; `getOrder` y `listOrders` suman dimensiones y urgencia; `listQualityResults`, `getInspection`, `listInspections` |
| Eventos | `workorder.line-closed` |

## Tasks

Cada una con TDD, memoria y PostgreSQL, RLS, idempotencia, `expectedRevision`, historial, migración
propia cuando persiste y documentación. Una PR por task, revisada con Codex.

| Task | Commit | Depende de | Aceptación |
| --- | --- | --- | --- |
| **T14.1** · S39, R11 | `feat(workorder): separate rejected from cancelled lines` | — | Rechazo y cancelación distintos; `cancelOrder` y `reactivateOrder` con su tabla; migración recupera inicio del historial |
| **T14.2** · S48, R15 | `feat(workorder): add wait codes, priority and order responsible` | — | Periodos con motivo; reasignación con historial; urgencia por umbrales |
| **T14.3** · S37, S40, R9, R16 | `feat(workorder): add line kinds and order dimensions` | T14.1 | Dimensiones técnica (sin requisitos de flujo), administrativa, custodia y autorización sin presupuestos; `lineKind` en la ejecución; evento `line-closed` |
| **T14.4** · S38, R10 | `feat(workorder): track quote references` | T14.3 | Completa la autorización: preparado, enviado, reemplazo y retiro; presupuestar no autoriza |
| **T14.5** · S41, S44, S45, R12 | `feat(workorder): add typed notes and structured diagnosis` | T14.3 | Varios diagnósticos por dispositivo; informe final; versiones y evidencias intactas |
| **T14.11** · S43, S45, R12 | `feat(workorder): add device inspections` | T14.3 | Recepción y entrega, incluida una salida; ciclo de custodia; versiones; checklist libre; RLS |
| **T14.6** · S49, R14 | `feat(workorder): add quality control results` | T14.3, T14.5 | Aprobado, fallido, retrabajo, resultado sin vigencia |
| **T14.7** · S42, R13 | `feat(workorder): add template workflows and requirements` | T14.5, T14.6, T14.11 | Completa la dimensión técnica y las inspecciones con checklists del flujo; obligatorio y opcional; excepción auditada; plantilla cambiada no altera órdenes |
| **T14.8** · S46, R16 | `feat(workorder): add device access type` | — | Ningún secreto fuera de la lectura |
| **T14.9** · S50 | `feat(workorder): add order summaries` | T14.2, T14.4, T14.7 | Mismos datos en ambos modos; medido con el bench |
| **T14.10** · S51 | `test(workorder): verify evolution scenarios and upgrade` | Todas | Escenarios de §14 de punta a punta y migración desde `0011` con datos; concurrencia y aislamiento |

Escenarios de §14: diagnóstico gratuito y facturable, reparación rechazada y aprobación parcial
(T14.1, T14.3, T14.4); cancelación interna y trabajo interno (T14.1, T14.3); diagnósticos,
varios dispositivos e inspecciones (T14.5, T14.11); flujo obligatorio u opcional (T14.7); calidad (T14.6);
técnicos, prioridad y secretos (T14.2, T14.8); entregas, reaperturas, migración, idempotencia y
aislamiento (T14.10).

## Fuera de alcance

Frontend · BPMN o diseñador de flujos · precios, impuestos y cobros · almacenamiento de archivos ·
usuarios y permisos · integración real con los otros motores.

## Decisiones del dueño sobre las propuestas

- **A1** La cancelación de la orden es un comando explícito; nunca se deduce (R9).
- **A2** La inspección es una **entidad propia**, no una nota (R12).
- **A3** Los umbrales de urgencia los pasa el host en la consulta (R15).
- **A4** **La plantilla define** si el diagnóstico puede empezar sin autorización (R13).


## Log

- **L2** — Revisión con Codex: primera pasada NO ACORDADO con 8 hallazgos y segunda con 4; aceptados.
- **L3** — Selecciones del dueño: «Comando explícito», «Entidad propia», «Los pasa la app», «Lo define la plantilla».
- **L4** — Revisión externa de #151 (P1–P7 y orden de tareas), aplicada. Selecciones: diagnóstico obligatorio admite «Cualquier resultado»; cancelada recuperable «Sí, con comando»; el cambio de equipo sin nueva revisión, ya en `main`, se corrige «Ahora, en PR aparte».
- **L5** — Revisión externa: precisar R13/R14 con diagnóstico obligatorio (aplicado). En #152, tiempo trabajado y pasos marcados cuentan como trabajo al cambiar equipos.
- **L1** — Pedido del dueño, textual:

````text
revisando el dominio me tope con lo siguiente te dejo el pront 
Necesito realizar una evolución del motor WorkOrder del repositorio `pazos-dev/engines`, incorporando las siguientes decisiones de dominio y arquitectura.

## 1. Instrucciones generales

Antes de implementar:

- Leer los `AGENTS.md` aplicables, el plan original de WorkOrder, el tablero de tareas y la implementación actual.
- Utilizar obligatoriamente la skill **Pragmatic Programming**.
- Analizar los contratos reales de Catalog, Billing, Inventory, Identity, Warranty y Documents.
- Reutilizar las funcionalidades existentes y evitar duplicación, sobreingeniería y refactorizaciones innecesarias.
- Mantener Clean Architecture, CQRS, principios SOLID, aislamiento multiempresa e independencia del host.
- Identificar las decisiones del plan original que deben actualizarse.
- Preparar una PR de planificación detallada antes de modificar la implementación.

## 2. Catalog y líneas de trabajo

Mantener la separación actual:

- Catalog define servicios y variantes.
- WorkOrder representa la ejecución técnica.
- Billing gestiona presupuestos, precios, impuestos y facturación.

Las líneas deben seguir admitiendo referencias opcionales a servicios de Catalog, snapshots históricos y trabajos manuales.

Una línea de WorkOrder no debe convertirse en una línea comercial ni contener precios.

## 3. Estados de WorkOrder

Evolucionar el modelo de estados para distinguir cuatro dimensiones:

**Estado técnico:**

- Recibido.
- En diagnóstico.
- En ejecución.
- En espera.
- En control de calidad.
- Completado.

**Estado de autorización:**

- Sin presupuestar.
- Presupuestado.
- Esperando aprobación.
- Aprobado.
- Aprobado parcialmente.
- Rechazado.

Contemplar también autorizaciones pendientes para trabajos adicionales.

**Estado administrativo:**

- Abierto.
- Cerrado.
- Cancelado.

**Estado de custodia:**

- En custodia.
- Entregado parcialmente.
- Entregado, cuando corresponda.

Mantener los destinos de elementos y salidas ya existentes, incluidos los trabajos internos.

Evitar una única máquina de estados que mezcle responsabilidades incompatibles. Derivar los estados de las líneas, autorizaciones, hechos de presupuesto, cierres y entregas cuando sea posible.

Permitir obtener un estado principal para la interfaz sin perder las dimensiones independientes.

Los presupuestos pertenecen a Billing. WorkOrder conserva sus referencias y las revisiones de alcance de las líneas asociadas. Crear un presupuesto no equivale a autorizar el trabajo.

## 4. Estados de las líneas

Separar explícitamente:

- `pending`
- `authorized`
- `in_progress`
- `on_hold`
- `done`
- `rejected`
- `cancelled`

`rejected` representa un trabajo no aceptado por el cliente.

`cancelled` representa una cancelación operativa o interna.

Registrar motivo, fecha, autor y trazabilidad de la decisión.

Revisar las transiciones, los estados derivados de la orden, las condiciones de cierre y la publicación de eventos para contemplar ambos estados terminales.

Si el cliente retira una autorización después de haberse iniciado el trabajo, conservar las ejecuciones, consumos y autorizaciones históricas. No tratar esa situación como si el trabajo nunca hubiera comenzado.

## 5. Diagnóstico

El diagnóstico debe contemplarse desde tres dimensiones:

1. Etapa técnica de la orden.
2. Línea de trabajo ejecutable.
3. Informe técnico versionado.

Introducir una clasificación de líneas que permita distinguir inicialmente:

- `diagnosis`
- `work`
- `quality_control`

Analizar los nombres definitivos según las convenciones del repositorio.

Reutilizar las capacidades existentes de Line: asignación de técnicos, tiempo trabajado, checklist, cantidad, ejecución, materiales y autorizaciones.

El diagnóstico puede realizarse independientemente de la autorización de una futura reparación, respetando las condiciones de autorización del propio diagnóstico.

Permitir varios diagnósticos por orden y su asociación a dispositivos concretos.

Extender las notas de diagnóstico con resultados estructurados cuando corresponda:

- Reparable.
- No reparable.
- Falla no encontrada.
- Requiere pruebas adicionales.

Conservar observaciones, mediciones, conclusiones, trabajos recomendados, autor, fecha, versiones y evidencias.

No incorporar precios ni reglas comerciales al dominio de WorkOrder.

El diagnóstico debe poder ser gratuito, facturarse siempre, facturarse únicamente cuando no se acepta la reparación o descontarse posteriormente del precio de reparación. Estas condiciones las gestiona Billing mediante la coordinación del host y deben ser aceptadas por el cliente cuando corresponda.

## 6. Flujo de trabajo configurable

Evolucionar las plantillas existentes para permitir definir etapas y requisitos operativos configurables por empresa y tipo de trabajo.

Ejemplos:

- Taller electrónico: recepción, diagnóstico, reparación, control de calidad y entrega.
- Instalación informática: planificación, instalación, pruebas y entrega.
- Mantenimiento preventivo: inspección, mantenimiento y verificación.
- Reacondicionamiento: inspección, reparación, pruebas y destino a stock.

Permitir que el diagnóstico y el control de calidad sean obligatorios u opcionales según la plantilla.

Cuando una etapa sea obligatoria, definir las condiciones que deben cumplirse antes de continuar o cerrar la orden.

Las excepciones deben estar autorizadas, justificadas y auditadas.

Congelar la versión de la plantilla aplicada a la orden. Modificar una plantilla no debe alterar retroactivamente las órdenes existentes.

No construir un motor BPMN ni un diseñador genérico de workflows. Implementar la solución más sencilla que cubra estos casos.

## 7. Recepción e inspección física

Mantener Intake como agrupador de recepciones.

Incorporar la inspección inicial por dispositivo, diferenciando:

- Motivo de entrada comunicado por el cliente.
- Estado físico del dispositivo.
- Accesorios recibidos.
- Daños visibles.
- Identificadores.
- Observaciones.
- Evidencias fotográficas.
- Quién realiza la inspección y cuándo.

Evolucionar el sistema de notas contemplando inicialmente:

- Nota general.
- Falla reportada.
- Inspección de recepción.
- Diagnóstico.
- Control de calidad.
- Inspección de entrega.

Reutilizar notas tipadas y versionadas cuando sea suficiente. Introducir una entidad Inspection independiente únicamente cuando las reglas estructuradas del negocio lo justifiquen.

Permitir inspecciones y checklists configurables según el tipo de dispositivo o plantilla.

Registrar la condición de recepción y entrega sin sobrescribir las evidencias históricas.

## 8. Imágenes y documentos

Reutilizar `attachmentIds` para asociar documentos a notas, diagnósticos, inspecciones y controles de calidad.

Soportar mediante referencias opacas:

- Fotografías de recepción.
- Fotografías de daños.
- Evidencias de diagnóstico.
- Fotografías antes y después de la reparación.
- Resultados de pruebas.
- Videos e informes.

WorkOrder no almacena archivos binarios ni depende directamente de un proveedor de almacenamiento.

El motor Documents y el host son responsables de almacenar, autorizar y recuperar los archivos.

Garantizar el aislamiento multiempresa de las referencias.

## 9. Acceso a dispositivos

Conservar la funcionalidad Device Access existente.

Evaluar la incorporación del tipo de acceso:

- PIN.
- Contraseña.
- Patrón.
- Otro.

Mantener cifrado, autorización mediante el host, auditoría de consultas y eliminación al entregar el dispositivo.

Nunca incluir secretos en logs, notas, eventos, snapshots comerciales ni respuestas generales de órdenes.

Revisar las reglas para reemplazos, entregas parciales y reingresos.

## 10. Gestión de técnicos

Incorporar la figura del responsable general de la orden, diferenciándola de:

- Técnicos asignados a cada línea.
- Técnico que ejecutó un trabajo.
- Técnico que registró tiempo.
- Persona que realizó un cambio administrativo.

Permitir asignación y reasignación con historial, motivo, autor y fecha.

Reutilizar TimeEntry, cronómetros y agenda existentes.

Identity mantiene la gestión de usuarios y permisos. WorkOrder utiliza identificadores opacos.

No confundir asignación de un técnico con autorización para acceder a información sensible.

## 11. Prioridad, urgencia y esperas

Añadir prioridad explícita:

- Baja.
- Normal.
- Alta.
- Crítica.

Mantener separado el plazo comprometido `promisedAt`.

La urgencia debe derivarse del tiempo restante, utilizando umbrales configurables por empresa, sin necesidad de procesos continuamente ejecutándose.

Registrar los cambios de prioridad y fecha comprometida con autor, fecha y motivo.

Incorporar motivos de espera estructurados cuando corresponda:

- Esperando repuesto.
- Esperando cliente.
- Esperando autorización.
- Esperando proveedor.
- Otro.

Conservar los periodos de espera y sus motivos históricos.

## 12. Control de calidad

Permitir líneas y registros de control de calidad asociados a trabajos o dispositivos concretos.

Contemplar checklist, resultado, observaciones, evidencias, técnico responsable e historial.

Cuando la plantilla lo exija, impedir el cierre hasta que los controles obligatorios estén satisfechos.

Contemplar un resultado fallido que obligue a realizar correcciones o retrabajos sin destruir el historial anterior.

## 13. Arquitectura y compatibilidad

Mantener:

- Dominio independiente de infraestructura.
- API pública CQRS.
- Persistencia PostgreSQL y adaptador en memoria.
- Transacciones mediante Unit of Work.
- Idempotencia.
- Concurrencia optimista.
- Historial inmutable.
- Outbox.
- Migraciones SQL.
- Aislamiento multiempresa y RLS.
- Independencia de HTTP y frameworks.

Revisar los efectos de los cambios sobre las garantías, materiales, ejecuciones, cierres, entregas y eventos existentes.

Definir una estrategia de migración para órdenes y líneas actualmente persistidas sin perder información histórica.

Revisar especialmente la custodia de equipos reemplazados y las compensaciones de materiales tras una reapertura.

No introducir dependencias directas entre motores ni obligar a configurar los otros motores para utilizar WorkOrder de manera independiente.

## 14. Testing y criterios de aceptación

Aplicar TDD y pruebas por comportamiento, incluyendo PostgreSQL real cuando corresponda.

Como mínimo, verificar:

- Reparación sencilla con diagnóstico gratuito.
- Diagnóstico facturable y reparación rechazada.
- Aprobación parcial.
- Cancelación interna diferenciada del rechazo del cliente.
- Trabajo interno sin autorización comercial.
- Diagnósticos múltiples.
- Orden con varios dispositivos.
- Diagnóstico obligatorio y opcional.
- Control de calidad aprobado y fallido.
- Inspecciones y evidencias versionadas.
- Reasignación de técnicos.
- Cambios de prioridad y vencimiento.
- Protección de secretos.
- Entregas parciales y reaperturas.
- Migración de datos existentes.
- Idempotencia, concurrencia y aislamiento multiempresa.

Verificar que todas las funcionalidades previamente implementadas continúan funcionando.

## 15. Consideraciones para el futuro frontend

Diseñar el API de manera que una misma orden pueda presentarse en dos modos:

**Modo sencillo:** recepción, dispositivo, falla, diagnóstico, trabajos, presupuesto, reparación y entrega.

**Modo avanzado:** múltiples dispositivos, líneas detalladas, materiales, ejecuciones parciales, técnicos, controles, agenda, salidas y trazabilidad completa.

No crear dos modelos de dominio diferentes ni dos clases de órdenes por esta distinción visual. Ambos modos representan el mismo WorkOrder.

El cambio de modo debe ser una preferencia de presentación, sin alterar los datos ni las reglas de negocio.

No desarrollar el frontend dentro de esta tarea.

## 16. Entregable inicial

Antes de implementar código:

1. Realizar el relevamiento del estado actual.
2. Identificar qué funcionalidades ya existen, cuáles requieren cambios y cuáles son nuevas.
3. Documentar las decisiones y las reglas de negocio.
4. Definir entidades, objetos de valor, invariantes, comandos, consultas y eventos afectados.
5. Diseñar la estrategia de migración y compatibilidad.
6. Dividir el trabajo en tareas incrementales con dependencias y criterios de aceptación.
7. Actualizar el plan y el tablero.
8. Subir una PR exclusivamente con el plan detallado para su aprobación.

Después de aprobarse el plan, implementar siguiendo Pragmatic Programming, con cada tarea respaldada por pruebas y commits verificados.
````
