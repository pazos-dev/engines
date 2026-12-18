# Billing — motor de facturación (ventas y compras)

Documento de sesión de la tarea T5 del plan maestro `odd/tasks/erp-modular.md`: motor de facturación
multiempresa con ventas, compras, impuestos, numeración, contabilización por outbox y puerto fiscal,
en `engines/billing` con `@pazos-dev/billing-core` y `@pazos-dev/billing-postgres`. Estado: plan
escrito; el detalle fino se cierra por sub-área antes de T5.1 (ver `## Abiertos`).

## Cómo retomar

- Tarea **T5** · Specs **S1, S5, S6, S8, S9, S10** · Fase 3 · depende de T1, T2, T3, T4 y T6.
- Superficie de edición: `engines/billing/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro ni lee sus
  tablas: Party, Pricing, Catálogo, Inventory, Warranty y Contabilidad se referencian por ids opacos,
  snapshots que entrega el host o puertos inyectados (D1).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S1** — Alcance original:
  > "vamos a planear el motor de facturacioncomo deberia ser tiene que manejar ventas compras y estar
  > conectado con cantabilidad. pero el motor ya va relacionado con clientes, proovedores precios,
  > garantias. etc como lo hacemos que me recomendas?"

- **S5** — Ventas y compras comparten motor:
  > "No separaría ventas y compras en dos paquetes independientes todavía. Sí mantendría sus reglas
  > de negocio diferenciadas dentro de `Billing`, porque comprar y vender comparten estructura
  > documental, pero no necesariamente todas sus invariantes."

- **S6** — Reservar existencias antes de emitir y coordinar con procesos persistentes:
  > "No emitiría la factura antes de reservar el stock"
  > "Si la emisión falla, se libera la reserva cuando corresponda. Si una operación posterior falla,
  > se reintenta sin duplicar movimientos."
  > "Para ello utilizaría un **Transactional Outbox** y un coordinador persistente en el host, no una
  > simple sucesión de llamadas que pueda perderse si el servidor se reinicia."

- **S8** — Garantías otorgadas distintas de las políticas:
  > "Debe distinguir las políticas de las garantías efectivamente otorgadas."
  > "implementaría desde el principio las garantías otorgadas, porque no todas las garantías
  > comienzan necesariamente en la fecha de facturación."

- **S9** — Frontera Billing / Tesorería y saldo derivado:
  > "El documento emitido establece una obligación de pago. Tesorería registra cómo se liquida."
  > "El saldo pendiente de una factura debe derivarse de las obligaciones, notas y pagos imputados,
  > evitando tener dos motores que mantengan independientemente el mismo saldo."

- **S10** — SaaS separado de la facturación comercial:
  > "No mezcles la facturación de tus suscripciones SaaS con la facturación comercial de tus
  > clientes."
  > "Son dos contextos empresariales distintos."

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; el host coordina. Snapshots e ids opacos, nunca imports entre motores.
- **D3** — Todo importe, factor y redondeo usa `@pazos-dev/money`.
- **D5** — La reserva confirmada y la emisión de la venta van en la misma unidad de trabajo (adapters
  comparten la transacción del pool). Si la emisión falla antes del commit, no hay reserva que
  compensar; compensación y TTL son red de seguridad; los efectos posteriores van por outbox.
- **D6** — Factura ≠ entrega: la reserva apunta al documento de demanda (pedido/borrador); el consumo
  se hace en la entrega (remito o mostrador), que puede coincidir con la emisión.
- **D8** — Ventas y compras con casos de uso e invariantes separados. La venta numera con serie
  propia (tipo de comprobante + punto de venta, número asignado al emitir, no reutilizado). La compra
  registra el comprobante del proveedor (tipo, punto de venta, número, identificación fiscal
  congelada) más un número interno de recepción; no usa serie propia.
- **D9** — Billing captura el costo de compra y sus componentes (flete, seguros, impuestos no
  recuperables, percepciones); Valuation es dueño de la valoración y el costo de ventas.
- **D10** — Dos estados independientes: comercial (emitida inmutable) y contable
  (`pendiente → contabilizado | fallido`). Al emitir se encola un pedido de asiento; el host lo
  postea en Contabilidad con `createEntryDraft` + `postEntry` (clave de idempotencia = documento) y
  guarda el `entryId` en Billing. Mapeo por empresa `rol contable → ledger/journal/cuenta`; la
  cotización y la política de redondeo quedan congeladas en el documento. Contabilidad no cambia su
  contrato ni conoce documentos comerciales.
- **D11** — Puerto fiscal del host inyectado en Billing: emisión con estado de solicitud al organismo
  (`borrador → solicitando → emitida | rechazada`); número y CAE pueden venir del organismo según
  país; un timeout se reconcilia consultando, nunca se asume fallo. País y régimen fiscal se deciden
  antes de la fase 3.
- **D12** — La venta congela el snapshot de política de garantía que entrega el host y encola la
  garantía otorgada por outbox (Warranty la crea); `startsAt` no es necesariamente la fecha de factura.
- **D13** — Billing es dueño de las obligaciones (comprobantes, notas, cuotas y vencimientos); el
  saldo derivado es de la vista/Treasury, no se guarda como verdad en Billing.
- **D14** — Billing comercial no conoce planes, suscripciones SaaS, entitlements ni proveedores de
  pago.
- **D16** — Superficie exclusiva `engines/billing/**`.
- **D17** — Migraciones versionadas, schema SQL en el repo y verificación de concurrencia.

## Diseño por sub-área

### Documentos y numeración

- `Document` inmutable con líneas; partes con snapshot fiscal; moneda y cotización congeladas;
  descuentos; impuestos; totales. Estados: borrador editable → emitido inmutable. Nada de editar un
  emitido.
- Tipos: factura de venta, nota de crédito, nota de débito, factura de compra. Notas de crédito y
  débito referencian la factura de origen y no pueden exceder su saldo. Anulación por nota, no por
  edición.
- Línea de venta: `sellableId` opaco, descripción snapshot, cantidad `Decimal`, precio unitario
  `Money`, descuento, impuestos, referencia opaca a `priceListId`/`priceId`, política de garantía
  snapshot opcional, indicador de impacto en stock (bienes sí, servicios no).
- `DocumentSeries`: por tipo de comprobante y punto de venta; número asignado al emitir con lock en
  la transacción, único y no reutilizado. La compra usa número del proveedor + número interno de
  recepción.
- Snapshots de tercero: `partyId` + nombre + identificación fiscal + domicilio + condición fiscal;
  ningún cambio posterior del maestro reescribe un documento emitido.

### Impuestos y redondeo

- `TaxDefinition` por empresa (código, alícuota `Decimal`, base) y cálculo determinista por línea.
- La política de redondeo (momento por línea/alícuota/total y modo `HALF_UP | HALF_EVEN | DOWN`) es
  configuración por tipo de comprobante y se congela en el documento al emitir; no se recalcula con
  la alícuota vigente después.
- Fuera de alcance: declaraciones juradas, libros, determinación de impuestos por país (eso se
  configura; la declaración es de Contabilidad).

### Ventas

- `createSaleDraft` recibe los snapshots resueltos por el host (Party, `sellableId` de Catálogo,
  precio de Pricing, política de Warranty), arma líneas, impuestos y totales.
- Antes de emitir se reserva stock vía puerto de Inventory en la misma unidad de trabajo (D5); la
  reserva apunta al documento de demanda (borrador/pedido).
- `issueSale` idempotente por clave: confirma la reserva, obtiene número/CAE del puerto fiscal o de
  la serie, congela el documento, escribe en la misma transacción los trabajos de outbox (pedido de
  asiento, garantía otorgada, consumo/entrega si corresponde) y registra idempotencia.
- Si la emisión falla antes del commit no queda reserva huérfana ni número consumido; la compensación
  de liberación y el TTL de reserva son red de seguridad.
- Nota de crédito/débito: referencia la factura; valida saldo; congela snapshots y encola pedido
  contable compensatorio.

### Compras

- Registro del comprobante del proveedor (tipo, punto de venta, número, identificación fiscal
  congelada, `partyId` del proveedor) más número interno de recepción de la empresa.
- Componentes de costo (neto, impuestos no recuperables, flete, seguros, percepciones) para que
  Valuation calcule el costo de compra.
- Impuestos de compra con reglas propias (crédito fiscal, percepciones) separadas de venta.
- Pide ingreso a Inventory por outbox con referencia opaca al documento/remito, sin reserva ni
  garantía de venta.
- Sin serie de numeración propia ni lógica de garantía.

### Contabilización y outbox

- `PostingJob` (o registro equivalente) con estado `pendiente | contabilizado | fallido`, intentos y
  error; líneas por rol contable, fecha contable, moneda y cotización congeladas, impuestos.
- Mapeo por empresa `rol contable → ledgerId / journalId / accountId` (ids opacos de Contabilidad);
  se valida al postear. Si se requiere, el pedido de asiento incluye la fecha y descripción
  trazables al documento.
- El trabajo se encola en el outbox del schema `billing` en la misma transacción de la emisión. El
  host lo reclama con su tenant, llama a `Accounting.createEntryDraft` + `postEntry` con clave de
  idempotencia = id del documento y devuelve el `entryId`; Billing marca `contabilizado`.
- Reintentar no duplica asiento; un fallo de contabilidad no invalida el comprobante emitido.
- Outbox según `docs/outbox-inbox.md`: columnas mínimas, claim con `FOR UPDATE SKIP LOCKED` y lease,
  backoff, `failed` con requeue manual, inbox del consumidor.

### Puerto fiscal

- `FiscalPort` inyectado por el host: solicitud de emisión y consulta por clave/número.
- Máquina de estados de emisión con `solicitando`, `emitida`, `rechazada`; un timeout se reconcilia
  consultando antes de reintentar; número y CAE pueden ser devueltos por el organismo.
- Implementación concreta por país (ARCA/AFIP u otro) en T12/host; en Billing se tests con doble del
  puerto y adapter manual/stub hasta decidir país y régimen.

### Adaptador Postgres

- Schema `billing`, migraciones `up`/`down`, tablas de documentos, líneas, series, definiciones de
  impuestos, mapeos contables, jobs de posteo, outbox, idempotencia, con `company_id` y RLS
  `ENABLE` + `FORCE` + `USING`/`WITH CHECK`.
- Locks para series (contadores por empresa/tipo/punto de venta), constraints de unicidad, outbox e
  idempotencia; transacción compartida con Inventory (`transaction` que se une a la abierta por el
  host).
- Tests de concurrencia de numeración, emisión, reserva/emisión y replay de posteo.

### Fuera de alcance

Catálogo, stock físico, cuentas contables reales (solo referencias al mapeo), tesorería, entidades
de garantía (solo se encola el hecho), PDF/documentos (servicio transversal), planes SaaS, pagos.

## Tasks

- **T5.1** · S1, S5 · worker · `feat(billing): scaffold billing engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- **T5.2** · S5 · worker · `feat(billing): add document, line and tax domain` — documento, líneas,
  snapshots, estados borrador/emitido, totales, `TaxDefinition`, política de redondeo congelada,
  errores y tests de inmutabilidad.
- **T5.3** · S5 · worker · `feat(billing): add sale numbering and credit/debit notes` — series por
  tipo y punto de venta, reglas de NC/ND contra saldo, numeración determinista y tests de límites.
- **T5.4** · S6 · worker · `feat(billing): add sale draft, reservation and issue use cases` —
  comandos de venta, puerto de reserva/consumo con Inventory, emisión idempotente y outbox de
  asiento/garantía/entrega; tests de fallo de emisión y replay.
- **T5.5** · S5 · worker · `feat(billing): add purchase use cases and cost components` — factura de
  compra con número de proveedor, número interno de recepción, componentes de costo, impuestos de
  compra y pedido de ingreso a Inventory; tests.
- **T5.6** · S9, S10 · worker · `feat(billing): add posting jobs and accounting mapping` — jobs de
  posteo `pendiente/contabilizado/fallido`, mapeo por empresa, claim/replay idempotente, pedido de
  asiento desde el outbox y tests de reintento sin duplicado.
- **T5.7** · S6 · worker · `feat(billing): add fiscal port and emission state machine` — interfaz
  `FiscalPort`, estados `solicitando/emitida/rechazada`, reconciliación por consulta tras timeout y
  doble de pruebas.
- **T5.8** · S6 · worker · `feat(billing): persist billing in postgres with rls and locks` — schema
  `billing`, migraciones, RLS, locks de series, outbox e idempotencia; tests de integración,
  concurrencia de numeración y paridad.
- **T5.9** · S1, S5 · worker · `docs(billing): document sales, purchases, posting and fiscal contracts`
  — README con modelo, puertos, errores, esquema y contratos con host, Inventory, Contabilidad,
  Warranty y Valuation; verificación final de gates.

## Fuera de alcance del documento

No detalla el país fiscal ni el adaptador fiscal real (T12/host), ni la facturación SaaS (T11), ni
cobranzas (T8).

## Abiertos (cerrar antes de T5.1)

- País y régimen fiscal del primer adaptador (bloquea emisión real; no la máquina de estados ni los
  tests con doble).
- Tipos de comprobante y puntos de venta del primer país; reglas de numeración (prefijos, huecos).
- Política de redondeo por tipo de comprobante y momento exacto (por línea, por alícuota, por total).
- Cuotas/vencimientos y fecha contable: si nacen desde el inicio o en un slice posterior.
- Catálogo de roles contables y forma exacta del mapeo por empresa.
- Condición frente al IVA por país y campos fiscales del snapshot de tercero.
- Impuestos de compra: qué componentes son costo y cuáles crédito fiscal.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T5.
