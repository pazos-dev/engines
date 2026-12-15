import { OwnershipError } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { ActorContextProps } from "../authorization/actor-context.js";
import { actorReferenceOf } from "../authorization/actor-context.js";
import { ActorContextError } from "../authorization/errors.js";
import type { UserRepository } from "../identity/ports.js";
import { IDEMPOTENCY_TTL_MS, IdempotencyError } from "../idempotency/index.js";
import type { IdempotencyStore } from "../idempotency/index.js";
import { runIdempotent } from "../idempotency/run-idempotent.js";
import { safeText, safeTextList } from "../idempotency/safe-result.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import { requireActiveCompany } from "./company-guard.js";
import { CompanyManagementError } from "./errors.js";
import {
  loadCompanyMemberships,
  persistChangedMemberships,
  requireActorMembership,
  requireMembership,
} from "./membership-collection.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** La transferencia: quien la cede, y quien la recibe, por membresia (A2, A3, S18). */
export interface TransferOwnershipInput {
  readonly companyId: string;
  /** El rol `owner` de la compania, por id: el motor no reconoce roles por nombre (D23). */
  readonly ownerRoleId: string;
  /**
   * El owner activo que transfiere. **Es** el actor: la membresia que cede el gobierno es la que
   * autoriza el cambio (A2).
   *
   * No hay un `fromMembershipId` aparte a proposito: recibir los dos permitiria que un owner transfiera
   * a otro owner sin su consentimiento, que es justo la operacion que el contexto de actor evita.
   */
  readonly actor: ActorContextProps;
  /** La membresia activa que pasa a ser owner. */
  readonly toMembershipId: string;
  readonly correlationId?: string | undefined;
  /** Clave opcional del host para que un reintento no repita el traspaso (D43). */
  readonly idempotencyKey?: string | undefined;
}

/**
 * Lo que devuelve la transferencia: las membresias que cambiaron, en el orden de la coleccion.
 *
 * Son dos —el que cede pierde el rol y el que recibe lo gana— y viajan juntas para que el host pueda
 * emitir `OwnershipTransferred` (T13) sin volver a leer.
 */
export interface TransferOwnershipResult {
  readonly memberships: readonly Membership[];
  /** `OwnershipTransferred`, con los dos extremos del traspaso (D36). */
  readonly events: readonly IdentityEvent[];
  /** Presente solo cuando la respuesta vino de una clave de idempotencia ya guardada. */
  readonly replayed?: true | undefined;
}

/**
 * Transferencia explicita del ownership (A2, A3, S18, D22).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Un traspaso, no una suma: el owner que transfiere deja de serlo y el destino pasa a serlo en la
 * misma operacion. Asignar el rol `owner` a alguien mas sin que el anterior se baje es otra
 * operacion, y no existe todavia a proposito.
 *
 * Las cuatro condiciones —el actor esta en la compania y es su membresia (A2), el que transfiere es
 * owner **activo**, el que recibe esta **activo** y no es owner todavia— las decide el dominio sobre la
 * coleccion completa: el caso de uso valida el contexto contra la coleccion y `transferOwnership` aplica
 * las reglas del ownership. Aca solo se carga bajo el bloqueo de la compania (D24: la misma carrera que
 * el cupo) y se persisten las dos membresias que cambiaron. Decidir cualquiera de esas reglas con una
 * sola fila dejaria la compania sin owner activo en cuanto dos transferencias se cruzaran.
 */
export class TransferOwnership {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: TransferOwnershipInput,
    audit?: AuditWriter,
    idempotencyStore?: IdempotencyStore,
    users?: UserRepository,
  ): Promise<TransferOwnershipResult> {
    const companyId = new CompanyId(input.companyId);
    const ownerRoleId = new RoleId(input.ownerRoleId);
    const toMembershipId = new MembershipId(input.toMembershipId);
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        const actor = actorReferenceOf(input.actor, companyId);
        const now = clock.now();

        return runIdempotent<TransferOwnershipResult>(
          {
            key: input.idempotencyKey,
            operation: "transferOwnership",
            actorId: actor.userId.value,
            companyId: companyId.value,
            request: {
              companyId: companyId.value,
              ownerRoleId: ownerRoleId.value,
              actorUserId: actor.userId.value,
              actorMembershipId: actor.membershipId.value,
              toMembershipId: toMembershipId.value,
            },
            now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
            store: idempotencyStore,
          },
          async () => {
            await requireActiveCompany(companies, companyId);
            const collection = await loadCompanyMemberships(
              memberships,
              companyId,
              ownerRoleId,
              users,
            );

            requireActorMembership(collection, actor);
            actorUserId = actor.userId.value;
            const target = requireMembership(collection, toMembershipId);

            if (users !== undefined) {
              const targetUser = await users.findById(target.userId);

              if (targetUser === null || !targetUser.isActive) {
                throw OwnershipError.transferTargetNotActive();
              }
            }

            const next = collection.transferOwnership(toMembershipId, actor.membershipId);
            const changed = await persistChangedMemberships(memberships, collection, next);

            await audit?.record(
              AuditEntry.accepted({
                action: "ownership.transferred",
                resourceType: "company",
                resourceId: companyId.value,
                occurredAt: now.getTime(),
                actorUserId,
                companyId: companyId.value,
                correlationId: input.correlationId,
              }),
            );

            return {
              safe: {
                companyId: companyId.value,
                membershipIds: changed.map((membership) => membership.id.value),
              },
              result: {
                memberships: changed,
                events: IdentityEvents.of(
                  IdentityEvents.ownershipTransferred({
                    companyId: companyId.value,
                    fromMembershipId: actor.membershipId.value,
                    toMembershipId: toMembershipId.value,
                    occurredAt: now.getTime(),
                  }),
                ),
              },
            };
          },
          async (stored) => {
            const storedCompanyId = new CompanyId(safeText(stored, "companyId"));
            const membershipIds = safeTextList(stored, "membershipIds");
            const changed: Membership[] = [];

            for (const membershipId of membershipIds) {
              const membership = await memberships.findById(
                storedCompanyId,
                new MembershipId(membershipId),
              );

              if (membership === null) {
                throw IdempotencyError.replayUnavailable("transferOwnership");
              }

              changed.push(membership);
            }

            return { memberships: changed, events: [], replayed: true };
          },
        );
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof OwnershipError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "ownership.transferred",
            resourceType: "company",
            resourceId: companyId.value,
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
