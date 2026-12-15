import { OwnershipError } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { ActorContextProps } from "../authorization/actor-context.js";
import { actorReferenceOf } from "../authorization/actor-context.js";
import { ActorContextError } from "../authorization/errors.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import type { UserRepository } from "../identity/ports.js";
import type { SessionRepository } from "../session/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError } from "./errors.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireActorMembership,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";
import { recordSessionRevocations, sessionRevokedEvents } from "./session-revocation.js";

/** La baja: a quien se da de baja y quien la pide (A2, A3, D22). */
export interface RemoveMemberInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  readonly membershipId: string;
  /**
   * Quien ejecuta la baja, **dentro de la misma compania** (A2).
   *
   * Es un hecho de tenencia y de estado, no una credencial: la membresia del actor sale de la coleccion
   * de la compania, con el bloqueo tomado. Que el actor tenga permiso para administrar miembros es
   * autorizacion y es del host (`Authorization.require`); que sea un owner activo si el objetivo es un
   * owner lo decide el dominio (A3).
   */
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La membresia como quedo guardada: dada de baja. */
export interface RemoveMemberResult {
  readonly membership: Membership;
  /** `MemberRemoved`: la baja definitiva, que es la unica que libera un asiento (D26, D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Dar de baja a otro miembro de la compania (A2, A3, D22, S18).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Es la baja definitiva, y por eso **es** la operacion que libera un asiento (`occupiesSeat` pasa a
 * falso). No la precede ningun chequeo de cupo: dar de baja nunca puede pasarse del limite.
 *
 * Los invariantes del owner no se reescriben aca. Se carga la coleccion completa adentro del bloqueo
 * de la compania, el actor se valida contra ella (A2) y se delega en `CompanyMemberships.remove`, que es
 * quien sabe que un `admin` no toca a un owner, que un owner inactivo no gobierna y que el ultimo owner
 * activo no se va. El caso de uso solo persiste lo que cambio.
 *
 * Sin el bloqueo, dos owners dandose de baja mutuamente podrian leer los dos la misma coleccion con
 * dos owners activos y dejar la compania en cero: es el mismo problema que el cupo y la misma
 * solucion (D24).
 */
export class RemoveMember {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    sessions: SessionRepository,
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: RemoveMemberInput,
    audit?: AuditWriter,
    users?: UserRepository,
  ): Promise<RemoveMemberResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const membershipId = new MembershipId(input.membershipId);
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = actorReferenceOf(input.actor, companyId);
        const collection = await loadCompanyMemberships(memberships, companyId, ownerRoleId, users);

        requireActorMembership(collection, actor);
        actorUserId = actor.userId.value;

        const next = collection.remove(membershipId, actor.membershipId);
        const removed = requireMembership(next, membershipId);

        await persistChangedMemberships(memberships, collection, next);

        // S3/A4: la baja pierde el acceso de verdad en la misma transaccion del lock.
        const now = clock.now();
        const revoked = await sessions.revokeByCompanyAndUser(companyId, removed.userId, now);

        await recordSessionRevocations(
          audit,
          revoked,
          now.getTime(),
          input.correlationId,
          actorUserId,
        );
        await audit?.record(
          AuditEntry.accepted({
            action: "member.removed",
            resourceType: "membership",
            resourceId: removed.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return {
          membership: removed,
          events: IdentityEvents.of(
            IdentityEvents.memberRemoved({
              companyId: removed.companyId.value,
              membershipId: removed.id.value,
              userId: removed.userId.value,
              occurredAt: now.getTime(),
            }),
            ...sessionRevokedEvents(revoked, now.getTime()),
          ),
        };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof OwnershipError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "member.removed",
            resourceType: "membership",
            resourceId: membershipId.value,
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
