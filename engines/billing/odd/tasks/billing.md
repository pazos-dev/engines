# Billing — motor de facturación (ventas y compras)

Documento de sesión de la tarea T5 del plan maestro `odd/tasks/erp-modular.md`: motor de facturación
multiempresa con ventas, compras, impuestos, numeración, obligaciones, contabilización por outbox y
puerto fiscal, en `engines/billing` con `@pazos-dev/billing-core` y `@pazos-dev/billing-postgres`.
Estado: plan en revisión iterativa con el dueño. El alcance modular (DB11) está aprobado; las
propuestas y el detalle del dominio se cierran paso a paso antes de implementar. Sin código ni rama de implementación.

## Cómo retomar

- Tarea **T5** · Specs **S1, S5, S6, S8, S9, S10** · Fase 3 · depende de T1, T2, T3, T4 y T6 (todos
  cumplidos).
- Superficie de edición: `engines/billing/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro ni lee sus
  tablas: Party, Pricing, Catálogo, Inventory, Warranty y Contabilidad se referencian por ids opacos,
  snapshots que entrega el host o puertos inyectados (D1). Todo importe, tasa y redondeo usa
  `@pazos-dev/money` (D3).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y
  leyenda en el tablero).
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
- **D3** — Todo importe, factor y redondeo usa `@pazos-dev/money`: `Money` (`minorUnits` `bigint` +
  `Currency`), `Decimal` (coeficiente + escala, hasta 12 decimales), `Currency`, `ExchangeRate` y
  `RoundingMode` (`HALF_UP | HALF_EVEN | DOWN`).
- **D4** — Outbox/inbox y coordinador persistente del host. Los efectos posteriores al hecho (pedido
  de asiento, garantía otorgada, entrega/consumo, documentos) se escriben en el outbox dentro de la
  misma transacción que el hecho; el coordinador reclama trabajos con su tenant, reintenta con
  backoff y cada consumidor es idempotente. La primera implementación del outbox vive en el schema
  de Billing.
- **D5** — La reserva confirmada y la emisión de la venta van en la misma unidad de trabajo (los
  adaptadores comparten la transacción del pool, D17). Si la emisión falla antes del commit, no hay
  reserva que compensar; compensación y TTL son red de seguridad; los efectos posteriores van por
  outbox.
- **D6** — Factura ≠ entrega: la reserva apunta al documento de demanda (pedido/borrador); el consumo
  se hace en la entrega (remito o mostrador), que puede coincidir con la emisión. Orders/Deliveries
  viven dentro de Billing cuando se construyan.
- **D8** — Ventas y compras con casos de uso e invariantes separados. La venta numera con serie
  propia (tipo de comprobante + punto de venta/serie, número asignado al emitir, no reutilizado). La
  compra registra el comprobante del proveedor (tipo, serie, número, identificación fiscal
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
  país; un timeout se reconcilia consultando, nunca se asume fallo.
- **D12** — La venta congela el snapshot de política de garantía que entrega el host y encola la
  garantía otorgada por outbox (Warranty la crea); `startsAt` no es necesariamente la fecha de
  factura.
- **D13** — Billing es dueño de las obligaciones (comprobantes, notas, cuotas y vencimientos); el
  saldo derivado es de la vista/Treasury, no se guarda como verdad en Billing.
- **D14** — Billing comercial no conoce planes, suscripciones SaaS, entitlements ni proveedores de
  pago.
- **D16** — Superficie exclusiva `engines/billing/**`.
- **D17** — Migraciones versionadas, schema SQL en el repo y verificación de concurrencia.

## Decisiones de diseño (propuestas a confirmar en la revisión de la PR)

Los siete abiertos que quedaban se redactan acá como propuestas concretas. El dueño las confirma o
corrige en la revisión de la PR; ninguna bloquea T5.1 (scaffold) ni las partes neutrales de T5.2.

- **DB1 · País y régimen fiscal del primer adaptador** — **Propuesta: Uruguay, DGI, CFE** (Comprobante
  Fiscal Electrónico: e-Factura, e-Nota de Crédito, e-Nota de Débito). Es coherente con Party, que ya
  fijó solo Uruguay (`RUT`/`CI`, `country: UY`). Billing no implementa DGI: define `FiscalPort`, la
  máquina de estados fiscal, un doble de pruebas y un stub manual; el adaptador real es T12/host.
  Elegir otro país cambia los códigos de tipo/serie del adaptador, no el modelo de Billing.
- **DB2 · Tipos de comprobante, series y numeración** — Tipos de Billing: `sale-invoice`,
  `sale-credit-note`, `sale-debit-note` (numeración propia) y `purchase-invoice` (sin serie propia).
  La venta numera con `DocumentSeries` por `(tipo, código de serie)`, donde el código de serie es el
  "punto de venta/serie" del país (Uruguay: letras `A`, `B`, `C`); número entero positivo `1..999999`
  asignado al emitir con lock de fila y nunca reutilizado: un comprobante rechazado por el organismo
  conserva su número quemado. La compra guarda del proveedor `{ typeCode, series, number }` más un
  `receptionNumber` interno por empresa (contador propio con lock, único); el comprobante del
  proveedor es único por `(empresa, proveedor, tipo, serie, número)`.
- **DB3 · Política de redondeo y momento** — `RoundingPolicy { mode: RoundingMode, taxTiming:
  "per-line" | "per-tax" }`, configurada por empresa y tipo de comprobante en la configuración del
  motor (patrón de `defaultCurrency` en Pricing) y congelada en el documento. Cálculo con el kernel:
  `bruto = unitPrice.multiply(quantity, mode)` (redondea a la escala de la moneda); descuento sobre
  el bruto con el mismo `mode`; neto de línea = bruto − descuento; `per-line`: cada impuesto de cada
  línea `neto.multiply(rate, mode)` y se suma por definición de impuesto; `per-tax`: se suma la base
  neta por definición (exacta, en unidades menores) y se multiplica una sola vez por la alícuota con
  `mode`. `total = neto + impuestos + componentes de costo`, siempre igual a la suma de las partes ya
  redondeadas. Default propuesto: `HALF_UP` + `per-line`. Matriz de tests: 3 modos × 2 momentos,
  alícuotas 22 % / 10 %, cantidades fraccionarias y descuentos porcentuales.
- **DB4 · Obligaciones, cuotas y fecha contable desde el inicio** — el documento congela
  `issuedAt` (instante UTC) y `accountingDate` (`YYYY-MM-DD`, default la fecha de emisión). Al
  emitir se generan `PaymentObligation` por cada cuota (`installments` del comando o una sola con
  `dueDate`); montos positivos que suman exactamente el total (reparto con `Money.allocate` cuando
  las cuotas vienen por proporción). NC/ND generan obligaciones propias con su `kind`
  (`invoice | debit-note | credit-note`), referenciando el documento origen. El saldo derivado
  (obligaciones − notas − pagos imputados) es vista del host/Treasury (D13), no verdad guardada en
  Billing; Treasury consume `obligationId` opaco.
- **DB5 · Catálogo de roles contables y mapeo por empresa** — roles estables (códigos en inglés):
  `accounts-receivable`, `sales-revenue`, `output-tax`, `accounts-payable`, `purchase-cost`,
  `input-tax`. Mapeo por empresa (comando `setAccountingMapping`): `{ ledgerId, journalId, accounts:
  Record<Rol, AccountId> }` con ids opacos de Contabilidad. Si falta un rol usado por el asiento, el
  trabajo se marca `fallido` con `AccountingMappingIncompleteError` y el comprobante emitido no se
  toca. El `periodId` lo resuelve el worker del host al armar el `CreateEntryDraftInput`
  (Contabilidad es dueño de los períodos); Billing aporta `ledgerId`, `journalId`, `accountId` por
  rol, fecha contable y descripción. `entryId` en Contabilidad = `documentId` (opaco y estable);
  clave de idempotencia = `documentId`.
- **DB6 · Snapshot de tercero y condición fiscal** — el documento congela el `PartySnapshot` que ya
  expone Party (`partyId`, `kind`, `name`, `taxId { type, value }`, `fiscalAddress`,
  `taxCondition?`) sin agregar campos al contrato de Party. `taxCondition` viaja como texto opaco y
  lo interpreta el adaptador fiscal del país (DB1). Billing valida lo neutral: nombre no vacío,
  identificación fiscal presente y domicilio presente. Si el país pide un dato que Party no expone,
  se agrega primero a Party (fuera de esta superficie) y el snapshot de Billing lo copia al congelar.
- **DB7 · Impuestos de compra: costo vs crédito fiscal** — cada `TaxDefinition` declara `code`,
  `name`, `rate: Decimal` y `purchaseTreatment: "credit" | "cost"`. En compras, `credit` se postea
  en `input-tax` y no integra costo; `cost` (no recuperable) integra la base de costo igual que los
  componentes de costo explícitos (`freight`, `insurance`, `perception`, `other`), que viajan en el
  comprobante y forman parte del total. `costBase = neto + impuestos cost + componentes de costo =
  total − impuestos credit`; la entrada contable de compra debita `purchase-cost` por `costBase`,
  debita `input-tax` por los créditos y acredita `accounts-payable` por el total (balancea exacto).
  `getPurchaseCost(documentId)` y el outbox llevan el desglose por línea con el reparto exacto
  (`Money.allocate` con los netos de línea como pesos). Propuesta: IVA `credit`; percepciones
  `cost`.
- **DB8 · Tres ejes de estado independientes** — comercial (`draft → issued`, inmutable al emitir),
  fiscal (`not-required | pending → requesting → authorized | rejected`) y contable (`pending →
  posted | failed`). Aclaración sobre D11: el estado fiscal se llama `authorized/rejected` para no
  confundirlo con la emisión comercial `issued`; la solicitud al organismo corre por outbox (fuera
  de la transacción de emisión) y un timeout queda en `requesting` y se reconcilia consultando,
  nunca se asume rechazo. La numeración es interna por defecto (`internal`); si un país numera desde
  el organismo (`external`), número y código de autorización se completan una sola vez al autorizar.
- **DB9 · Reserva, emisión y entrega** — en la UoW de `issueSale` se reserva (si no existía) y se
  confirma en Inventory vía `StockPort` inyectado por el host, sobre la misma sesión/transacción
  (D5/D17); si la UoW falla, el rollback no deja número consumido ni reserva confirmada (la reserva
  `active` la barre el TTL de Inventory y `release` es red de seguridad). La entrega mostrador
  (`delivery: "counter"`) encola `billing.inventory-consume-requested` por outbox (D4); la diferida
  (`delivery: "deferred"`) deja la reserva `confirmed` y la consumirá el remito futuro (fuera de
  T5). La compra encola `billing.inventory-inbound-requested`, sin reserva.
- **DB10 · Outbox: temas, payload y claves** — productor `billing` con las tablas de
  `docs/outbox-inbox.md` en su schema (`outbox_message`, `outbox_delivery`); `topic` con forma
  `billing.<hecho>-requested`/`billing.<hecho>-recorded`, `payloadVersion: 1`, `aggregateId =
  documentId`, clave de idempotencia del mensaje `${topic}:${documentId}` (más `:${lineId}` en
  garantía). Temas: `billing.posting-requested`, `billing.warranty-grant-requested`,
  `billing.inventory-consume-requested`, `billing.inventory-inbound-requested`,
  `billing.cost-recorded`, `billing.fiscal-authorization-requested`. El host es dueño del ruteo
  `topic → consumidor` y del coordinador; los payloads son autocontenidos (snapshot del documento o
  de la línea), así el consumidor no vuelve a consultar Billing dentro de su UoW.

## Decisiones aprobadas en la revisión

- **DB11 · Alcance y estructura — opción C (aprobada por el dueño en el paso 1).** Billing será un motor comercial modular único, no un motor estricto de facturas ni cinco motores independientes. Mantendrá `@pazos-dev/billing-core` y `@pazos-dev/billing-postgres`, con módulos internos separados por responsabilidad: `sales` (presupuestos, pedidos y ventas), `purchases` (pedidos de compra y compras), `invoicing` (facturas, impuestos y notas), `fulfillment` (entregas, recepciones y devoluciones) y `obligations` (cuotas, importes y vencimientos). Los flujos sencillos de venta/compra no tendrán pasos intermedios obligatorios. Inventory conserva stock físico, Treasury la liquidación, Contabilidad los asientos, Pricing los precios de catálogo y Warranty las garantías; el host coordina los motores.
  - Se amplía el alcance conceptual de T5 respecto del borrador inicial. Las secciones y tasks previas que posponen presupuestos, pedidos, remitos/recepciones o devoluciones se revisarán durante los siguientes pasos; no son una decisión de exclusión ratificada. Las entidades, contratos, estados, orden de implementación y alcance de cada entrega siguen abiertos; no se autoriza implementar código todavía.

- **DB12 · Modelo comercial — opción B (aprobada en el paso 2).** `Sale` y `Purchase` serán entidades comerciales independientes, con líneas propias (`SaleLine`, `PurchaseLine`) y reglas de negocio diferenciadas. Comparten objetos de valor y cálculos cuando representen exactamente la misma semántica (dinero, cantidad, descuentos, impuestos y moneda); no una entidad genérica `CommercialOperation` ni una jerarquía que obligue a compartir invariantes. Venta/compra, comprobante fiscal, cumplimiento físico y liquidación son hechos diferenciados y no se confunden en un único agregado. Las referencias con facturas, presupuestos, pedidos, entregas y recepciones, sus cardinalidades, campos y estados se concretarán en los pasos siguientes. La decisión amplía y prevalece sobre el modelo provisional centrado únicamente en `Document`; no supone aún implementación ni aprobación de los demás detalles del plan.

- **DB13 · Presupuestos y pedidos — opción B (aprobada en el paso 3).** El presupuesto (`Quote`) es una propuesta comercial independiente, separada de la operación, con identidad e historial propios. Su aceptación puede originar una `Sale`; una venta directa no requiere presupuesto. El pedido de venta o compra es el compromiso de una `Sale` o `Purchase` confirmada, no un agregado `SalesOrder`/`PurchaseOrder` redundante que duplique líneas y cantidades. Se podrá generar un documento de pedido asociado a la operación. Las facturas, entregas y recepciones se gestionan independientemente y admiten cumplimiento parcial; no se duplican por confirmar el pedido. Se conserva la propuesta original al convertirla; las variantes, revisiones, aceptación, vencimiento y alcance de cotizaciones de proveedores, así como los estados definitivos, cardinalidades y reglas de conversión, se detallarán en los próximos pasos. No se autoriza aún implementar código.

- **DB14 · Documentos y facturación — opción C (aprobada en el paso 4).** La facturación es parcial y consolidada: una `Sale`/`Purchase` puede originar varias facturas, y una factura puede documentar varias operaciones compatibles de la misma dirección, empresa, tercero y moneda (N:M). Cada línea de factura conserva la trazabilidad hacia su(s) línea(s) de origen y la cantidad/importe imputados (`InvoiceLineSource`, nombre y estructura sujetos al detalle de contratos). No se mezclan ventas con compras; los datos comerciales/fiscales del comprobante se congelan al emitir. El saldo facturable se valida bajo concurrencia, para impedir facturar dos veces la misma cantidad o superar lo comprometido; las correcciones por notas y el efecto de sus estados se detallarán en el paso correspondiente. La emisión, la entrega/recepción y el cobro/pago siguen siendo hechos independientes. Los documentos simples 1:1 se soportan sin pasos adicionales obligatorios. No se autoriza todavía implementar código.

- **DB15 · Líneas comerciales — opción B (aprobada en el paso 5).** Se mantienen `SaleLine` y `PurchaseLine` con tipos explícitos `product`, `service`, `manual-service` y `charge` (nombres provisionales). Los productos y servicios de catálogo se referencian por identificador opaco de la presentación comercial (`sellableId`) y snapshot de los datos comerciales; servicios manuales y cargos adicionales pueden tener descripción e importe propios sin alta previa en Catalog. Las líneas que afecten stock requieren una referencia válida al artículo físico y su ámbito de almacén, resueltos por el host; no se permite eludir ese control declarando mercancía como un cargo o servicio manual. Los servicios y cargos por sí mismos no mueven existencias; las cantidades usan `Decimal` y se validan como enteros positivos representables por Inventory cuando exista efecto físico. Se podrá vincular una línea a una orden de trabajo por id opaco, sin duplicar movimientos de repuestos ya consumidos. Los campos definitivos, precios, descuentos, impuestos, snapshots, permisos, efectos de inventario y reglas de integración se concretan en los siguientes pasos. No se autoriza todavía implementar código.

- **DB16 · Precios, descuentos y ofertas — opción B (aprobada en el paso 6).** Billing admite precios de referencia resueltos por el host desde Pricing (lista u oferta aplicable) y precios acordados manualmente, incluidos los de compra negociados con el proveedor. El precio aplicado puede diferir del de referencia mediante una modificación manual autorizada; se conserva la procedencia, el precio de referencia cuando exista, el aplicado y la trazabilidad de la modificación (actor y motivo), con permisos comprobados por el host. Modificar un documento comercial no modifica las listas de Pricing. Se admiten descuentos por línea y globales, por importe o porcentaje, con validaciones y reparto determinista del descuento global entre las líneas afectadas; la acumulación de ofertas y descuentos queda sujeta a la política comercial. En borrador se pueden editar o recalcular los precios de manera explícita; al confirmar Sale o Purchase quedan congelados los precios y descuentos acordados, y la facturación respeta ese snapshot sin consultar nuevamente los precios vigentes. Los cambios posteriores requieren un flujo explícito de modificación o corrección, sin reescribir documentos emitidos. La distribución exacta, el redondeo, la base imponible y las reglas de corrección se cerrarán en los pasos correspondientes. Esta decisión sustituye la congelación automática de precios al crear el borrador del plan provisional. No se autoriza todavía implementar código.

- **DB17 · Impuestos — opción B (aprobada en el paso 7).** Billing incorpora cálculo tributario genérico con `TaxDefinition` configurable y aislada por empresa, código, nombre, tasa `Decimal`, vigencia y tratamiento en compras (`credit` recuperable o `cost` no recuperable, cuando corresponda). Las líneas admiten cero, uno o varios impuestos, precios inclusivos o exclusivos y distinción explícita entre tasa cero, exención y operación no sujeta. Se conservan en el documento los snapshots históricos de las definiciones aplicadas, base imponible, tasa, tratamiento e importe; una modificación posterior de la configuración no altera documentos emitidos. Billing calcula los importes y expone su desglose; el host resuelve la aplicabilidad con las políticas correspondientes y los adaptadores fiscales externos validan y traducen las exigencias de cada jurisdicción, sin acoplar el core a un país. En compras se distingue lo recuperable de lo incorporado al costo y se comunica el desglose a Contabilidad y al flujo de costos de inventario. Quedan pendientes las reglas específicas de impuestos compuestos, retenciones, momento de determinación fiscal y precisión/redondeo; no se presupone que múltiples tasas sean siempre aditivas. No se incorpora un motor avanzado de reglas tributarias en este alcance ni se autoriza todavía implementar código.

- **DB18 · Monedas, precisión y redondeo — opción B (aprobada en el paso 8).** Cada presupuesto, venta, compra y comprobante tiene una única moneda de documento; la moneda funcional es una configuración de empresa conocida por el host/Contabilidad. Billing admite referencias de precios en otras monedas y convierte explícitamente al precio aplicado en la moneda del documento, conservando importe, moneda y cotización de origen. Los tipos de cambio se reciben de fuentes externas a Billing (host/puerto), con trazabilidad de su procedencia y vigencia; se conservan snapshots históricos de las conversiones comerciales al confirmar y de la cotización contable al emitir cuando corresponda, sin recalcular documentos históricos ante cambios posteriores. La moneda de pago, liquidación y diferencias cambiarias corresponden a Treasury/Contabilidad, no a Billing. Se reutilizan `Money`, `Decimal`, `Currency`, `ExchangeRate`, `RoundingMode` y las operaciones de reparto del kernel `@pazos-dev/money`, sin `number` para cálculos monetarios. La política de redondeo se configura por empresa y tipo de documento y queda congelada en el documento; debe soportar redondeo por línea o por impuesto según la política aplicable y asignar diferencias de redondeo y descuentos globales de forma determinista y trazable, de modo que los desgloses y totales cuadren exactamente en unidades menores. DB3 (`HALF_UP` y `per-line` como defaults) conserva carácter de propuesta para esos valores predeterminados; la secuencia exacta de cálculo, bases inclusivas/compuestas, momento fiscal y criterio de desempate del reparto deberán concretarse y probarse. No se autoriza todavía implementar código.

- **DB19 · Estados y ciclo de vida — opción B (aprobada en el paso 9).** Cada entidad (`Quote`, `Sale`, `Purchase`, `Invoice` y posteriormente documentos de cumplimiento y corrección) tiene su propio ciclo de vida y transiciones explícitas, validadas por reglas de dominio; no existe una máquina de estados global que combine todos los hechos. Para presupuestos se proponen borrador, enviado, aceptado, rechazado, vencido y cancelado cuando corresponda; la conversión mantiene referencia al presupuesto, sin efectos físicos, fiscales ni contables por el mero presupuesto. Para Sale/Purchase se proponen borrador, confirmado, cerrado y cancelado; se congela lo acordado al confirmar, conforme a DB16. Invoice distingue borrador de emitido y conserva inmutable su contenido económico al emitir; las correcciones se realizan explícitamente mediante documentos u operaciones correspondientes, sin borrar efectos históricos. Facturación, reserva, entrega/recepción y cobro/pago son dimensiones independientes de progreso derivadas de cantidades, importes y hechos efectivos, no estados editables arbitrariamente; la vista integrada puede componerse en el host, sin desplazar la autoridad de Inventory, Treasury, Contabilidad o el adaptador fiscal. Se conservan ejes fiscal y contable independientes (DB8) según los contratos y reconciliación respectivos. Las cancelaciones deben validar efectos existentes y coordinar liberaciones, devoluciones o correcciones explícitas cuando proceda; no implican borrar facturas, movimientos ni obligaciones. Los nombres definitivos, condiciones de cierre, cancelación, cambios posteriores a confirmación, estados de cumplimiento y reglas de derivación se concretarán en los pasos siguientes. No se autoriza todavía implementar código.

- **DB20 · Reservas y cumplimiento físico — opción B (aprobada en el paso 10).** El módulo `fulfillment` distingue `Delivery` (salida/entrega de venta) y `GoodsReceipt` (entrada/recepción de compra), con sus líneas y referencias a las líneas comerciales de origen y a las reservas/movimientos efectivos de Inventory. Una operación comercial admite entregas o recepciones totales o parciales, con trazabilidad y control concurrente de las cantidades pendientes; emitir o registrar una factura no implica por sí mismo un movimiento físico. Las reservas se vinculan a la demanda comercial de la venta; reducen disponibilidad, no existencias físicas; la entrega consume la reserva y registra el movimiento correspondiente, y la recepción registra la entrada por la cantidad efectivamente recibida. Billing solicita las operaciones mediante contratos/puertos implementados por el host, sin escribir tablas de Inventory ni duplicar su lógica de stock. Se admite selección explícita de lotes y, si no se especifican, la asignación FIFO de Inventory; Inventory valida disponibilidad, almacén, lote y cantidad y es autoridad de la asignación y movimiento. Se liberan reservas pendientes mediante operaciones explícitas y controladas. Las ventas de mostrador pueden confirmar, facturar y entregar mediante una operación coordinada, manteniendo las responsabilidades y hechos independientes. Se exige idempotencia y protección contra doble reserva/consumo/entrada y contra sobreentrega/sobrerrecepción, también para reintentos y concurrencia; no se descuenta nuevamente un repuesto ya consumido por una orden de trabajo. Las políticas de pedidos sin stock/backorder, momento exacto de reserva, vencimiento, cancelaciones, recepción de costos y coordinación transaccional/outbox se concretarán con los contratos reales de Inventory. DB20 sustituye las partes del plan provisional que hacen depender el movimiento físico de la emisión o registro de factura o posponen la entidad de entrega/recepción; no impone todavía una única frontera de transacción ni autoriza implementar código.

- **DB21 · Devoluciones y correcciones económicas — opción B (aprobada en el paso 11).** El módulo de cumplimiento físico contempla `Return` de cliente y devolución a proveedor, independiente de `CreditNote` y `DebitNote` del módulo de facturación; pueden vincularse y coordinarse en un mismo flujo sin exigir correspondencia automática uno a uno. Se admiten operaciones parciales y totales tanto en ventas como en compras. Return referencia las líneas efectivamente entregadas/recibidas (y los movimientos/lotes correspondientes cuando aplique) y solicita a Inventory el movimiento explícito en la dirección y ubicación pertinentes; el destino de mercancía devuelta no se presume disponible para reventa. Las notas referencian comprobantes emitidos y sus líneas de origen cuando corresponda, preservan la trazabilidad, misma empresa, contraparte y moneda compatibles, y snapshots económicos e impuestos históricos para las correcciones pertinentes; no reescriben el documento original ni producen por sí mismas movimientos físicos. Se validan cantidades e importes acumulados para impedir sobredevolución o acreditación duplicada/excesiva, con idempotencia y protección concurrente; los incrementos por débito requieren causa válida y no implican aplicarles automáticamente el límite de una devolución o crédito. Se registra motivo y actor de las correcciones. Contabilidad recibe hechos compensatorios o complementarios y Treasury gestiona imputaciones, saldos a favor y reembolsos sin borrar liquidaciones históricas. Se concretarán reglas de elegibilidad, bases específicas, tipos de notas sobre compras y requisitos fiscales según adaptador, así como conciliación y aplicación de créditos en obligaciones (paso 12). DB21 sustituye la exclusión provisional de devoluciones físicas y notas de compra; no incorpora un motor RMA avanzado ni autoriza todavía implementar código.

- **DB22 · Obligaciones, cuotas y vencimientos — opción B (aprobada en el paso 12).** Billing es autoridad de las obligaciones económicas originadas en comprobantes emitidos o registrados válidamente, tanto cuentas por cobrar (ventas) como por pagar (compras). `PaymentObligation` referencia la empresa, documento y contraparte, dirección, importe `Money`/moneda, vencimiento, número de cuota y naturaleza del documento (nombres de campos provisionales). Se admiten una obligación única o cuotas automáticas por proporción/reparto determinista (`Money.allocate`) y personalizadas por importes y fechas; el plan de cuotas debe sumar exactamente el total original y respetar las invariantes monetarias. Las notas de crédito y débito producen hechos económicos de corrección trazables, no reescriben las obligaciones históricas. Treasury es autoridad sobre cobros, pagos, anticipos, aplicación de créditos, saldos a favor, reembolsos y liquidaciones; soporta pagos parciales y consolidados y relaciones de imputación N:M entre pagos y obligaciones mediante ids opacos, con validación de importes disponibles, idempotencia y concurrencia. Billing no registra métodos de pago, movimientos de caja/banco ni asume la liquidación por emitir una factura. El host/Treasury deriva saldos y estados de pago y vencimiento de obligaciones, correcciones efectivamente aplicadas, imputaciones y fechas; las proyecciones optimizadas son reconstruibles y no constituyen saldos editables de autoridad. Los anticipos pueden existir antes de una obligación, con aplicación posterior y tratamiento fiscal delegado al adaptador cuando proceda. Se mantienen pendientes las reglas de reprogramación de cuotas, asignación de correcciones entre cuotas y liquidaciones multimoneda; no se incorpora financiación avanzada en Billing ni se autoriza todavía implementar código.

- **DB23 · Garantías — opción B (aprobada en el paso 13).** Warranty es un motor independiente, autoridad sobre `WarrantyPolicy` (políticas reutilizables), `WarrantyGrant` (garantías concretas), cobertura, vigencia, reclamaciones y resoluciones. Billing conserva referencias opacas y snapshots de las condiciones acordadas por línea comercial para productos y servicios; se distinguen garantías otorgadas al cliente y recibidas del proveedor, y su alcance por línea, cantidad o unidad identificable cuando corresponda. Las políticas modificadas posteriormente no reescriben las condiciones históricas. El host coordina hechos persistentes de venta/compra, entrega, recepción, prestación efectiva de servicio y devolución según proceda; Warranty determina el inicio y vencimiento de acuerdo con la política aplicable y dichos hechos reales, sin asumir que la fecha de emisión fiscal activa siempre la garantía. Las solicitudes de otorgamiento y efectos derivados son durables, trazables e idempotentes, evitando duplicados por reintentos, facturación parcial/consolidada y entregas parciales; la identidad de cada cobertura deberá distinguir origen y alcance de la garantía. Las reclamaciones no ejecutan por sí mismas movimientos de stock, reembolsos o correcciones económicas: Warranty decide cobertura/resolución y el host coordina las operaciones explícitas con Work Orders, Inventory, Billing y Treasury. Billing no importa entidades internas de Warranty ni administra reclamaciones. Los nombres definitivos de eventos, representación por unidad, extensión/reemplazo y reglas de inicio y ajuste se concretarán en los contratos respectivos. DB23 precisa D12: la solicitud no se vincula obligatoriamente a la emisión de factura. No se autoriza todavía implementar código.

- **DB24 · Integración contable — opción B (aprobada en el paso 14).** Billing produce hechos económicos e información suficiente y trazable para solicitar contabilización de ventas, compras y correcciones, con snapshots de importes, moneda, cotización, fecha contable, contraparte y documento de origen según corresponda. Se utilizan roles contables comerciales estables y mapeos configurables por empresa a identificadores opacos de cuentas, libros y diarios; el adaptador/worker del host traduce las solicitudes y resuelve el período aplicable. Contabilidad es autoridad del plan de cuentas, períodos, validación de partida doble, registro y libros/asientos; Billing no escribe sus tablas ni duplica su lógica. En la transacción que registra el hecho comercial correspondiente se persiste la solicitud (Transactional Outbox); un trabajo durable de contabilización mantiene el estado independiente, intentos, errores y referencias a asientos. El procesamiento admite reintentos seguros, claves de idempotencia estables por empresa/hecho contable y reconciliación ante resultados inciertos; no se presume entrega exactamente una vez ni se duplica un asiento por reintento. Un fallo de contabilización no reescribe una factura ya emitida; se corrige la causa y se reintenta. Las correcciones producen hechos contables compensatorios o complementarios, sin alterar asientos históricos. Treasury aporta hechos de cobro/pago/liquidación y Valuation aporta valoración y costo de venta, con fronteras claras para impedir doble contabilización de un concepto. Los momentos de reconocimiento, clasificación de compra de mercancía/servicio, contrapartidas, impuestos recuperables/no recuperables, mapeos específicos y cardinalidad definitiva hecho/asiento deberán concretarse con el motor contable y sus políticas; no se presume que toda factura reconozca ingreso o costo de venta automáticamente. DB5 y los ejemplos previos quedan sujetos a esa concreción. No se autoriza todavía implementar código.

- **DB25 · Numeración e integración fiscal — opción B (aprobada en el paso 15).** El core de Billing es independiente del país; separa id interno estable, numeración comercial e identificación fiscal, sin exigir que los números comerciales y fiscales sean iguales o distintos. `DocumentSeries` y configuración de numeración se aíslan por empresa y tipo de documento y admiten segmentación adicional conforme a la configuración aplicable. Se soporta asignación interna transaccional con unicidad y control de concurrencia y numeración fiscal externa mediante el adaptador; no se reutilizan indebidamente números asignados. En compras se conserva la identificación original del comprobante del proveedor y una referencia interna, con detección de duplicados por empresa receptora, emisor e identificación completa. `FiscalPort` expresa el contrato genérico con adaptadores externos por país, incluyendo documentos que no requieren autorización; Uruguay es el primer adaptador previsto, fuera del core. Se usa Outbox para solicitudes durables, con estado fiscal independiente (pendiente, en proceso, autorizado, rechazado o no requerido, nombres provisionales), idempotencia, reintentos y conciliación de resultados desconocidos: la pérdida de respuesta no equivale a rechazo ni autoriza crear otro comprobante. Se conservan snapshots económicos e historial fiscal, referencias de autorización, errores, intentos y documentos generados sin reescribir el contenido histórico; el adaptador valida requisitos locales, formatos y firma, y la infraestructura protege certificados y credenciales. La representación PDF/impresión y distribución se mantienen separadas del dominio. DB1/DB2 quedan precisadas: no se aprueban rangos, códigos, requisitos normativos ni momentos de validez fiscal concretos sin verificación oficial durante el diseño del adaptador; los nombres del contrato y estados definitivos siguen pendientes. No se autoriza todavía implementar código.

- **DB26 · Persistencia, aislamiento y concurrencia — opción B (aprobada en el paso 16).** Se mantiene `@pazos-dev/billing-core` independiente de persistencia y frameworks, y `@pazos-dev/billing-postgres` como adaptador con schema `billing`, repositorios, consultas, Unit of Work y migraciones SQL versionadas. Cada motor posee sus tablas y migraciones; se favorece inicialmente PostgreSQL compartido con schemas independientes, sin impedir despliegues separados ni imponer FKs entre motores. Las referencias externas se validan por contratos y host. La persistencia separa responsabilidades de presupuestos, ventas, compras, facturación, cumplimiento, obligaciones y operaciones de infraestructura, sin fijar todavía el DDL ni impedir compartir infraestructura documental donde las invariantes lo permitan. Todas las tablas de negocio incluyen `company_id NOT NULL`, claves y restricciones de unicidad por ámbito y FKs internas compuestas con `company_id`; RLS obligatorio `ENABLE` + `FORCE`, políticas de lectura/escritura, contexto de empresa local a la transacción, rol de aplicación no propietario ni `BYPASSRLS`, denegación sin ámbito válido y autorización previa de empresa en el host. Los workers requieren privilegios mínimos y políticas explícitas; nunca deben confiar en un tenant arbitrario proporcionado por el cliente. Se combina concurrencia optimista por revisión en ediciones con bloqueos puntuales/actualizaciones condicionales para series, límites acumulados y transiciones críticas; idempotencia por ámbito y operación, con fingerprint y resultado persistido junto al cambio y Outbox transaccional. Se usan ids opacos y representaciones exactas de Money/Decimal, con validación de límites de almacenamiento y restricciones de integridad. Se mantienen las convenciones transversales de sesiones compartidas, migraciones y outbox del repo; el host puede compartir UoW cuando existe una misma sesión transaccional, pero en despliegues separados deberá coordinar hechos durables y compensaciones explícitas, sin asumir atomicidad distribuida. Se requieren pruebas de integración con PostgreSQL real, aislamiento, concurrencia e idempotencia. DDL, índices, formatos exactos, fronteras transaccionales y contratos definitivos se concretarán en la consolidación; no se autoriza todavía implementar código.

- **DB27 · API pública y contratos — opción B (aprobada en el paso 17).** Billing se consume como biblioteca/framework-neutral; el host compone dependencias y decide el transporte (HTTP, RPC, llamadas locales u otro). Se aplica CQRS con comandos explícitos por intención y caso de uso, invariantes validadas por el dominio y transacciones según el contrato; consultas independientes optimizadas mediante puertos/proyecciones de lectura, sin efectos comerciales ni necesidad de reconstruir agregados para listados. Se definen DTO tipados, contratos públicos explícitos, errores de dominio/aplicación identificables y encapsulación de detalles internos; no se exponen repositorios como CRUD público ni se permite asignar estados arbitrariamente. El contexto multiempresa autorizado (`CompanyScope`, actor) se establece en el host y se propaga a la UoW; no se confía en un `companyId` libre del DTO comercial. Las consultas respetan el aislamiento, admiten filtros y paginación (cursor estable para listados, límites y orden determinista según las convenciones del repo). La composición usa inyección de dependencias explícita y puertos, snapshots, ids opacos y eventos durables para integrar otros motores sin importar sus entidades internas. El host traduce errores a su transporte, resuelve autorización y coordina procesos entre motores. Se contemplan comandos y consultas por presupuestos, ventas, compras, facturación, devoluciones, fulfillment, obligaciones y configuración, con superficies específicas de integración y reconciliación fiscal/contable; los nombres, DTO, contratos de composición, errores exactos, filtros y estructura de carpetas se concretarán en la consolidación y no se consideran implementados. No se incorpora un servidor HTTP al core ni se autoriza todavía implementar código.

## Modelo y contratos

### Identidad, tenant y valores

- Ids opacos no vacíos que aporta el host: `documentId`, `lineId`, `taxDefinitionId`, `seriesId`,
  `partyId`, `sellableId`, `warehouseId`, `accountId`, `ledgerId`, `journalId`. `obligationId` es
  determinista (`<documentId>#<índice>`) para que el replay sea idempotente sin generador de ids.
- `companyId` y `actorId` (opcional para auditoría) vienen del `CompanyScope` de la UoW; nunca en un
  DTO de negocio ni en la salida (D2). Un documento o definición de otra empresa no existe para la
  consulta y su id se rechaza también por PK/FKs compuestas.
- Dinero: `Money` con la moneda del documento; cantidades `Decimal` (hasta 12 decimales); tasas
  `Decimal`; nada de `number` para importes ni cantidades. `ExchangeRate` opcional congelado cuando
  la moneda del documento no es la moneda funcional (la funcional la conoce el host/Contabilidad).
- Entidades inmutables (`Object.freeze`), validan al construir, sin reloj propio: `issuedAt` y
  `now` los pasa quien llama; un errores nombrados con fábricas sobre `BillingError` (dominio) o
  `ApplicationError` (aplicación), un concepto por clase.

### Documento (`Document`)

- Campos: `id`, `type` (`sale-invoice | sale-credit-note | sale-debit-note | purchase-invoice`),
  `state` (`draft | issued`), `currency`, `exchangeRate?`, `party` (`PartySnapshot` congelado),
  `lines`, `taxes` (resumen por definición: `taxDefinitionId`, `code`, `rate`, `base`, `amount`),
  `roundingPolicy` (congelada), `totals { net, taxTotal, costComponentsTotal?, total }`,
  `accountingDate`, `issuedAt?`, `sourceDocumentId?` (notas), `purchase?` (DB2/DB7), `fiscal` (DB8),
  `createdBy?`/`issuedBy?` (actor opaco).
- Estados comercial y reglas: `draft` admite `updateSaleDraft` (reemplaza el cuerpo gris y recalcula
  totales); `issued` es inmutable: toda mutación del contenido comercial falla con
  `IssuedDocumentImmutableError`. La única completitud posterior permitida es el número y el código
  de autorización fiscales en numeración `external`, una sola vez (DB8).
- `DocumentLine`: `id`, `description`, `sellableId?`, `quantity: Decimal` (> 0),
  `unitPrice: Money` (≥ 0; negativo rechazado), `discount` (`{ kind: "amount", amount: Money }` o
  `{ kind: "rate", rate: Decimal }`, default 0; descuento > bruto rechazado), `net: Money`, `taxes`
  (por línea: `taxDefinitionId`, `code`, `rate`, `base`, `amount`), `total: Money`,
  `stock { effect: "goods" | "service", warehouseId? }`, `priceRef?: { listId?, priceId? }`,
  `warrantyPolicy?` (snapshot opaco congelado que entrega el host; Billing no lo interpreta).
  `effect: "goods"` exige cantidad entera positiva y `warehouseId`; `service` no reserva ni consume.
- Totales con kernel: `neto = Σ netos`, `taxTotal = Σ impuestos`, `total = neto + taxTotal +
  componentsTotal` (componentes solo en compra); `Money.allocate` para cuotas y para repartir
  componentes de costo. No existe residuo de redondeo fuera de `totals`.
- Snapshots: el borrador de venta recibe del host el `PartySnapshot`, la resolución de precio
  (importe y `priceRef`), los ids de `TaxDefinition` y el snapshot de política de garantía; Billing
  congela todo al crear el borrador (las alícuotas se copian del `TaxDefinition` vigente en ese
  momento) y la emisión no vuelve a leer maestros.

### Obligaciones (`PaymentObligation`)

- `{ id, documentId, sourceDocumentId?, kind: "invoice" | "debit-note" | "credit-note", dueDate:
  "YYYY-MM-DD", amount: Money }`; `amount` positivo; el signo lo da `kind` al derivar saldo. Se
  crean al emitir (una por cuota o una por `dueDate`) y no se editan: una nota genera las suyas.
- Consulta `listObligations(documentId)` —keyset— y `listObligationsBySource(sourceDocumentId)`;
  Treasury imputa pagos por `obligationId` en su propio motor.

### Numeración (`DocumentSeries`)

- `DocumentSeries { id, type (sale-invoice | sale-credit-note | sale-debit-note), seriesCode,
  nextNumber, maxNumber (999999 por defecto), active }`; única por `(type, seriesCode)` dentro de
  la empresa. Comandos `registerSeries` y `deactivateSeries` (la serie inactiva no emite; su
  historial sigue consultable).
- Asignación en la UoW de la emisión: lock de fila de la serie (`SELECT ... FOR UPDATE` en
  Postgres), `number = nextNumber`, incremento de `nextNumber`; unicidad
  `(company_id, type, series_id, number)` en la tabla de documentos; agotada la serie →
  `SeriesExhaustedError`. Un número asignado en una UoW que hace rollback no se consume.
- Compra: no usa `DocumentSeries`. `receptionNumber` sale del contador por empresa
  (`billing.purchase_reception_counter`, fila bloqueada `FOR UPDATE`) y es único por empresa.
- Numeración `external` (config por empresa y tipo): la serie guarda el número propuesto o nulo y el
  número definitivo lo completa la autorización fiscal una sola vez (DB8).

### Notas de crédito y débito

- `issueCreditNote(input)` / `issueDebitNote(input)`: `sourceDocumentId` apunta a una `sale-invoice`
  emitida de la misma empresa y misma moneda; el snapshot de tercero y la cotización se copian del
  origen si no se pasan; tienen líneas, impuestos y total propios y usan serie propia (DB2).
- Regla de crédito disponible: `disponible = total(factura) + Σ ND emitidas − Σ NC emitidas`. Una NC
  no puede superar el disponible (`CreditNoteExceedsBalanceError`); una ND no tiene techo. La
  validación corre con la fila de la factura bloqueada (`FOR UPDATE`) en la misma UoW que asigna el
  número e inserta la nota, para que dos NC concurrentes no se pasen del disponible.
- Cada NC/ND crea sus obligaciones (DB4), su trabajo de posteo compensatorio u homónimo (T5.6) y,
  si corresponde, su solicitud fiscal. Las notas no reservan/consumen stock ni otorgan garantía en
  T5 (devoluciones fuera de alcance).

### Compra (`purchase-invoice`)

- `registerPurchase(input)` — un solo comando idempotente; el documento nace `issued`. Input: `party`
  (snapshot del proveedor), `supplierVoucher { typeCode, series, number }`, `currency`,
  `exchangeRate?`, `accountingDate`, `dueDate`/`installments?`, `lines` (mismas reglas que venta;
  `stock.effect: "goods" | "service"`), `taxDefinitionIds`/impuestos por línea,
  `costComponents: [{ kind: "freight" | "insurance" | "perception" | "other", amount: Money,
  description? }]`.
- Validaciones: `supplierVoucher` con campos no vacíos; único por `(empresa, proveedor, tipo, serie,
  número)` (`DuplicatePurchaseVoucherError`); `receptionNumber` asignado por Billing; totales y
  `costBase` según DB7; componentes de costo con `amount ≥ 0` y reparto por línea con
  `Money.allocate` usando el neto de cada línea como peso (si todos los pesos son 0 →
  `InvalidCostComponentError`).
- Outbox: `billing.inventory-inbound-requested` (si hay líneas `goods`),
  `billing.posting-requested` y `billing.cost-recorded`. `getPurchaseCost(documentId)` devuelve
  `{ currency, lines: [{ lineId, sellableId, quantity, net, assignedCost, costBase }],
  costBaseTotal }` para Valuation (T7).

### Ejes de estado (comercial, fiscal, contable)

- **Comercial**: `draft → issued`. Lo fija `issueSale`/`issueCreditNote`/`issueDebitNote` (y
  `registerPurchase` nace emitido) en la misma UoW que numera, congela y escribe el outbox.
- **Fiscal** (tipos de venta con `FiscalPort` configurado; `not-required` en compra o cuando la
  empresa no está obligada): `pending → requesting → authorized | rejected`. `issue*` deja
  `pending`; el worker del host reclama `billing.fiscal-authorization-requested`, pasa a
  `requesting` al llamar (`markFiscalRequesting`) y registra el resultado con
  `recordFiscalAuthorization` / `recordFiscalRejection`. `pending → requesting → pending` no se usa:
  un timeout deja `requesting` y el worker reconcilia con `query({ operationId: documentId })`;
  nunca se asume rechazo. Transición inválida → `InvalidFiscalTransitionError`; resultado repetido
  igual es replay, distinto → `FiscalResultConflictError`. Un rechazo no revierte el estado
  comercial ni el contable: la corrección es decisión operativa (nueva emisión o nota).
- **Contable**: `PostingJob.status` `pending → posted | failed`; `failed → pending` por
  `retryPosting` (conserva `attempts` y limpia `lastError`); `posted` es terminal. `posted` repetido
  con el mismo `entryId` es replay; distinto → `PostingResultConflictError`. Un fallo contable o
  fiscal no invalida el comprobante emitido (D10).

### Puertos inyectados por el host

- **`StockPort`** (contrato de Billing; el host lo implementa sobre Inventory en la misma UoW/PgSession):
  - `reserve({ reference, items })`: `items = [{ sellableId, warehouseId, quantity: number (entero
    positivo) }]`; reserva para el `reference` opaco (= `documentId`); idempotente por
    `(reference, sellableId, warehouseId)`. Falla con el error de Inventory si no hay disponible.
  - `confirm({ reference })`: confirma todas las reservas abiertas de la referencia; idempotente.
  - `consume({ reference, items })`: registra el movimiento de salida por la referencia y consume
    la reserva en la misma UoW (lo usa el consumidor del outbox de entrega con el mismo semántica);
    conflicto → error de Inventory y rollback.
  - `release({ reference })`: libera las reservas abiertas de la referencia (red de seguridad).
  - Billing lo usa en `reserveSaleStock`/`issueSale` (`reserve`/`confirm`) y en `releaseSaleStock`
    (`release`); las cantidades se validan antes (entero positivo para `goods`; 0 rechazado).
- **`FiscalPort`** (lo implementa el host/T12; Billing define la interfaz y un stub manual de pruebas):
  - `requestIssue(request: FiscalIssueRequest): Promise<FiscalIssueResult>` y
    `query({ operationId }): Promise<FiscalIssueResult>`.
  - `FiscalIssueRequest`: `{ operationId: documentId, payloadVersion: 1, type, seriesCode, number?,
    issuedAt, accountingDate, currency, party, lines, taxes, totals }` (snapshot congelado).
  - `FiscalIssueResult`: `{ status: "authorized", authorizationCode, authorizedAt, number? }` |
    `{ status: "rejected", reason, code? }` | `{ status: "pending" }`. Un timeout o error de red del
    adaptador se trata como `pending`: el worker consulta por `operationId` antes de reintentar; el
    adaptador es idempotente por `operationId`.
- **Contabilidad** no es un puerto de Billing: el worker del host arma
  `Accounting.createEntryDraft` + `Accounting.postEntry` con lo que devuelve
  `getPostingDispatch(documentId)` (ver Contabilización).
- **Lecturas del host** (no puertos): Party, Pricing, Catálogo y Warranty se resuelven del lado del
  host antes de llamar a Billing; Billing recibe snapshots e ids opacos.

### Outbox y trabajos

- Seis temas (DB10), todos con `payloadVersion: 1` y payload autocontenido:
  - `billing.posting-requested` — `{ documentId, kind: "issue" | "reversal" }`; lo escribe toda
    emisión y `retryPosting` (clave distinta por intento: `posting:<documentId>:<attempt>`).
  - `billing.warranty-grant-requested` — por línea con `warrantyPolicy`: `{ documentId, lineId,
    partyId, sellableId, policyId?, policySnapshot }`; clave `…:<documentId>:<lineId>`.
  - `billing.inventory-consume-requested` — `{ reference: documentId, items }` para ventas con
    `delivery: "counter"` y líneas `goods`.
  - `billing.inventory-inbound-requested` — `{ documentId, reference, items }` para compras con
    líneas `goods`.
  - `billing.cost-recorded` — `{ documentId, currency, exchangeRate?, costBaseTotal, lines }`
    (costo por línea ya repartido) para Valuation.
  - `billing.fiscal-authorization-requested` — `{ documentId }` para ventas/notas con fiscal
    requerido.
- Escritura: las filas de outbox se insertan en la misma UoW que el hecho (D4), con el mismo
  `company_id` del scope. El host reclama con `FOR UPDATE SKIP LOCKED`, lease, backoff y requeue
  manual según `docs/outbox-inbox.md`; cada consumidor aplica el efecto + inbox en una UoW (D4).
- `PostingJob` (`pending | posted | failed`, `attempts`, `lastError?`, `entryId?`) es el registro
  durable del estado contable; el outbox es el disparador. Reintentar el posteo no duplica asiento:
  la clave en Contabilidad es `documentId` y `posted` con el mismo `entryId` es replay.

### Contabilización y mapeo

- `PostingJob` (uno por documento, `documentId` como id): `kind`, `status`, `attempts`,
  `lastError?`, `entryId?`, `accountingDate`, `currency`, `exchangeRate?`, `lines: [{ role, side:
  "debit" | "credit", amount: Money, description, taxCode? }]`.
- Líneas deterministas desde el documento (DB5/DB7):
  - Venta: débito `accounts-receivable` por el total; crédito `sales-revenue` por el neto; crédito
    `output-tax` por cada impuesto (una línea por definición, con `taxCode`).
  - Nota de crédito: espejo exacto (débito `sales-revenue` y `output-tax`, crédito
    `accounts-receivable`). Nota de débito: igual que la venta.
  - Compra: débito `purchase-cost` por `costBase` (una línea de neto y una por componente de costo o
    impuesto `cost`, con descripción), débito `input-tax` por los impuestos `credit`, crédito
    `accounts-payable` por el total.
  - Todo asiento balancea exacto en unidades menores (`Σ débitos = Σ créditos`), invariante testeada.
- `getPostingDispatch(documentId)` (consulta para el worker del host): `{ entryId: documentId,
  idempotencyKey: documentId, ledgerId, journalId, accountingDate, description, lines: [{ lineId,
  accountId, side, amount: MoneyJSON, description? }], rates? }`. Aplica el mapeo por empresa; si
  falta un rol usado → `AccountingMappingIncompleteError`. El worker aporta `periodId` (períodos de
  Contabilidad) y llama `createEntryDraft` + `postEntry`; luego `recordPostingSuccess(documentId,
  entryId)` o `recordPostingFailure(documentId, error)`.
- `recordPostingSuccess` guarda `entryId` y pasa a `posted`; `recordPostingFailure` incrementa
  `attempts`, guarda `lastError` y pasa a `failed`. `retryPosting(documentId, { idempotencyKey })`
  pasa `failed → pending` y encola un `billing.posting-requested` nuevo.

### Idempotencia

- Según `docs/idempotencia.md`: tabla `billing.idempotency_keys` con PK `(company_id, scope,
  operation, key)`, `status in_progress | completed`, `operation_id`, `claim_id`,
  `request_fingerprint` (SHA-256 de JSON canónico sin números flotantes), `result`/`ref`,
  `expires_at`. Se escribe en la misma UoW que el efecto; el rollback no deja clave.
- Operaciones y claves: obligatorias en `issueSale` (`issue-sale`), `issueCreditNote`
  (`issue-credit-note`), `issueDebitNote` (`issue-debit-note`), `registerPurchase`
  (`register-purchase`); opcionales en `reserveSaleStock` (`reserve-sale-stock`), `releaseSaleStock`
  y comandos de configuración (series, impuestos, mapeo, cuotas no aplican). `scope` = `companyId`.
- Replay: misma clave + mismo fingerprint devuelve exactamente el resultado guardado; distinto
  fingerprint → `IdempotencyKeyConflictError` (código `IDEMPOTENCY_KEY_CONFLICT`); en curso →
  `IdempotencyInProgressError` (`IDEMPOTENCY_IN_PROGRESS`).
- Efectos externos en dos fases (posteo contable y solicitud fiscal): identificador estable
  `operationId = documentId`, reclamo temporal por `claim_id`, reconciliación por `operationId`
  antes de reintentar; nunca reintento ciego.

### Errores

- Dominio (`BillingError`): `InvalidDocumentTypeError`, `InvalidDocumentStateError` /
  `IssuedDocumentImmutableError`, `InvalidDocumentLineError`, `InvalidQuantityError`,
  `InvalidDiscountError`, `InvalidCurrencyError`, `InvalidPartySnapshotError`,
  `InvalidTaxDefinitionError`, `InvalidRoundingPolicyError`, `InvalidObligationPlanError`,
  `CreditNoteExceedsBalanceError`, `InvalidDocumentReferenceError`, `InvalidSeriesError`,
  `InvalidPurchaseVoucherError`, `InvalidCostComponentError`, `InvalidStockQuantityError`,
  `InvalidFiscalTransitionError`, `InvalidPostingTransitionError`.
- Aplicación: `DocumentNotFoundError`, `SeriesNotFoundError`, `SeriesInactiveError`,
  `SeriesExhaustedError`, `TaxDefinitionNotFoundError`, `DuplicatePurchaseVoucherError`,
  `AccountingMappingIncompleteError`, `AccountingRoleNotFoundError`, `IdempotencyKeyConflictError`,
  `IdempotencyInProgressError`, `FiscalResultConflictError`, `PostingResultConflictError`,
  `PostingJobNotFoundError`, `FiscalStateNotApplicableError`.
- Un concepto, una clase, con fábricas nombradas; sin filtrar datos de otra empresa en el mensaje.

### Consultas

- `getDocument(documentId)`, `getDocumentByNumber({ type, seriesId, number })`,
  `listDocuments({ type?, partyId?, seriesId?, from?, to? }, { after, limit })` con cursor keyset y
  `hasMore` (patrón de los otros motores), `listObligations(documentId)`,
  `listObligationsBySource(sourceDocumentId)`, `getPurchaseCost(documentId)`,
  `getPostingJob(documentId)`, `getPostingDispatch(documentId)`, `getAccountingMapping()`,
  `listTaxDefinitions()`, `listSeries()`.
- Toda lectura respeta el `CompanyScope` de la UoW; ids de otra empresa responden "no existe".

### Comandos (superficie pública del core)

- Ventas: `createSaleDraft`, `updateSaleDraft`, `discardSaleDraft` (solo en `draft`),
  `reserveSaleStock`, `releaseSaleStock`, `issueSale`, `issueCreditNote`, `issueDebitNote`.
- Compras: `registerPurchase`.
- Contabilidad: `setAccountingMapping`, `recordPostingSuccess`, `recordPostingFailure`,
  `retryPosting`.
- Fiscal: `markFiscalRequesting`, `recordFiscalAuthorization`, `recordFiscalRejection`.
- Configuración: `registerTaxDefinition`, `setTaxDefinitionActive`, `registerSeries`,
  `deactivateSeries`.
- `issueSale` recibe `delivery: "counter" | "deferred"` (default `deferred`), `dueDate`/`installments`
  e `idempotencyKey`; si hay `reserveSaleStock` previo, la UoW de emisión confirma esas reservas
  abiertas por `reference = documentId` (si no existían, las crea y confirma).

## Adaptador Postgres

- Schema `billing` en `engines/billing/packages/postgres`. Tablas:
  - `billing.documents` — PK `(company_id, id)`; `type`, `state`, `currency`, `exchange_rate` (jsonb
    o columnas `factor`/escala), `party_snapshot jsonb`, `rounding_policy jsonb`, `totals` (importes
    en `bigint` de unidades menores + moneda), `accounting_date`, `issued_at`, `series_id`,
    `number`, `source_document_id`, `purchase` (jsonb), `fiscal` (columnas de estado y autorización).
    Unique parcial `(company_id, type, series_id, number) WHERE number IS NOT NULL`; FK compuesta
    `(company_id, source_document_id) → documents`; checks de totales ≥ 0 y número > 0.
  - `billing.document_lines` — PK `(company_id, document_id, line_id)`; `quantity numeric(38,12)`,
    importes `bigint` de unidades menores, `stock_effect`, `warehouse_id`, `price_list_id`,
    `price_id`, `warranty_policy jsonb`; FK compuesta al documento.
  - `billing.document_line_taxes` / `billing.document_taxes` — bases e importes por definición,
    alícuota `numeric` con la escala del `Decimal`.
  - `billing.document_obligations` — PK `(company_id, id)`; `document_id`, `source_document_id`,
    `kind`, `due_date`, `amount_minor bigint`; FK compuesta al documento.
  - `billing.document_series` — PK `(company_id, id)`; unique `(company_id, type, series_code)`;
    `next_number`, `max_number`, `active`.
  - `billing.purchase_reception_counter` — PK `company_id`, `next_number` (lock `FOR UPDATE` en el
    registro de compra).
  - `billing.tax_definitions` — PK `(company_id, id)`; unique `(company_id, code)`; `rate numeric`,
    `purchase_treatment`, `active`.
  - `billing.accounting_mapping` (PK `company_id`: `ledger_id`, `journal_id`) y
    `billing.accounting_mapping_accounts` (PK `(company_id, role)`: `account_id`, FK compuesta al
    header).
  - `billing.posting_jobs` — PK `(company_id, document_id)`; `status`, `attempts`, `last_error`,
    `entry_id`, `accounting_date`, `currency`, `exchange_rate`; `billing.posting_job_lines`
    (`role`, `side`, `amount_minor`, `description`, `tax_code`).
  - `billing.outbox_message` y `billing.outbox_delivery` según `docs/outbox-inbox.md` (mismas
    columnas, PK y unique `(company_id, topic, idempotency_key)`; `payload jsonb` con
    `payloadVersion`).
  - `billing.idempotency_keys` — PK `(company_id, scope, operation, key)`, fingerprint, status,
    result/ref, expires_at.
- Aislamiento: todas las tablas de negocio con `company_id NOT NULL`, PK/unique compuestas y FKs
  compuestas que incluyen `company_id`; RLS `ENABLE` + `FORCE` con `USING` y `WITH CHECK
  (company_id = current_setting('app.company_id', true))`; rol de app sin `BYPASSRLS` y no dueño del
  schema; la UoW fija `set_config('app.company_id', $1, true)` (tx-local) — sin setting, deniega
  todo. Política del coordinador de outbox `to erp_outbox_coordinator` (`using/with check true`) y
  lectura de `company_id` desde la fila, como en `docs/outbox-inbox.md`.
- Locks y transiciones: serie `SELECT ... FOR UPDATE` al numerar; factura origen bloqueada
  `FOR UPDATE` al emitir NC/ND; contador de recepción bloqueado en compras; transiciones de estado
  con `UPDATE ... WHERE status = <origen>` y verificación de filas afectadas (carrera perdida →
  error de transición/conflicto); idempotencia y outbox escritos en la misma UoW.
- Migraciones: `engines/billing/packages/postgres/migrations/NNNN_nombre.up.sql` (+ `.down.sql`),
  runner idempotente con advisory lock y `billing.schema_migrations` según `docs/migraciones.md`;
  baseline desde cero, sin `DROP SCHEMA` y sin `CREATE INDEX CONCURRENTLY` en migraciones.
- Transacción compartida: `BillingDb.fromSession(session)` construye todos los puertos sobre la
  sesión del host; `transaction` anidada se une a la abierta (patrón de Inventory, D17). El mismo
  `PgSession` alimenta el `StockPort` del host: reserva, confirmación, numeración y emisión
  commitean o hacen rollback juntos.
- Outbox: claim `FOR UPDATE SKIP LOCKED`, lease renovable, backoff exponencial y requeue manual de
  `failed` según `docs/outbox-inbox.md`, implementados en este adaptador (primera implementación del
  outbox, D4).
- Paridad de contrato y mismos errores observables que el adaptador en memoria; tests de
  integración contra Postgres real (aislamiento, concurrencia, migraciones).

## Invariantes

1. Emitido es inmutable: ninguna operación cambia líneas, importes, partes, moneda, política de
   redondeo ni fechas de un documento emitido; solo el número/código fiscal puede completarse una
   vez en numeración `external`.
2. Totales = suma de partes redondeadas con `@pazos-dev/money`: `total = neto + impuestos +
   componentes`; nunca `number` para dinero; sin residuo de redondeo oculto.
3. Numeración única y no reutilizada por `(empresa, tipo, serie)` aun con concurrencia; el número se
   asigna dentro de la UoW de emisión; un rechazo fiscal no reintegra el número.
4. NC/ND referencian una factura emitida de la misma empresa y moneda y no exceden
   `total(factura) + Σ ND − Σ NC`; dos notas concurrentes no se pasan del disponible.
5. Los ejes comercial, fiscal y contable son independientes: ninguna transición de uno invalida el
   otro, y un timeout fiscal nunca se lee como rechazo.
6. Toda operación con clave de idempotencia `(empresa, operación, clave)` y fingerprint canónico:
   el replay devuelve el mismo resultado; otro fingerprint falla; una UoW fallida no deja clave ni
   número consumido.
7. La reserva confirmada y la emisión comparten UoW: si la emisión falla no queda reserva confirmada
   ni número consumido, y la compensación/`release` es red de seguridad.
8. El outbox se escribe en la misma UoW que el hecho; cada consumidor es idempotente vía inbox; el
   reintento de posteo no duplica asiento en Contabilidad (misma clave `documentId`).
9. Aislamiento por `company_id` con RLS forzado (`ENABLE`+`FORCE`, `USING`+`WITH CHECK`); un id de
   otra empresa se rechaza también por PK/FKs compuestas.
10. Compra: `costBase = total − impuestos credit`, la suma del costo repartido por línea es
    exactamente `costBase`, el comprobante del proveedor es único por `(empresa, proveedor, tipo,
    serie, número)` y el número interno de recepción es único por empresa.
11. Todo asiento contable balancea exacto (`Σ débitos = Σ créditos`) y se construye determinísticamente
    desde el documento congelado.

## Verificación

- **Dominio**: matriz de redondeo (3 modos × 2 momentos) con vectores calculados a mano; totales,
  descuentos por importe y por tasa, cantidades fraccionarias; inmutabilidad del emitido; validación
  de series/notas/obligaciones; errores nombrados por caso límite.
- **Numeración**: emisión concurrente sobre la misma serie → números distintos, secuenciales y sin
  huecos; rollback no consume número; serie agotada; rechazo fiscal no reutiliza número.
- **Ventas**: `issueSale` idempotente (mismo resultado en replay, conflicto con otro fingerprint);
  fallo del `StockPort` hace rollback de número, reserva y outbox; emisión con reserva previa
  confirma; `counter` encola consumo y `deferred` no; garantía encola por línea con política.
- **Compras**: número de recepción único bajo concurrencia; comprobante de proveedor duplicado
  rechazado; reparto de componentes suma exacto; `costBase` y líneas del asiento balancean;
  `getPurchaseCost` coincide con el documento.
- **Notas**: NC parcial hasta el disponible y exceso rechazado; concurrencia de dos NC respeta el
  disponible; ND sin techo; asiento compensatorio y `kind` de obligación correctos.
- **Contabilización**: replay de `recordPostingSuccess` no duplica; `failed → pending` reintenta con
  la misma clave; `getPostingDispatch` con mapeo incompleto falla con error nombrado; líneas por rol
  y `taxCode` correctas.
- **Fiscal**: `pending → requesting → authorized`; `rejected` explícito; timeout deja `requesting` y
  `query` reconcilia; transición inválida y resultado conflictivo rechazados.
- **Outbox**: mensajes escritos en la misma UoW; claim con lease, backoff y requeue en Postgres;
  consumidor repetido no duplica (inbox); payload autocontenido con `payloadVersion: 1`.
- **Postgres**: RLS aislamiento entre empresas (lecturas y escrituras), app role sin `BYPASSRLS`,
  migraciones desde cero / upgrade / checksum / idempotencia y down, paridad con memoria, locks de
  serie y de factura origen bajo concurrencia; suite real contra Postgres.
- **Gates**: `pnpm check`, `pnpm lint`, `pnpm format:check` verdes antes de cada cierre de task.

## Tasks

- **T5.1** · S1, S5 · worker · `feat(billing): scaffold billing engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles, `@pazos-dev/money` como
  dependencia del core y `tests/public-api.test.mjs`. Cierre: estructura en `pnpm-workspace` sin
  tocar otros motores, gates verdes y test de API pública pasando.
- **T5.2** · S5 · worker · `feat(billing): add document, line and tax domain` — documento, líneas,
  `PartySnapshot` y snapshots congelados, estados `draft | issued` con inmutabilidad,
  `TaxDefinition` con `purchaseTreatment`, `RoundingPolicy` (modo + momento) congelada, cálculo de
  totales con la matriz de redondeo, `PaymentObligation`/cuotas, errores nombrados y tests de
  límites, matriz e inmutabilidad.
- **T5.3** · S5 · worker · `feat(billing): add sale numbering and credit/debit notes` —
  `DocumentSeries` por tipo y `seriesCode` con asignación bajo lock, agotamiento y no reutilización
  (incluido rechazo), NC/ND contra crédito disponible con validación concurrente, obligaciones de
  notas y tests de límites y concurrencia.
- **T5.4** · S6 · worker · `feat(billing): add sale draft, reservation and issue use cases` —
  `createSaleDraft`/`updateSaleDraft`/`discardSaleDraft`, `reserveSaleStock`/`releaseSaleStock`,
  `issueSale` con `StockPort` en la misma UoW, idempotencia obligatoria, replay, outbox de
  `posting-requested`/`warranty-grant-requested`/`inventory-consume-requested` y tests de fallo de
  emisión, rollback y replay.
- **T5.5** · S5 · worker · `feat(billing): add purchase use cases and cost components` — factura de
  compra con número de proveedor único, número interno de recepción, `purchaseTreatment`
  (`credit | cost`), componentes de costo con reparto por línea, `getPurchaseCost`, outbox de
  `inventory-inbound-requested`/`posting-requested`/`cost-recorded` y tests.
- **T5.6** · S9, S10 · worker · `feat(billing): add posting jobs and accounting mapping` — jobs de
  posteo `pending/posted/failed` con `attempts`/`lastError`/`entryId`, mapeo por empresa por rol,
  líneas deterministas y balanceadas, `getPostingDispatch`, claim/replay idempotente,
  `retryPosting` desde outbox y tests de reintento sin duplicado.
- **T5.7** · S6 · worker · `feat(billing): add fiscal port and emission state machine` — interfaz
  `FiscalPort`, estados `pending/requesting/authorized/rejected`, `markFiscalRequesting`,
  `recordFiscalAuthorization`/`recordFiscalRejection`, outbox de solicitud, reconciliación por
  consulta tras timeout, numeración `external` opcional y doble de pruebas.
- **T5.8** · S6 · worker · `feat(billing): persist billing in postgres with rls and locks` — schema
  `billing`, migraciones y runner, RLS forzado, locks de series/factura origen/contador de
  recepción, outbox e idempotencia, transacción compartida vía `fromSession`, tests de integración,
  concurrencia de numeración y notas y paridad.
- **T5.9** · S1, S5 · worker · `docs(billing): document sales, purchases, posting and fiscal contracts`
  — README con modelo, puertos (`StockPort`, `FiscalPort`), errores, esquema, outbox y contratos con
  el host, Inventory, Contabilidad, Warranty y Valuation; verificación final de gates.

## Fuera de alcance

Catálogo, stock físico (Inventory), cuentas contables reales (solo referencias del mapeo),
Tesorería (cobros, pagos, imputaciones, conciliación) y el saldo derivado, entidades de garantía
(solo se encola el hecho), PDF/documentos (servicio transversal), planes y suscripciones SaaS,
medios de pago, declaraciones juradas y libros, determinación de impuestos por país (se configura),
devoluciones de compra y notas sobre compras, remitos/pedidos (Orders/Deliveries, D6/D15) y el
adaptador fiscal real del país (T12/host).

## Abiertos

Ninguno bloqueante para T5.1–T5.3. Los siete abiertos previos quedaron redactados como propuestas
DB1–DB7 en `## Decisiones de diseño`; el dueño las confirma o corrige en la revisión de esta PR y,
si cambia alguna, se actualiza este documento antes de la task afectada: DB1/DB2/DB3 → T5.2–T5.4 y
T5.7; DB4 → T5.2/T5.4; DB5 → T5.6; DB6 → T5.2; DB7 → T5.5.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T5.
- **L2** — Sesión de detalle de T5 (2026-12-20), pedido del dueño (verbatim): "la proxima T en la que
  se va a trabajar es la T6 creo confirmame creo que es la de billing entoces es necesario ya que es
  un motor complejo hacer bien la planificacion sube una pr ocn el plan no impleentes nada aun solo
  estamos planificando. quiero el el plan actual en una pr para comprobarlo". Se corrige la
  referencia: la próxima T es **T5** (Billing); T6 (Inventory) ya está cerrada. Se cerró el detalle
  del plan (modelo, puertos, outbox, esquema, invariantes, verificación y tasks) y los 7 abiertos
  quedaron como propuestas DB1–DB7 (país Uruguay/DGI/CFE, tipos/series/numeración, redondeo,
  obligaciones/cuotas/fecha contable, roles contables y mapeo, snapshot de tercero, impuestos de
  compra) para confirmar en la revisión de la PR. Sin implementación.

- **L3** — Paso 1 de revisión: el dueño eligió explícitamente la opción C, motor comercial modular. Se registra DB11; las siguientes decisiones se revisan de a una, sin implementación.

- **L4** — Paso 2 de revisión: el dueño eligió B, entidades `Sale` y `Purchase` independientes con valores y cálculos compartidos. Se registra DB12, sin implementar código.

- **L5** — Paso 3 de revisión: el dueño eligió B, presupuesto independiente y pedido integrado en Sale o Purchase. Se registra DB13; se continúa con documentos y facturación sin implementación.

- **L6** — Paso 4 de revisión (2026-12-21): el dueño eligió C, facturación parcial y consolidada, con trazabilidad por línea de origen. Se registra DB14; se continúa con líneas de productos y servicios sin implementación.

- **L7** — Paso 5 de revisión (2026-12-21): el dueño eligió B, líneas tipadas de productos, servicios, servicios manuales y cargos adicionales, con control de stock cuando corresponda. Se registra DB15 y se continúa con precios, descuentos y ofertas, sin implementación.

- **L8** — Paso 6 de revisión (2026-12-21): el dueño eligió B, precios flexibles y controlados, modificaciones manuales autorizadas, descuentos por línea y globales, y congelación de precios al confirmar. Se registra DB16 y se continúa con el modelo de impuestos, paso 7.

- **L9** — Paso 7 de revisión (2026-12-21): el dueño eligió B, impuestos configurables por empresa, múltiples impuestos por línea, precios inclusivos y exclusivos, tratamiento de impuestos en compras, snapshots históricos y adaptadores fiscales externos. Se registra DB17 y se continúa con monedas, tipos de cambio, precisión y redondeos (paso 8).

- **L10** — Paso 8 de revisión (2026-12-21): el dueño eligió B, multimoneda controlada, una moneda por documento, moneda funcional por empresa, tipos de cambio externos, snapshots históricos, Money y Decimal, redondeo configurable y distribución determinista de diferencias. Se registra DB18 y se continúa con estados y ciclo de vida (paso 9).

- **L11** — Paso 9 de revisión (2026-12-21): el dueño eligió B, ciclos de vida independientes por entidad, estados de progreso derivados, transiciones controladas por el dominio, documentos emitidos inmutables y cancelaciones mediante operaciones explícitas. Se registra DB19 y se continúa con reservas, entregas, recepciones e integración con Inventory (paso 10).

- **L12** — Paso 10 de revisión (2026-12-21): el dueño eligió B, cumplimiento físico independiente, reservas vinculadas a la demanda comercial, Delivery y GoodsReceipt, entregas y recepciones parciales, lotes específicos o FIFO, liberación controlada de reservas, operaciones inmediatas coordinadas e idempotencia. Se registra DB20 y se continúa con devoluciones, notas de crédito y notas de débito (paso 11).

- **L13** — Paso 11 de revisión (2026-12-21): el dueño eligió B, devoluciones físicas y correcciones económicas independientes y vinculables, Return, CreditNote y DebitNote para ventas y compras, operaciones parciales y totales, trazabilidad por línea, límites acumulados e integración con Inventory, Treasury y Contabilidad. Se registra DB21 y se continúa con obligaciones de pago, cuotas y vencimientos (paso 12).

- **L14** — Paso 12 de revisión (2026-12-21): el dueño eligió B, obligaciones por cobrar y por pagar, cuotas automáticas o personalizadas, vencimientos independientes, Money, correcciones mediante notas, liquidaciones parciales y consolidadas, anticipos y saldos a favor gestionados por Treasury, estados y saldos derivados. Se registra DB22 y se continúa con garantías e integración con Warranty (paso 13).

- **L15** — Paso 13 de revisión (2026-12-21): el dueño eligió B, Warranty independiente, políticas y garantías otorgadas separadas, snapshots en Billing, garantías por línea, cantidad o unidad, productos y servicios, garantías de proveedores y clientes, inicio según hechos reales y política aplicable, eventos persistentes e integración con los demás motores. Se registra DB23 y se continúa con integración contable (paso 14).

- **L16** — Paso 14 de revisión (2026-12-21): el dueño eligió B, integración contable desacoplada y persistente, hechos económicos, roles contables configurables por empresa, adaptador en el host, Transactional Outbox, trabajos de contabilización, reintentos e idempotencia, asientos compensatorios y Contabilidad como autoridad del registro contable. Se registra DB24 y se continúa con numeración, facturación electrónica y adaptadores fiscales (paso 15).

- **L17** — Paso 15 de revisión (2026-12-21): el dueño eligió B, core fiscal independiente del país, numeración interna y externa, series configurables, identificación fiscal separada, FiscalPort, adaptadores externos, Outbox, estados fiscales independientes, reintentos y conciliación, documentos históricos inmutables y Uruguay como primer adaptador previsto. Se registra DB25 y se continúa con persistencia, aislamiento multiempresa y concurrencia (paso 16).

- **L18** — Paso 16 de revisión (2026-12-21): el dueño eligió B, persistencia modular multiempresa, Core independiente, adaptador PostgreSQL, schema propio por motor, despliegue compartido o independiente, tablas por responsabilidad, company_id obligatorio, relaciones compuestas, RLS, concurrencia optimista y bloqueos puntuales, Unit of Work, idempotencia, Outbox y migraciones SQL. Se registra DB26 y se continúa con API pública, CQRS y contratos del host (paso 17).

- **L19** — Paso 17 de revisión (2026-12-21): el dueño eligió B, API modular con CQRS, comandos explícitos, consultas optimizadas, DTO tipados, inyección de dependencias, contratos públicos, contexto multiempresa, errores tipados, filtros y paginación, integración mediante puertos, snapshots y eventos e independencia de HTTP y frameworks. Se registra DB27 y se continúa con estrategia de implementación, pruebas, benchmarks y aceptación (paso 18).
