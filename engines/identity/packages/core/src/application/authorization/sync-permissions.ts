import type { PermissionCatalog } from "../../domain/permission/index.js";
import { PlanPermissionSync } from "./plan-permission-sync.js";
import type { PermissionRepository, PermissionUnitOfWork } from "./ports.js";
import type { PermissionSyncPlan } from "./sync-plan.js";
import { SyncRules } from "./sync-rules.js";

/**
 * La sincronizacion del catalogo con la tabla `permission` (D28, D42), segunda mitad: aplicarla.
 *
 * La primera mitad es `PlanPermissionSync`, que decide —sin puertos, sin reloj y sin base— que habria que
 * escribir. Esto es lo que la ejecuta, y es deliberadamente chico porque no decide nada: lee la tabla,
 * pide el plan, y si el plan ordena algo lo manda a escribir. Toda la politica de D28 vive en el plan, y
 * por eso se puede probar entera sin un motor de base de datos.
 *
 * Tres cosas que el caso de uso garantiza y que no son obvias leyendo el plan:
 *
 * - **Una sola transaccion** (`PermissionUnitOfWork`): la lectura de la tabla y las escrituras del plan
 *   comparten transaccion. Leer afuera y escribir adentro dejaria una ventana en la que otro proceso
 *   sincronizando cambio `permission`, y el plan aplicado no seria el que se decidio.
 * - **Un plan vacio no escribe nada.** No es una optimizacion: es lo que hace que correr la
 *   sincronizacion en cada arranque sea barato y auditable. El predicado que lo decide es
 *   `SyncRules.ordersNothing`, con nombre, para que no sea una cadena de condiciones suelta.
 * - **Reintentable.** Si el plan incluye `reassign`, esa parte se repite en cada corrida mientras la clave
 *   retirada siga en la tabla: un arranque que murio a mitad de camino tiene que poder terminar la
 *   migracion. Las otras tres partes son idempotentes por construccion, porque describen el estado final.
 *
 * Devuelve el plan aplicado —vacio incluido— que es lo unico que el host necesita para saber si hubo algo
 * que hacer. No emite eventos (D36): esto no es un hecho del dominio, es el motor poniendose de acuerdo
 * con el registro que le dieron.
 *
 * En despliegues con versiones mezcladas de la aplicacion la sincronizacion sigue siendo idempotente:
 * el upsert y el retiro convergen al mismo catalogo aunque dos instancias corran al arrancar, y una
 * clave retirada deja de conceder en el acto porque la proyeccion agregada mira `permission.status`.
 * Si el host agrega una cache entre requests, tiene que versionarla o invalidarla al aplicar este
 * plan; el core no mantiene cache persistente (S12).
 */
export class SyncPermissions {
  private constructor() {}

  static async execute(
    catalog: PermissionCatalog,
    permissions: PermissionRepository,
    unitOfWork: PermissionUnitOfWork,
  ): Promise<PermissionSyncPlan> {
    return unitOfWork.run(async () => {
      const plan = PlanPermissionSync.execute(catalog, await permissions.listStored());

      if (SyncRules.ordersNothing(plan)) {
        return plan;
      }

      await permissions.apply(plan);

      return plan;
    });
  }
}
