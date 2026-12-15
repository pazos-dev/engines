import { Company } from "../../domain/company/index.js";
import { Membership } from "../../domain/membership/index.js";
import { Role } from "../../domain/role/index.js";
import { CompanyId, MembershipId, RoleId, Slug, UserId } from "../../domain/shared/index.js";
import type { RoleRepository } from "../authorization/ports.js";
import type { UserRepository } from "../identity/ports.js";
import { IDEMPOTENCY_TTL_MS, IdempotencyError } from "../idempotency/index.js";
import type { IdempotencyStore } from "../idempotency/index.js";
import { runIdempotent } from "../idempotency/run-idempotent.js";
import { safeText } from "../idempotency/safe-result.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdGenerator, IdentityEvent } from "../shared/index.js";
import { CompanyManagementError, MembershipManagementError } from "./errors.js";
import type {
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
  SeatLimitReader,
} from "./ports.js";
import { SeatRules } from "./seat-rules.js";

/**
 * Un rol inicial de la compania, tal como lo declara la plantilla del host (A1, S1).
 *
 * `isOwner` marca el unico rol que recibe el primer propietario: la plantilla lleva exactamente uno,
 * porque el ownership se gobierna por un rol concreto (D22). Ese rol se siembra siempre como rol de
 * sistema aunque la semilla no lo diga, y el resto respeta `isSystem` y `permissionKeys`. El
 * consumidor no crea roles antes de llamar: el alta los crea junto con la compania.
 */
export interface RoleSeed {
  readonly name: string;
  readonly isSystem?: boolean;
  readonly permissionKeys?: readonly string[];
  readonly isOwner?: boolean;
}

/** Lo que pide el host para dar de alta una compania y a su primer owner. */
export interface CreateCompanyInput {
  readonly name: string;
  /**
   * El slug es la parte de la url que eligen los humanos (S11). Ausente se deriva del nombre con
   * `Slug.fromName`; presente se respeta tal cual, y presente pero invalido —texto en blanco, `null`—
   * es un error en vez de un motivo para derivarlo (L13).
   */
  readonly slug?: string;
  /** El usuario que crea la compania y queda como su primer owner (S1, D22). */
  readonly ownerUserId: string;
  /** La plantilla de roles iniciales: base + owner, con exactamente uno marcado con `isOwner`. */
  readonly roles: readonly RoleSeed[];
  readonly correlationId?: string | undefined;
  /** Clave opcional del host para que un reintento devuelva la misma compania (D43, S7). */
  readonly idempotencyKey?: string | undefined;
}

/**
 * Lo que devuelve el alta: la compania, la membresia y los eventos del hecho.
 *
 * Objeto propio y no entidades sueltas, para que los eventos (`CompanyCreated`, `MemberJoined`)
 * viajen con el hecho que los produjo (D36) sin cambiar la firma de quien llama.
 */
export interface CreateCompanyResult {
  readonly company: Company;
  readonly membership: Membership;
  /**
   * `CompanyCreated` y `MemberJoined`, en ese orden: son un solo hecho —la compania nace con su primer
   * owner— y las filas se escribieron en la misma unidad de trabajo (D22, D36).
   */
  readonly events: readonly IdentityEvent[];
  /** Presente solo cuando la respuesta vino de una clave de idempotencia ya guardada. */
  readonly replayed?: true | undefined;
}

/**
 * Alta atomica de una compania con sus roles iniciales y su primer owner (S1, D22, A1).
 *
 * No hay contenedor de inyeccion (D7): los puertos entran por parametro y los compone el host. El
 * orden es el de la seguridad y el de no escribir de gusto:
 *
 * 1. El slug se resuelve primero: ausente se deriva del nombre con `Slug.fromName`, presente se valida
 *    tal cual (L13). Un nombre que no puede producir un slug muere aca y no llega a ningun puerto.
 * 2. La plantilla se valida antes de generar ids: tiene que marcar exactamente un rol owner. Los ids
 *    de la compania, los roles y la membresia los genera el motor con `IdGenerator`; el consumidor no
 *    aporta ninguno ni crea roles antes.
 * 3. Se pregunta si el slug ya tiene dueno. Esta consulta no es la garantia —la garantia es el unico de
 *    D35— pero evita escribir para nada.
 * 4. Todo lo demas corre en **una sola unidad de trabajo** (D22): se valida que el usuario owner exista
 *    y este activo, se inserta la compania activa, se consulta el cupo si el host aporto
 *    `SeatLimitReader` (una compania nueva necesita lugar para su owner: `maxUsers >= 1`), se insertan
 *    los roles iniciales y se escribe la membresia activa del owner con su `membership_role`. Cualquier
 *    fallo revierte la transaccion entera: ninguna compania queda sin owner activo.
 * 5. La membresia se escribe despues de la compania y de los roles: las claves foraneas compuestas de
 *    D35 apuntan a filas que tienen que existir.
 *
 * El `Clock` del host entra por parametro desde T13: los eventos llevan el instante del hecho, y el
 * core no lee el reloj (L20).
 */
export class CreateCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    memberships: MembershipRepository,
    roles: RoleRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    ids: IdGenerator,
    clock: Clock,
    input: CreateCompanyInput,
    seats?: SeatLimitReader,
    audit?: AuditWriter,
    idempotencyStore?: IdempotencyStore,
  ): Promise<CreateCompanyResult> {
    const slug = input.slug === undefined ? Slug.fromName(input.name) : new Slug(input.slug);
    const ownerUserId = new UserId(input.ownerUserId);
    const seeds = requireRoleSeeds(input.roles);

    if (input.idempotencyKey === undefined) {
      const draft = buildCompanyDraft(ids, input, slug, ownerUserId, seeds);

      if ((await companies.findBySlug(slug)) !== null) {
        throw CompanyManagementError.slugTaken(slug);
      }

      return runWithOwnerLock(unitOfWork, ownerUserId, () =>
        persistCompany(
          draft,
          companies,
          memberships,
          roles,
          users,
          seats,
          clock,
          input,
          ownerUserId,
          audit,
        ),
      );
    }

    return runWithOwnerLock(unitOfWork, ownerUserId, async () => {
      const now = clock.now();

      return runIdempotent<CreateCompanyResult>(
        {
          key: input.idempotencyKey,
          operation: "createCompany",
          actorId: ownerUserId.value,
          request: {
            name: input.name,
            slug: slug.value,
            ownerUserId: ownerUserId.value,
            roles: seeds.map((seed) => ({
              name: seed.name,
              isOwner: seed.isOwner === true,
              isSystem: seed.isSystem === true,
              permissionKeys: [...(seed.permissionKeys ?? [])],
            })),
          },
          now,
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          store: idempotencyStore,
        },
        async () => {
          if ((await companies.findBySlug(slug)) !== null) {
            throw CompanyManagementError.slugTaken(slug);
          }

          const draft = buildCompanyDraft(ids, input, slug, ownerUserId, seeds);
          const result = await persistCompany(
            draft,
            companies,
            memberships,
            roles,
            users,
            seats,
            clock,
            input,
            ownerUserId,
            audit,
          );

          return {
            safe: {
              companyId: result.company.id.value,
              membershipId: result.membership.id.value,
            },
            result,
          };
        },
        async (stored) => {
          const storedCompanyId = new CompanyId(safeText(stored, "companyId"));
          const company = await companies.findById(storedCompanyId);
          const membership = await memberships.findById(
            storedCompanyId,
            new MembershipId(safeText(stored, "membershipId")),
          );

          if (company === null || membership === null) {
            throw IdempotencyError.replayUnavailable("createCompany");
          }

          return { company, membership, events: [], replayed: true };
        },
      );
    });
  }
}

/** T23/JD-B-008: valida al owner bajo el lock de su fila dentro de la misma transaccion. */
async function runWithOwnerLock<T>(
  unitOfWork: CompanyUnitOfWork,
  ownerUserId: UserId,
  work: () => Promise<T>,
): Promise<T> {
  try {
    if (unitOfWork.runWithLockedUser !== undefined) {
      return await unitOfWork.runWithLockedUser(ownerUserId, work);
    }

    return await unitOfWork.run(work);
  } catch (error) {
    if (error instanceof Error && error.name === "UserNotLockableError") {
      throw CompanyManagementError.ownerNotFound(ownerUserId);
    }

    throw error;
  }
}

interface CompanyDraft {
  readonly company: Company;
  readonly initialRoles: readonly Role[];
  readonly membership: Membership;
}

function buildCompanyDraft(
  ids: IdGenerator,
  input: CreateCompanyInput,
  slug: Slug,
  ownerUserId: UserId,
  seeds: readonly RoleSeed[],
): CompanyDraft {
  // El estado va explicito: el alta crea companias activas y no deja que el default del agregado
  // decida por la capa de aplicacion.
  const companyId = new CompanyId(ids.newId());
  const company = new Company({
    id: companyId,
    name: input.name,
    slug,
    status: "active",
  });

  const initialRoles: Role[] = [];
  let ownerRole: Role | undefined;

  for (const seed of seeds) {
    const isOwner = seed.isOwner === true;
    const isSystem = isOwner ? true : seed.isSystem;
    const role = new Role({
      id: new RoleId(ids.newId()),
      companyId,
      name: seed.name,
      ...(isSystem === undefined ? {} : { isSystem }),
      ...(seed.permissionKeys === undefined ? {} : { permissionKeys: seed.permissionKeys }),
    });

    initialRoles.push(role);

    if (isOwner) {
      ownerRole = role;
    }
  }

  if (ownerRole === undefined) {
    throw CompanyManagementError.invalidOwnerRoleTemplate(0);
  }

  const membership = new Membership({
    id: new MembershipId(ids.newId()),
    companyId,
    userId: ownerUserId,
    status: "active",
    roleIds: [ownerRole.id],
  });

  return { company, initialRoles, membership };
}

async function persistCompany(
  draft: CompanyDraft,
  companies: CompanyRepository,
  memberships: MembershipRepository,
  roles: RoleRepository,
  users: UserRepository,
  seats: SeatLimitReader | undefined,
  clock: Clock,
  input: CreateCompanyInput,
  ownerUserId: UserId,
  audit: AuditWriter | undefined,
): Promise<CreateCompanyResult> {
  const { company, initialRoles, membership } = draft;
  const owner = await users.findById(ownerUserId);

  if (owner === null) {
    throw CompanyManagementError.ownerNotFound(ownerUserId);
  }

  if (!owner.isActive) {
    throw CompanyManagementError.ownerNotActive(ownerUserId, owner.status);
  }

  const insertion = await companies.insert(company);

  if (insertion.status === "slugTaken") {
    throw CompanyManagementError.slugTaken(company.slug);
  }

  if (seats !== undefined) {
    const maxUsers = await seats.maxUsers(company.id);

    if (!SeatRules.hasRoomForAnother({ occupied: 0, maxUsers })) {
      throw MembershipManagementError.seatLimitReached(maxUsers);
    }
  }

  for (const role of initialRoles) {
    await roles.insert(role);
  }

  const membershipInsertion = await memberships.insert(membership);

  if (membershipInsertion.status === "alreadyExists") {
    throw MembershipManagementError.alreadyMember(company.id, ownerUserId);
  }

  const now = clock.now();

  await audit?.record(
    AuditEntry.accepted({
      action: "company.created",
      resourceType: "company",
      resourceId: company.id.value,
      occurredAt: now.getTime(),
      actorUserId: ownerUserId.value,
      companyId: company.id.value,
      correlationId: input.correlationId,
    }),
  );
  await audit?.record(
    AuditEntry.accepted({
      action: "member.joined",
      resourceType: "membership",
      resourceId: membership.id.value,
      occurredAt: now.getTime(),
      actorUserId: ownerUserId.value,
      companyId: company.id.value,
      correlationId: input.correlationId,
    }),
  );

  return {
    company,
    membership,
    events: IdentityEvents.of(
      IdentityEvents.companyCreated({
        companyId: company.id.value,
        occurredAt: now.getTime(),
      }),
      IdentityEvents.memberJoined({
        companyId: company.id.value,
        membershipId: membership.id.value,
        userId: membership.userId.value,
        occurredAt: now.getTime(),
      }),
    ),
  };
}

/** La plantilla tiene que marcar exactamente un rol owner; ausente o mal formada se rechaza. */
function requireRoleSeeds(roles: readonly RoleSeed[] | undefined): readonly RoleSeed[] {
  if (!Array.isArray(roles)) {
    throw CompanyManagementError.invalidOwnerRoleTemplate(0);
  }

  const ownerCount = roles.filter((seed) => seed?.isOwner === true).length;

  if (ownerCount !== 1) {
    throw CompanyManagementError.invalidOwnerRoleTemplate(ownerCount);
  }

  return roles;
}
