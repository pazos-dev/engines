# Plataforma SaaS — planes, suscripciones y aprovisionamiento

Documento de sesión de la tarea T11 del plan maestro `odd/tasks/erp-modular.md`. La plataforma SaaS
vive en el host (repositorio/servicio fuera de este monorepo): este documento es el plan de la sesión
del host; los contratos de fase 1 se escriben en `docs/saas-contracts.md` (T2). Estado: plan escrito;
implementación de comercialización en fase 6.

## Cómo retomar

- Tarea **T11** · Specs **S10, S15** · Fase 6 (contratos en fase 1) · depende de T2 y del contrato de
  Identity.
- Superficie: repositorio/servicio del host, no este monorepo. Coordina con Identity (empresas,
  membresías, cupos) y con `TenantConfiguration` que resuelve el host.
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: los del repositorio del host; en este monorepo solo se mantiene el enlace del contrato en
  `docs/saas-contracts.md`.

## Specs

- **S10** — SaaS separado de la facturación comercial:
  > "No mezcles la facturación de tus suscripciones SaaS con la facturación comercial de tus
  > clientes."
  > "Son dos contextos empresariales distintos."

- **S15** — Multiempresa y contratos de suscripción desde la primera fase:
  > "Diseñaría el aislamiento multiempresa y los contratos de suscripción desde la primera fase,
  > aunque dejaría la implementación comercial completa de los planes para la última."

## Decisiones heredadas del plan maestro

- **D14** — SaaS es del host: `Plan`, `Subscription`, `Feature`, `Entitlement`, `UsageLimit`,
  `UsageRecord`, `TenantConfiguration` y `Provisioning`. El host resuelve
  `puede = permiso AND entitlement` y pasa límites numéricos a los motores; Identity conserva cupos y
  aprovisionamiento de empresa. La facturación de suscripciones SaaS no entra en Billing comercial.
- **D15** — La administración SaaS es del host/infra.
- **D16** — Fuera de este monorepo.

## Modelo y contrato

- **`Feature`** — clave y descripción de una funcionalidad contratable (p. ej. módulo WorkOrder,
  Warranty, Contability, Treasury).
- **`Plan`** — nombre, features habilitadas y límites numéricos (plazas de usuario, almacenamiento,
  operaciones/mes). Ejemplo ilustrativo del relevamiento: Básico `$19/mes` (Catalog, Inventory,
  Billing, 2 usuarios), Profesional `$49/mes` (base + WorkOrder, Warranty, 10 usuarios), Empresarial
  `$99/mes` (+ Contability, Treasury, 30 usuarios); precios y planes definitivos en `## Abiertos`.
- **`Subscription`** — empresa (`companyId`), plan, estado, fecha de inicio/fin, renovación,
  override de límites opcional; estados mínimos `trialing | active | pastDue | canceled | suspended`
  (definir exactos).
- **`Entitlement`** — resolución efectiva para una empresa: features habilitadas + límites numéricos
  + origen (plan u override). Contrato de lectura para el borde del host:
  `puede(company, permission) = tienePermiso(company, permission) AND entitlementHabilitado(company,
  feature)`.
- **`UsageLimit` / `UsageRecord`** — límite por métrica y período; registro de consumo por empresa;
  el host controla cuotas al invocar motores; Identity recibe el cupo de plazas por
  `SeatLimitReader`.
- **`TenantConfiguration`** — configuración operativa por empresa: país fiscal, moneda, zona horaria y
  demás ajustes que el host resuelve; los motores no leen esta tabla ni conocen planes.
- **`Provisioning`** — alta y ciclo de vida del tenant: pasos idempotentes (empresa en Identity,
  membresía owner, settings, semillas por dominio: plan de cuentas contable, depósito/lote inicial,
  lista de precios, etc.), estados `active | suspended | cancelled`; suspensión no borra datos; baja
  con política explícita.

## Invariantes

- Nunca dentro de Billing comercial: la suscripción SaaS no genera comprobantes de la cartera de
  clientes del tenant ni usa su numeración/impuestos.
- Los motores de negocio no conocen planes, suscripciones, entitlements ni proveedor de pago; el host
  aplica `puede = permiso AND entitlement` antes de invocarlos y traduce límites a números.
- Proveedor de pagos y cobro recurrente son externos/separados (no se decide proveedor ahora; puede
  usar un motor de facturación de plataforma aparte, nunca el Billing del cliente).
- Aprovisionamiento idempotente por empresa; reintento no duplica empresa/membresía/semillas.
- `TenantConfiguration` la resuelve el host; los motores reciben valores concretos.

## Fuera de alcance (inicial)

Proveedor de pagos y cobro con tarjeta; prorrateo/trials avanzados; recursos humanos, nómina, CRM
avanzado, producción, logística especializada (posibles módulos de expansión, no requisitos
imprescindibles); marketplace de planes.

## Tasks

- **T11.1** · S15 · host · `feat(platform): model plans, features and entitlements` — tipos y
  contratos de `Feature`, `Plan`, `Subscription`, `Entitlement`, `UsageLimit`, `UsageRecord`,
  `TenantConfiguration`, `Provisioning` en el host, según `docs/saas-contracts.md`; tests de
  `puede = permiso AND entitlement` y resolución de límites. (Los contratos documentales previos son
  T2.4.)
- **T11.2** · S15 · host · `feat(platform): add subscription lifecycle and overrides` — estados de
  suscripción, vencimientos, overrides de límites, cortes por suspensión sin borrar datos; tests.
- **T11.3** · S10 · host · `feat(platform): add idempotent tenant provisioning` — alta idempotente
  (Identity + settings + semillas por dominio), suspensión/cancelación y reintentos; tests de
  aislamiento y de contrato con Identity.
- **T11.4** · S10 · host · `feat(platform): add saas admin and usage metering` — administración de
  empresas/suscripciones/incidencias y registro de consumo (`UsageRecord`/`UsageLimit`); tests.
- **T11.5** · S10, S15 · host · `docs(platform): document saas lifecycle and entitlements` —
  documentación del host y de contratos con Identity; verificación final.

## Abiertos (cerrar antes de T11.1 / fase 6)

- Catálogo inicial de planes y features; precios y monedas (el ejemplo del relevamiento es
  ilustrativo, no definitivo).
- Estados exactos de suscripción, política de trials/prorrateo y manejo de mora.
- Pasos exactos de provisioning por dominio y qué semillas crea cada alta.
- Proveedor de pagos futuro y si la facturación SaaS vive en un Billing de plataforma separado.
- Si la plataforma queda como módulo del host o como motor `platform` aparte (D14: host por ahora).
- Límites numéricos a pasar a Identity y a los motores (plazas, almacenamiento, operaciones/mes).

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T11.
