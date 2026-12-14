# FIFO por defecto en la salida

El motor obliga a quien registra a nombrar el lote de cada lado del movimiento: `assertLotPolicy`
rechaza con `MovementLotRequiredError` cualquier efecto de un artículo con lotes que no lo declare. La
decisión D11 del encaje con System-Tech lo cambia para la salida: sin lote indicado, el motor reparte
la cantidad entre los lotes por orden de primera entrada, como hace el corazón de las ventas de
System-Tech.

Estado: **implementado** en `feat/inventory-fifo-default`: T1-T3 como una unidad de trabajo con
sus pruebas, y los docs aparte.

## Specs

- **S1** — Un efecto de salida de un artículo con `lotPolicy: "required"` puede omitir el lote: el motor
  reparte la cantidad entre las identidades del par (lote + ubicación) por orden de primera entrada del
  lote y, dentro del mismo lote, por orden de ubicación. Si el efecto declara ubicación, el reparto se
  limita a las identidades de esa ubicación; si no, cubre todas las del par.
- **S2** — El lote explícito gana: nombrar el lote reproduce el comportamiento de hoy, exacto, sin
  reparto.
- **S3** — La entrada sigue exigiendo lote explícito: `MovementLotRequiredError` si un efecto `in` de un
  artículo con lotes no lo declara. El traslado puede omitirlo en el origen (FIFO) y lo exige en el
  destino.
- **S4** — El reparto no consulta el maestro de lotes: reparte existencia **física** y salta las
  identidades vacías. «Cerrado» es una compuerta para lo que se declara (D7 de lotes), no un filtro de
  lo que ya está guardado; cerrar un lote con existencia física restante es un problema del maestro.
- **S5** — La disponible del par no cambia: el registro sigue comprobando `cantidad <= física del par −
reservas activas restantes` **antes** de repartir, con `InsufficientAvailableStockError`. Como la
  disponible nunca supera la física, el reparto siempre completa.
- **S6** — El reparto queda auditado y la historia lo reproduce: el movimiento guarda su asignación por
  identidad (lado, lote, ubicación, cantidad), el lector la rehidrata junto al movimiento y
  `StockRebuild` aplica esa asignación, no una recomputación del reparto.
- **S7** — El reintento del mismo id resuelve por read-back sin re-repartir, sin revalidar y sin
  reconsultar el orden de llegada.
- **S8** — Un artículo sin lotes (`lotPolicy: "none"`) no cambia nada: declarar lote sigue siendo
  `MovementLotNotAllowedError` y su existencia sin lote se toca como hoy.

## Tasks

- **T1** · S1, S3, S8 · inline · `feat(inventory): allow a lotless outbound on lot-tracked articles` —
  `assertLotPolicy` deja pasar el efecto `out` sin lote para `required` y lo sigue exigiendo en el `in`;
  el caso de uso reparte con los dos lectores que ya existen (`stocks.findByPairs`, ya leído adentro de
  la transacción, más `arrivals.firstEntryOrder`), solo cuando el efecto `out` no declara lote, después
  de la validación de disponible y antes de aplicar; la entidad `Movement` gana una via de rehidratación
  inmutable que lleva la asignación resuelta como dato (D5).
- **T2** · S6, S7 · inline · `feat(inventory): persist the fifo allocation of a movement` — tabla nueva
  `movement_lot` (empresa, movimiento, lado, lote, ubicación, cantidad) en su propio
  `schema/NNN-*.sql`, escrita por el escritor del historial en la misma transacción que el movimiento y
  leída por el lector para reconstruir los efectos; `StockRebuild` aplica los efectos reconstruidos.
- **T3** · S1-S8 · inline · `test(inventory): cover the fifo default allocation` — un test por regla
  más: reparte entre lotes saltando vacíos, orden dentro del lote, reparto limitado por la ubicación
  declarada, precedencia del lote explícito, traslado con FIFO en origen, entrada que sigue exigiendo
  lote, replay sin re-repartir, reconstrucción que reproduce la asignación guardada.
- **T4** · S1-S6 · inline · `docs(inventory): document the fifo default` — README del core (seccion del
  reparto y paso de `register`), README del postgres (tabla nueva), registro acá.

## Fuera de alcance

- FEFO y vencimientos: no hay vencimiento en el motor (D14 del encaje).
- Reservas: siguen siendo por par y sin lote; su imputación FIFO de lectura no cambia.
- Reparto en la entrada: la entrada crea existencia nueva y exige lote explícito.
- Migraciones (D13): la tabla nueva entra como archivo versionado mas de `createSchema`, sin motor de
  migraciones.

## Log

- **L1** — «el fifo si sendebe hacer automatico si no se indica simoelemnte un default» (decision D11
  del encaje: una salida de un articulo con lotes y sin lote indicado reparte FIFO por primera entrada;
  el lote explicito sigue ganando. FEFO sigue fuera: no hay vencimientos en el motor).
- **D1** — El reparto es fisico y no consulta el maestro: la disponible del par ya se comprobo antes,
  y «cerrado» es compuerta de lo declarado, no filtro de lo guardado.
- **D2** — La asignacion se persiste (tabla `movement_lot`) y la reconstruccion la aplica: sin eso, el
  historial no puede reproducir la existencia por lote y `StockRebuild` mentiria.
- **D3** — El reparto usa los dos puertos que ya existen y no agrega ninguno: `findByPairs` ya devuelve
  las identidades del par y `firstEntryOrder` ya ordena lotes por llegada.
- **D4** — El orden dentro de un lote es por ubicacion: determinista, reproducible y documentado; el
  motor no tiene preferencia de ubicacion.
- **D5** — La entidad `Movement` gana una via de rehidratacion inmutablle que lleva la asignacion
  resuelta como dato (un wither que devuelve instancia nueva congelada): el reparto resuelto entra como
  dato y no se recomputa; el constructor desde DTO sigue declarativo y sin asignacion.
- **L2** — Entrega (2026-12-14): implementado y verificado — core 474/474, postgres 218/218 en base
  aislada `inventory_fifo`, lint y prettier limpios. T1-T3 aterrizaron como UNA unidad (un commit con
  sus pruebas) porque T1 solo rompe el typecheck del paquete postgres (`arrivals` debe cablearse en el
  facade en el mismo paso) y las aserciones previas que el cambio toca (los contadores de escritura y el
  mensaje de `lotRequired`) pertenecen al comportamiento; T4 (docs) va aparte.
- **D6** — El reparto necesitó dos miembros nuevos de la API pública: `MovementDependencies.arrivals`
  (el lector del orden de llegada, cableado por el facade con su propio lector) y
  `MovementWriter.insertAllocation` (la segunda escritura de la misma transacción): el reparto corre
  después del `insert` y del `lock`, y las filas de la asignación tienen que commitear con el
  movimiento; el `insert` no puede llevarlas.
- **D7** — El mensaje de `lotRequired` ahora dice «inbound effect» (misma clase y nombre): el texto
  viejo describía la política vieja.
- **D8** — El alcance declarado por ubicación puede quedar corto: la disponible se mide por par y no
  por ubicación, así que un reparto restringido a una ubicación que no alcanza falla con
  `InsufficientStockError` —el error del camino declarativo—. S5 vale sin restricción.
- **L3** — Corrección de la revisión nativa (2026-12-14): el lente de riesgo encontró un CRÍTICO real
  —un traslado del mismo depósito con FIFO en el origen podía repartir sobre la identidad que el
  destino declara, y las dos aplicaciones de la misma identidad se pisaban (la fila de entrada
  sobrescribía a la de salida): la existencia se inflaba en vez de netearse—. Corregido componiendo
  las aplicaciones contra la fila que dejó la anterior, con test de regresión. El lente de
  confiabilidad mandó revertir el mensaje de `lotRequired` al texto original (cambio observable no
  pedido, R3-ERRMSG); revertido, y D7 queda anulado. El pipeline de corrección nativa quedó bloqueado
  por el defecto canónico `Gentleman-Programming/gentle-ai#4921`: el slot `correction_lines` rechaza
  el binding que emite su propio STATUS (dos intentos, string y objeto, hash esperado estable); la
  lineage `review-9d68c4530ea6335c` queda en `correction_required` y la entrega del FIFO espera por
  el lado del proveedor.
