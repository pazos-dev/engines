# Bajo mínimo global y avisos del registro

El motor sabe el mínimo por par y `register` devuelve avisos —pero solo de los pares que el movimiento
tocó y como valor de retorno. Faltan las dos cosas que decidió el dueño (D15 del encaje): una
**consulta global** de todo lo que está hoy bajo mínimo, y una **comunicación** que el registro emite
cuando un movimiento deja un par bajo mínimo o sin stock.

Estado: **diseño cerrado en este documento; sin implementar.**

## Specs

- **S1** — Nueva lectura global: «todo lo que está hoy bajo mínimo», paginada por keyset
  (artículo + almacén), devolviendo por par la **disponible** (física − reservas activas) junto al
  mínimo declarado. Solo lectura; no toca existencias. Va como método nuevo del lector de mínimos
  (`listBelowAfter(after, limit)`), con sus casos en la suite de contratos.
- **S2** — El registro de un movimiento emite por un **puerto de salida** (`StockAlertSink`) los pares
  tocados que quedaron bajo mínimo o sin stock. El sink es un puerto requerido de las dependencias del
  registro y lo arma el host —`movementDependencies(articles, lots, alerts)`— porque la distribución
  (email, cola, dashboard) es del anfitrión, no del motor.
- **S3** — Sin stock es un hecho, no un umbral: un par tocado con disponible **0** avisa aunque no
  tenga mínimo declarado. El evento distingue `belowMinimum` (tiene mínimo y la disponible quedó por
  debajo) de `outOfStock` (la disponible quedó en cero).
- **S4** — Los avisos siguen viajando en la respuesta de `register` como hoy: el sink es un empuje
  adicional, no un reemplazo; el host elige cuál usar.
- **S5** — Un reintento del mismo id no re-emite: el read-back del `insert` sale antes del camino de
  avisos, como hoy.
- **S6** — La disponible de los avisos y de la consulta global es siempre «física − reservas activas
  restantes», la misma cuenta que ya hace `minimumAlerts`: el sink no recalcula nada nuevo.

## Tasks

- **T1** · S1, S6 · inline · `feat(inventory): list every pair currently below its minimum` — método
  nuevo en `StockMinimumReader` (`listBelowAfter`), la entrada que devuelve (par, disponible, mínimo),
  su SQL en el adaptador (mínimos ⨝ sumas de existencia y de reservas activas, en una sola consulta) y
  los casos de su suite de contratos.
- **T2** · S2, S3, S5 · inline · `feat(inventory): emit stock alerts through a sink` — tipo
  `StockAlertSink` y evento `StockAlert` en `application/movement`, `MovementDependencies.alerts`
  requerido, `movementDependencies(articles, lots, alerts)` en el facade, y `minimumAlerts` extendido:
  pares tocados sin mínimo entran a la cuenta y un disponible en cero emite `outOfStock`.
- **T3** · S1-S6 · inline · `test(inventory): cover the global below-minimum query and the alerts` — un
  test por regla: la consulta global pagina por keyset y recorta con `limit + 1`, el sink recibe
  `belowMinimum` y `outOfStock` (incluido el par sin mínimo que quedó en cero), el reintento no emite,
  y la respuesta de `register` sigue trayendo los avisos.
- **T4** · S1-S3 · inline · `docs(inventory): document the below-minimum query and the alert sink` —
  README del core (puerto nuevo, paso de `register`, sección de mínimos) y registro acá.

## Fuera de alcance

- La distribución de los avisos (email, colas, dashboards): del host o de un motor de notificaciones
  aparte; el motor solo emite el hecho.
- Persistir el historial de avisos: el sink es emisión, no auditoría; si se quiere historial, es otro
  slice.
- Máximos o puntos de reposición: solo mínimos, como hoy.

## Log

- **L1** — «la smims... pero las alertas deberia de ser un motor encwrgado? yo creo que en inventario
  deberia tener un hoos para comunicarse» y «la query y una comunicacion cuando ocurre un lovimiento
  par aindicar que stock bajo o que slaio de stock bajo o sin stock» (decisión D15 del encaje: la
  query global falta y el registro comunica por un sink; la distribución es del host).
- **D1** — El sink es un puerto **requerido** y lo arma el host, igual que los catálogos: el estilo del
  motor no tiene puertos opcionales, y un sink nulo obligaría al caso de uso a decidir qué hacer con
  el hecho —que es del anfitrión.
- **D2** — «Sin stock» avisa sin mínimo: quedarse en cero es un hecho, no un umbral; el detalle que el
  encaje dejó abierto se cierra acá.
- **D3** — La consulta global entra como método del lector de mínimos y no como lector aparte: es la
  misma pregunta (mínimos) con otro recorrido, y un lector nuevo duplicaría el puerto del concepto.
- **D4** — La disponible de ambos caminos es la cuenta que ya existe (`minimumAlerts`): ninguna
  cuenta nueva, ningún viaje nuevo al puerto de reservas para el sink.
- **L2** — Entrega (2026-12-14): implementado y verificado — RED 10 fallos observados → GREEN core
  489/489 y postgres 227/227 en base aislada `inventory_below`, lint y prettier limpios. Commits: la
  lectura global / el sink y su cableado / los docs.
- **D5** — `StockMinimumAlert` fue reemplazado por `StockAlert` (unión discriminada con `kind`,
  `minimum` nulable para `outOfStock`): el evento lo pide T2 y S4 mantiene la misma lista en los dos
  canales. Cambio de API pública con esta decisión registrada.
- **D6** — Un par en cero con mínimo emite solo `outOfStock`: un aviso por par — quedarse en cero es el
  hecho (D2) y el umbral no agrega nada.
- **D7** — `outOfStock` se evalúa para cada par tocado de un movimiento que tiene efecto de salida
  —incluido el destino de un traslado— y una entrada sola jamás lo emite ni paga la lectura de
  reservas (S3 literal; la optimización de las entradas se mantiene).
- **D8** — La lectura global no falla con un cursor desconocido, a diferencia de los lectores de
  historial: el estado es vivo y un mínimo puede borrarse entre páginas; un cursor que apunta pasado
  lo borrado responde página vacía y quien quiere certeza re-lista desde `null`. Confirmado por el
  padre.
- **D9** — Una salida o traslado sin mínimos paga una lectura extra de existencias para el aviso
  (1→2 en `findByPairs`): el costo de detectar el cero después de escribir. Las cuatro aserciones
  «lee una vez» se actualizaron.
- **Residual** — El doble en memoria de `contracts.test.mjs` no implementa `listBelowAfter` y los
  casos de contrato nuevos corren solo en postgres; agregar el método al doble es un follow-up.
- **L3** — Corrección de la revisión nativa (2026-12-14): dos CRÍTICOS. R3-001 — el emit después del
  commit hacía el aviso irrecuperable (un sink transitorio rechazaba al llamador antes de recibir el
  resultado, y el reintento salía por read-back sin re-emitir): el emit ahora corre ADENTRO de la
  unidad de trabajo —el hecho y sus avisos commitean juntos y un sink que falla revierte el registro
  entero—; el puerto es la cola durable del anfitrión, no el envío. R3-002 — el cero se evaluaba para
  todo par tocado de un movimiento con salida, incluso la entrada o el destino de un traslado con
  mínimo (emitía `outOfStock` en vez del umbral): el cero ahora solo se mira en los pares de los que
  el hecho SACO (`outKeys`). Con ello D7 queda corregido: una entrada o un destino jamás emiten
  `outOfStock`; su aviso es el umbral. Los tests de ubicación y rollback se dieron vuelta y el corner
  de entrada sobre-reservada quedó pineado (86/86). Revisión aprobada y quemada tras el validador
  dirigido (lineage `review-17f1f22ec67a3a62`).
