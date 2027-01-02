# WorkOrder — motor de órdenes de trabajo

Plan de la tarea T9 (`odd/tasks/erp-modular.md`): `engines/workorder` con `@pazos-dev/workorder-core` y
`@pazos-dev/workorder-postgres`. Estado: **aprobado, en implementación**. El motor sale
completo: no hay una versión reducida.

> La evolución del dominio posterior a T9 está en [workorder-evolution.md](workorder-evolution.md).

## Cómo retomar

- Spec **S17** y S18–S33 · Fase 5 · depende de T2 (convenciones), T3 (Party opaco) y T6 (Inventory).
- Superficie de edición: `engines/workorder/**`. Ningún motor importa el paquete de otro.
- Leer hasta `## Log`. No quedan decisiones abiertas para T9.1.
- Tablero: marcar cada task en `odd/tasks/estado.md`. Gates: `pnpm check`, `pnpm lint`,
  `pnpm format:check`.

## Idea central

Una orden es una **transformación**: recibe cosas, les aplica un trabajo y devuelve resultados.

```
ENTRADAS (0..n)    →   TRABAJO                          →   SALIDAS (0..n)
cosa + descripción     líneas, pasos, materiales,           cosa + destino previsto y real
                       diagnóstico, tiempo, turnos
```

## Specs

- **S17** — Pedido del plan maestro:
  > "**WorkOrder — Órdenes de trabajo**"
  > "Prioridad alta para servicios técnicos"
  > "Trabajos, tareas, técnicos, materiales, diagnósticos, equipos y seguimiento."
- **S18** — Tipo de orden. Es de **cliente** (`partyId` opaco + snapshot) o **interna** (del taller).
  El tipo vale para toda la orden y no cambia. Si el cliente vende o abandona una cosa, la orden de
  cliente la cierra con ese resultado y una orden interna la recibe.
  > "tal ves el taller quiere hacer ordenes de trabajo para reacondicionar un celular viejo para vender o extraerle piezas"
- **S19** — Entradas, salidas e ingreso. Una orden tiene 0..n entradas y 0..n salidas. Sin entradas
  es un trabajo sin cosa (instalación), con descripción y lugar. Cada cosa lleva tipo, etiqueta,
  identificadores y atributos libres; no hay campos propios de un rubro. Un **ingreso** agrupa las
  órdenes recibidas juntas; cada placa de una empresa es una orden.
  > "un cliente que peude ser una empresa da unas placas de celulares para hacerlas funcionar  ahi se puede manejar cada una por separado"
- **S20** — Destino. Se declara un objetivo al abrir; el destino real se registra al terminar y puede
  diferir, con motivo: devolver a cliente (reparada o sin reparar), a stock, convertida en repuestos,
  descarte, o retenida por el taller (venta o abandono). Una orden no cierra con entradas sin destino.
  No completar es un resultado válido con motivo.
  > "se puede dar el caso que no se completen"
- **S21** — Líneas y estados. Línea: `pending → authorized → in_progress → done`, más `on_hold` (con
  motivo) y `cancelled`. El estado de la orden se deriva de sus líneas. Las etapas propias del negocio
  son etiquetas del host. Cada línea tiene pasos/checklist, responsables (`actorId`) y referencia
  opaca de servicio con snapshot. La referencia es **opcional**: una línea puede cargarse a mano con
  descripción libre (decisión del dueño).
- **S22** — Autorización sin importes. En órdenes de cliente registra quién decidió, cuándo, por qué
  medio, sobre qué líneas y qué versión del alcance, con referencia opaca al presupuesto. Cambiar el
  alcance exige autorizar lo nuevo. Las órdenes internas no la necesitan.
- **S23** — Historial. Toda operación guarda autor y fecha en un registro que solo se agrega. Notas y
  diagnósticos se versionan: corregir crea una versión nueva; nada se borra. Adjuntos por id opaco.
  > "debe manejar registros tambien de quien hizo cada cosa los cambios he historia de notas y diagnostico."
- **S24** — Materiales y encadenado. Material previsto, usado, devuelto o descartado, con referencia
  opaca. El motor no mueve stock: publica por outbox y el host llama a Inventory, al completar la
  línea. Una salida de una orden puede ser entrada o material de otra, con trazabilidad al origen.
- **S25** — Plantillas. Definen líneas, pasos, materiales y duración estimada. Son versionadas; la
  orden copia el contenido y no cambia si la plantilla cambia.
- **S26** — Tiempo. Cronómetro por técnico y línea (iniciar, pausar, cortar) más carga y corrección
  manual auditada. Un técnico puede tener varios corriendo a la vez y las horas se superponen.
  Separado de la duración estimada y del plazo de entrega (S33).
- **S27** — Agenda. Turnos con técnico, desde/hasta y lugar, ligados a una orden o línea; se rechaza
  la superposición de un mismo técnico, también bajo concurrencia.
- **S28** — Mantenimiento preventivo. Un plan genera órdenes por calendario o por uso (km, horas u
  otra unidad) informado por el host; generar dos veces la misma ocurrencia no duplica la orden.

- **S29** — Numeración por empresa, correlativa, visible e inmutable, desde 1000 (`OT-1000`).
  > "la numeracion no empiza desde la 0001 siempre a partir de la 1000"
- **S30** — Fronteras. El motor solo se ocupa de la orden: pagos fuera (la entrega registra quién
  entrega y quién recibe). Sin reloj propio: recibe por puerto el reloj único del backend; el host le
  pide generar lo preventivo vencido. Los permisos son de Identity y los controla el host.
- **S31** — Orden cerrada. Si tiene garantía, el reclamo lo maneja Warranty y el retrabajo es una
  orden nueva ligada a la original, que queda intacta. Si no la tiene, se
  reabre con motivo y autor, con permiso controlado por el host.
  > "orden cerrada pasa a garantia ya hay un motor de garantia en caso de no tener se modifica reabrido y especificando motivo y solo con permisos"
- **S32** — Clave del equipo: se puede guardar y recuperar para el trabajo; se guarda cifrada (cifrado por puerto
  del host), nunca en claro, ni en el historial ni en eventos. Cada lectura registra autor y fecha y
  la clave se borra al entregar. Un hash se descartó porque no permite leerla.

- **S33** — Plazo de entrega. Toda orden tiene fecha y hora prometidas; el tiempo restante se calcula
  contra el reloj, sin procesos corriendo. No se pausa en espera. Reprogramar exige motivo, queda en
  el historial y se conserva cuánto se esperó.
  > "si se da un tiempo a una orden tiene ese cronometro simepre no es por tecnico es el tiempo de entrega que hayq ue darle al cliente eso es para todas las ordenes"

- **S34** — Una salida entra como **cosa** en una sola orden: usarla de nuevo como origen de una entrada
  se rechaza, también bajo concurrencia. Como origen de material puede repetirse: las cantidades las
  controla Inventory.
- **S35** — Reingreso. Reabrir sirve para correcciones. Con una cosa ya entregada, trabajar sobre ella,
  guardar su clave o volver a entregarla exige antes registrar que volvió (quién, cuándo).
- **S36** — Trazabilidad. Cada `returned` indica el hecho de consumo que revierte y no lo supera. La
  compensación porque Inventory rechazó un consumo es un hecho distinto de la devolución física. Cada
  ejecución guarda la revisión de alcance y la autorización que la cubría.

## Decisiones heredadas

- **D1** ids opacos y snapshots, sin imports entre motores · **D2** multiempresa con RLS forzado,
  `companyId` fuera de los DTO, `actorId` opaco · **D12** Warranty no ejecuta trabajo técnico ·
  **D16** superficie `engines/workorder/**` · **D17** migraciones versionadas y tests de
  concurrencia/idempotencia. **D3** no aplica: el motor no guarda dinero.

## Contratos con otros motores

- **Warranty** (`engines/warranty/docs/host-adapter.md`): por línea terminada o parcial, exponer
  `executionId` estable, `workOrderId`, `lineId`, cantidad y fecha efectiva.
- **Inventory / Billing**: `reference` opaca de demanda; no duplicar consumos ya registrados.
- **Catalog**: `serviceId` / `ServiceVariant.id` opacos; copiar nombre, variante, tiempo y repuestos.
- **Valuation** (fuera de esta superficie): repartir el costo de una entrada entre sus salidas
  requiere una operación que hoy no se verificó que exista; se planifica aparte.

## Fuera de alcance

Precios, impuestos y cobros · stock · garantías y reclamos · archivos y PDF · usuarios y permisos ·
avisos · horarios laborales, feriados y búsqueda de huecos libres.

## Diseño acordado (revisión con Codex)

Completa las specs; ante una duda mandan `## Specs`.

### R1 — Línea y orden

| Línea | Pasa a |
|---|---|
| `pending` | `authorized`, `cancelled` |
| `authorized` | `in_progress`, `on_hold`, `pending` (cambió el alcance), `cancelled` |
| `in_progress` | `done`, `on_hold`, `pending` (cambió el alcance), `cancelled` |
| `on_hold` | el estado del que salió, `pending`, `cancelled` |
| `done` | `pending` (cambió el alcance), solo en una orden reabierta |
| `cancelled` | ninguno |

La finalización técnica se deriva y no se guarda, con esta precedencia: sin líneas → `open`; todas
`cancelled` → `cancelled`; todas las no canceladas `done` → `done`; alguna `in_progress` →
`in_progress`; alguna `on_hold` → `on_hold`; alguna `done` → `in_progress`; resto → `open`.

**Cierre** es un comando aparte y sí se guarda: exige finalización `done` o `cancelled` (o sin líneas,
con motivo), todas las entradas con destino y ningún cronómetro abierto. **Entrega** es otro hecho,
solo en órdenes de cliente cerradas, y puede ser parcial por cosa. Una orden cerrada no acepta
cambios de trabajo. **Reapertura** (solo sin garantía, S31) exige motivo; conserva ejecuciones,
entregas, autorizaciones y número, y permite agregar líneas o ampliar el alcance de una `done`.

### R2 — Alcance y autorización

Cada línea tiene una revisión. La cambian servicio, descripción, cantidad y materiales previstos; no
la cambian responsables, pasos, notas ni consumos reales. Una autorización o rechazo apunta a pares
(línea, revisión) y se conserva. Sin autorización de la revisión vigente no se inicia ni completa; el
cambio devuelve la línea a `pending`. El alcance de una línea `done` solo se edita con la orden reabierta;
`cancelled` es terminal y reemplazarla exige una línea nueva. En órdenes internas cada revisión nace autorizada, con su autor.
Un rechazo deja la línea `cancelled` con motivo.

### R3 — Entradas y salidas

Entradas, líneas y salidas tienen id estable. Cada salida declara de qué entradas proviene (ninguna si
es algo nuevo, como en una instalación); una línea indica sobre qué entradas trabaja. Cada entrada
registra su disposición aunque no quede nada físico (transformada, devuelta, descarte, retenida). El
encadenado referencia (orden, salida).

### R4 — Ejecuciones y Warranty

Cada línea tiene cantidad objetivo (`Decimal` de `@pazos-dev/money`). Cada avance es una
**ejecución** inmutable: `executionId`, línea, cantidad, fecha efectiva, autor. La suma no supera el
objetivo; `done` exige alcanzarlo. Más trabajo sobre una línea `done` es una línea nueva o un objetivo
ampliado por una revisión autorizada; las ejecuciones anteriores siguen contando. Mismo id y mismos datos repite el resultado; datos distintos es
conflicto. Se consulta por `executionId`. El mapeo entre línea de resolución de Warranty y línea de
orden, y la reconciliación de revisión y cantidad pendiente antes de crear trabajo, son del host.

### R5 — Materiales

Hechos inmutables con id, material, cantidad, unidad y línea: `used` (se consumió), `discarded` (se
arruinó), `returned` (revierte un consumo registrado y el material vuelve, hasta el consumo neto pendiente).
Retirar material que no se consume no genera ningún hecho. Lo previsto es alcance, no un hecho. Una
corrección es un hecho compensatorio. El motor es el origen del consumo técnico: publica al quedar la
línea `done` o `cancelled` lo aún no publicado, y enseguida toda corrección posterior. Billing no
vuelve a consumir ese id. Si Inventory rechaza definitivamente, el host registra la corrección.

### R6 — Idempotencia y concurrencia

Comandos reintentables según `docs/idempotencia.md`: reclamo y efecto en la misma UoW; estado,
historial y outbox atómicos. Las identidades de negocio (ejecución, hecho material, ocurrencia) son
permanentes y distintas de esas claves. Toda mutación de una orden exige `expectedRevision`. El número
sale de un contador por empresa bloqueado en la misma transacción, único por `(company_id, number)`;
puede haber huecos.

### R7 — Clave del equipo

Fuera de agregados, snapshots, historial, eventos, errores y respuestas idempotentes. La lectura no se
guarda para replay. Leer y entregar se serializan sobre la orden; entregar la cosa borra su cifrado en
la misma transacción.

### R8 — Agenda, cronómetros y preventivo

Turno `[desde, hasta)` con `desde < hasta`: programado → realizado o cancelado; el cancelado no
bloquea; reprogramar aplica el mismo control concurrente. Cronómetro: corriendo ⇄ pausado → cortado;
un cortado no se reanuda y se corrige con un ajuste auditado. Cerrar la orden exige cronómetros
cortados y cancela los turnos futuros. Ocurrencia preventiva única por empresa, plan y vencimiento
(fecha) o umbral (uso), sin depender de la revisión del plan. El calendario usa la zona horaria del
plan; los vencimientos atrasados se agrupan en una sola orden; una lectura de uso menor que la última
se rechaza.

## Tasks

Cada una incluye pruebas y depende de las anteriores. T9.2–T9.6 entregan dominio, comandos, consultas
y memoria de su concepto, con historial (S23) e idempotencia (R6) desde la primera mutación. Toda task
con PostgreSQL trae su migración `up`/`down`, RLS, paridad y las verificaciones de
`docs/multiempresa.md` y `docs/migraciones.md`.

- **T9.1** · S17 · `feat(workorder): scaffold workorder engine packages`
- **T9.2** · S18, S19, S21, S29, S33 · R1, R6 · `feat(workorder): add orders, intakes, items and lines`
- **T9.3** · S23 · `feat(workorder): add diagnosis and versioned notes`
- **T9.4** · S22 · R2 · `feat(workorder): add scope authorizations`
- **T9.5** · S24 · R4, R5 · `feat(workorder): add executions, materials and outbox events`
- **T9.6** · S20, S30, S31 · R1, R3 · `feat(workorder): add outputs, closing, handover and reopening`
- **T9.7** · S18, S19, S21, S23, S29, S33 · `feat(workorder): persist orders and history in postgres`
- **T9.8** · S20, S22, S24, S30, S31 · `feat(workorder): persist authorizations, executions and outputs`
- **T9.9** · S32 · R7 · `feat(workorder): add encrypted device access secrets` (memoria y PostgreSQL)
- **T9.10** · S25 · `feat(workorder): add work templates` (memoria y PostgreSQL)
- **T9.11** · S26 · R8 · `feat(workorder): add time tracking` (memoria y PostgreSQL)
- **T9.12** · S27 · R8 · `feat(workorder): add appointments without technician overlap` (ídem)
- **T9.13** · S28 · R8 · `feat(workorder): add preventive maintenance plans` (ídem)
- **T9.14** · S17–S33 · `docs(workorder): document model, contracts and readiness`

Agregadas tras la revisión externa (`L17`), cada una con su PR encima de la pila:

- **T9.15** · R6 · `fix(workorder): close transaction contexts and order timer audit entries` (incluye prueba
  PostgreSQL del borrado de claves por salida derivada)
- **T9.16** · S34 · `feat(workorder): consume an output as an item only once` (migración `0008`)
- **T9.17** · S35 · `feat(workorder): require re-entry before working on delivered things`
- **T9.18** · S36 · `feat(workorder): link returns to consumption and executions to scope`
- **T9.19** · `test(workorder): measure order writes with large orders`

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T9.
- **L2** — "no para estas copiando lo de system tech tal cual y qui van cambio vamos a planear como queremos el motor de ordenes y hasta donde llegar dame lo que me propones y te digo como lo veo y quiero llevar"
- **L3** — "el motor debe de salir completo y te voy a dar mi idea abstrapta para ver como la llebamos a implementacion. primero que esto es importante debe manejar registros tambien de quien hizo cada cosa los cambios he historia de notas y diagnostico.
  ahora mi idea abstrapta para las ordenes de trabajo es como una maquina, como una funcion para que me entiendas.
  le enttregas una cosa y devuelbe otra porque por ejemplo uno ot para cliente esta bien pero tal ves el taller quiere hacer ordenes de trabajo para reacondicionar un celular viejo para vender o extraerle piezas ves o se puede dar el caso que no se completen ejemplo clasico una ot con sus dispositivo cliente inspeccion que lleva y los servicios a realizar al terminas se le entrega al cliente y da dinero. Otra es un cliente que peude ser una empresa da unas placas de celulares para hacerlas funcionar  ahi se puede manejar cada una por separado pero tambien por ejemplo hacer una ot que no sea de un cliente sino del propio taller para hecchar andar un ispositivo si se completa da un dispositivo. o bueno ahi el cleinte se puede tener el propio taller no crees?"
- **L4** — Selecciones del dueño (2026-10): estado y aprobación por línea; stock a cargo del host al
  completar la línea; sin dinero; lista de entradas y salidas; entrada opcional; completo incluye
  plantillas, tiempo trabajado, agenda y mantenimiento preventivo; destino previsto al abrir; dueño
  por tipo de orden; turnos con control de choques; preventivo por calendario y uso; cronómetro y
  carga manual.
- **L5** — "la numeracion no empiza desde la 0001 siempre a partir de la 1000  si se necesita guardar la clave del equipo  con un hash el motor solos e encarga de la orden los pagos son fuera el motor no tiene reloj propio el reloj va aparte. un solo reloj paara el motor pero no creo que este bien que lo maneje le motor es mejor crear un solo reloj apra todo el backend  no tener varios  despues vemos como manejamos eso orden cerrada pasa a garantia ya hay un motor de garantia  en caso de no tener se modifica reabrido y especificando motivo y solo con permisos pero los permisos son para identity"
- **L6** — Cierre de abiertos: clave cifrada y recuperable; retrabajo en garantía como orden nueva
  ligada; "no enttiendo lo del reloj bien explicamelo si se da un tiempo a una orden tiene ese cronometro simepre no es por tecnico es el tiempo de entrega que hayq ue darle al cliente eso es para todas las ordenes"; plazo que no se pausa pero se reprograma; tiempo trabajado con varios cronómetros a la vez.
- **L7** — "si arranca yaa tiene stodo el plan hazle una revision con el agente de openai y ponte deacuerdo y cuando est epuedes arrancar con el motor recuerda usar pragmatic progrmaing y usar la forma de programar que uso". Revisión con Codex: 11 hallazgos aceptados (R1–R8 y tasks T9.1–T9.14).
- **L8** — Porción 1 de la rama: plan acordado (`92d3dd40`) y T9.1 (`e21520a5`, cierre `61affbd5`); revisión nativa no requerida (riesgo medio, bajo presupuesto). T9.2 se entrega en dos unidades: dominio y aplicación.
- **L9** — Líneas sin servicio de catálogo permitidas: "Se puede a mano". Revisión de T9.2 (`review-28f49e279285fb48`) escalada: el validador rechazó la copia genérica de entradas; se reemplaza por lectura explícita de campos. Pendientes informativos para T9.7: `runRead` de solo lectura, paginación con filtros dependientes del reloj, costo del historial en memoria.
- **L10** — Cierre de T9.2: revisión nativa aprobada (`review-2062f62bc8bd74f7`), arreglo final `4cb9431a` con las regresiones del verificador en verde. Gates completos en serie (`--workspace-concurrency=1`): en paralelo fallaban tests de tiempos y concurrencia de otros motores (Inventory, Warranty, Identity) con la máquina cargada; pasan aislados.
- **L11** — T9.3: revisión nativa aprobada (`review-3a35db37bf54390a`); el verificador halló que el puerto permitía reescribir versiones, corregido en `50da54d9`. PRs apiladas #125 (plan), #126 (T9.1), #127 (T9.2) y la de T9.3.
- **L12** — T9.4: revisión nativa aprobada (`review-06dbb83854273181`) y verificador con todo cumplido; cierre en `871ce339`.
- **L13** — T9.5: revisión nativa aprobada (`review-bab7cf0bdbda74dd`); el verificador halló 4 fallos en outbox y materiales, corregidos en `f49b99f4`. Eventos de ejecución en cada avance, parciales incluidos; los de material al quedar la línea terminada o cancelada.
- **L14** — T9.6: revisión nativa aprobada (`review-2291bc28f68eac82`); el verificador halló 3 incumplimientos, corregidos en `331be8f1`. El dueño pidió seguir sin parar: PostgreSQL y el resto, una PR por tarea.
- **L15** — Pedido del dueño: cada PR la revisa además un agente de OpenAI. Codex revisó #126–#133 sin bloqueantes; correcciones en `ea9e2b9b` (#133) y `c8a0499d` (PR de correcciones). T9.7 y T9.8 sin revisión nativa (`managed_assets_outdated`). El rol `erp_outbox_coordinator` se crea con la misma carrera en Treasury, Warranty y Billing: pendiente fuera de T9.
- **L16** — Decisiones del dueño tras T9: entregar una salida derivada borra la clave del equipo; terminar o cancelar una línea corta sus cronómetros; los turnos siguen listados por creación; publicar los hallazgos de Codex en las PRs.
- **L17** — El dueño trajo una revisión externa de #125–#142; sus 8 puntos se verificaron contra el código y son ciertos (la fuga de contexto de conexión, reproducida; Treasury tiene el mismo código). Aprobó: arreglar conexión (WorkOrder y Treasury, este en PR aparte), auditoría y pruebas, benchmarks; salida como entrada una sola vez; registrar reingreso; referencia de devolución y revisión en ejecuciones.
- **L18** — Decisión del dueño: cada salida indica si **es el equipo mismo** (reemplaza a la entrada) o una **parte**. Solo entregar la primera saca el equipo del taller (borra su clave y exige reingreso); entregar una parte no. Precisa S35 y la decisión L16 sobre salidas derivadas.
