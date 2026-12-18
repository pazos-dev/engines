# Contratos SaaS de fase 1

Contrato de las entidades y reglas de comercialización por suscripción que el host debe respetar
desde la primera fase (spec S15), aunque la implementación comercial completa sea de la fase 6.
SaaS es del host y no se mezcla con la facturación comercial (D14). Sin implementación y sin
proveedor de pagos en esta tarea. Ver también `docs/multiempresa.md` y `docs/migraciones.md`.

## 1. Separación de responsabilidades

- **Identity** responde por identidad y permisos: `tienePermiso(company, permission)`.
- **SaaS (host)** responde por contratación y cupos: `entitlementHabilitado(company, feature)` y
  límites numéricos.
- **Los motores nunca conocen planes, suscripciones ni proveedores de pago**: reciben permisos y
  límites ya resueltos por el host (por ejemplo, Identity recibe el cupo de plazas por su
  `SeatLimitReader`).
- **Contrato de consumo único**:

  ```text
  puede(company, permission) =
      tienePermiso(company, permission)                    -- Identity
      AND entitlementHabilitado(company, featureOf(permission))   -- SaaS
  ```

  Un permiso existe para el usuario si tiene el permiso de Identity **y** la empresa tiene habilitada
  la feature que lo respalda. Los límites numéricos se verifican aparte, con control de concurrencia
  (sección 5).
- La facturación de la suscripción SaaS no entra en Billing comercial (D14).

## 2. Tenant y Company

- **`Tenant`**: cliente del SaaS que contrata (persona física o jurídica); identificador opaco
  `tenantId`.
- **`Company`**: unidad operativa y ámbito de datos y de RLS (`docs/multiempresa.md`); identificador
  opaco `companyId` emitido por Identity.
- **Relación**: un `Tenant` puede operar una o más `Company`. La `Subscription` pertenece al `Tenant`;
  los `Entitlement` y los límites se resuelven por `Company` a través de su tenant.
- **Decisión de fase 1**: el alta (`Provisioning`) crea un `Tenant` con una `Company` (caso «una
  empresa por cliente»). El modelo deja lugar a un tenant con varias empresas (grupo) sin cambiar de
  entidades; la administración de grupos queda fuera de fase 1.
- Identity conserva sus contratos globales: la tabla de compañías sigue siendo de Identity; la
  relación `tenantId` ↔ `companyId` y el tenant viven en el dominio del host, en su propio schema.

## 3. Entidades

| Entidad | Responsabilidad |
| --- | --- |
| `Feature` | Funcionalidad habilitable: clave estable (`featureKey`, p. ej. `inventory.warehouses`) y descripción; catálogo global del host. |
| `Plan` | Qué se contrata: `planId`, nombre, features y límites (`limitKey → valor`), vigencia comercial opcional. El catálogo inicial de planes es de la fase 6 (T11). |
| `Subscription` | Contratación de un tenant: `subscriptionId`, `tenantId`, `planId`, estado `active \| suspended \| cancelled`, `validFrom`, `validUntil`; cambios append-only (no se edita una suscripción, se registra un cambio nuevo). |
| `Entitlement` | Efectivo por empresa: features habilitadas y límites resueltos derivados de la suscripción vigente del tenant, con override opcional por empresa (motivo, quién y cuándo). |
| `UsageLimit` | Límite numérico permitido para una métrica y período: `metricKey`, `limit`, `period` (p. ej. `warehouses` absoluto, `documents_per_month` mensual). |
| `UsageRecord` | Consumo real por empresa, métrica y período: `companyId`, `metricKey`, `periodStart`, `consumed`. |
| `TenantConfiguration` | Configuración operativa por empresa: país fiscal, moneda y zona horaria (más lo que el host agregue). La resuelve el host; los motores no la leen, reciben los datos ya resueltos. |
| `Provisioning` | Alta idempotente de una empresa: estados `pending \| processing \| completed \| failed`; pasos idempotentes por empresa (empresa en Identity, membresía owner, `TenantConfiguration`, semillas por dominio). |

Notas:

- `Entitlement` es derivado (se calcula desde la suscripción y los overrides) y auditable; un override
  siempre tiene motivo y responsable.
- `Provisioning` tiene sus propios estados de proceso (`pending`, `processing`, `completed`,
  `failed`), distintos del estado comercial de la suscripción (`active`, `suspended`, `cancelled`).
- La configuración operativa es por empresa; el tenant no es fuente de datos fiscales de una empresa.

## 4. Flujo de resolución

1. El host recibe la operación del usuario y resuelve la `Company` desde la sesión de Identity
   (`docs/multiempresa.md`).
2. Verifica `tienePermiso(company, permission)` en Identity.
3. Verifica el entitlement de la feature asociada; si no está habilitada, rechaza con el error de
   negocio correspondiente sin tocar el motor.
4. Si la operación consume cupo, aplica la verificación y el registro atómico de la sección 5.
5. Inyecta en el comando del motor solo datos de dominio y límites ya resueltos (números, no planes).

## 5. Límites y concurrencia

- La verificación del cupo y el registro del consumo ocurren en la misma transacción del host, con la
  fila de `UsageRecord` del período bloqueada (`SELECT ... FOR UPDATE`) o con un
  `UPDATE usage_record SET consumed = consumed + $n WHERE ... AND consumed + $n <= limit RETURNING ...`:
  si no hay cupo, falla con un error nombrado (`USAGE_LIMIT_EXCEEDED`) antes de tocar el motor.
- Dos solicitudes simultáneas con cupo disponible para una sola no pueden crear dos recursos: una
  queda registrada y la otra falla por cupo.
- Los límites absolutos (p. ej. cantidad de almacenes) usan el mismo patrón: o una fila de cupo
  dedicada en `UsageRecord`, o conteo y verificación dentro de la unidad de trabajo compartida
  (patrón D5/D17). El motor no conoce el plan; el host es el que verifica y pasa el límite.
- Un override de `Entitlement` que cambia un límite se resuelve en la misma lectura que el límite
  vigente y queda auditado.

## 6. Suspensión y cancelación

- `suspended`: se deshabilita el entitlement de las features (el contrato `puede` da falso) sin borrar
  datos; los datos de la empresa y su aislamiento por RLS quedan intactos.
- `cancelled`: no se habilitan entitlements nuevos; la retención o el borrado de datos es un
  procedimiento aparte, no definido en fase 1.
- Los cambios de estado de la suscripción se registran append-only con fecha y responsable.

## 7. Provisioning

- **Idempotente**: cada paso verifica si ya está hecho antes de ejecutarse; repetir el alta no
  duplica empresa, membresía, configuración ni semillas.
- **Estados**: `pending` (alta registrada, sin empezar), `processing` (en curso), `completed` (todos
  los pasos hechos), `failed` (un paso falló; queda registrado el paso y el motivo).
- Un `processing` abandonado (proceso muerto) se puede retomar pasado un timeout porque los pasos son
  idempotentes.
- El reintento reanuda desde el paso fallido; no se rehacen los completados.
- La creación de la empresa en Identity y la del tenant/company en el host forman parte del mismo
  flujo: si un paso falla, la empresa no queda invisible — queda el registro de `Provisioning` en
  `failed` con el paso y el motivo.
- Las semillas por dominio son pasos idempotentes de este flujo, no migraciones de schema
  (`docs/migraciones.md`).

## 8. Fuera de alcance

- Implementación (T11), catálogo comercial de planes y features (fase 6), facturación de
  suscripciones, proveedor de pagos y medición completa de uso (T11.4 fija sus reglas).
- Administración de grupos: multiempresa bajo un mismo tenant queda documentada como camino, no se
  implementa en fase 1.
- No define el formato de los tokens ni el transporte: es de Identity y del host.
