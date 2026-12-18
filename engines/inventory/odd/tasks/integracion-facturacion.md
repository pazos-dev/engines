# Inventory — integración con facturación y endurecimiento

Documento de sesión de la tarea T6 del plan maestro `odd/tasks/erp-modular.md`: cambios en
`engines/inventory` para soportar el flujo reserva→emisión→consumo de Billing y cerrar brechas ya
relevadas en `docs/engine-fit-system-tech-v2.md` (limitaciones 6 y 9, D13). Estado: plan escrito;
detalle fino a cerrar antes de T6.1 (ver `## Abiertos`).

## Cómo retomar

- Tarea **T6** · Spec **S6** · Fase 3 (puede arrancar en paralelo a T3/T4) · depende de T2
  (`docs/multiempresa.md`, `docs/outbox-inbox.md`, `docs/migraciones.md`).
- Superficie de edición: `engines/inventory/**`.
- Leer este documento completo hasta `## Log`. Inventario sigue siendo verdad física y de cantidades:
  no agrega dinero, costos, proveedor ni compras (D9, D12 del fit).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S6** — Reservar existencias antes de emitir y coordinar con procesos persistentes:
  > "No emitiría la factura antes de reservar el stock"
  > "Si la emisión falla, se libera la reserva cuando corresponda. Si una operación posterior falla,
  > se reintenta sin duplicar movimientos."
  > "Para ello utilizaría un **Transactional Outbox** y un coordinador persistente en el host, no una
  > simple sucesión de llamadas que pueda perderse si el servidor se reinicia."

## Decisiones heredadas del plan maestro

- **D2** — Multiempresa por ámbito de adaptador: `SET LOCAL` por transacción, RLS `ENABLE` + `FORCE` +
  `USING`/`WITH CHECK`, `company_id` en toda tabla; tests de aislamiento sobre conexión reutilizada.
- **D5** — En el monolito, reserva confirmada y emisión van en la misma unidad de trabajo: los
  adapters comparten la transacción del pool (patrón de D17 del fit). La compensación y el TTL son
  red de seguridad.
- **D6** — Factura ≠ entrega: la reserva apunta a un documento de demanda por `reference` opaca; el
  consumo se hace en la entrega/remito o mostrador; entregas parciales posibles.
- **D17** — Migraciones versionadas `up`/`down`, schema SQL en el repo, tests de concurrencia y
  aislamiento.

## Alcance

### 1. RLS y migraciones

- RLS: `FORCE ROW LEVEL SECURITY` y políticas con `USING` y `WITH CHECK` (hoy hay `enable` y `using`
  sin `with check`, limitación 6 del fit); rol de aplicación no owner ni `BYPASSRLS`.
- Migraciones versionadas `up`/`down` con schema SQL en el repo, sin `DROP SCHEMA` productivo
  (limitación 3 / D13 del fit).
- Tests de aislamiento entre dos empresas sobre una conexión reutilizada del pool y de creación del
  schema desde cero con las migraciones.

### 2. Reservas y flujo con Billing

- Reserva ligada a `reference` opaca (documento de demanda): `reserve`, `release`, `consume` y
  `sweepExpired` con idempotencia por referencia/línea; errores nombrados.
- Barrido de reservas vencidas (limitación 9 del fit): nada escribe `expired` hoy; el barrido respeta
  las reservas ya referenciadas/confirmadas por un documento.
- Semántica de confirmación/consumo: el adaptador de Billing debe poder reservar antes de emitir y
  consumir/liberar después, sin duplicar movimientos ni reservas al reintentar.
- Patrón de transacción compartida del adaptador (`transaction` se une a la abierta por quien llama)
  verificado para que Billing e Inventory commiteen juntos reserva y emisión; cuando un motor se
  extraiga a servicio, se pasa a lease + coordinador (D5).
- Movimientos siguen registrándose solo por `MovementCommands.register` (histórico + stock +
  settlement de reserva en la misma unidad de trabajo).

### 3. Fuera de alcance

Dinero, costos, valuación (Valuation), compras, proveedor, garantías, documentos, precios. No se
cambia el modelo de lotes ni FIFO/FEFO en esta tarea.

## Tasks

- **T6.1** · D2, D17 · worker · `fix(inventory): force row level security and version schema` — RLS
  `FORCE` con `USING` y `WITH CHECK`, rol de app sin `BYPASSRLS`, migraciones `up`/`down` del schema,
  tests de aislamiento y de schema desde cero.
- **T6.2** · S6 · worker · `feat(inventory): tie reservations to demand references` — reserva por
  `reference` opaca, confirmación/consumo/liberación idempotentes, errores nombrados y barrido de
  vencidas respetando referencias confirmadas; tests de concurrencia de la última unidad y consumo
  repetido.
- **T6.3** · S6 · worker · `feat(inventory): verify shared transaction with billing flow` — prueba de
  integración del patrón de transacción compartida (reserva + emisión en la misma unidad de trabajo,
  rollback libera, reintento no duplica) y ajustes mínimos del adaptador si hacen falta.
- **T6.4** · S6 · worker · `docs(inventory): document reservation contract for billing` — README con
  contrato de reservas/consumo por referencia, semántica del barrido, errores y requisitos de
  migración/RLS; verificación final de gates y suite existente verde.

## Verificación

Suite existente del motor verde más tests nuevos de RLS, concurrencia (última unidad, consumo
repetido), migraciones y transacción compartida; gates completos de la raíz.

## Abiertos (cerrar antes de T6.1)

- Si la reserva gana un estado explícito de "confirmada para documento" o alcanza con `active` +
  `reference` y la operación de confirmar marca la referencia; semántica exacta del barrido cuando el
  documento referenciado ya existe.
- Formato/opacidad de `reference` y si se necesita más de una reserva por documento (una por línea).
- Confirmar el patrón de transacción compartida actual (`transaction` del adaptador) y si requiere
  algún método/opción nuevo.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T6.
