# WorkOrder — guía del integrador

Cómo instanciar y usar el motor. La superficie, los errores, los eventos y los permisos están en el
[README](../README.md); lo que queda del lado del host, en [`host-adapter.md`](host-adapter.md).

## Composición

No hay fachada: se llaman las clases de comandos y consultas con una unidad de trabajo y un
`CompanyScope`.

### En memoria (tests del host y desarrollo)

```js
import {
  CompanyScope,
  WorkOrderCommands,
  WorkOrderQueries,
  createMemoryWorkOrderStore,
} from "@pazos-dev/workorder-core";

const store = createMemoryWorkOrderStore({ clock: { now: () => new Date() } });
const scope = new CompanyScope("company-a", "actor-1"); // lo arma el host, ya autorizado

const { order } = await WorkOrderCommands.openOrder(store.unitOfWork, scope, {
  idempotencyKey: "open-1",
  type: "internal",
  description: "Reacondicionar",
  place: "Taller",
  promisedAt: new Date(Date.now() + 86_400_000),
});

await WorkOrderQueries.getOrder(store.unitOfWork, scope, order.id);
store.listOutboxMessages(scope);
```

Serializa las transacciones, aísla por empresa y no persiste: no es un adaptador de producción. Su
`runRead` es el mismo `run`, sin la restricción de solo lectura.

### PostgreSQL

```js
import { WorkOrderDb, runWorkOrderMigrations } from "@pazos-dev/workorder-postgres";

await runWorkOrderMigrations(ownerPool); // en el despliegue, con el rol dueño
const db = WorkOrderDb.connect(appUrl, { clock }); // rol de aplicación

await WorkOrderQueries.getOrder(db.unitOfWork, scope, orderId);
await db.close();
```

`WorkOrderDb.fromSession(new PgSession(pool), { clock })` comparte un pool del host. Cada transacción
fija `app.company_id` de forma local; `runRead` abre `REPEATABLE READ READ ONLY`. Una transacción
anidada de la misma empresa se une a la exterior; de otra empresa, `CompanyScopeMismatchError`. Una
consulta dentro de una escritura usa esa transacción y ve lo que todavía no se confirmó; un comando
dentro de `runRead` falla con `TransactionModeMismatchError`. Lo que quede pendiente de una
transacción ya terminada falla con `CompanyScopeRequiredError`.

## Reglas de uso

| Tema                                     | Regla                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ámbito                                   | Un `CompanyScope` por request; `companyId` nunca viene del cliente                                                                                    |
| Idempotencia                             | La clave se compara por operación y empresa. Mismos datos repiten el resultado (`status: "replayed"`); datos distintos, `IdempotencyKeyConflictError` |
| Concurrencia de órdenes                  | `expectedRevision`; ante `StaleOrderRevisionError`, releer y decidir                                                                                  |
| Versiones propias                        | Notas, plantillas, planes, cargas de tiempo y turnos usan `expectedVersion` y no suben la revisión de la orden                                        |
| Ids de negocio                           | `executionId` y `factId` los pone el host y son permanentes: mismo id y datos repiten; datos distintos son conflicto, aun con otra clave              |
| Reversiones de material                  | `returned` y `rejected` llevan `reversesFactId` ([trazabilidad](../README.md#trazabilidad-s36)) |
| Cantidades                               | `Decimal.fromDecimal("1.5")` de `@pazos-dev/money`; salen como texto                                                                                  |
| Instantes                                | Entran como `Date`, salen como ISO. PostgreSQL guarda los años 1 a 9999                                                                               |
| Ids de entradas, líneas, pasos y salidas | Los pone el host; únicos dentro de la orden                                                                                                           |
| Historial                                | Orden, ingreso, plantilla y plan: `history`, `intakeHistory`, `templateHistory`, `planHistory`                                                        |
| Salidas | Con `itemIds`, `replacesItem` es obligatorio: `true` si es el equipo, `false` si es una parte |
| Origen de una entrada                    | Una salida entra como cosa una sola vez (`OriginAlreadyUsedError`), aun si la orden que la recibió se cancela; como origen de material se repite ([encadenado](../README.md#encadenado)) |
| Reingreso | Tras reabrir, `ThingNotReenteredError` pide `ClosingCommands.recordReentry({ idempotencyKey, orderId, expectedRevision, things, broughtBy })` ([reglas](../README.md#reingreso-s35)). Las entregas anteriores a la migración `0009` también cuentan |
| `WorkOrder.rehydrate`                    | Solo para adaptadores: rechaza estado que el dominio no podría producir                                                                               |

## Clave del equipo

```js
await SecretCommands.setSecret(db.unitOfWork, scope, input, cipher);
const { secret } = await SecretCommands.readSecret(
  db.unitOfWork,
  scope,
  { orderId, itemId },
  cipher,
);
```

- `encrypt` debe devolver texto no vacío, distinto del original y sin carácter nulo.
- El cifrador se llama **dentro de la transacción**: un KMS lento la mantiene abierta.
- La huella idempotente de `setSecret` no incluye la clave: repetir la `idempotencyKey` con otra clave
  de equipo repite el primer resultado y no la guarda. Para cambiarla se usa una clave idempotente
  nueva.
- Cada `readSecret` queda en el historial y no se puede repetir desde la idempotencia.
- Se borra al entregar la entrada, o una salida que la reemplace (`replacesItem: true`; entregar una
  parte no la borra), y al cerrar si la entrada no
  vuelve al cliente (ver [límites](readiness.md#límites-conocidos)).

## Preventivo

El motor no agenda nada. El host, con su propio programador, recorre `listPlans({ active: true })`,
llama `recordReading` cuando tiene una lectura y `generateDue({ idempotencyKey, planId })` por plan.
Sin nada vencido devuelve listas vacías.

## Entrega del outbox

`db.listOutboxMessages(scope)` solo lee. Para repartir y consumir, un coordinador usa
`PgOutboxDeliveryStore` (`route`, `claim`, `renewLease`, `markDone`, `markFailed`, `requeue`) con el
rol coordinador; ejemplo en el [README del adaptador](../packages/postgres/README.md).
