import type { Company } from "../../domain/company/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import type { CompanyRepository, MembershipRepository } from "../company/index.js";
import { GetEffectivePermissions } from "../authorization/index.js";
import type {
  CompanyPermissionRepository,
  EffectivePermissionReader,
  PermissionContext,
  RolePermissionReader,
} from "../authorization/index.js";
import type { Clock, TokenGenerator } from "../shared/index.js";
import type { UserRepository } from "../identity/index.js";
import { CompanyContextError } from "./errors.js";
import { requireActiveUser, requireLiveSession } from "./live-session.js";
import type { SessionView } from "../../domain/session/index.js";
import type { SessionRepository } from "./ports.js";

/** Lo que trae el request: el token de la sesion y la compania en la que quiere operar. */
export interface ValidateCompanyContextInput {
  readonly token: string;
  readonly companyId: string;
}

/** El contexto autorizado de una request: sesion, usuario activo, compania, membresia y permisos. */
export interface CompanyContextResult {
  readonly session: SessionView;
  readonly company: Company;
  readonly membership: Membership;
  readonly permissions: PermissionContext;
}

interface CompanyContextPorts {
  readonly sessions: SessionRepository;
  readonly users: UserRepository;
  readonly companies: CompanyRepository;
  readonly tokens: TokenGenerator;
  readonly clock: Clock;
}

interface EffectivePermissionsView {
  readonly permissions: PermissionContext;
  readonly membership: Membership | null;
}

/**
 * Validacion del contexto de compania de una sesion (A4, S2, S3).
 *
 * `ValidateSession` contesta que la sesion y el usuario siguen vivos; esta agrega la compania en la
 * que el request quiere operar. El id pedido tiene que ser el de la compania activa de la sesion:
 * una pestana vieja o un request cruzado que pide otra compania no puede usar los permisos de la
 * sesion actual en otro inquilino (S3).
 *
 * Despues se exige compania activa y membresia activa, y recien entonces se resuelven los permisos
 * efectivos dentro de esa compania con `GetEffectivePermissions`, una sola vez por request (D27, L11).
 * La membresia que devuelve la resolucion es la que se valido: no se lee dos veces.
 *
 * `execute` conserva los tres puertos de permisos (seis lecturas en total por request activo) y
 * `executeWithReader` usa la proyeccion agregada (cuatro lecturas: sesion, usuario, compania y la
 * membresia con sus permisos en una sola consulta) (S12, T15).
 */
export class ValidateCompanyContext {
  private constructor() {}

  static async execute(
    sessions: SessionRepository,
    users: UserRepository,
    companies: CompanyRepository,
    memberships: MembershipRepository,
    roles: RolePermissionReader,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    tokens: TokenGenerator,
    clock: Clock,
    input: ValidateCompanyContextInput,
  ): Promise<CompanyContextResult> {
    return validateContext(
      { sessions, users, companies, tokens, clock },
      input,
      (companyId, userId) =>
        GetEffectivePermissions.execute(memberships, roles, companyPermissions, catalog, {
          companyId,
          userId,
        }),
    );
  }

  static async executeWithReader(
    sessions: SessionRepository,
    users: UserRepository,
    companies: CompanyRepository,
    reader: EffectivePermissionReader,
    catalog: PermissionCatalog,
    tokens: TokenGenerator,
    clock: Clock,
    input: ValidateCompanyContextInput,
  ): Promise<CompanyContextResult> {
    return validateContext(
      { sessions, users, companies, tokens, clock },
      input,
      (companyId, userId) =>
        GetEffectivePermissions.executeWithReader(reader, catalog, { companyId, userId }),
    );
  }
}

async function validateContext(
  ports: CompanyContextPorts,
  input: ValidateCompanyContextInput,
  resolveEffective: (companyId: string, userId: string) => Promise<EffectivePermissionsView>,
): Promise<CompanyContextResult> {
  const { session } = await requireLiveSession(
    ports.sessions,
    ports.tokens,
    ports.clock,
    input.token,
  );
  await requireActiveUser(ports.users, session);

  const companyId = new CompanyId(input.companyId);

  if (!session.companyId.equals(companyId)) {
    throw CompanyContextError.companyMismatch();
  }

  const company = await ports.companies.findById(companyId);
  if (company === null || !company.isActive) {
    throw CompanyContextError.companyNotActive(company === null ? "missing" : company.status);
  }

  const { permissions, membership } = await resolveEffective(companyId.value, session.userId.value);

  if (membership === null || !membership.isActive) {
    throw CompanyContextError.membershipNotActive();
  }

  return { session: session.toView(), company, membership, permissions };
}
