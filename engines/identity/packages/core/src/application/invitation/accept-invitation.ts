import { IdentityChallenge } from "../../domain/challenge/index.js";
import type { Invitation, InvitationView } from "../../domain/invitation/index.js";
import { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import {
  CompanyId,
  InvitationId,
  MembershipId,
  UserId,
  VERIFY_EMAIL_TTL_MS,
} from "../../domain/shared/index.js";
import type { Email } from "../../domain/shared/index.js";
import { User } from "../../domain/user/index.js";
import { ActorContext, requireActiveActorUser } from "../authorization/actor-context.js";
import { GetEffectivePermissions } from "../authorization/get-effective-permissions.js";
import type { CompanyPermissionRepository } from "../authorization/ports.js";
import { MembershipManagementError } from "../company/index.js";
import type {
  CompanyOwnerRoleReader,
  CompanyRepository,
  CompanyRoleReader,
  CompanyUnitOfWork,
  MembershipExistenceReader,
  MembershipRepository,
} from "../company/index.js";
import { requireActiveCompany } from "../company/company-guard.js";
import {
  requireCompanyRoles,
  requireInvitableRoles,
  requireNotOwnershipRoles,
} from "../company/role-lookup.js";
import type {
  IdentityChallengeRepository,
  UserInsertion,
  UserRepository,
} from "../identity/index.js";
import { IDEMPOTENCY_TTL_MS, IdempotencyError } from "../idempotency/index.js";
import type { IdempotencyStore } from "../idempotency/index.js";
import { runIdempotent } from "../idempotency/run-idempotent.js";
import { safeText } from "../idempotency/safe-result.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type {
  AuditWriter,
  Clock,
  IdGenerator,
  IdentityEvent,
  TokenGenerator,
} from "../shared/index.js";
import { InvitationManagementError } from "./errors.js";
import { InvitationAcceptanceRules } from "./invitation-acceptance-rules.js";
import type { InvitationRepository } from "./ports.js";

/** Lo que manda el host: el token crudo del enlace que recibio el invitado (D32). */
export interface AcceptInvitationInput {
  readonly token: string;
  readonly correlationId?: string | undefined;
  /** Clave opcional del host para que un reintento no vuelva a consumir ni a exponer tokens (D43). */
  readonly idempotencyKey?: string | undefined;
}

/**
 * Lo que dejo la aceptacion.
 *
 * `emailVerificationToken` esta siempre en la forma de la respuesta y vale `null` cuando no habia
 * nada que verificar (el correo ya tenia usuario). El core no manda correos: el token va al host, que
 * decide el transporte (D32).
 */
export interface AcceptInvitationResult {
  readonly invitation: InvitationView;
  readonly user: User;
  readonly membership: Membership;
  readonly emailVerificationToken: string | null;
  /**
   * `MemberJoined` por la membresia que la aceptacion creo. Ni el token del enlace ni el de
   * verificacion entran al evento: los dos son secretos y el host ya los tiene (D32, D36).
   */
  readonly events: readonly IdentityEvent[];
  /** Presente solo cuando la respuesta vino de una clave de idempotencia ya guardada. */
  readonly replayed?: true | undefined;
}

/**
 * Aceptar una invitacion: convertir la plaza reservada en la membresia del invitado (S5, D25, D40).
 *
 * **No hay chequeo de cupo, y no es un olvido.** Aceptar no consume una plaza nueva: convierte la
 * que la invitacion ya reservo desde que se emitio (S15, D19) en la membresia activa de quien
 * acepta, asi que el total de asientos ocupados es **el mismo antes y despues**. Consultar
 * `SeatLimitReader` aca no solo seria una lectura de mas: romperia D25 en el caso que esa decision
 * describe —una compania cuyo plan se redujo y quedo por encima del cupo— porque rechazaria una
 * invitacion que ya se pago al emitirse y que no agrega ningun asiento. Lo que se bloquea en ese
 * escenario es **invitar** (D16), no aceptar. Por eso `maxUsers` y el conteo de pendientes no
 * aparecen ni en la firma de este caso de uso. Si alguien "arregla" esto agregando la guarda, rompe
 * exactamente la regla que vino a cumplir.
 *
 * El bloqueo por compania si se toma (D16, D24): mueve una membresia y consume una invitacion, y dos
 * aceptaciones del mismo token tienen que serializarse para que la segunda muera en el unico uso.
 * Ese bloqueo es lo unico que este caso de uso pide de la unidad de trabajo.
 *
 * Orden de los desenlaces:
 *
 * 1. El token se hashea con `TokenGenerator` (nunca se guarda el crudo) y se busca la invitacion. Un
 *    hash que no corresponde a ninguna se rechaza con un unico error.
 * 2. Adentro del bloqueo se **vuelve a leer** la invitacion por id: entre el hash y el bloqueo pudo
 *    reenviarse o revocarse, y el estado que decide es el que se lee con el bloqueo tomado.
 * 3. `Invitation.accept(now)` decide el vencimiento y el unico uso (D30).
 * 4. **S2/A2/S9**: los roles invitados se **vuelven a validar** contra la compania: los ids tienen que
 *    seguir existiendo en ella. Entre la emision y la aceptacion pudieron borrarse o cambiar de dueno de
 *    inquilino, y la fila de la invitacion no se actualiza sola: sin esta lectura, aceptar guardaria una
 *    referencia que la clave foranea compuesta de D35 rechazaria al final, o que concederia un rol que ya
 *    no es de esta compania. Ademas, si la invitacion persiste quien la emitio (`invited_by_user_id`),
 *    se resuelven su membresia y sus permisos **de hoy** y se exige que los roles sigan siendo
 *    otorgables por el: si los permisos del rol crecieron o el emisor perdio su membresia activa, la
 *    aceptacion se rechaza sin escribir nada. El rol `owner` nunca se acepta, ni siquiera en una
 *    invitacion vieja sin emisor persistido (A3).
 * 5. El correo se resuelve **ahora** (D40): sin usuario se crea uno sin verificar y se emite su
 *    desafio de verificacion; con usuario activo se reusa sin tocar credenciales, verificacion ni
 *    sesiones; una cuenta suspendida o eliminada se rechaza (S9/T11).
 * 6. Una membresia que ya existe en la compania cierra el camino con `MembershipAlreadyExistsError`:
 *    el unico de D35 no distingue estados y reactivar no es aceptar.
 * 7. Se escribe la membresia activa con los roles invitados y **despues** se consume la invitacion:
 *    si la escritura falla, el enlace sigue sirviendo y el invitado puede reintentar; al reves
 *    quedaria quemado sin membresia. El adaptador envuelve las dos escrituras en una transaccion
 *    (T14), y por eso el orden importa solo para el corte.
 */
export class AcceptInvitation {
  private constructor() {}

  static async execute(
    users: UserRepository,
    memberships: MembershipRepository,
    membershipExistence: MembershipExistenceReader,
    roles: CompanyRoleReader,
    owners: CompanyOwnerRoleReader,
    companies: CompanyRepository,
    invitations: InvitationRepository,
    challenges: IdentityChallengeRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    unitOfWork: CompanyUnitOfWork,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: AcceptInvitationInput,
    audit?: AuditWriter,
    idempotencyStore?: IdempotencyStore,
  ): Promise<AcceptInvitationResult> {
    const tokenHash = await tokens.hash(input.token);
    let auditCompanyId: string | undefined;
    let auditInvitationId: string | undefined;
    let auditActorUserId: string | undefined;

    try {
      const found = await invitations.findByTokenHash(tokenHash);
      auditCompanyId = found?.companyId.value;
      auditInvitationId = found?.id.value;

      if (found === null) {
        throw InvitationManagementError.unknownToken();
      }

      return await unitOfWork.runLocked(found.companyId, async () => {
        const now = clock.now();

        return runIdempotent<AcceptInvitationResult>(
          {
            key: input.idempotencyKey,
            operation: "acceptInvitation",
            companyId: found.companyId.value,
            request: { companyId: found.companyId.value, tokenHash },
            now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
            store: idempotencyStore,
          },
          async () => {
            await requireActiveCompany(companies, found.companyId);
            const current = await invitations.findById(found.companyId, found.id);
            auditInvitationId = current?.id.value ?? auditInvitationId;

            if (current === null) {
              throw InvitationManagementError.unknownToken();
            }

            const accepted = current.accept(now);

            await revalidateInvitedRoles(
              roles,
              memberships,
              companyPermissions,
              catalog,
              owners,
              users,
              current,
            );

            const { user, created } = await resolveUser(users, ids, current.email);

            // Un usuario creado en esta transaccion no existe si la aceptacion se revierte: la
            // auditoria de rechazo no puede referenciarlo o su FK 23503 taparia el error original.
            if (!created) {
              auditActorUserId = user.id.value;
            }

            const exists = await membershipExistence.existsByCompanyAndUser(
              current.companyId,
              user.id,
            );

            if (InvitationAcceptanceRules.refusesExistingMembership(exists)) {
              throw MembershipManagementError.alreadyMember(current.companyId, user.id);
            }

            const membership = new Membership({
              id: new MembershipId(ids.newId()),
              companyId: current.companyId,
              userId: user.id,
              status: "active",
              roleIds: current.roleIds,
            });

            await memberships.insert(membership);

            const emailVerificationToken = created
              ? await issueVerificationChallenge(challenges, tokens, clock, user.id)
              : null;

            await invitations.update(accepted);

            await audit?.record(
              AuditEntry.accepted({
                action: "invitation.accepted",
                resourceType: "invitation",
                resourceId: accepted.id.value,
                occurredAt: now.getTime(),
                actorUserId: user.id.value,
                companyId: current.companyId.value,
                correlationId: input.correlationId,
              }),
            );

            return {
              safe: {
                invitationId: accepted.id.value,
                companyId: current.companyId.value,
                userId: user.id.value,
                membershipId: membership.id.value,
              },
              result: {
                invitation: accepted.toView(),
                user,
                membership,
                emailVerificationToken,
                events: IdentityEvents.of(
                  IdentityEvents.memberJoined({
                    companyId: membership.companyId.value,
                    membershipId: membership.id.value,
                    userId: membership.userId.value,
                    occurredAt: now.getTime(),
                  }),
                ),
              },
            };
          },
          async (stored) => {
            const storedCompanyId = new CompanyId(safeText(stored, "companyId"));
            const invitation = await invitations.findById(
              storedCompanyId,
              new InvitationId(safeText(stored, "invitationId")),
            );
            const user = await users.findById(new UserId(safeText(stored, "userId")));
            const membership = await memberships.findById(
              storedCompanyId,
              new MembershipId(safeText(stored, "membershipId")),
            );

            if (invitation === null || user === null || membership === null) {
              throw IdempotencyError.replayUnavailable("acceptInvitation");
            }

            return {
              invitation: invitation.toView(),
              user,
              membership,
              emailVerificationToken: null,
              events: [],
              replayed: true,
            };
          },
        );
      });
    } catch (error) {
      await audit?.record(
        AuditEntry.rejected({
          action: "invitation.accepted",
          resourceType: "invitation",
          resourceId: auditInvitationId ?? "unknown",
          occurredAt: clock.now().getTime(),
          actorUserId: auditActorUserId,
          companyId: auditCompanyId,
          correlationId: input.correlationId,
        }),
      );

      throw error;
    }
  }
}

/** El usuario que ya tenia el correo, o el que se acaba de crear sin verificar (D40). */
interface ResolvedUser {
  readonly user: User;
  readonly created: boolean;
}

/**
 * S9/T11: revalidar los roles prometidos con la compania y con el emisor persistido.
 *
 * Sin emisor (una fila anterior a T11 o sembrada por el host) solo se puede verificar que los roles
 * existan y que ninguno sea el de ownership. Con emisor se resuelven sus permisos actuales dentro de
 * la compania y se aplica la misma guarda anti-escalada que al emitir o reenviar (A2, D23): si los
 * permisos del rol cambiaron entre la emision y la aceptacion, o si el emisor ya no tiene una
 * membresia activa, se lanza un error con nombre antes de escribir una sola fila.
 */
async function revalidateInvitedRoles(
  roles: CompanyRoleReader,
  memberships: MembershipRepository,
  companyPermissions: CompanyPermissionRepository,
  catalog: PermissionCatalog,
  owners: CompanyOwnerRoleReader,
  users: UserRepository,
  invitation: Invitation,
): Promise<void> {
  const granted = await requireCompanyRoles(roles, invitation.companyId, invitation.roleIds);
  const ownerRoleId = await owners.ownerRoleId(invitation.companyId);

  if (invitation.invitedByUserId === undefined) {
    requireNotOwnershipRoles(granted, ownerRoleId);
    return;
  }

  const inviter = invitation.invitedByUserId;
  const effective = await GetEffectivePermissions.execute(
    memberships,
    roles,
    companyPermissions,
    catalog,
    { companyId: invitation.companyId.value, userId: inviter.value },
  );

  if (effective.membership === null || !effective.membership.isActive) {
    throw InvitationManagementError.inviterNotEligible(invitation.companyId, inviter);
  }

  await requireActiveActorUser(users, inviter);

  const actor = new ActorContext({
    membership: effective.membership,
    permissions: effective.permissions,
    rolePermissionKeys: effective.rolePermissionKeys,
  });

  requireInvitableRoles(granted, actor, ownerRoleId);
}

/**
 * El usuario que ya tenia el correo, o el que se acaba de crear sin verificar (D40).
 *
 * D40/S9: el token de la invitacion prueba control del correo, pero una cuenta existente no se
 * apropia ni se modifica por aceptar: este camino solo agrega la membresia. No crea credenciales, no
 * emite sesiones ni desafios, no cambia la contrasena ni marca el correo como verificado, y una
 * cuenta suspendida o eliminada se rechaza con un error con nombre antes de escribir. El alta
 * completa con desafio de verificacion queda reservada al usuario nuevo.
 */
async function resolveUser(
  users: UserRepository,
  ids: IdGenerator,
  email: Email,
): Promise<ResolvedUser> {
  const known = await users.findByEmail(email);

  if (!InvitationAcceptanceRules.createsUnverifiedUser(known)) {
    return { user: requireActiveRecipient(known), created: false };
  }

  const candidate = new User({ id: new UserId(ids.newId()), email, status: "active" });
  const insertion: UserInsertion = await users.insert(candidate);

  return InvitationAcceptanceRules.resolvesToExistingUser(insertion)
    ? { user: requireActiveRecipient(insertion.user), created: false }
    : { user: candidate, created: true };
}

function requireActiveRecipient(user: User): User {
  if (!user.isActive) {
    throw InvitationManagementError.recipientNotActive(user.id, user.status);
  }

  return user;
}

/**
 * Un desafio de verificacion de correo para el usuario que la aceptacion acaba de crear (D31, D40).
 *
 * Un solo desafio vivo por usuario y proposito: el anterior deja de servir en el mismo acto, porque
 * dos enlaces vivos serian dos llaves. El token crudo vuelve al host y no se guarda (D32).
 */
async function issueVerificationChallenge(
  challenges: IdentityChallengeRepository,
  tokens: TokenGenerator,
  clock: Clock,
  userId: UserId,
): Promise<string> {
  const issued = await tokens.issue();
  const now = clock.now();
  const challenge = new IdentityChallenge({
    tokenHash: issued.tokenHash,
    purpose: "verify_email",
    expiresAt: new Date(now.getTime() + VERIFY_EMAIL_TTL_MS),
  });

  await challenges.deleteByUserAndPurpose(userId, "verify_email");
  await challenges.insert({ userId, challenge });

  return issued.token;
}
