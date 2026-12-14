# A producción: RLS, actor, barrido de vencidas y migraciones

Cuatro cosas separan al motor de una base de datos de producción, y las cuatro están en el plan del
encaje: la RLS no es `force` ni declara `WITH CHECK`, el movimiento no guarda quién lo hizo, nada
escribe `expired` en las reservas, y no hay motor de migraciones (limitaciones 3, 6, 8 y 9 del
encaje; decisiones D10 y D13 del dueño).

Estado: **diseño cerrado en este documento; sin implementar.**

## Specs

- **S1** — RLS de verdad: `force row level security` en las ocho tablas y `with check` explícito en
  todas las políticas. Con `force`, el dueño de las tablas deja de esquivar las políticas, así que la
  siembra y el mantenimiento corren con un rol dedicado (`bypassrls` para el motor de sistema) y los
  roles de aplicación quedan cubiertos por fila y por escritura.
- **S2** — El movimiento guarda quién lo hizo: `actorId` opaco en el DTO (`null` = hecho del sistema,
  sin actor conocido), validado como identidad cuando viene, persistido en la columna `actor_id` y
  rehidratado por el lector. Sin consultas nuevas: es auditoría, no un criterio de búsqueda.
- **S3** — El barrido de reservas vencidas: `ReservationCommands.sweepExpired(reservations, writer,
now)` marca `expired` toda reserva activa cuyo `expiresAt` ya pasó, con `now` aportado por el
  llamador — el dominio no lee el reloj. Idempotente: re correrlo no encuentra nada.
- **S4** — Correa de migraciones: tabla `schema_migrations` como libro mayor, migraciones incrementales
  `migrations/NNN-<topico>-{up,down}.sql`, y `migrate` que sobre una base vacía aplica el baseline
  (los `schema/*.sql` actuales, que quedan como fuente canónica de la creación desde cero) más las
  incrementales pendientes, y sobre una base existente aplica solo lo pendiente. `migrate down NNN`
  revierte en orden inverso.
- **S5** — Los cambios de esquema de este mismo slice son las primeras migraciones reales: el
  `force`/`with check` y la columna `actor_id` entran como `001` y `002`, y sus `down` los revierten.
  Crear desde cero y migrar desde la base vieja llegan al mismo esquema.
- **S6** — Las migraciones corren adentro de la transacción del libro mayor: o la migración y su
  registro committean juntos, o ninguna de las dos existe.
- **S7** — Los contratos de puertos que cambian (el lector de reservas gana el camino del barrido, el
  escritor/lector del movimiento gana `actor_id`) extienden sus suites, y el doble en memoria de
  `contracts.test.mjs` los implementa.
- **S8** — Ningún comportamiento aprobado cambia: `pnpm check` verde incluye las suites de contratos
  existentes, y la siembra de pruebas sigue funcionando con el rol que corresponda.

## Tasks

- **T1** · S1 · inline · `feat(inventory): force row level security with explicit checks` — `force` en
  las ocho tablas, `with check` en todas las políticas, el rol de siembra/mantenimiento explícito, y
  la migración `001` con su `down`.
- **T2** · S2 · inline · `feat(inventory): record who moved in the movement` — `actorId` en el DTO y
  la entidad, la columna `actor_id` en el escritor/lector, la migración `002` con su `down`, y los
  tests del nuevo campo de punta a punta.
- **T3** · S3 · inline · `feat(inventory): sweep expired reservations` — el camino de lectura
  (`findSweepable(now)`), `sweepExpired`, su caso de contrato y los tests (incluida la idempotencia y
  la que no debe barrerse).
- **T4** · S4-S6 · inline · `feat(inventory): add the migration harness` — `schema_migrations`,
  `migrate up|down`, el baseline sobre base vacía, la corrida de `001` y `002` sobre la base vieja, y
  los tests de ida y vuelta.
- **T5** · S1-S8 · inline · `test(inventory): cover the production slice end to end` + `docs` — los
  tests que crucen piezas (crear desde cero y migrar llegan al mismo esquema; el barrido con actor; la
  RLS con el rol de aplicación) y los READMEs con la sección de migraciones.

## Fuera de alcance

- Consultas por actor (`findByActor`): la auditoría es el campo; buscar por quién es otra necesidad.
- Un cron o scheduler: el barrido es un comando; quién y cuándo lo corre es del host.
- Migraciones de datos (backfill del histórico): `actor_id` nace nulo para lo ya registrado.
- `company_id` en catalog o las otras piezas del encaje que no son de este motor.

## Log

- **L1** — «la smigraciones esta bien tener la verison para crear cuandonse hace desde cero o la de
  migrsciones pero siempre tener el schema de la bd» y la fila del encaje «inventory a producción»
  (RLS force+WITH CHECK, actor en movimientos, barrido de reservas, migraciones; limitaciones 3, 6, 8
  y 9). D10: «el movimiento guarda quién lo hizo».
- **D1** — El baseline son los `schema/*.sql` actuales y siguen siendo la fuente canónica de la
  creación desde cero: las migraciones son para la base que ya existe, no una segunda forma de crear.
- **D2** — `actorId` es opcional y nulable, como `reference`: un hecho del sistema no tiene actor, y
  exigirlo rompería cada call site por un dato que no siempre existe. Opaqco: la identidad se valida
  (texto no vacío), el significado es de `identity`.
- **D3** — `now` del barrido lo aporta el llamador: el dominio no lee el reloj, y el cron del host ya
  sabe la hora.
- **D4** — Este slice se autoejercita: sus propios cambios de esquema son las migraciones `001` y
  `002`, así que la correa nace probada contra cambios reales y no contra un fixture de juguete.
- **D5** — Con `force`, la siembra y el mantenimiento usan un rol explícito en vez de depender de que
  el dueño escurve las políticas: la defensa vuelve a ser de la base, no del adaptador.
- **L2** — Entrega (2026-12-14): implementado y verificado — RED observado en actor, barrido y correa;
  GREEN core 500/500 y postgres 239/239 en base aislada `inventory_prod`, lint sin errores, prettier
  limpio. La correa probada ida y vuelta en una base desechable (baseline + `up`/`down 002`/`up`), y el
  `force` probado con el dueño atado y el rol `bypassrls` sembrando. Commits: RLS / actor / barrido /
  correa / docs.
- **D6** — Son SIETE tablas de inquilino, no ocho: el encaje contaba la que no era. La spec decía
  «ocho» y quedó corregido en la migración 001 y acá; `schema_migrations` no es tabla de inquilino.
- **D7** — El `files` del paquete postgres incluye `migrations/`: sin eso, una instalación del
  registro quedaría sin el SQL de las migraciones (el hueco lo señalo el worker y lo cerró el padre).
- **D8** — Una base con el esquema actual pero SIN libro mayor (creada fuera de `migrate`) revienta
  al migrar: la correa es para la base que ya existía antes del slice o la que nace vacía; el caso
  intermedio está documentado en el README con su rechazo ruidoso.
