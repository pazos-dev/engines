# ERP modular y SaaS — plan maestro por agente

Plan de arquitectura y reparto de trabajo del ERP modular multiempresa: motores de negocio
empaquetados en este monorepo y capa SaaS en el host. Cada brief de `## Briefs por agente` es lo
que recibe un escritor: alcance, contratos, invariantes, superficie de edición y verificación.
El detalle fino de cada motor se cierra en su propia sesión de diseño y se anexa a su brief antes
de abrir su primera tarea.

Estado: **plan maestro acordado; sin código ni rama**. Las decisiones de este documento salen de la
conversación de diseño (2026-12); las de otros documentos del repo se citan por su nombre. Nada de
esto está implementado.

## Cómo usar este documento

1. Leer hasta `## Log` completo antes de tocar código. Las `S#` y las `D#` de este documento mandan:
   si una tarea choca con una, se pregunta, no se re-decide en silencio.
2. Cada agente edita solo su `Superficie de edición`. No toca otro motor, no agrega dependencias y no
   cambia contratos públicos sin decisión.
3. Ningún motor importa el paquete de otro ni lee sus tablas: referencias por ids opacos y snapshots
   resueltos por el host (D1, D14).
4. Antes de abrir la primera tarea de un motor: cerrar su `Detalle pendiente`, escribir su
   `AGENTS.md`, su `README.md` y su plan de tareas en `engines/<motor>/odd/tasks/<motor>.md`.
5. Gates desde la raíz: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S1** — Alcance original del pedido:
  > "vamos a planear el motor de facturacioncomo deberia ser tiene que manejar ventas compras y estar
  > conectado con cantabilidad. pero el motor ya va relacionado con clientes, proovedores precios,
  > garantias. etc como lo hacemos que me recomendas?"

- **S2** — Los maestros comerciales son motores propios desde ahora, no contextos internos de
  Billing: `party` (terceros), `pricing` (precios) y `warranty` (garantías), además de `billing`.
  Decisión del dueño: "Motores separados desde ahora". Cobranzas y pagos: elegidos para después,
  como contexto aparte.

- **S3** — Party: cliente y proveedor son roles de un mismo tercero:
  > "Correcto. Una misma persona o empresa puede ser cliente y proveedor."

- **S4** — Pricing por variante comercial:
  > "Correcto, pero el precio debe asociarse a la variante comercial, no solamente al artículo."
  > "Utilizaría una referencia opaca como `sellableId`, que el host resuelve normalmente a un
  > `variantId`."
  > "Esto también permitiría gestionar precios de servicios sin acoplar Pricing a Catalog."
  > "garantizaría que no existan dos precios vigentes ambiguos para la misma variante, moneda y lista."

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

- **S7** — Costo de compra separado de la valoración del inventario:
  > "Separaría el costo de compra de la valoración del inventario"
  > "No modificaría Inventory para convertirlo en un motor financiero. Mantendría la valoración
  > separada, aunque inicialmente podría vivir como un módulo de contabilidad."
  > "Esa responsabilidad pertenece a un módulo de valoración (`Valuation` o `Costing`) que puede
  > implementar FIFO, promedio ponderado y otros métodos."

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

- **S11** — Kernel Money con aritmética exacta y redondeo configurable:
  > "`@pazos-dev/money` debería contener únicamente conceptos monetarios fundamentales: `Money`,
  > `Currency`, operaciones aritméticas, precisión y estrategias de redondeo."
  > "Para cantidades fraccionarias, impuestos y cotizaciones también necesitarás aritmética decimal
  > exacta. Los importes finales pueden representarse mediante unidades monetarias menores con
  > `bigint`."
  > "La regla de redondeo de un documento fiscal deberá poder configurarse según sus requisitos;
  > compartir la aritmética no implica que todos los motores deban redondear en el mismo momento."

- **S12** — Tenant y RLS:
  > "Ese contexto debe provenir de una identidad autenticada y autorizada, no directamente de un
  > parámetro confiado del frontend. Y RLS debe aplicarse correctamente incluso cuando se reutilizan
  > conexiones del pool."

- **S13** — Monolito modular, no microservicios:
  > "Todavía no."
  > "Mantendría los motores como paquetes independientes dentro del monorepo, desplegados inicialmente
  > en un monolito modular."

- **S14** — Qué no es motor todavía:
  > "No todos estos bloques tienen que convertirse en motores independientes. Algunos son módulos del
  > host o servicios de infraestructura."
  > "**Orders — Pedidos comerciales** ... Puede comenzar dentro de Billing"
  > "**Reporting — Informes** ... Módulo de consultas del host inicialmente"
  > "**Documents — Gestión documental** ... Servicio transversal"

- **S15** — Multiempresa y contratos de suscripción desde la primera fase:
  > "Diseñaría el aislamiento multiempresa y los contratos de suscripción desde la primera fase,
  > aunque dejaría la implementación comercial completa de los planes para la última."

- **S16** — Escalabilidad no demostrada hasta medir concurrencia multiempresa:
  > "Tampoco daría por demostrada su escalabilidad hasta medir los flujos completos bajo cargas
  > concurrentes de múltiples empresas."

- **S17** — WorkOrder — órdenes de trabajo:
  > "**WorkOrder — Órdenes de trabajo**"
  > "Prioridad alta para servicios técnicos"
  > "Trabajos, tareas, técnicos, materiales, diagnósticos, equipos y seguimiento."

## Decisiones de arquitectura

Estas decisiones rigen este plan. Las `D#` citadas sin prefijo pertenecen a
`docs/engine-fit-system-tech-v2.md`.

- **D1** — Monolito modular sobre un pool. Cada motor es un paquete `@pazos-dev/<motor>-core` más
  `@pazos-dev/<motor>-postgres` en `engines/<motor>/packages/`; el host coordina y nunca hay llamada
  motor a motor. Un motor solo referencia ids opacos y snapshots que el host le entrega.
- **D2** — Multiempresa: la empresa es ámbito del adaptador (`TenantContext`/`CompanyScope` resuelto
  por el host desde la sesión autenticada de Identity), nunca un campo del DTO de negocio. Cada
  transacción fija `SET LOCAL app.current_company` sobre la conexión ya tomada del pool; RLS con
  `ENABLE`, `FORCE` y políticas con `USING` y `WITH CHECK`. `actorId` opaco para auditoría. Identity
  conserva sus contratos globales entre empresas.
- **D3** — Kernel `@pazos-dev/money` como paquete raíz `packages/money` (se agrega `packages/*` a
  `pnpm-workspace.yaml`), extraído del módulo `shared/money` ya implementado en Contabilidad más un
  `Decimal` exacto general: `Currency` (código + escala), `Decimal` (coeficiente `bigint` + escala),
  `Money` (`minorUnits` `bigint` + `Currency`; la escala es la de la moneda), `ExchangeRate`,
  `RoundingMode` (`HALF_UP | HALF_EVEN | DOWN`) y el catálogo ISO 4217 generado. La política de
  redondeo (momento y modo) es configuración por tipo de comprobante y se congela en el documento;
  el kernel no impone una política global. Contabilidad lo adopta en T13.
- **D4** — Outbox/Inbox y coordinador persistente del host. Los efectos posteriores al hecho
  (pedido de asiento, garantía otorgada, entrega/consumo, documentos) se escriben en el outbox dentro
  de la misma transacción que el hecho. El coordinador reclama trabajos con su tenant, reintenta con
  backoff y cada consumidor es idempotente. La primera implementación del outbox vive en el schema de
  Billing; se extrae a kernel cuando un segundo motor lo necesite.
- **D5** — Reserva antes de emitir. En el monolito, la reserva confirmada y la emisión de la venta
  van en la misma unidad de trabajo (adaptadores comparten la transacción del pool, patrón de D17). Si
  la emisión falla antes del commit, no hay reserva que compensar; la compensación y el TTL de
  reserva son red de seguridad. Los efectos posteriores van por outbox. Al extraer un motor a
  servicio, se pasa a lease de reserva + coordinador.
- **D6** — Factura ≠ entrega. La reserva apunta al documento de demanda (pedido o borrador de venta)
  para sobrevivir entregas parciales; el consumo se hace en la entrega (remito o mostrador), que
  puede coincidir con la emisión. Orders/Deliveries viven dentro de Billing cuando se construyan.
- **D7** — Pricing: `sellableId` opaco (variante comercial o servicio/variante de servicio); listas
  multi-moneda; `PriceEntry` (`origin: "list" | "manual"`) y `Offer` como entidades separadas, cada
  una con vigencia `[from, to)` sobre instantes UTC y sin solapes —entradas por `(empresa, lista,
  sellableId, moneda)` y ofertas por `(empresa, sellableId, moneda)`— mediante constraint de
  exclusión en el adaptador; cambios append-only con `changePrice` atómico y `validTo` cerrable de
  forma controlada; `defaultCurrency` configurada por empresa; resolución determinista por instante
  y en lote con `resolve`/`resolveMany` (lista) y `resolveOffer`/`resolveOffers` (oferta). El host
  resuelve el `sellableId` desde el catálogo; Pricing no conoce al catálogo. Se elimina la herencia
  artículo→variante de `odd/tasks/precios.md`.
- **D8** — Billing reúne ventas y compras con casos de uso e invariantes separados. La venta numera
  con serie propia (tipo de comprobante + punto de venta, número asignado al emitir, no reutilizado).
  La compra no numera con serie propia: registra el comprobante del proveedor (tipo, punto de venta,
  número, identificación fiscal congelada) más un número interno de recepción. Impuestos, crédito
  fiscal y percepciones de compra tienen reglas propias.
- **D9** — Costo vs valoración: Billing captura el costo de compra y sus componentes (flete,
  seguros, impuestos no recuperables, percepciones); Valuation es dueño de la valoración de
  existencias, el costo de ventas y los métodos (FIFO, promedio ponderado). Inventario sigue sin
  dinero. Esta decisión supera parcialmente al D9 existente en su parte de valuación.
- **D10** — Contabilización con dos estados independientes: comercial (emitida, inmutable) y
  contable (`pendiente → contabilizado | fallido`). Al emitir se encola un pedido de asiento con
  fecha contable, moneda y cotización congeladas, líneas por rol contable e impuestos; el host lo
  postea en Contabilidad con `createEntryDraft` + `postEntry` (clave de idempotencia = documento) y
  guarda el `entryId` en Billing. El mapeo por empresa `rol contable → ledger/journal/cuenta` vive
  en Billing. Las notas de crédito y débito encolan pedido compensatorio. Contabilidad no cambia su contrato ni
  conoce documentos comerciales.
- **D11** — Adaptador fiscal como puerto del host inyectado en Billing. La emisión incluye estado de
  solicitud al organismo (`borrador → solicitando → emitida | rechazada`), número y CAE pueden venir
  del organismo según país, y un timeout se reconcilia consultando (nunca se asume fallo). País y
  régimen fiscal del primer adaptador se deciden antes de la fase 3.
- **D12** — Warranty: `WarrantyPolicy` (término, cobertura, disparador de inicio: factura, entrega o
  activación), `WarrantyGrant` (garantía otorgada: snapshot de política, `partyId`, documento y línea
  de origen opacos, `startsAt`/`endsAt`, override con razón), `WarrantyClaim` y `WarrantyResolution`
  (con `WorkOrder` opaco). La venta congela el snapshot de política y encola la garantía otorgada por
  outbox; `startsAt` no es necesariamente la fecha de factura.
- **D13** — Treasury es dueño de la liquidación: cobros, pagos, cajas, cuentas bancarias, anticipos,
  imputaciones y conciliación. Billing es dueño de las obligaciones (comprobantes, notas, cuotas y
  vencimientos). El saldo es una vista derivada (proyección o vista SQL del host), nunca una verdad
  guardada en dos motores.
- **D14** — SaaS es del host: `Plan`, `Subscription`, `Feature`, `Entitlement`, `UsageLimit`,
  `UsageRecord`, `TenantConfiguration` y `Provisioning`. El host resuelve `puede = permiso AND
  entitlement` y pasa límites numéricos a los motores; Identity conserva cupos y aprovisionamiento
  de empresa. La facturación de suscripciones SaaS no entra en Billing comercial.
- **D15** — Alcance de módulos: Orders/Pedidos comerciales comienzan dentro de Billing; Reporting
  son vistas SQL del host que cruzan schemas (patrón D6/D17, paginación por cursor, sin escritura);
  Documents es servicio transversal de archivos (object storage); Notifications, observability,
  backups, rate limiting y administración SaaS son del host/infraestructura.
- **D16** — Superficies disjuntas: cada agente edita solo la superficie de su brief; `docs/**` es de
  T2; `odd/tasks/precios.md` queda como borrador superado por T4 y se reemplaza por el plan del motor
  `pricing`.
- **D17** — Verificación de concurrencia y aislamiento obligatoria en cada adaptador aplicable:
  numeración bajo contención, carrera por la última unidad, replay de idempotencia, replay de outbox
  y RLS entre empresas sobre conexiones reutilizadas del pool. Migraciones versionadas `up`/`down`
  con schema SQL en el repo, sin `DROP SCHEMA` en producción. Gates: `pnpm check`, `pnpm lint`,
  `pnpm format:check`.
- **D18** — Fases: 1 Fundamentos · 2 Party y Pricing · 3 Billing (ventas y compras), integración con
  Inventory y Contabilidad, garantía otorgada y puerto fiscal · 4 Treasury y Valuation · 5 WorkOrder
  y reclamos/resoluciones de Warranty · 6 Comercialización SaaS. Los contratos de suscripción se
  diseñan en fase 1; la implementación comercial completa queda para fase 6.

## Tasks

Asignación maestra. El detalle de tareas internas de cada motor se escribe en su documento
`engines/<motor>/odd/tasks/<motor>.md` antes de abrir la primera; acá va qué agente tiene qué
superficie, en qué orden y con qué commit de arranque.

- **T1** · S11 · worker · `feat(money): add exact money kernel` — Paquete `@pazos-dev/money` en
  `packages/money` y `packages/*` en el workspace: extracción de `shared/money` de Contabilidad más
  `Decimal` general, `Currency`, `Money`, `ExchangeRate`, redondeo y catálogo ISO; tests y vectores
  heredados.
- **T2** · S12, S15 · worker · `docs(architecture): define tenant, outbox, migrations and saas contracts` —
  Convenciones transversales en `docs/`: multiempresa/RLS, outbox/inbox, idempotencia, migraciones y
  contratos de suscripción/entitlements del host.
- **T3** · S3 · worker · `feat(party): add multi-company party engine` — Motor `party` con
  `packages/core` y `packages/postgres`, roles cliente/proveedor, datos fiscales, `priceListId`
  opaco, RLS y migraciones.
- **T4** · S4 · worker · `feat(pricing): add sellable price engine` — Motor `pricing` por
  `sellableId`, listas, moneda, vigencia sin solapes, append-only, resolución determinista y
  `resolveMany`; plan nuevo y `odd/tasks/precios.md` marcado superado.
- **T5** · S1, S5, S6, S8, S10 · worker · `feat(billing): add sales and purchases engine` — Motor
  `billing`: documentos, numeración, impuestos, ventas, compras, contabilización en outbox, puerto
  fiscal, esquema postgres; sub-briefs en la sección de T5.
- **T6** · S6 · worker · `fix(inventory): harden rls, reservations and shared transaction` — Sobre
  `engines/inventory`: RLS `FORCE`/`WITH CHECK`, migraciones, barrido de reservas vencidas, reserva
  ligada a referencia, consumo idempotente y transacción compartida.
- **T7** · S7 · worker · `feat(valuation): add inventory valuation engine` — Motor `valuation`:
  método configurable, capas FIFO y promedio ponderado, costo de ventas, valor de existencias y
  ajustes append-only.
- **T8** · S9 · worker · `feat(treasury): add cash and payment engine` — Motor `treasury`: cajas,
  bancos, cobros, pagos, anticipos, imputaciones y conciliación; obligaciones opacas de Billing.
- **T9** · S17 · worker · `feat(workorder): add technical work order engine` — Motor `workorder`:
  órdenes, tareas, técnicos, diagnóstico, equipos y repuestos vía inventario.
- **T10** · S8 · worker · `feat(warranty): add policies, granted warranties and claims` — Motor
  `warranty`: políticas, garantías otorgadas por venta (desde fase 3), reclamos y resoluciones
  (fase 5) con WorkOrder opaco.
- **T11** · S10, S15 · host · `feat(platform): add saas plans, entitlements and provisioning` —
  Plataforma SaaS en el repositorio del host (fuera de este monorepo); contratos definidos en T2.
- **T12** · S14 · host/infra · `docs(infra): define host transversal services` — Documents, fiscal,
  reporting, notificaciones, observabilidad, backups, rate limiting y administración SaaS en el host.
- **T13** · S11 · worker · `refactor(contability): use the shared money kernel` — Contabilidad depende
  de `@pazos-dev/money` y conserva API y códigos de error estables; sin copia duplicada.

## Planes por sesión

Cada plan de sesión vive en su carpeta y es autónomo (specs, decisiones heredadas, diseño, tasks,
abiertos y log). El plan maestro es el índice de arquitectura y reparto de superficies.

| Tarea | Plan de sesión |
| --- | --- |
| T1 · Money kernel | `packages/money/odd/tasks/money-kernel.md` |
| T2 · Arquitectura transversal | `docs/odd/tasks/arquitectura-transversal.md` |
| T3 · Party | `engines/party/odd/tasks/party.md` |
| T4 · Pricing | `engines/pricing/odd/tasks/pricing.md` |
| T5 · Billing | `engines/billing/odd/tasks/billing.md` |
| T6 · Inventory | `engines/inventory/odd/tasks/integracion-facturacion.md` |
| T7 · Valuation | `engines/valuation/odd/tasks/valuation.md` |
| T8 · Treasury | `engines/treasury/odd/tasks/treasury.md` |
| T9 · WorkOrder | `engines/workorder/odd/tasks/workorder.md` |
| T10 · Warranty | `engines/warranty/odd/tasks/warranty.md` |
| T11 · Plataforma SaaS | `odd/tasks/plataforma-saas.md` |
| T12 · Servicios transversales del host | `odd/tasks/servicios-transversales-host.md` |
| T13 · Contabilidad adopta el kernel | `engines/contability/odd/tasks/money-kernel-adoption.md` |

## Briefs por agente

### T1 · Money kernel — `@pazos-dev/money`

- **Fase**: 1 · **Specs**: S11 · **Depende de**: nada.
- **Superficie de edición**: `packages/money/**`, `pnpm-workspace.yaml` (agregar `packages/*`).
- **Objetivo**: paquete publicable `@pazos-dev/money` sin dependencias runtime, ESM `NodeNext`,
  TypeScript estricto, exportaciones con nombre y `index.ts` de barril. Se extrae del módulo ya
  implementado `engines/contability/packages/core/src/core/domain/shared/money/` (misma semántica y
  mismos vectores de `docs/specs/money.md`, `rounding.md` y `currency-catalog.md`) y se le agrega el
  decimal exacto general. Contabilidad lo adopta en T13.
- **Diseño cerrado**:
  - `Currency`: `{ code, scale }`. `code` casa `^[A-Z]{3}$`; `scale` entero 0..6. Catálogo ISO 4217
    incorporado (generado por `sync:iso4217`, no editable a mano) que fija la escala oficial de los
    códigos publicados: un ISO con unidad menor decimal no admite otra escala; los códigos ISO sin
    unidad menor decimal se rechazan; un código ausente del catálogo se acepta como moneda propia con
    la escala declarada. `create`, `fromJSON`, `toJSON`, `equals`.
  - `Decimal`: representación exacta `coeficiente bigint + escala` (0..12). `fromDecimal(text)` con
    patrón `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$` (rechaza espacios, prefijos de signo, ceros a la
    izquierda, exponentes y comas), `add`, `subtract`, `multiply`, `divide(escalaObjetivo, modo)`,
    `compare`, `equals` por valor, `negate`, `round(escala, modo)` y `toDecimal()` que conserva la
    escala del literal de origen (misma regla que `MoneyFactor` de Contabilidad). Nunca `number`.
  - `Money`: `{ minorUnits: bigint, currency: Currency }`; la escala siempre es `currency.scale` (no
    se duplica). `fromMinorUnits`, `fromDecimal(text, currency)` (rechaza más decimales que la
    escala aunque sean ceros), `fromJSON`/`toJSON` (JSON con `minorUnits` como string entero
    canónico y `currency`), `add`, `subtract`, `multiply(Decimal, modo?)` que multiplica exacto y
    redondea una sola vez al final, `divide(bigint, modo?)` con divisor entero (nunca Money/Money),
    `allocate(partes | pesos)` que reparte restos por mayor residuo con empate por orden de entrada,
    `compare`, `equals`, `toDecimal()`.
  - `RoundingMode`: `HALF_UP | HALF_EVEN | DOWN`, con `DEFAULT_ROUNDING_MODE = "HALF_UP"`. Redondeo
    simétrico por magnitud y signo preservado: `HALF_UP` en empate se aleja del cero; `HALF_EVEN` en
    empate solo si el cociente truncado es impar; `DOWN` trunca hacia cero. El kernel no decide el
    momento del redondeo de un documento: cada operación recibe el modo y cada documento fiscal usa
    el suyo.
  - `ExchangeRate`: `from`, `to` (`Currency`) y factor `Decimal` estrictamente positivo; rechaza
    moneda igual; sin fecha, fuente ni historial (la cotización la aporta quien llama y se congela
    con el documento). Conserva la API y la semántica de `ExchangeRate` de Contabilidad.
  - `MoneyError` con códigos estables (`INVALID_CURRENCY`, `INVALID_MONEY`, `CURRENCY_MISMATCH`,
    `INVALID_FACTOR`, `DIVISION_BY_ZERO`, `INVALID_ROUNDING_MODE`, `INVALID_EXCHANGE_RATE`); el
    parseo nuevo de `Decimal` usa `INVALID_DECIMAL` y T13 conserva `INVALID_FACTOR` en la capa de
    compatibilidad de `MoneyFactor` de Contabilidad.
- **Invariantes**: inmutabilidad (`readonly`, validar al construir, congelar); sin dependencias de
  Node, HTTP, base, framework ni aplicación; una sola implementación de redondeo y reparto de restos;
  JSON y texto como únicos bordes de serialización; nunca `number` para dinero.
- **Fuera de alcance**: impuestos, políticas de redondeo por documento, formateo localizado,
  cuentas, lookup de cotizaciones, workflows de negocio o persistencia. No es un motor.
- **Verificación**: portar los vectores existentes de Contabilidad (money, rounding, catálogo,
  moneda propia, `allocate`) y sumar Decimal (suma, multiplicación con escalas, división con cada
  modo, negativos, `BigInt` grande, rechazo de floats y de literales inválidos, tope de 12
  decimales); build, typecheck, lint y formato; `pnpm -r --filter @pazos-dev/money run test`.

### T2 · Arquitectura transversal — `docs/**`

- **Fase**: 1 · **Specs**: S12, S15 · **Depende de**: nada.
- **Superficie de edición**: `docs/**` (documentos nuevos; `docs/engineering-standard.md` solo se toca
  para agregar enlaces si hace falta).
- **Objetivo**: dejar escritas, con decisiones cerradas, las convenciones que todo adaptador y el
  host deben cumplir antes de que exista el primer motor nuevo. Es documentación: no crea paquetes de
  infraestructura ni migraciones reales.
- **Diseño cerrado**:
  - **Tenant y RLS (`docs/multiempresa.md`)**: el host resuelve `CompanyScope { companyId,
    actorId? }` desde la sesión autenticada de Identity y lo entrega al adaptador; nunca se toma un
    `companyId` del frontend. El adaptador se construye con ese ámbito y todo acceso a datos ocurre
    dentro de una unidad de trabajo que, al abrir la transacción y sobre la conexión ya tomada del
    pool, ejecuta `SELECT set_config('app.current_company', $1, true)` (transacción-local: al
    terminar no queda residuo en la conexión reutilizada). Toda tabla de negocio lleva
    `company_id text not null`, claves/índices/únicos que lo incluyen, RLS con `ENABLE` +
    `FORCE ROW LEVEL SECURITY` y política `USING` **y** `WITH CHECK` contra
    `current_setting('app.current_company', true)`; el rol de la aplicación no es owner ni
    `BYPASSRLS`. Excepción declarada: las tablas globales de Identity (usuarios, compañías,
    membresías entre empresas) usan sus propios contratos. Tests obligatorios: dos empresas
    sembradas, lecturas y escrituras cruzadas denegadas, alternancia de empresas sobre una misma
    conexión del pool y trabajo de background con su tenant en el job.
  - **Outbox/Inbox (`docs/outbox-inbox.md`)**: entrega **al menos una vez**, sin broker; la tabla de
    outbox vive en el schema del productor (el primero es Billing) y la fila se escribe en la misma
    transacción que el hecho. Columnas mínimas: `id`, `company_id`, `topic`, `aggregate_id`,
    `payload jsonb` con `payloadVersion`, `idempotency_key`, `status`
    (`pending | processing | done | failed`), `attempts`, `available_at`, `locked_by`,
    `locked_until`, `last_error`, timestamps. El coordinador persistente del host reclama con
    `FOR UPDATE SKIP LOCKED` + lease (`locked_until` vence si el proceso muere), respeta el tenant de
    la fila, reintenta con backoff exponencial y manda a `failed` tras el máximo configurable
    (requeue manual). No hay orden global garantizado; cada consumidor es idempotente con tabla
    inbox `(company_id, consumer, message_id)` escrita en la misma transacción que su efecto. El
    productor no espera al consumidor; nunca se borra la fila de outbox antes de `done`.
  - **Idempotencia (`docs/idempotencia.md`)**: tabla `(scope, operation, key)` con `scope` = empresa
    (o ledger en Contabilidad), `request_fingerprint` textual canónico y `result_ref`/resultado
    serializado; la fila se escribe en la misma transacción que el efecto; misma clave + mismo
    fingerprint devuelve el mismo resultado sin re-ejecutar; misma clave + fingerprint distinto
    falla con `IDEMPOTENCY_KEY_CONFLICT`; si la transacción falla no queda registro. Operaciones
    obligatorias: emitir comprobante, postear asiento, consumir reserva/registrar movimiento y crear
    garantía desde outbox.
  - **Migraciones (`docs/migraciones.md`)**: cada paquete `*-postgres` versiona su schema con
    archivos SQL `NNNN_nombre.up.sql` / `NNNN_nombre.down.sql` (o el equivalente que fije el repo),
    una tabla de versiones por schema, el schema SQL siempre en el repo y un runner idempotente;
    prohibido `DROP SCHEMA` en el camino productivo; el schema de tests se crea desde cero con las
    mismas migraciones. Las migraciones son responsabilidad del adaptador que las posee, no del
    host.
  - **Contratos SaaS (`docs/saas-contracts.md`)**: `Plan` (features + límites), `Subscription`
    (empresa, plan, estado, vigencia), `Feature` (clave y descripción), `Entitlement` (features
    efectivas + límites resueltos por empresa, con override opcional), `UsageLimit` y `UsageRecord`
    (métrica, período, consumido), `TenantConfiguration` (configuración operativa por empresa: país
    fiscal, moneda, zona horaria; la resuelve el host, los motores no la leen) y `Provisioning`
    (pasos idempotentes de alta: empresa en Identity, membresía owner, settings y semillas por
    dominio; estados active/suspended/cancelled). Contrato de consumo:
    `puede(company, permission) = tienePermiso(company, permission) AND entitlementHabilitado`;
    Identity recibe el cupo de plazas por su `SeatLimitReader`; los motores nunca conocen planes,
    suscripciones ni proveedores de pago. Sin implementación, sin proveedor de pagos.
- **Invariantes**: ningún motor recibe `companyId` por DTO de negocio; el tenant en trabajos de
  background viaja en el job; los contratos de SaaS no mencionan facturación comercial; los
  documentos describen el "cómo" con precisión suficiente para que cada adaptador lo implemente sin
  re-decidir.
- **Plan de tareas (un commit por documento)**:
  - `docs(architecture): define tenant context and row level security`
  - `docs(architecture): define durable outbox, inbox and idempotency`
  - `docs(architecture): define versioned postgres migrations`
  - `docs(architecture): define saas contracts and provisioning`
- **Fuera de alcance**: código de infraestructura, librería compartida, migraciones reales.
- **Verificación**: revisión de `pnpm lint` y `pnpm format:check`; coherencia con las `D` de este
  documento y con `engines/*/AGENTS.md`; documentos enlazados entre sí.

### T3 · Party — `engines/party`

- **Fase**: 2 · **Specs**: S3 · **Depende de**: T2 (convenciones); no usa Money.
- **Superficie de edición**: `engines/party/**`.
- **Objetivo**: motor de terceros multiempresa con paquetes `@pazos-dev/party-core` y
  `@pazos-dev/party-postgres`, docs y plan propios (`AGENTS.md`, `README.md`, `odd/tasks/`).
- **Modelo mínimo**:
  - `PartyId` opaco como value object; `Party` inmutable con tipo (`person | company`), nombre o
    razón social, identificación fiscal (tipo + valor; ver pendiente), domicilio fiscal, contacto
    opcional, roles (`customer`, `supplier`, al menos uno), `defaultPriceListId` opaco opcional y
    estado activo/inactivo.
  - `PartyCommands` (alta, edición, cambio de roles, baja lógica) y `PartyQueries` (por id,
    búsqueda por nombre e identificación fiscal con paginación por cursor, snapshot por id o lote
    para documentos).
  - El snapshot que consume Billing congela nombre, identificación fiscal, domicilio y condición
    fiscal; cambiar el maestro no reescribe documentos emitidos.
- **Invariantes**: al menos un rol; identificación fiscal normalizada y no duplicada por empresa
  (definir con el pendiente); no se borra físicamente un tercero referenciado por documentos;
  `priceListId` es un id opaco sin validación contra Pricing.
- **Fuera de alcance**: usuarios/permisos (Identity), precios, saldo/crédito, cuentas corrientes,
  integraciones bancarias.
- **Adaptador Postgres**: schema `party`, migraciones `up`/`down`, RLS (D2) y tests de aislamiento;
  adaptador en memoria con paridad de contrato.
- **Verificación**: tests de dominio, contrato memoria/Postgres, aislamiento RLS y concurrencia de
  duplicados; gates completos.
- **Detalle pendiente**: forma concreta de la identificación fiscal por país; regla exacta de
  unicidad; si el domicilio es uno solo o lista.

### T4 · Pricing — `engines/pricing`

- **Fase**: 2 · **Specs**: S4 · **Depende de**: T1 (Money), T2 (convenciones).
- **Superficie de edición**: `engines/pricing/**`, `odd/tasks/precios.md`.
- **Objetivo**: motor de precios con paquetes `@pazos-dev/pricing-core` y
  `@pazos-dev/pricing-postgres`; reemplaza el borrador `odd/tasks/precios.md`, que se mueve a
  `engines/pricing/odd/tasks/` o se marca como superado con puntero (decisión de D16).
- **Modelo mínimo**:
  - `PriceList` (id, nombre, estado activa/inactiva) con precios multi-moneda.
  - `PriceEntry` (id, lista, `sellableId` opaco, importe `Money` del kernel con su moneda, vigencia
    `[from, to)` sobre instantes UTC con `to` opcional, origen `list | manual`, `supersedesId`
    opcional) y `Offer` como entidad separada (id, `sellableId` opaco, importe `Money`, vigencia
    `[from, to)` UTC, `supersedesId` opcional), sin `listId`. Sin herencia artículo→variante.
  - Resolución determinista `resolve(listId, sellableId, at, currency?)` y `resolveMany` en lote;
    `resolveOffer(sellableId, at, currency?)` y `resolveOffers` con resolución propia, sin competir
    con la lista; `defaultCurrency` configurada por empresa; historial append-only consultable.
  - Comandos: crear/renombrar/activar/desactivar lista; agregar precio con vigencia; `changePrice`
    atómico (cierra la vigencia anterior y publica la nueva en una transacción); cerrar vigencia;
    agregar oferta con ventana; cerrar vigencia de oferta; `addPrice`/`changePrice`/`addOffer`
    aceptan clave de idempotencia opcional del host; no se edita el importe de un precio publicado.
  - Validaciones: importe negativo rechazado, cero permitido; `validTo` posterior a `validFrom`;
    `supersedesId` de la misma empresa, lista/sellable y moneda; lista inactiva no admite altas ni
    cambios de precio pero su historial sigue consultable; solo `validTo` puede cerrarse una vez.
- **Invariantes**: sin solapes por `(empresa, lista, sellableId, moneda)` en entradas ni por
  `(empresa, sellableId, moneda)` en ofertas, en ningún instante UTC, validado en dominio y
  garantizado con `EXCLUDE USING gist` (`btree_gist`) en Postgres; importes siempre `Money` del
  kernel; un solo precio vigente por consulta; operaciones repetidas con misma clave son
  idempotentes.
- **Fuera de alcance**: datos de artículo/variante/servicio (Catálogo), reglas por cliente o canal
  (futuro motor de reglas sobre listas), impuestos, conversión de moneda, congelar precio de
  transacción (Billing lo copia como snapshot).
- **Adaptador Postgres**: schema `pricing`, migraciones, RLS, `tstzrange`/constraint de exclusión,
  FK compuestas con `company_id` (`price_entries` → `price_lists`, `supersedes_id`), tabla
  `pricing.idempotency_keys`, índice para resolución por instante y lote; adaptador en memoria con
  paridad.
- **Verificación**: tests de límites de ventana (`from` incluyente, `to` excluyente), solapes
  rechazados también a nivel base bajo concurrencia, resolución por instante, `resolveMany`,
  `changePrice` atómico, historial append-only; gates completos.

### T5 · Billing — `engines/billing`

- **Fase**: 3 · **Specs**: S1, S5, S6, S8, S9, S10 · **Depende de**: T1, T2, T3, T4, T6.
- **Superficie de edición**: `engines/billing/**`.
- **Objetivo**: motor de facturación con paquetes `@pazos-dev/billing-core` y
  `@pazos-dev/billing-postgres`, cubriendo ventas, compras, impuestos, numeración, contabilización
  en outbox y puerto fiscal. Sin imports de otros motores: todo por ids opacos, snapshots y puertos
  que el host inyecta.
- **Sub-briefs internos** (se detallan en la sesión de diseño del motor):
  - **Documentos**: comprobante con líneas, partes (cliente/proveedor con snapshot fiscal), moneda y
    cotización congeladas, descuentos, impuestos y totales; borrador editable → emitido inmutable;
    notas de crédito/débito que referencian la factura y no exceden su saldo; series por tipo de
    comprobante y punto de venta con lock en transacción; número no reutilizado. Compra: número del
    proveedor + número interno de recepción.
  - **Impuestos**: definiciones por empresa (código, alícuota `Decimal`, base), cálculo por línea
    determinista, política de redondeo configurable por tipo de comprobante y congelada al emitir;
    sin declaraciones.
  - **Ventas**: borrador con snapshots resueltos por el host (Party, sellable de Catálogo, precio
    de Pricing, política de Warranty); reserva de stock antes de emitir en la misma unidad de
    trabajo vía puerto de Inventory; al emitir confirma reserva, asigna número/CAE, congela y
    encola outbox (pedido de asiento, garantía otorgada, consumo/entrega cuando corresponda); si la
    emisión falla se libera la reserva.
  - **Compras**: registro de comprobante de proveedor, componentes de costo (flete, seguros,
    impuestos no recuperables, percepciones), impuestos de compra, número interno de recepción,
    pedido de ingreso a Inventory por outbox y dato de costo para Valuation; sin reserva ni garantía
    de venta.
  - **Contabilización**: `PostingJob` con estado `pendiente | contabilizado | fallido`, intentos y
    error, líneas por rol contable, fecha contable, moneda y cotización congeladas; mapeo por
    empresa `rol contable → ledger/journal/cuenta`; se encola en el outbox en la misma transacción
    de emisión; el host lo postea con `Accounting.createEntryDraft` + `postEntry` usando el id del
    documento como idempotencia y devuelve el `entryId`; reintentar no duplica asiento; NC/ND
    generan pedido compensatorio.
  - **Puerto fiscal**: interfaz `FiscalPort` inyectada por el host con solicitud de emisión y
    consulta por clave/número; máquina de estados de emisión con `solicitando`, `emitida`,
    `rechazada`; timeout se reconcilia consultando antes de reintentar; el adaptador concreto del
    país queda para T12/implementación cuando se decida país y régimen.
  - **Outbox**: tabla en schema `billing` escrita en la transacción del hecho; el host la reclama
    con tenant.
- **Invariantes**: emitido es inmutable; NC/ND no exceden saldo; numeración única y no reutilizada
  aun con concurrencia; totales = líneas + impuestos con aritmética del kernel; la cotización y la
  política de redondeo quedan congeladas en el documento; estados comercial y contable
  independientes; toda operación con clave de idempotencia `(empresa, operación, clave)`.
- **Fuera de alcance**: catálogo, stock físico, cuentas contables (solo referencias al mapeo),
  tesorería, garantías como entidad (solo encola el hecho), PDF/documentos (servicio transversal),
  planes SaaS.
- **Adaptador Postgres**: schema `billing` con migraciones, RLS, constraints de series/unicidad,
  tablas de outbox e idempotencia; tests de concurrencia de numeración y de reserva/emisión.
- **Verificación**: tests de dominio (totales, redondeo, NC/ND, inmutabilidad), emisión idempotente,
  numeración bajo contención, posteo con replay sin duplicado, fallo de emisión libera reserva,
  timeout fiscal reconcilia; RLS y gates completos.
- **Detalle pendiente**: cerrado como propuestas en `engines/billing/odd/tasks/billing.md`
  (`## Decisiones de diseño`, DB1–DB10): país y régimen fiscal (Uruguay/DGI/CFE propuesto), tipos de
  comprobante y series, política de redondeo y momento, cuotas/vencimientos y fecha contable, roles
  contables y mapeo, snapshot de tercero y tratamiento de impuestos de compra. El dueño confirma o
  corrige las propuestas en la revisión de la PR del plan.

### T6 · Inventory — endurecimiento e integración

- **Fase**: 3 (puede arrancar en paralelo a T3/T4) · **Specs**: S6 · **Depende de**: T2.
- **Superficie de edición**: `engines/inventory/**`.
- **Objetivo**: dejar el motor listo para el flujo reserva→emisión→consumo de Billing y cerrar
  brechas ya relevadas en `docs/engine-fit-system-tech-v2.md` (limitaciones 6 y 9, D13).
- **Alcance**:
  - RLS: `FORCE ROW LEVEL SECURITY` y políticas con `USING` y `WITH CHECK`; tests de aislamiento
    entre empresas sobre conexiones reutilizadas del pool.
  - Migraciones versionadas `up`/`down` con schema SQL en el repo (sin `DROP SCHEMA` productivo).
  - Reservas: barrido de reservas vencidas; reserva ligada a `reference` opaca (documento de
    demanda); operaciones confirmar/liberar/consumir idempotentes por referencia y línea; errores
    nombrados.
  - Patrón de transacción compartida del adaptador (D17) verificado para que Billing e Inventory
    commiteen juntos reserva y emisión.
  - Tests de concurrencia: carrera por la última unidad; consumo repetido no duplica movimiento.
- **Fuera de alcance**: dinero, costos, valuación (Valuation), compras, proveedor, garantías.
- **Verificación**: suite existente verde más tests nuevos de RLS, concurrencia y migraciones;
  gates completos.
- **Detalle pendiente**: si la reserva gana un estado de “confirmada para documento” o alcanza con
  `active` + referencia y consumo; semántica del barrido cuando el documento referenciado ya existe.

### T7 · Valuation — `engines/valuation`

- **Fase**: 4 · **Specs**: S7 · **Depende de**: T1, T5, T6.
- **Superficie de edición**: `engines/valuation/**`.
- **Objetivo**: motor de valoración y costos con `@pazos-dev/valuation-core` y
  `@pazos-dev/valuation-postgres`.
- **Modelo mínimo**:
  - Configuración de método por empresa (y opcionalmente por depósito, ver pendiente): promedio
    ponderado y FIFO.
  - Entradas de costo desde Billing (comprobante de compra y componentes de costo, moneda y
    cotización) y movimientos de cantidad desde Inventory por referencia opaca; salidas que
    producen costo de ventas; ajustes de costo como eventos append-only (no ediciones).
  - Consultas: costo unitario vigente, valor de existencias, costo de ventas por período/empresa;
    `Decimal` para costo unitario con más decimales que los importes monetarios; `Money` para los
    totales.
- **Invariantes**: costo de ventas y valor de existencias derivados de capas/estado reconstruible;
  idempotencia por documento/movimiento de origen; corrección por evento nuevo; sin modificar
  retroactivamente un período cerrado sin registro explícito.
- **Fuera de alcance**: cantidades físicas (Inventory), precios de venta/compra (Billing), asientos
  contables (Contabilidad), márgenes e informes (host/Reporting).
- **Verificación**: promedio ponderado (ejemplo 10×100 + 10×150 = 20 unidades a 125), FIFO por capas,
  costo de venta con margen, ajustes, idempotencia y concurrencia; gates completos.
- **Detalle pendiente**: método inicial; alcance del promedio (empresa, depósito, artículo/lote);
  tratamiento de stock negativo o fechas retroactivas; moneda funcional.

### T8 · Treasury — `engines/treasury`

- **Fase**: 4 · **Specs**: S9 · **Depende de**: T1, T5.
- **Superficie de edición**: `engines/treasury/**`.
- **Objetivo**: motor de tesorería con `@pazos-dev/treasury-core` y `@pazos-dev/treasury-postgres`.
- **Modelo mínimo**:
  - Cajas y cuentas bancarias; cobros y pagos con método y medio; anticipos; imputaciones a
    obligaciones opacas de Billing (documento, cuota, vencimiento, nota); conciliación.
  - Consulta de saldo derivada: obligaciones menos pagos imputados (o vista del host), sin duplicar
    el saldo como verdad guardada.
  - Idempotencia por clave de pago; pagos parciales y múltiples imputaciones; multi-moneda a
    definir.
- **Invariantes**: una imputación no excede el saldo de la obligación; anulaciones por movimiento
  inverso, no por edición; el saldo pertenece a la vista derivada, no a la entidad.
- **Fuera de alcance**: integraciones bancarias y medios de pago, facturación comercial (Billing),
  suscripciones SaaS, asientos contables.
- **Verificación**: imputación parcial, sobre-imputación rechazada, anulación, concurrencia de
  cobros sobre la misma factura, idempotencia; gates completos.
- **Detalle pendiente**: granularidad de medios de pago y cajas; manejo de anticipos; si la vista de
  saldo vive en Treasury o en Reporting.

### T9 · WorkOrder — `engines/workorder`

- **Fase**: 5 · **Specs**: S14 · **Depende de**: T2, T3 (opcional para datos de cliente), T6.
- **Superficie de edición**: `engines/workorder/**`.
- **Objetivo**: motor de órdenes de trabajo para servicios técnicos con
  `@pazos-dev/workorder-core` y `@pazos-dev/workorder-postgres`.
- **Modelo mínimo**: orden de trabajo con estados, equipo (snapshot), cliente `partyId` opaco,
  diagnóstico, tareas, técnico asignable (actor opaco), líneas de servicios con `sellableId` opaco
  del catálogo y repuestos referenciados por id opaco; consumo de repuestos se pide a Inventory por
  puerto del host; vínculo opaco con garantía/reclamo y con facturación (el host emite la venta).
- **Invariantes**: transiciones de estado válidas; snapshot del equipo y del cliente al crear la
  orden; no descuenta stock ni calcula precios por su cuenta.
- **Fuera de alcance**: precios/plata, stock, facturación, políticas de garantía, PDFs/adjuntos
  (Documents).
- **Verificación**: tests de estados, snapshot, asignación, vínculo con reclamo/factura; gates.
- **Detalle pendiente**: flujo de estados y presupuesto/aprobación; si la orden maneja
  estimaciones de tiempo (catálogo ya las modela).

### T10 · Warranty — `engines/warranty`

- **Fase**: 3 (políticas y garantías otorgadas) y 5 (reclamos y resoluciones) · **Specs**: S8 ·
  **Depende de**: T2, T3 (party opaco), T5 (origen de la garantía); T9 para resoluciones en fase 5.
- **Superficie de edición**: `engines/warranty/**`.
- **Objetivo**: motor de garantías con `@pazos-dev/warranty-core` y
  `@pazos-dev/warranty-postgres`.
- **Modelo mínimo**:
  - `WarrantyPolicy`: alcance por `sellableId` opaco (artículo/variante/servicio), término,
    condiciones de cobertura, disparador de inicio (`invoice | delivery | activation`), estado.
  - `WarrantyGrant`: garantía efectivamente otorgada, con snapshot de política congelado, `partyId`
    y documento/línea de origen opacos, `startsAt`/`endsAt`, estado; creación desde el outbox de la
    venta (en fase 3), con `startsAt` según el disparador u override con razón registrada.
  - Fase 5: `WarrantyClaim` (sobre una garantía otorgada, evidencia por ids opacos de Documents) y
    `WarrantyResolution` (reemplazo, reparación o rechazo; `workOrderId` opaco).
- **Invariantes**: una garantía otorgada no se edita, se anula o vence; el `startsAt` no depende
  necesariamente de la factura; reclamar solo garantías vigentes; una resolución por reclamo.
- **Fuera de alcance**: políticas en catálogo (viven acá), ejecución técnica (WorkOrder), archivos
  (Documents), contabilidad.
- **Verificación**: creación de garantía por venta con distintos disparadores, `startsAt` override,
  vencimiento, reclamo solo vigente, resolución única, idempotencia de outbox; gates.
- **Detalle pendiente**: captura del número de serie/IMEI en la línea de venta; alcance exacto de la
  política; qué cubre una resolución de reemplazo (si genera venta/nota).

### T11 · Plataforma SaaS — host (fuera de este monorepo)

- **Fase**: 6 (contratos diseñados en T2, fase 1) · **Specs**: S10, S15 · **Depende de**: T2 y del
  contrato de Identity.
- **Superficie de edición**: repositorio/servicio del host, no este monorepo.
- **Modelo**: `Plan`, `Subscription`, `Feature`, `Entitlement`, `UsageLimit`, `UsageRecord`,
  `TenantConfiguration`, `Provisioning`. El host resuelve `puede = permiso AND entitlement`, pasa
  límites numéricos a Identity (cupos) y a los motores; aprovisiona empresa, configuración y datos
  iniciales; gestiona estados y ciclo de vida del tenant.
- **Invariantes**: nunca dentro de Billing comercial; la suscripción SaaS no genera comprobantes de
  la cartera de clientes del tenant; los motores no conocen planes ni proveedores de pago.
- **Fuera de alcance (inicial)**: proveedor de pagos, prorrateo/trials avanzados, recursos humanos,
  nómina, CRM avanzado, producción, logística especializada.
- **Verificación**: tests de contrato de entitlements y cupos, aprovisionamiento y baja de tenant;
  pruebas de aislamiento entre tenants.
- **Detalle pendiente**: catálogo inicial de planes/features; estados de suscripción; pasos de
  provisioning; si se empaca como módulo del host o como motor `platform` aparte.

### T12 · Servicios transversales del host

- **Fase**: 3+ según servicio · **Specs**: S14 · **Depende de**: T2.
- **Superficie**: repositorio/servicio del host. No es un motor dentro de este monorepo.
- **Alcance**:
  - **Documents**: almacenamiento de objetos con URLs firmadas; facturas PDF, fotos de equipos,
    certificados, adjuntos; referencias opacas desde Billing, Warranty y WorkOrder.
  - **Fiscal**: adaptadores por país implementando el `FiscalPort` de Billing (ARCA/AFIP u otro);
    numeración/CAE, idempotencia y reconciliación de emisiones; régimen del primer país a decidir.
  - **Reporting**: vistas SQL del host que cruzan schemas con paginación por cursor (patrón D6/D17),
    sin escritura; ventas, rentabilidad, rotación y rendimiento por empresa.
  - **Notifications**: correo, WhatsApp y avisos internos, disparados por eventos del outbox.
  - **Observability**: logs, métricas, trazas y seguimiento de errores con tenant.
  - **Backups y recuperación**: copias y prueba de restauración.
  - **Rate limiting**: cuotas por empresa.
  - **Administración SaaS**: gestión de empresas, suscripciones, incidencias y soporte.
- **Invariantes**: servicios por puerto/contrato, sin que los motores importen su código; errores sin
  filtrar datos de otras empresas.

### T13 · Contabilidad adopta el kernel — `engines/contability`

- **Fase**: 1 (después de T1) · **Specs**: S11 · **Depende de**: T1.
- **Superficie de edición**: `engines/contability/**` (y `pnpm-workspace.yaml` solo si hace falta para
  resolver `workspace:*`; coordinar con T1).
- **Objetivo**: que `@pazos-dev/contability-core` deje de duplicar la aritmética monetaria y pase a
  depender de `@pazos-dev/money`, manteniendo intactos su API pública y sus códigos de error
  estables (`INVALID_CURRENCY`, `INVALID_MONEY`, `CURRENCY_MISMATCH`, `INVALID_FACTOR`,
  `DIVISION_BY_ZERO`, `INVALID_ROUNDING_MODE`, `INVALID_EXCHANGE_RATE`).
- **Alcance**:
  - Agregar `@pazos-dev/money: "workspace:*"` a `engines/contability/packages/core/package.json`.
  - Reemplazar `core/domain/shared/money/*` por re-exports o adaptadores finos sobre el kernel;
    conservar `MoneyFactor` con el código `INVALID_FACTOR` para no romper tests ni consumidores.
  - No tocar la semántica ni los vectores de los tests existentes (`money.test.mjs`,
    `rounding.test.mjs`, `rounding-regression.test.mjs`, `currency-catalog.test.mjs`,
    `foreign-currency*.test.mjs`); agregar tests que prueben que los símbolos de Contabilidad son el
    kernel y eliminar la copia duplicada del código.
- **Fuera de alcance**: cambiar el contrato de entrada/salida de `Accounting`, migrar el ledger o
  tocar los adaptadores Postgres y su schema.
- **Verificación**: `pnpm -r --filter "@pazos-dev/contability-*" run build`, `typecheck` y `test`, más
  `pnpm check` completo; sin archivos del antiguo money duplicados; gates completos.
- **Commit**: `refactor(contability): use the shared money kernel`.

## Contratos que implementa el host

El monorepo entrega motores; el host (aplicación) es quien compone y debe implementar:

1. **Resolución de tenant**: sesión autenticada de Identity → `CompanyScope` → adapters; nunca desde
   un parámetro confiable del frontend.
2. **Coordinador de venta**: resolver snapshots (Catálogo, Party, Pricing, Warranty) → borrador de
   Billing → reserva en Inventory → emisión en Billing en la misma unidad de trabajo → outbox para
   asiento, garantía y consumo/entrega; reintentos idempotentes.
3. **Worker de contabilización**: tomar pedidos del outbox de Billing, postear en Contabilidad con
   `createEntryDraft` + `postEntry`, devolver `entryId` y marcar estado.
4. **Inyección del adaptador fiscal** en Billing y reconciliación de solicitudes pendientes.
5. **Documents, Reporting, Notifications, Observability, Backups, Rate limiting y administración
   SaaS** como servicios del host.

## Abiertos antes de fase 3 (decisiones del dueño)

- País y régimen fiscal del primer adaptador (bloquea la emisión real; no la máquina de estados de
  Billing ni los tests con doble) — propuesta DB1 en `engines/billing/odd/tasks/billing.md`
  (Uruguay/DGI/CFE), a confirmar en la revisión de la PR.
- Política de redondeo por tipo de comprobante y momento (por línea, por alícuota, por total) —
  propuesta DB3 en `engines/billing/odd/tasks/billing.md`, a confirmar en la revisión de la PR.
- Método de valoración inicial y su alcance (empresa, depósito o lote); stock negativo.
- Moneda de lista o por entrada; tratamiento de múltiples monedas en listas y pagos.
- Identificaciones fiscales y tipos de comprobante del primer país — propuestas DB2 y DB6 en
  `engines/billing/odd/tasks/billing.md`, a confirmar en la revisión de la PR.
- Catálogo de roles contables y mapeo por empresa — propuesta DB5 en
  `engines/billing/odd/tasks/billing.md`, a confirmar en la revisión de la PR.
- Si la plataforma SaaS queda como módulo del host o como motor `platform` aparte.
- Catálogo inicial de planes y features.

## Log

- **L1** — Pedido original del dueño (verbatim):
  > "vamos a planear el motor de facturacioncomo deberia ser tiene que manejar ventas compras y estar
  > conectado con cantabilidad. pero el motor ya va relacionado con clientes, proovedores precios,
  > garantias. etc como lo hacemos que me recomendas?"

- **L2** — Respuestas del dueño a las decisiones de alcance: motores maestros separados desde ahora
  (opción "Motores separados desde ahora"); texto libre "solo estamos planenado como va hacer";
  cobranzas y pagos: opción "Después, como contexto aparte (recomendado)".

- **L3** — Revisión extensa del plan recibida del dueño: acepta la separación en motores, propone
  `sellableId` para Pricing, reservar stock antes de emitir, separar costo de compra de la valoración
  del inventario, distinguir garantías otorgadas de políticas, frontera Billing/Tesorería, motor de
  tesorería, órdenes de trabajo, valoración, reporting y documents, capa SaaS, infraestructura y
  monedas exactas. Extractos literales que rigen el plan en S2–S16; las decisiones derivadas en
  D1–D18. Aceptada en la conversación siguiente con matices (transacción vs outbox, factura ≠
  entrega, compras con numeración del proveedor, puerto fiscal, RLS por transacción, redondeo por
  documento).

- **L4** — Pedido del dueño (verbatim):
  > "si ahora vamos a preparar y deja un md para poner a cada agente en su tare especifica. vamos a
  > planear ahora los detalles de cada uno por separado"

- **L5** — Sesión de diseño T1 y T2 (elección del dueño: "T1 Money + T2 contratos (recomendado)").
  Decisiones cerradas: el kernel se extrae de `shared/money` de Contabilidad y suma `Decimal`
  general; `Money` usa `minorUnits` con la escala de la moneda; `allocate` y `ExchangeRate` entran
  en el kernel; se agrega T13 para que Contabilidad adopte el kernel sin romper códigos de error.
  Convenciones cerradas de tenant/RLS, outbox/inbox, idempotencia, migraciones y contratos SaaS y
  sus cuatro commits en `docs/`, todo detallado en los briefs T1, T2 y T13.
