# Billing — motor comercial modular (T5)

**Estado:** diseño consolidado; las 18 decisiones de arquitectura DB11–DB28 fueron aprobadas por el dueño. Plan revisado (PR #80). T5.1 y T5.2 hechas (commits `5b5f5fd`, `e34b635`); T5.3 en adelante pendientes, con los abiertos A2–A12 a cerrar antes de cada tarea afectada (A1 cerrado).

Plan maestro: `odd/tasks/erp-modular.md`. Tablero: `odd/tasks/estado.md`. Issue espejo: #61. Fase 3; depende de T1, T2, T3, T4 y T6 (el tablero los registra cumplidos). Specs S1, S5, S6, S8, S9, S10. Superficie de código: `engines/billing/**`; cambios transversales imprescindibles de workspace/tablero se ajustan al AGENTS y se coordinan.

## Cómo retomar

1. Leer este documento hasta el Log, el AGENTS raíz y el del motor, `docs/engineering-standard.md` y las convenciones transversales aplicables (tenant, idempotencia, outbox, migraciones). Verificar contratos reales de Money e Inventory, no asumir firmas.
2. **Skill obligatoria: `pragmatic-engineering`**. Fuente verificada: `engines/inventory/.agents/skills/pragmatic-engineering/SKILL.md` (derivada de pragmatic-engineering v3.0); T5.1 adapta la skill y sus referencias a Billing en `engines/billing/.agents/skills/pragmatic-engineering/`, sin inventar reglas ni copiar convenciones incompatibles. Leer las referencias de capa y el checklist de revisión antes de cada cambio; el estándar raíz prevalece. Si falta la skill o hay conflicto con una decisión, resolverlo antes de escribir código.
3. Leer la tarea, sus dependencias y los abiertos que le corresponden; resolverlos explícitamente con el dueño. Actualizar tablero e issue espejo al iniciar/cerrar, nunca marcar hecho sin evidencia.
4. Aplicar TDD por comportamiento público, la solución completa mínima, reutilizar reglas existentes, sin mocks; fakes funcionales para fronteras externas y PostgreSQL real para persistencia. Un commit verificado por tarea; gates `pnpm check`, `pnpm lint`, `pnpm format:check` y pruebas de la tarea.
5. Las decisiones aprobadas tienen precedencia sobre las propuestas iniciales DB1–DB10 y partes del plan maestro que hayan quedado desactualizadas. El modelo operativo y las tareas siguientes sustituyen el borrador antiguo; los nombres/contratos que se indican como propuestas no son aprobación implícita.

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

## Decisiones aprobadas en la revisión

Registro histórico de las elecciones del dueño. Las referencias a pasos siguientes y al borrador provisional reflejan el momento en que se aprobó cada decisión; las secciones consolidadas de abajo contienen el plan operativo.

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

- **DB28 · Estrategia de implementación — opción B (aprobada en el paso 18).** Desarrollo incremental por funcionalidades completas, fundamentos compartidos primero; Clean Architecture y CQRS, TDD (RED/GREEN/REFACTOR), persistencia progresiva, pruebas unitarias y de contratos, PostgreSQL real, aislamiento multiempresa, concurrencia, idempotencia y benchmarks reproducibles. Una tarea, un commit verificado; no se difieren todas las migraciones/pruebas hasta el final. Antes de diseñar, implementar o revisar cada tarea se aplica obligatoriamente la skill `pragmatic-engineering` (ingeniería pragmática), adaptada a Billing conforme al estándar del monorepo. La selección y consolidación del plan no constituyen autorización de implementación ni evidencia de pruebas ejecutadas.

## Modelo y contratos consolidados

### 1. Límites y composición

```mermaid
flowchart TD
  Host["Host: autorización y coordinación"] --> Core["billing-core"]
  Core --> Sales["sales: Quote / Sale"]
  Core --> Purchases["purchases: Purchase"]
  Core --> Invoicing["invoicing: Invoice / Notes"]
  Core --> Fulfillment["fulfillment: Delivery / GoodsReceipt / Return"]
  Core --> Obligations["obligations: PaymentObligation"]
  Host --> PG["billing-postgres"]
  PG -. implementa puertos .-> Core
  Host --> External["Party / Catalog / Pricing / Inventory / Warranty / Treasury / Contabilidad / Valuation / Fiscal"]
```

Dos paquetes publicables, `@pazos-dev/billing-core` (dominio puro y aplicación CQRS) y `@pazos-dev/billing-postgres` (repositorios, consultas y transacciones). Módulos por responsabilidad; compartido solo para semántica común. No imports de otros motores ni acceso directo a sus tablas; Money es el kernel compartido permitido. Host resuelve permisos, snapshots y referencias; puertos para capacidades externas necesarias. Sin framework, reloj del sistema ni I/O en dominio. Dependencias explícitas en aplicación, composición en host. Una implementación en monolito modular puede compartir sesión; el core también soporta despliegue separado con coordinación durable.

| Autoridad | Datos y responsabilidades |
| --- | --- |
| Party | Identidad y datos de clientes/proveedores por empresa |
| Catalog | Artículos/servicios y presentaciones comerciales |
| Pricing | Listas, vigencias y ofertas |
| Billing | Propuesta, compromiso, documentos fiscales/comerciales, cumplimiento, obligaciones, costo de compra informado |
| Inventory | Existencias, disponibilidad, lotes, FIFO, reservas y movimientos físicos |
| Warranty | Políticas, garantías concretas y reclamos |
| Treasury | Cobros, pagos, anticipos, imputaciones, reembolsos y conciliación |
| Contabilidad | Plan de cuentas, períodos, asientos y libros |
| Valuation | Valor de existencias, costo de ventas y ajustes de valor |
| Adaptador fiscal/host | Requisitos locales, autorización, formatos, firmas y evidencias |

### 2. Modelo comercial y sus referencias

Los nombres son de diseño, no contratos publicados. `Sale` y `Purchase` son agregados independientes; no se crea `CommercialOperation` ni una jerarquía artificial. `Quote` es independiente; el pedido es Sale/Purchase confirmado, no un agregado duplicado. Venta directa sin Quote. Cotizaciones de proveedor y conversión/revisiones: detalle por cerrar en T5.4/T5.5.

| Concepto | Campos/relaciones mínimas propuestas |
| --- | --- |
| Quote / QuoteLine | id, contraparte, moneda, propuesta y líneas, vigencia, estado, revisión, referencia de conversión; historial de condiciones |
| Sale / SaleLine | id, cliente snapshot, quoteId opcional, revisión, estado, moneda, fechas; líneas comerciales y snapshots por línea |
| Purchase / PurchaseLine | id, proveedor snapshot, revisión, estado, moneda, fechas; líneas comerciales, precio negociado y componentes de costo |
| Invoice / InvoiceLine | id, dirección venta/compra, contraparte y snapshot fiscal, moneda, fecha contable/emisión, estado, serie/número, política de redondeo, desgloses e importes; factura de proveedor conserva identificación original |
| InvoiceLineSource | invoiceLineId + sourceLineId (tipo e id comercial), cantidad e importes imputados, trazabilidad; N:M |
| Delivery / GoodsReceipt | id, líneas de cumplimiento, fuente comercial, cantidad, almacén, referencia de reserva/movimiento/lote, estado y fecha efectiva |
| Return | id y líneas, dirección, referencia de entrega/recepción/movimiento, cantidades, destino, motivo, actor |
| CreditNote / DebitNote | referencia de comprobante y líneas originales cuando aplique, motivo, actor, importes e impuestos, dirección y serie fiscal |
| PaymentObligation | id, documento, contraparte, dirección, importe/moneda, tipo, cuota, vencimiento y fechas |
| TaxDefinition / RoundingPolicy / DocumentSeries | configuración por empresa con vigencias y snapshots |
| PostingJob / FiscalOperation | hecho, estado, claves estables, intentos, resultados y referencias externas |

```mermaid
flowchart LR
  Q["Quote"] --> S["Sale"]
  S --> SL["SaleLine"]
  P["Purchase"] --> PL["PurchaseLine"]
  SL --> IS["InvoiceLineSource"]
  PL --> IS
  IS --> IL["InvoiceLine"]
  IL --> I["Invoice"]
  I --> O["PaymentObligation"]
  I --> N["CreditNote / DebitNote"]
  SL --> D["Delivery"]
  PL --> R["GoodsReceipt"]
  D --> Ret["Return"]
  R --> Ret
```

Las flechas representan referencias/flujo, no FKs a motores externos. Facturación N:M para operaciones compatibles en empresa, dirección, tercero y moneda; cada asignación por línea conserva cantidad e importe. La confirmación congela condiciones; la emisión congela comprobante. Facturar, entregar y liquidar son hechos distintos. No se puede exceder el saldo facturable acumulado, incluso bajo concurrencia. Consolidar no duplica precios ni descuentos ya distribuidos. Las notas no reabren automáticamente el derecho de refacturar: se debe aprobar la regla específica (T5.10).

### 3. Identidad, líneas, precios, snapshots

`CompanyScope` y actor autorizado del host; no se acepta tenant libre del DTO. IDs opacos, no asumir UUID. Snapshot de tercero con los campos que exponga Party (nombre, identificación/condición fiscal, domicilio cuando corresponda); validar requisitos neutrales y delegar exigencias locales. Identificación fiscal no siempre obligatoria en el core. Guardar referencias y versiones de condiciones, no consultar nuevamente Pricing para facturar un compromiso confirmado.

Tipos de línea: `product`, `service`, `manual-service`, `charge`. Catálogo por sellableId; servicios manuales/cargos pueden no pertenecer a catálogo. Cuando exista efecto físico: ArticleId, almacén, cantidad entera positiva representable por Inventory y, opcionalmente, lotes; host resuelve y valida referencias. Servicio/cargo no mueve stock ni se usa para eludir control. Vincular WorkOrder y movimientos ya consumidos para no repetirlos.

Precio de referencia de lista/oferta, precio manual acordado, precio aplicado con moneda, fuente, actor y motivo de modificación autorizada; no modificar Pricing desde Billing. Borrador editable y recálculo explícito; confirmación congela importes comerciales, descuentos y conversiones. Descuentos por línea y globales, importe o porcentaje, distribución determinista; acumulación según política explícita. Modificaciones de confirmados mediante operación validada y trazable; emitidos inmutables.

### 4. Cálculo monetario y fiscal neutral

Una moneda por documento; moneda funcional de empresa/Contabilidad; precio original en otra moneda se convierte explícitamente con ExchangeRate externo, fuente y vigencia. Snapshot de conversión al confirmar y cotización contable al emitir cuando corresponda. Money (minorUnits bigint, moneda) y Decimal exactos; sin number para dinero/tasas. RoundingPolicy por empresa y tipo, congelada; modos permitidos por kernel y momentos por línea o por impuesto. Descuentos globales y residuos se asignan de forma determinista; totales y desgloses cuadran en unidades menores.

TaxDefinition por empresa, código, nombre, tasa Decimal, vigencia y tratamiento de compra recuperable/no recuperable. Cero, uno o varios impuestos por línea, precio inclusivo/exclusivo, tasa cero/exento/no sujeto diferenciados. Host determina aplicación; adaptador valida requisitos jurisdiccionales. Snapshot de base, tasa, importe, código, tratamiento y política al emitir. No asumir tasas sumables ni invertir impuestos compuestos sin regla. Para precios exclusivos y tasas independientes: neto tras descuentos + impuestos = total; para inclusivos descomponer el precio en base + impuesto sin volver a añadir el impuesto incluido. Redondeo total por impuesto requiere asignar a líneas el residuo exacto y preservar el total. Ejemplos de cálculo y vectores se acuerdan antes de T5.3. HALF_UP + per-line es propuesta de default, no decisión ratificada.

Compra: conservar neto, impuestos recuperables/no recuperables, componentes de costo (flete, seguro u otros) y su asignación por línea. Evitar contar dos veces cargos que ya forman parte de una línea. El costo informado excluye recuperables y representa solo componentes atribuibles según la política; no se identifica costo de compra con costo de venta ni con toda la deuda al proveedor. Valuation decide valoración y ajustes de recepción/factura. `Money.allocate` para repartos y cuotas dentro de límites del kernel. Límites SQL y transporte exactos; rechazar overflow y cantidades inválidas, no truncar.

### 5. Ciclos de vida y cambios

Estados propuestos (validación de transiciones en dominio; no setters genéricos):

| Entidad/eje | Estados o progreso |
| --- | --- |
| Quote | draft, sent, accepted, rejected, expired, cancelled |
| Sale / Purchase | draft, confirmed, closed, cancelled |
| Invoice / Note | draft, issued (contenido inmutable); corrección explícita |
| Facturación | none / partial / complete, derivado por fuentes |
| Entrega/recepción | pendiente / parcial / completa, derivado de hechos efectivos |
| Reserva | sin reserva / parcial / completa, desde Inventory |
| Pago y vencimiento | dimensiones independientes derivadas por Treasury/host |
| Fiscal | not-required / pending / requesting / authorized / rejected; resultado incierto reconciliable |
| Contable | pending / posted / failed; reintento durable |

No bloquear toda operación comercial por un fallo posterior fiscal/contable salvo reglas que impidan legalmente la validez de emisión; no confundir estado interno con autorización legal. Los datos fiscales que lleguen después completan metadatos de forma controlada, nunca reescriben importes. Cancelación de draft, liberación de demanda restante o corrección de una operación con efectos requieren comandos distintos según condiciones. No borrar movimientos, facturas ni liquidaciones. El cierre no se deduce de un único estado; cerrar reglas de elegibilidad por fase.

### 6. Fulfillment e Inventory

Reservar demanda de Sale, reduce disponible y no stock físico. Billing registra el compromiso, la entrega o recepción y referencia a operaciones reales; Inventory valida disponibilidad, almacén, lote, cantidad, reserva y ejecuta el movimiento. Lotes explícitos o FIFO cuando no se indica; si lote explícito es insuficiente no sustituir silenciosamente. Confirmar/consumir/liberar con identidad estable de demanda y operación de cumplimiento, no de factura. Entregas parciales descuentan solo lo entregado; recepciones parciales ingresan solo lo recibido. Factura no es movimiento. En mostrador se pueden coordinar confirmación, factura y entrega sin exponer estados intermedios innecesarios; reserva requerida según política acordada. En sesión compartida coordinar UoW y rollback; en bases separadas usar reservas, pasos durables, conciliación y compensaciones (no transacción distribuida ficticia). Registrar fulfillment completado solo tras confirmar el efecto; reintentos de resultado desconocido consultan por identidad estable.

StockPort (propuesta de capacidades, no firmas): reserve, confirm, consume, release, receive, return y lectura/reconciliación de efectos; revisar contratos realmente existentes de Inventory y acuerdo de cantidades/lotes antes de T5.8/T5.9. Si faltan capacidades no se inventa adaptación ni se modifica otro motor fuera de superficie: acordar el cambio. No duplicar stock de WorkOrder.

### 7. Devoluciones y notas

Return físico de venta (entrada) o compra (salida), vinculado a entregas/recepciones y movimientos. Destino validado (disponible, revisión, defectuoso, etc. según Inventory). Nota de crédito reduce el importe; débito aumenta por causa válida. Ambas direcciones, parcial/total, vinculables a devolución, no correspondencia forzada. Descuentos posteriores/errores de servicios pueden corregirse sin stock; devolución previa a factura puede no requerir nota. Control concurrente de cantidad efectivamente entregada/recibida menos devoluciones y de créditos acumulados sobre importes elegibles; debitar exige causa, no se aplica indiscriminadamente tope de crédito. Mantener moneda, contraparte, snapshots y trazabilidad; política del adaptador decide bases/tasas de corrección cuando corresponda. Treasury aplica créditos/reembolsos, Contabilidad registra compensaciones. No alterar documento ni movimiento histórico.

### 8. Obligaciones y Treasury

Al emitir/registrar un comprobante válidamente, persistir las obligaciones correspondientes en misma UoW. Una cuota o muchas, fechas/importe personalizados o proporciones, suman exactamente el importe exigible con Money.allocate; cero y vencimientos especiales requieren regla explícita. Las notas son hechos de corrección económicos propios; no sobrescribir cuotas históricas. No duplicar el crédito sumándolo y restándolo en dos lugares. Treasury puede tener anticipos previos a factura, relaciones N:M de pago/obligación, correcciones imputadas y créditos; maneja saldos a favor, métodos/cajas, reembolso y multimoneda. Saldo y vencimiento son vistas derivadas, reconstruibles. El host ofrece resumen integrado sin almacenar editable el saldo como otra fuente de verdad.

### 9. Warranty

Snapshots de política acordada por línea para producto/servicio, proveedor o cliente; Warranty mantiene políticas, garantías otorgadas, vigencia, reclamos y resoluciones. Hechos relevantes de entrega, recepción, servicio y devolución; inicio determinado por Warranty según política y hecho real, no necesariamente factura. Identidad de garantía por origen y cobertura de cantidad/unidad; ni facturación parcial ni reintento duplican cobertura. Solicitud durable si aplica, host ejecuta resolución explícita mediante los motores correspondientes.

### 10. Contabilidad, Valuation y reconocimiento

Hechos económicos autocontenidos con origen, contraparte, fecha contable, moneda, cotización, neto/impuestos/componentes y clasificación. Rol comercial configurable por empresa a cuenta/ledger/journal opacos; ejemplos accounts-receivable, sales-revenue, output-tax, accounts-payable, purchase-cost, input-tax, no catálogo definitivo. Worker host resuelve período y mapeo, construye solicitud y Contabilidad valida/posta. PostingJob durable por hecho con intento, estado y referencias, no obligar un asiento por documento si política exige otra cardinalidad. Contabilización de facturas, costos de mercancía/servicios, costo de venta y liquidaciones se distingue por hecho y regla de reconocimiento; evitar doble posteo con Valuation/Treasury. Correcciones compensatorias/complementarias. Si falta mapeo o Contabilidad falla, no se altera una factura emitida: error, reconciliación, reintento idempotente. Claves estables por empresa y hecho, no por intento; reintentos conservan identidad y, si ya se despachó, el payload económico.

### 11. Fiscal y numeración

Identidad interna opaca, número comercial, identificación fiscal separables. DocumentSeries por empresa/tipo/serie y otras dimensiones requeridas. Asignación interna en UoW con lock y unique; al rollback sin asignación committed no consumir número si el contrato lo permite, nunca reutilizar indebidamente una identidad ya registrada/autorizada/rechazada. Externa: FiscalPort solicita/consulta por operationId estable, resultado pending/authorized/rejected; completar fiscalNumber y evidencia según adaptador sin duplicar. Timeout es estado desconocido: consultar/reconciliar antes de reintentar. Configuración de series, agotamiento y unicidad por ámbito. Comprobante de compra externo: identidad completa del emisor, tipo/serie/número/fecha y registro interno; unique por empresa y emisor/identificación fiscal completa según contrato.

Uruguay es el primer adaptador previsto; implementación concreta DGI/CFE, reglas de validez, rangos y formatos se verifican con fuentes oficiales en T12/host, no se fijan aquí. Core define contrato y máquina de estados, admite not-required. XML oficial, firma, QR si exigido y certificados son responsabilidad del adaptador; PDF/impresión y distribución del servicio documental/host. Billing almacena referencias y evidencias fiscales, no secretos.

### 12. Outbox, idempotencia y recuperación

Seguir `docs/outbox-inbox.md` e `idempotencia.md` del repo. Transacción que guarda un hecho también persiste los mensajes exigidos, ámbito empresa y resultado idempotente. Mensaje payloadVersion, topic, aggregateId, operationId, idempotencyKey, payload autocontenido con snapshot suficiente y referencia causal; no volver a consultar datos mutables para reconstruir el efecto. Topics propuestos:

| Tema | Disparador / identidad del efecto |
| --- | --- |
| billing.sale-confirmed / billing.purchase-confirmed | confirmación por operación |
| billing.invoice-issued / billing.purchase-invoice-registered | documento emitido/registrado |
| billing.delivery-completed / billing.goods-received / billing.return-completed | fulfillment confirmado, id de movimiento/operación |
| billing.inventory-consume-requested / billing.inventory-inbound-requested | solicitud durable de fulfillment cuando la coordinación lo requiera; no por factura |
| billing.cost-recorded | hecho de costo de compra, desglose y vínculos a recepción/linea |
| billing.posting-requested | hecho contable estable, dispatch/version controlado |
| billing.warranty-grant-requested | origen comercial + cobertura efectiva/unidad |
| billing.fiscal-authorization-requested | id de operación fiscal/documento |
| billing.credit-note-issued / billing.debit-note-issued | corrección económica por documento |

No emitir dos topics que generen dos efectos iguales; definir consumidor y causación por contrato. Host reclama trabajos con tenant, lease, backoff, SKIP LOCKED, requeue, inbox por consumidor y efecto en una UoW; eventos al menos una vez. Si falla tras aplicar efecto pero antes de confirmar respuesta, reconciliar por id externo estable antes de reenviar. Separar identificador del mensaje/intento de la clave de efecto. Guardar metadata y errores sin secretos. Idempotency keys por company/scope/operation/key, fingerprint canónico sin floats, resultado persistido; replay igual, conflicto si cambia, in-progress controlado; expiración no puede habilitar duplicación de un comprobante/efecto durable. Usar constraints de negocio además de claves.

### 13. API pública CQRS

Comandos explícitos (nombres ilustrativos, ajustar antes de implementar), DTO tipados, errores de concepto con fábricas nombradas, sin HTTP ni CRUD de repositorios. Consultas por puertos de lectura y DTO sin efectos, filtro y cursor keyset estable; acceso ajeno responde como inexistente.

| Módulo | Comandos propuestos | Consultas propuestas |
| --- | --- | --- |
| sales | create/update/send/accept/reject/cancelQuote, convertQuote, create/update/confirm/close/cancelSale | getQuote, listQuotes, getSale, listSales |
| purchases | create/update/confirm/close/cancelPurchase | getPurchase, listPurchases |
| invoicing | createInvoiceDraft, updateInvoiceDraft, issueInvoice, registerPurchaseInvoice, issueCreditNote, issueDebitNote, registerSeries, registerTaxDefinition, setRoundingPolicy | getInvoice, listInvoices, getByFiscalNumber, getBillingProgress, listSeries, listTaxDefinitions |
| fulfillment | reserveSaleStock, releaseSaleStock, registerDelivery, registerGoodsReceipt, registerReturn | listDeliveries, listGoodsReceipts, listReturns, getFulfillmentProgress |
| obligations | generación controlada por emisión/notas; no CRUD de saldo | listObligations, listObligationsBySource |
| integración | setAccountingMapping, recordPostingSuccess/Failure, retryPosting, markFiscalRequesting, recordFiscalAuthorization/Rejection | getPostingJob, getPostingDispatch, getFiscalStatus, getPurchaseCost |

Validar idempotencia/revision y autorizaciones según caso; comandos de alto impacto no se invocan como setters. Los ejemplos de errores son categorías, no clases aprobadas: concepto no encontrado, estado inválido, cantidad/importe excedido, stock insuficiente, conflicto de revisión/idempotencia, series agotadas, duplicado proveedor, configuración incompleta, resultado externo conflictivo. Exportaciones nombradas, ESM NodeNext, barriles y solo símbolos públicos necesarios. Contexto de empresa se propaga por UoW. Transportes y serialización de bigint/Decimal al DTO del host son explícitos y exactos.

## Adaptador Postgres

Schema `billing` y migraciones incrementales por funcionalidad. Tablas propuestas: quotes/quote_lines, sales/sale_lines, purchases/purchase_lines, invoices/invoice_lines/invoice_line_sources, document_series, tax_definitions/versiones, desglose de impuestos y componentes de costo, payment_obligations, deliveries/delivery_lines, goods_receipts/receipt_lines, returns/return_lines, credit/debit notes (pueden compartir infraestructura documental), accounting_mapping, posting_jobs, fiscal_operations, idempotency_keys, outbox_message/outbox_delivery e inbox según convención transversal. No DDL final aprobado.

- Todas las tablas de negocio: company_id obligatorio, PK/unique/FK internas compuestas por empresa, checks de importes/cantidades y estados, restricciones de identidad fiscal. No FKs entre motores. RLS ENABLE + FORCE, USING y WITH CHECK; rol de aplicación no dueño ni BYPASSRLS; ámbito fijado local a la transacción conforme al contrato transversal vigente (no inventar otro nombre de setting); denegar sin ámbito. Rol worker limitado con políticas explícitas, no tenant elegido por cliente.
- Money minorUnits BIGINT (validar rango contra bigint JS), Decimal exacto NUMERIC con escala validada, identificadores opacos, DATE para fechas contables, TIMESTAMPTZ para instantes; JSONB para snapshots/versionados donde aporte valor, relaciones críticas e importes consultables normalizados. No pérdida de precisión al serializar.
- Concurrencia optimista por revision para borradores; bloqueo de fila/actualización condicional en transición crítica, serie, saldo facturable, cumplimiento y créditos acumulados; locks de varias fuentes en orden determinista para reducir deadlocks y revalidar límites dentro de la misma UoW. Constraints como última barrera. Índices por company_id, filtros y cursor; medir planes de ejecución con datos reproducibles.
- Unit of Work sobre una PgSession compartida cuando el host use una base común; sesión anidada se une conforme a patrón vigente. Sin acceso directo a otros schemas para escribir. Despliegues separados coordinan eventos y compensaciones.
- Migraciones versionadas up/down según docs/migraciones.md, advisory lock y checksum; baseline y upgrades comprobados, sin DROP SCHEMA en producción. No cambios destructivos ni nuevas dependencias sin confirmación.

## Invariantes y aceptación

- Aislamiento de empresa en lectura y escritura, incluso con ids iguales, FK y conexiones de pool reutilizadas; denegar ámbito vacío.
- Factura emitida y condiciones acordadas inmutables; cambios explícitos y auditables; sin sobreescritura por pérdida de revisión.
- Totales, desgloses, redondeos, reparto de descuentos/tributos/cuotas exactos; rechazar mezcla de monedas no convertida, overflow y cantidades inválidas.
- No sobrefacturación ni sobreentrega/sobrerrecepción/sobredevolución/sobrecrédito por concurrencia; identidad comercial/fiscal y comprobante proveedor únicos por ámbito.
- Reserva no modifica existencias; movimiento solo al confirmar cumplimiento; productos/servicios y repuestos previamente consumidos distinguidos. FIFO/lote delegado y trazable.
- Una ocurrencia de efecto lógico pese a replays, duplicados y resultados desconocidos; no prometer exactamente una vez de transporte. Rollback local íntegro, outbox durable, recuperación explícita fuera de transacción.
- Obligaciones y correcciones trazables, sin saldo editable duplicado; pagos/cobros de Treasury no cambian factura histórica.
- Cada hecho contable tiene identidad y no duplica asiento; garantías no se duplican por facturación parcial; fiscal timeout no equivale a rechazo.

## Verificación y metodología (DB28)

**Pragmatic engineering obligatorio** antes de diseñar/codificar/refactorizar/revisar: inspección de concepto, reglas, errores, barrel, pruebas y referencias de la skill. Solución completa mínima; cada abstracción justifica una responsabilidad. TypeScript estricto, ESM NodeNext, exportaciones nombradas, entidades inmutables, puertos en application, errores por concepto según estándar, comentarios solo para motivos no obvios. No mocks: fakes funcionales y pruebas a través de API pública; PostgreSQL real, no emulación para RLS/locks. No dependencia, cambio de contrato/esquema/capa no previsto sin permiso. TDD RED/GREEN/REFACTOR, nunca debilitar pruebas. Leer checklist y verificar diff antes de cerrar.

- Unitarias y propiedades: matriz de RoundingMode × per-line/per-tax, impuestos inclusivos/exclusivos, descuentos, conversiones y distribuciones, estados, etiquetas fiscales, error y límites con ejemplos calculados independientemente; no usar el algoritmo bajo prueba como oráculo.
- Aplicación/contratos: snapshots al confirmar/emitir, conversión Quote, casos independientes, factura parcial/consolidada, cuotas, notas, trazabilidad; fakes externos funcionales, resultados inciertos y efectos idempotentes.
- PostgreSQL real: RLS con rol de app, FK cross-tenant, rollback, revisión optimista, locks y contención real sobre fuentes múltiples, series, fulfillment, crédito e idempotencia; migraciones baseline/upgrade/down según contrato, pool reutilizado, índices y paginación.
- Flujos de aceptación: venta mostrador, pedido/entregas diferidas, compra con recepción parcial, servicio y reparación ya consumida, crédito sin devolución, devolución parcial con nota, cuotas y pago por contrato, fallos de fiscal/Contabilidad/Warranty; comprobar que no se duplican efectos. Si un motor todavía no existe, declarar qué se valida solo por contrato y qué queda para integración real con su tarea propia (sin bloquear con dependencia circular).
- Benchmarks reproducibles con seed, dataset, hardware/entorno, configuración SQL, warmup/carga, concurrencia, errores/conflictos, p50/p95/p99, ops/s, memoria y contención. Medir cálculo por número de líneas, comandos críticos, emisión/series, listados, outbox e idempotencia. Baseline antes de fijar metas, sin sacrificar seguridad/durabilidad para ganar latencia.
- Gates por tarea, desde raíz: pnpm check, pnpm lint, pnpm format:check y suites específicas (build antes si las pruebas importan dist). Registrar qué se corrió y qué quedó sin verificar; no mostrar PASS sin evidencia.

## Tasks

Orden incremental. Cada tarea incorpora dominio/aplicación/infraestructura y pruebas donde aplique; no dejar todos los adaptadores para el final. Dependencias explícitas; se conserva el prefijo T5 y se reemplaza la antigua lista T5.1–T5.9, que no había comenzado. T5.1 solo después de revisión final del plan. No empezar una task con abiertos bloqueantes sin resolver.

- **T5.1** · `feat(billing): scaffold packages and pragmatic engineering` · depende de: — · Paquetes core/postgres, AGENTS.md, skill pragmatic-engineering adaptada a Billing, README, exports, compilación y API pública mínima. Verificar AGENTS, estándar, workspace y test de importación.

- **T5.2** · `feat(billing): establish tenant transactions and durable commands` · depende de: T5.1 · Puertos de UoW, ámbito empresa/actor, adaptador y migraciones base, RLS, idempotencia y Outbox/Inbox conforme a contratos transversales. Tests reales de rollback, replay, claves en conflicto y pool multitenant.

- **T5.3** · `feat(billing): implement exact commercial calculations` · depende de: T5.2 · Líneas tipadas, Money/Decimal, precios/snapshots, descuentos por línea/globales, impuestos inclusivos/exclusivos, monedas y redondeo; configuración de tasas y políticas con su adaptador. Vectores, propiedades y reparto exacto.

- **T5.4** · `feat(billing): implement quotes and independent sales` · depende de: T5.3 · Quote y Sale con líneas propias, conversiones y venta directa, estados y confirmación, edición optimista, permisos de precio, persistencia y CQRS. Tests de snapshots, vencimiento y no duplicar conversión.

- **T5.5** · `feat(billing): implement independent purchases` · depende de: T5.3, T5.4 · Purchase y PurchaseLine, pedido integrado, precios negociados, desglose de costos, confirmación y consultas; sin entradas físicas automáticas. Tests de compras y estados independientes.

- **T5.6** · `feat(billing): implement invoice sources and series` · depende de: T5.4, T5.5 · Invoice y líneas de origen N:M, facturación parcial/consolidada, límites y locks, series locales/externas, unicidad de comprobante de proveedor. Borradores; emisión pública se habilita con obligaciones en T5.7. Tests de numeración concurrente y allocations.

- **T5.7** · `feat(billing): issue invoices and payment obligations` · depende de: T5.6 · Emisión/registro inmutable con obligaciones por cobrar/pagar, cuotas, fechas y outbox; interoperabilidad con Treasury por ids opacos. Tests de atomicidad, importes exactos y replay; política de reserva de bienes se integra en T5.8 antes de habilitar venta de mercancía en el host.

- **T5.8** · `feat(billing): integrate reservations and deliveries` · depende de: T5.4, T5.7 · StockPort, reservas por demanda, Delivery y entregas parciales, almacén/lote o FIFO, consumo y liberación, venta de mostrador coordinada, protección de repuestos ya consumidos. Tests con contratos reales de Inventory, rollback y concurrencia.

- **T5.9** · `feat(billing): implement goods receipts and cost dispatch` · depende de: T5.5, T5.7, T5.8 · GoodsReceipt y recepciones parciales con entrada efectiva, trazabilidad a compras/facturas/lotes; captura y asignación de componentes de costo y hechos para Valuation, sin duplicar valoraciones. Tests de sobrerrecepción, reintentos y reconciliación.

- **T5.10** · `feat(billing): implement returns and economic corrections` · depende de: T5.7, T5.8, T5.9 · Return y notas de crédito/débito de venta y compra, vínculos por línea, cantidades/importe acumulados, correcciones de obligaciones y hechos compensatorios. Tests de parcialidad, concurrencia y no producir stock por una nota.

- **T5.11** · `feat(billing): integrate durable accounting dispatch` · depende de: T5.7, T5.9, T5.10 · Mapeo por empresa, PostingJob, hechos, errores, reintentos y referencias a asientos; contrato con host/Contabilidad y coordinación con Valuation/Treasury. Tests de balance bajo política definida y reconciliación de respuesta perdida.

- **T5.12** · `feat(billing): integrate fiscal authorization and reconciliation` · depende de: T5.6, T5.7, T5.10 · FiscalPort, series externas, estados independientes, evidencia y outbox; fakes funcionales y pruebas de timeout/consulta/replay/rechazo, sin DGI real dentro de Billing.

- **T5.13** · `feat(billing): integrate warranty grant requests` · depende de: T5.8, T5.9, T5.10 · Snapshots y hechos de entrega, recepción, servicio y devolución por cobertura; contrato durable con Warranty, sin duplicar garantías por factura parcial. Tests con fakes funcionales y contratos.

- **T5.14** · `test(billing): verify end-to-end contracts and concurrency` · depende de: T5.1–T5.13 · Flujos completos de mostrador, entrega diferida, compras, crédito, servicios y fallos; suites PostgreSQL/RLS, migraciones, concurrencia y seguridad. Integraciones aún no disponibles se verifican por contrato y quedan declaradas.

- **T5.15** · `perf(billing): add reproducible engine benchmarks` · depende de: T5.14 · Benchmarks core/adapter, latencias, throughput y contención con perfiles y semillas reproducibles; informar entorno, carga y errores sin umbrales inventados.

- **T5.16** · `docs(billing): document public contracts and release readiness` · depende de: T5.14, T5.15 · README, ejemplos, contratos, schema, operaciones y errores, runbook de outbox y reconciliación; evidencia de gates, aceptación y checklist final. No declarar integración externa real si solo se probó contrato.

## Fuera de alcance

Catálogo y sus precios maestros; stock físico (Inventory); pagos/medios de pago/bancos/conciliación y financiación avanzada (Treasury u otro motor); plan de cuentas, libros y asientos reales (Contabilidad); valoración y costo de ventas (Valuation); entidades de garantías y reclamos (Warranty); detalle de reparaciones (Work Orders); logística avanzada/RMA; workflow configurable; reglas fiscales nacionales, declaraciones, firma/credenciales y adaptador real (T12/host); PDF/almacenamiento documental; suscripciones SaaS y entitlements.

Presupuestos, pedidos integrados, facturación parcial/consolidada, entregas/recepciones, devoluciones y notas de compra/venta **sí forman parte** de T5. Las integraciones con motores aún no construidos son contratos y hechos durables, no sus implementaciones internas.

## Abiertos

Las 18 decisiones de arquitectura están cerradas. Este listado mantiene explícitos los detalles que el dueño aún no aprobó; no se usan valores provisionales como reglas definitivas. Antes de cada task afectada, acordar, anotar y añadir vectores de aceptación; no abrir código hasta revisar esta consolidación.

| Ref | Por cerrar | Antes de |
| --- | --- | --- |
| A1 | **Cerrado (2026-12-20, aprobado por el dueño)**: composición y convenciones del repo (core CQRS sin framework + postgres con `pg`; `CompanyScope` del host; UoW con sesión compartida `fromSession` y transacción anidada unida); tenant con `set_config('app.company_id',$1,true)` tx-local, RLS `ENABLE`+`FORCE` `USING`/`WITH CHECK`, rol app no dueño sin `BYPASSRLS`; Money `BIGINT` validado contra `bigint` JS y `Decimal` `NUMERIC` escala 0..12 sin truncar; DDL inicial `schema_migrations`, `idempotency_keys`, `outbox_message`, `outbox_delivery`, `inbox_message` con runner `NNNN_nombre.{up,down}.sql`. Skill de origen leída y adaptada en T5.1 | T5.1–T5.2 |
| A2 | **Cerrado (2026-12-20, aprobado por el dueño)**: secuencia bruto → descuento de línea → neto → descuento global repartido con `Money.allocate` por neto de línea (tie-break del kernel) → impuestos; exclusivo `round(neto×tasa)`; inclusivo aditivo `round(incluido×tasa/(1+Σ))` con `base = incluido − Σ`; `per-tax` con base sumada y reparto por base; compuestos y retenciones fuera de T5.3; tasa cero/exento/no sujeto distinguidos; `pricesIncludeTaxes` default `false`; defaults `HALF_UP` + `per-line`; `Decimal` 0..12 y `Money.minorUnits` `BIGINT` sin truncar | T5.3 |
| A3 | Quote revisiones/vencimiento, cotizaciones proveedor, cardinalidad y conversión; permisos de override y cambios posteriores a confirmación, cierre/cancelación | T5.4–T5.5 |
| A4 | Distribución de importes/descuentos/impuestos en facturación parcial, compatibilidad fiscal de consolidación, identidad emisor y series, rangos internos; cuándo se exige reserva según operación | T5.6–T5.8 |
| A5 | Fecha contable por defecto, cuotas cero/fechas, reprogramaciones, efectos de notas, asignación a cuotas y contratos Treasury | T5.7/T5.10 |
| A6 | Contratos reales Inventory (lotes/reserva/consumo parcial), pedidos sin stock/backorder, TTL, reservas y fronteras UoW, entrega/recepción y costo posterior; estados de cumplimiento | T5.8–T5.9 |
| A7 | Límite acreditable, refacturación tras NC, causas/documentos de corrección y devoluciones a proveedor; tratamiento histórico y fiscal | T5.10 |
| A8 | Reconocimiento contable, roles/mapeos, cuentas y contrapartidas, costo recuperable/no recuperable, efectos Valuation/Treasury, cardinalidad de asientos y protocolo de retry | T5.11 |
| A9 | Contrato FiscalPort, evidencia, numeración externa y validez por política; requisitos oficiales de Uruguay solo en adaptador T12 | T5.12 |
| A10 | Garantías por cantidad/unidad, identidad, inicio, extensión/reemplazo, devolución y contratos de Warranty | T5.13 |
| A11 | DTO, métodos, errores, filtros, DDL, índices, módulos y nombres definitivos por slice; contratos externos aún pendientes deben quedar identificados | Cada task |
| A12 | Dataset y métricas baseline y requisitos no funcionales medibles, reportar resultados reales | T5.15 |

### Correspondencia con el borrador previo

DB1 y DB2 → DB25 (país y series, sin rangos fiscales hardcodeados); DB3 → DB17/DB18; DB4 → DB22; DB5 → DB24; DB6 → DB15/DB16/DB17/DB25 (snapshot neutral); DB7 → DB17/DB24 (costos); DB8 → DB19/DB25; DB9 → DB20 (movimiento por cumplimiento independiente); DB10 → DB20/DB23/DB24/DB25/DB26/DB27 (mensajes por hecho). D5 del maestro aplica reserva/confirmación coordinada cuando corresponde, no liga absolutamente facturación y consumo ni exige una transacción distribuida. El modelo activo de este documento prevalece frente a los ejemplos y alternativas anteriores. El historial Git conserva todo el borrador original.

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

- **L20** — Paso 18 de revisión (2026-12-21): el dueño eligió B, desarrollo incremental por funcionalidades, fundamentos compartidos, Clean Architecture y CQRS, TDD, persistencia progresiva, pruebas con PostgreSQL real, aislamiento, concurrencia, idempotencia, benchmarks reproducibles y un commit verificado por tarea. Se registra DB28 y se consolida el modelo, los abiertos, el roadmap y la verificación; se añade el uso obligatorio de pragmatic-engineering por petición expresa. No se inicia implementación.

- **L21** — T5.1 ejecutada y verificada (2026-12-20, commit `5b5f5fd`, rama `feat/billing-t5`): scaffold de `@pazos-dev/billing-core` y `@pazos-dev/billing-postgres` (package.json, tsconfigs, LICENSE, README, barriles vacíos, `scripts/run-tests.mjs`, `tests/public-api.test.mjs`), `AGENTS.md` y `README.md` del motor, `pnpm-lock.yaml` con los importers, y skill `pragmatic-engineering` adaptada a Billing (SKILL + 13 referencias). Gates observados: `pnpm check` exit 0 (billing-core 1/1, billing-postgres 1/1; una corrida previa abortó por el test de timing de `identity-node`, ajeno al cambio, y el rerun pasó completo), `pnpm lint` exit 0 (sólo warnings preexistentes de `max-lines`), `pnpm format:check` exit 0. Assess nativo: risk medium, `reviewDue: false` (`under_budget`). Sin dominio ni T5.2+. Próximo: T5.2, con A1 a acordar con el dueño (composición/convenciones transversales, contrato tenant, límites Money/Decimal, API y DDL inicial de UoW/outbox).

- **L22** — Acuerdo del dueño para A1 (2026-12-20, confirmado en la sesión): composición y convenciones transversales del repo tal cual (core CQRS sin framework + postgres con `pg`; `CompanyScope { companyId, actorId? }` del host; UoW con `BillingDb.fromSession(session)` y transacción anidada unida a la exterior; composición por parámetros); tenant por transacción con `set_config('app.company_id', $1, true)`, tablas con `company_id NOT NULL`, PK/unique/FK compuestas, RLS `ENABLE`+`FORCE` con `USING`/`WITH CHECK (company_id = current_setting('app.company_id', true))`, rol app no dueño sin `BYPASSRLS`, denegar sin setting; límites Money/Decimal (`Money.minorUnits` `BIGINT` validado contra `bigint` JS; `Decimal` exacto `NUMERIC` con escala validada 0..12; sin `number`/float; overflow rechazado sin truncar; DTO `MoneyJSON`/decimal string); API y DDL inicial de T5.2: `billing.schema_migrations`, `billing.idempotency_keys`, `billing.outbox_message`, `billing.outbox_delivery`, `billing.inbox_message`, migraciones `NNNN_nombre.{up,down}.sql` con advisory lock y checksum. Vectores de aceptación T5.2: aislamiento RLS entre empresas (lectura/escritura, incluso ids iguales y pool reutilizado), ámbito vacío denegado, rollback íntegro, replay idempotente y conflicto de clave, claim/lease/backoff del outbox, inbox sin duplicados y migraciones desde cero/checksum. Se inicia T5.2.

- **L23** — T5.2 ejecutada y verificada (2026-12-20, commit `e34b635`): core con `CompanyScope` y puertos `UnitOfWork`/`IdempotencyStore`/`OutboxStore`/`InboxStore` con errores; postgres con `BillingDb.connect/fromSession`, `PgSession`/`PgUnitOfWork` (ALS por pool, `set_config('app.company_id',$1,true)` tx-local, anidada se une y rechaza cambio de empresa), runner de migraciones con checksum y advisory lock, `0001_init.up/down` (`idempotency_keys`, `outbox_message`, `outbox_delivery`, `inbox_message` con PK/FK/unique compuestas, `payloadVersion`, RLS `ENABLE`+`FORCE` y rol `erp_outbox_coordinator`), stores de idempotencia/outbox/inbox y helpers exactos de Money/Decimal (`BIGINT` vs bigint JS, `NUMERIC` escala 0..12). Gates observados: `pnpm check` exit 0 (billing-core 4/4, billing-postgres 24/24), `pnpm lint` exit 0 (sólo warnings; 3 nuevos `max-lines` en tests de billing), `pnpm format:check` exit 0. Riesgo anotado: la migración crea el rol del coordinador si falta (requiere `CREATEROLE` en el rol que migra). Próximo: T5.3 con A2 a acordar (secuencia de cálculo, impuestos inclusivos/exclusivos, defaults HALF_UP/per-line, repartos y límites).

- **L24** — Acuerdo del dueño para A2 (2026-12-20, confirmado en la sesión): líneas tipadas `product`/`service`/`manual-service`/`charge` (bien exige artículo/almacén y cantidad entera si hay efecto físico); precios de referencia u override manual trazable; moneda distinta convertida con `ExchangeRate.convert` conservando origen/fuente/vigencia; `pricesIncludeTaxes` default `false`; secuencia bruto → descuento de línea → neto → descuento global con `Money.allocate` por neto de línea (tie-break del kernel) → impuestos; exclusivo `round(neto×tasa)`; inclusivo aditivo `round(incluido×tasa/(1+Σ))` y `base = incluido − Σ impuestos`; `per-tax` con base sumada por definición y reparto por base; compuestos y retenciones fuera de T5.3; tasa cero, exención y no sujeto distinguidos en snapshot; defaults `HALF_UP` + `per-line`; límites `Decimal` 0..12 y `Money` `BIGINT` sin truncar. Vectores de aceptación T5.3: matriz modo × temporalidad, inclusivo/exclusivo, descuentos globales, conversión, estados fiscales, bordes de precisión y propiedades de conservación. Se inicia T5.3.
