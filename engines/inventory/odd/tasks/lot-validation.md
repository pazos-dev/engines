# Validación de lote en el motor de inventario

El motor guarda cantidades por `(artículo, depósito, lote, ubicación)`, pero el lote es un string
opaco: `LotId` no tiene maestro, FK, costo ni vencimiento (`domain/stock/value-objects/lot-id.ts`). El
maestro del lote vive en la aplicación que hospeda el motor, y eso es deliberado.

El problema: hoy el motor **confía en el llamador**. Se puede registrar un movimiento con un lote
inexistente o con el lote de otro artículo, y no hay error: la cantidad existe, el costo no.

Estado: **implementado** en `feat/inventory-lot-validation` — T1 `41fb73c`, T2 `25b2b94`, T3
`b903e67`, T4 `c797186`.

## Specs

- **S1** — Un movimiento que nombra un lote inexistente se rechaza antes de escribir nada.
- **S2** — Un movimiento que nombra un lote cuyo artículo dueño no es el del movimiento se rechaza.
- **S3** — Un lote cerrado no admite movimientos nuevos.
- **S4** — Un efecto de entrada (origen nulo) cuyo depósito de destino no es el depósito donde nació el
  lote se rechaza. Un traslado entre depósitos sigue permitido.
- **S5** — El motor no aprende qué es un costo, un proveedor ni un vencimiento: el puerto devuelve
  hechos, el dominio decide.
- **S6** — La validación corre una vez por cada `lotId` distinto del movimiento, y no rompe el camino
  idempotente: un reintento con el mismo id de movimiento se resuelve por read-back, sin revalidar contra
  un lote que ya no esté disponible por otra razón.

## Tasks

- **T1** · S5, S6 · inline · `feat(inventory): add lot catalog port` — interfaz `LotCatalog` con
  `describe(lotId): Promise<LotFacts | null>` y el tipo `LotFacts { articleId, closedAt }`, exportados por
  el barril de `application/movement` y por el barrel raíz.
- **T2** · S1–S4 · inline · `feat(inventory): reject movements with unusable lots` — errores nombrados
  (`UnknownLotError`, `LotArticleMismatchError`, `LotClosedError`, `LotNotInWarehouseError`) y las cuatro
  validaciones en `MovementCommands.register`, antes del lock y de la escritura de stock.
- **T3** · S1–S4 · inline · `test(inventory): cover lot validation rules` — un test por regla, más el caso
  de dos lotes distintos en un mismo movimiento y el traslado entre depósitos permitido.
- **T4** · S6 · inline · `test(inventory): keep movement idempotency with lot validation` — reintento con
  el mismo id no duplica ni falla por lote.

## Fuera de alcance

- Cambios de esquema: `movement` y `stock` ya llevan `lot_id`.
- Política de lote por artículo: ya existe (`LotPolicy = "none" | "required"` vía `ArticleCatalog`).
- Reglas de negocio del anfitrión sobre el lote (proveedor obligatorio en la baja, FIFO por proveedor,
  costo del lote, vencimiento): se aplican antes de llamar al motor y no entran acá.

## Log

- **L1** — «el.problema uqqe me decias en inventario con lotes cual era ?» y «sigue».
- **D1** — El puerto devuelve hechos y el dominio decide; no se expone un `assert...` desde el adaptador.
  Un puerto que valida obliga al llamador a saber la regla, que es justo lo que el dominio debe poseer.
- **D2** — `describe` devuelve `LotFacts` sin costo ni proveedor, para no meter dinero ni reglas
  comerciales en el core.
- **D3** — La validación va antes del lock por par: si el lote no sirve, no hay razón para serializar.
- **D4** — Sin tests de integración nuevos: las cuatro reglas son de aplicación y se prueban con un fake
  funcional de `LotCatalog`, como el resto de los puertos.
- **L2** — Entrega (2026-12-13): T1–T4 implementados en `feat/inventory-lot-validation` — 41fb73c
  (puerto), 25b2b94 (validaciones y cableado), b903e67 (tests de las reglas), c797186 (test de
  idempotencia). Verificado con `pnpm check` verde en tres corridas (worker ×2, padre ×1; core
  453/453, postgres 206/206), `pnpm lint` sin errores y `pnpm format:check` limpio. El slice quedó en
  618 líneas autoradas, pasado el corte de ~400: la forma de entrega (push, PR) la decide el dueño.
- **D5** — `LotFacts` gana `warehouseId` además de `{ articleId, closedAt }`: S4 no se puede validar
  sin el almacén de nacimiento, y el maestro del lote (facturación, D9 del encaje) lo conoce.
- **D6** — Los códigos de error siguen la convención del agregado: `UnknownMovementLotError`,
  `MovementLotArticleMismatchError`, `MovementLotClosedError`, `MovementLotNotInWarehouseError`
  (los nombres cortos del plan son los métodos: `unknownLot`, `lotArticleMismatch`, `lotClosed`,
  `lotNotInWarehouse`).
- **D7** — El puerto requerido cableó siete call sites fuera de los archivos del plan:
  `stock-rebuild.test.mjs`, los tres contratos de registro de `packages/postgres/tests/contracts`,
  `isolation.test.mjs`, `bench/src/engine.mjs` y los dos README. El bench filtra `lotOwnedIdentities`
  porque el seed repite códigos de lote entre artículos. Defecto preexistente encontrado y reportado
  (no arreglado, es anterior a la rama): `bench/src/fakes.mjs:16` pasa `company` como string plano y
  `movementDependencies` le llama `.equals`, así que el modo `engine` del bench ya fallaba en `main`.
- **D8** — Follow-ups que dejó el verificador independiente (veredicto: approve con follow-ups): las
  reservas siguen aceptando un `lotId` arbitrario sin validar (fuera de S1–S6, que hablan de «un
  movimiento»); el defecto preexistente del bench deja el modo `engine` muerto también en `main`; y el
  camino insert → describe → rollback solo está probado contra el falso UoW, sin composición propia
  en postgres. Los dos ejemplos de README que quedaron desactualizados y el pineo de la política
  «none» (el registro sin lote no consulta al maestro) se corrigieron en esta misma rama.
- **L3** — Verificación final (2026-12-13): verificador independiente (fallback del agente dedicado,
  caído por configuración de modelo): **approve con follow-ups**; los dos hallazgos de README y el
  pineo de la política «none» corregidos en `876c8e5`. Revisión nativa RDD del candidato de lógica
  (`a5173d7..c797186`, lentes risk + reliability, escalate item 3): **aprobada y quemada** (lineage
  `review-67bf360af6cf8cc9`). El tramo de docs (`c797186..876c8e5`) quedó assessado medium con
  `reviewDue: false`. Follow-ups abiertos: el bench roto en `main` (`fakes.mjs` pasa `company` como
  string), el `lotId` sin validar de las reservas, y la composición del rollback en postgres.
- **L4** — Cierre de follow-ups (2026-12-13): el bench quedó arreglado en `fix/inventory-bench-company`
  (PR #38) y el `lotId` de las reservas pasó a validarse contra `LotCatalog`:
  `reserve(unitOfWork, stocks, lots, reservations, writer, dto)` rechaza lote desconocido, de otro artículo o
  cerrado —sin mirar el almacén de nacimiento, porque el lote pudo llegar por traslado— y el reintento
  del alta no revalida. Queda abierto: la composición del rollback en postgres.
- **L5** — Cierre del último follow-up (2026-12-13): la composición insert → describe → rollback tiene
  su test contra postgres real (`test/inventory-lot-validation-rollback`): 2/2 en base aislada y la
  suite completa 208/208, con el caso de control que desmiente un arnés que no escribe. El verificador
  de reservas (approve con follow-ups) dejó tres abiertos: el alcance de empresa del maestro solo lo
  comprueba `movementDependencies` —la reserva se arma posicional, sin punto de arme que lo
  verifique—; la pregunta al maestro en `reserve` va fuera de la unidad de trabajo, así que un lote
  que se cierra entre la pregunta y la escritura queda reservado; y el conteo «1 (describe)» no está
  pineado en los caminos de rechazo por artículo o cierre.
- **L6** — Cambios pedidos por el dueño en la revisión de la cadena (2026-12-14): el alcance de empresa
  del maestro se comprueba también al armar las dependencias de la reserva
  (`reservationDependencies(lots)`, con la misma `CatalogScopeMismatchError`); el alta entera de la
  reserva corre adentro de la unidad de trabajo (`reserve(unitOfWork, ...)`), así el patrón de
  coordinación del cierre aplica a movimientos y reservas; el contrato del puerto `LotCatalog`
  documenta la coordinación —leer el lote `for update` por la misma sesión del motor— y
  `lot-closing-coordination.test.mjs` lo pinea (el cierre con `lock_timeout` espera al commit, y sin el
  lock pasa); el ejemplo armado a mano del README del postgres quedó con sesión acotada a empresa y el
  bench cuenta las identidades después del filtro de lotes. El mensaje de `CatalogScopeMismatchError`
  dejó de decir «article» porque ya cubre ambos catálogos.
