import type { PermissionCatalog } from "../../domain/permission/index.js";
import { GetEffectivePermissions } from "../authorization/index.js";
import type {
  CompanyPermissionRepository,
  EffectivePermissionReader,
  EffectivePermissionsProjection,
  EffectivePermissionsResult,
  GetEffectivePermissionsInput,
  RolePermissionReader,
} from "../authorization/index.js";
import type { CompanyRepository, MembershipRepository } from "../company/index.js";
import type { UserRepository } from "../identity/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import type { CompanyId, UserId } from "../../domain/shared/index.js";
import type { SessionRepository } from "./ports.js";
import { ValidateCompanyContext } from "./validate-company-context.js";
import type {
  CompanyContextResult,
  ValidateCompanyContextInput,
} from "./validate-company-context.js";

interface RequestScopeBasePorts {
  readonly sessions: SessionRepository;
  readonly users: UserRepository;
  readonly companies: CompanyRepository;
  readonly catalog: PermissionCatalog;
  readonly tokens: TokenGenerator;
  readonly clock: Clock;
}

/**
 * Los puertos con los que un scope resuelve permisos (S12, T15).
 *
 * Con `effectivePermissions` la resolucion es una sola lectura agregada por request; sin el se
 * conservan los tres puertos de siempre para los llamadores que ya los tienen cableados.
 */
export type RequestScopePorts =
  | (RequestScopeBasePorts & { readonly effectivePermissions: EffectivePermissionReader })
  | (RequestScopeBasePorts & {
      readonly memberships: MembershipRepository;
      readonly roles: RolePermissionReader;
      readonly companyPermissions: CompanyPermissionRepository;
    });

interface PermissionStrategyReader {
  readonly reader: EffectivePermissionReader;
}

interface PermissionStrategyLegacy {
  readonly memberships: MembershipRepository;
  readonly roles: RolePermissionReader;
  readonly companyPermissions: CompanyPermissionRepository;
}

type PermissionStrategy = PermissionStrategyReader | PermissionStrategyLegacy;

function strategyOf(ports: RequestScopePorts): PermissionStrategy {
  if ("effectivePermissions" in ports) {
    return { reader: memoizeReader(ports.effectivePermissions) };
  }

  return {
    memberships: ports.memberships,
    roles: ports.roles,
    companyPermissions: ports.companyPermissions,
  };
}

interface ScopeCache<T> {
  readonly entries: Map<unknown, Map<unknown, Promise<T>>>;
}

/**
 * Cache de un solo scope: cada clave vive adentro de este objeto y desaparece con el.
 *
 * La promesa se guarda antes de esperar para que dos llamadas concurrentes del mismo request
 * compartan la misma resolucion en vez de competir por leer dos veces.
 */
function createCache<T>(): ScopeCache<T> {
  return { entries: new Map<unknown, Map<unknown, Promise<T>>>() };
}

function memoized<T>(
  cache: ScopeCache<T>,
  first: unknown,
  second: unknown,
  load: () => Promise<T>,
): Promise<T> {
  const bySecond = cache.entries.get(first) ?? new Map<unknown, Promise<T>>();

  cache.entries.set(first, bySecond);
  const known = bySecond.get(second);

  if (known !== undefined) {
    return known;
  }

  const pending = load();

  bySecond.set(second, pending);

  return pending;
}

function memoizeReader(reader: EffectivePermissionReader): EffectivePermissionReader {
  const cache = createCache<EffectivePermissionsProjection | null>();

  return {
    findByCompanyAndUser(companyId: CompanyId, userId: UserId) {
      return memoized(cache, companyId.value, userId.value, () =>
        reader.findByCompanyAndUser(companyId, userId),
      );
    },
  };
}

/**
 * Resolucion request-scoped de contexto de compania y permisos efectivos (S12, T15).
 *
 * El host crea **un scope por request** y lo descarta al terminar: dentro de ese scope
 * `companyContext` memoiza por token y compania, y `effectivePermissions` por compania y usuario.
 * Con el lector agregado, las dos entradas comparten la misma proyeccion memoizada, asi que un
 * request que valida el contexto y despues consulta permisos no vuelve a leer la membresia.
 *
 * Garantias entre instancias y requests (S12):
 *
 * - **Sin cache persistente ni estado de modulo**: no hay Redis, cache distribuida ni variable
 *   global; el estado vive en esta instancia de `RequestScope` y muere con el request.
 * - **Sin obsolescencia silenciosa**: cada scope nuevo vuelve al almacen. La revocacion de una
 *   sesion y los cambios de permisos, roles, desactivaciones, membresia o compania se ven en el
 *   siguiente request en cualquier instancia, sin bus de invalidacion.
 * - **Despliegues con versiones mezcladas**: `SyncPermissions` sigue siendo idempotente (upsert,
 *   reasignacion y retiro) para que dos versiones de la aplicacion converjan al mismo catalogo; la
 *   proyeccion respeta `permission.status = 'active'`, asi que una clave retirada por una instancia
 *   nueva no concede aunque una vieja todavia la registre en su catalogo.
 * - **Si el host agrega cache entre requests**, debe versionarla o invalidarla explicitamente al
 *   aplicar `SyncPermissions` (cambio de catalogo) y ante revocaciones o cambios de permisos y
 *   sesiones; este helper no lo hace por el host y nunca acepta permisos obsoletos por defecto.
 */
export class RequestScope {
  readonly #base: RequestScopeBasePorts;
  readonly #permissions: PermissionStrategy;
  readonly #companyContexts = createCache<CompanyContextResult>();
  readonly #effectivePermissions = createCache<EffectivePermissionsResult>();

  private constructor(ports: RequestScopePorts) {
    this.#base = {
      sessions: ports.sessions,
      users: ports.users,
      companies: ports.companies,
      catalog: ports.catalog,
      tokens: ports.tokens,
      clock: ports.clock,
    };
    this.#permissions = strategyOf(ports);
  }

  /** Crea un scope nuevo para un request. Llamar una vez por request y descartarlo al final. */
  static create(ports: RequestScopePorts): RequestScope {
    return new RequestScope(ports);
  }

  /**
   * Valida sesion, usuario, compania activa, membresia activa y permisos efectivos una sola vez por
   * token y compania dentro de este scope.
   */
  companyContext(input: ValidateCompanyContextInput): Promise<CompanyContextResult> {
    return memoized(this.#companyContexts, input.token, input.companyId, () => {
      const base = this.#base;

      if ("reader" in this.#permissions) {
        return ValidateCompanyContext.executeWithReader(
          base.sessions,
          base.users,
          base.companies,
          this.#permissions.reader,
          base.catalog,
          base.tokens,
          base.clock,
          input,
        );
      }

      const legacy = this.#permissions;

      return ValidateCompanyContext.execute(
        base.sessions,
        base.users,
        base.companies,
        legacy.memberships,
        legacy.roles,
        legacy.companyPermissions,
        base.catalog,
        base.tokens,
        base.clock,
        input,
      );
    });
  }

  /**
   * Resuelve los permisos efectivos una sola vez por compania y usuario dentro de este scope.
   *
   * Con el lector agregado comparte la proyeccion con `companyContext`; con los puertos por
   * separado mantiene su propia memoizacion por scope.
   */
  effectivePermissions(input: GetEffectivePermissionsInput): Promise<EffectivePermissionsResult> {
    return memoized(this.#effectivePermissions, input.companyId, input.userId, () => {
      if ("reader" in this.#permissions) {
        return GetEffectivePermissions.executeWithReader(
          this.#permissions.reader,
          this.#base.catalog,
          input,
        );
      }

      const legacy = this.#permissions;

      return GetEffectivePermissions.execute(
        legacy.memberships,
        legacy.roles,
        legacy.companyPermissions,
        this.#base.catalog,
        input,
      );
    });
  }
}
