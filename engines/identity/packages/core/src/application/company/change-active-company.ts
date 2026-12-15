import { Session } from "../../domain/session/index.js";
import type { SessionView } from "../../domain/session/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import type { UserRepository } from "../identity/index.js";
import { requireActiveUser, requireLiveSession, SessionValidationError } from "../session/index.js";
import type { SessionRepository } from "../session/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, TokenGenerator } from "../shared/index.js";
import { ActiveCompanyError } from "./errors.js";
import type { CompanyRepository, CompanyUnitOfWork, MembershipRepository } from "./ports.js";

/** Lo que trae el request: el token de la sesion y la compania a la que quiere pasar. */
export interface ChangeActiveCompanyInput {
  readonly token: string;
  readonly companyId: string;
  readonly correlationId?: string | undefined;
}

/**
 * La sesion con la compania activa nueva.
 *
 * Es la misma sesion y no una nueva: por eso el resultado trae la sesion movida y no un token. El
 * portador sigue con el secreto que ya tenia.
 */
export interface ActiveCompanyChangeResult {
  readonly session: SessionView;
}

/**
 * Cambiar la compania activa de una sesion (S2).
 *
 * Una persona puede estar en varias companias y cada sesion trabaja en una sola (D3). Cambiar de
 * compania es mover **esa** sesion, no abrir otra: el id, el hash del token y los dos plazos —la
 * ventana de 12 horas y el tope absoluto de 7 dias— quedan exactamente igual, y lo unico que cambia es
 * `companyId`. Si emitiera un token nuevo, el tope absoluto de la cadena se reiniciaria en cada cambio
 * de compania, que es una sesion eterna con pasos extra.
 *
 * El orden de los desenlaces es el de la seguridad:
 *
 * 1. La sesion se valida con `ValidateSession`, que es la misma guarda de todo request: token
 *    desconocido, revocado, vencido o de un usuario que dejo de estar activo se rechazan con el
 *    vocabulario de siempre. Se reusa en vez de reimplementarlo: dos copias del orden de esos
 *    desenlaces son dos oportunidades de escribirlo mal.
 * 2. Se leen la compania destino y la membresia del usuario en ella. Las dos lecturas van **siempre**,
 *    y el desenlace es un solo error para todos los casos —compania que no existe, compania archivada,
 *    membresia ausente, suspendida o dada de baja—: separarlos le contaria a quien prueba
 *    identificadores que companias existen y en cual estuvo el usuario (L21, misma regla que el login).
 * 3. Antes de mover nada se exige que la membresia este **activa** y la compania **activa**. Una
 *    membresia suspendida sigue ocupando cupo (S20) pero no da acceso, y una compania archivada no es
 *    un lugar donde trabajar; sin este chequeo, suspender a alguien o archivar una compania no lo sacaria
 *    de ella hasta que venciera su sesion (L15: quien opera tiene que estar activo).
 * 4. Recien entonces se escribe la sesion movida.
 *
 * La revalidacion de compania y membresia y la escritura de la sesion corren dentro de la unidad de
 * trabajo bloqueada de la compania destino (A4, S3). Sin ese lock, una suspension de membresia o de
 * compania simultanea podria leer un estado activo, suspender y revocar sesiones, y despues esta
 * request mover la sesion ya revocada como si nada: el lock serializa los dos hechos y el segundo
 * decide contra lo que dejo el primero.
 */
export class ChangeActiveCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    memberships: MembershipRepository,
    sessions: SessionRepository,
    users: UserRepository,
    unitOfWork: CompanyUnitOfWork,
    tokens: TokenGenerator,
    clock: Clock,
    input: ChangeActiveCompanyInput,
    audit?: AuditWriter,
  ): Promise<ActiveCompanyChangeResult> {
    const { session } = await requireLiveSession(sessions, tokens, clock, input.token);
    await requireActiveUser(users, session);
    const companyId = new CompanyId(input.companyId);
    let deniedCompanyId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        const company = await companies.findById(companyId);
        deniedCompanyId = company?.id.value;
        const membership = await memberships.findByCompanyAndUser(companyId, session.userId);

        if (company === null || !company.isActive || membership === null || !membership.isActive) {
          throw ActiveCompanyError.notAvailable();
        }

        const moved = sessionInCompany(session, companyId);
        const now = clock.now();
        const applied = await sessions.moveCompany(session.id, session.tokenHash, companyId, now);
        if (!applied) {
          throw SessionValidationError.staleSession();
        }

        await audit?.record(
          AuditEntry.accepted({
            action: "company.changed",
            resourceType: "session",
            resourceId: session.id.value,
            occurredAt: now.getTime(),
            actorUserId: session.userId.value,
            companyId: companyId.value,
            changes: [
              {
                field: "companyId",
                from: session.companyId.value,
                to: companyId.value,
              },
            ],
            correlationId: input.correlationId,
          }),
        );

        return { session: moved.toView() };
      });
    } catch (error) {
      if (error instanceof ActiveCompanyError || error instanceof SessionValidationError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "company.changed",
            resourceType: "session",
            resourceId: session.id.value,
            occurredAt: clock.now().getTime(),
            actorUserId: session.userId.value,
            companyId: deniedCompanyId,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}

/**
 * La misma sesion en otra compania.
 *
 * `Session` es inmutable, asi que mover la compania es construir la sesion con todos sus campos y la
 * compania nueva. `revokedAt` no se copia: la sesion que llega esta viva —`requireLiveSession` rechaza
 * revocadas y vencidas— y dejar el campo ausente es lo mismo que estaba. Copiarlo seria escribir un
 * dato que no cambio; omitirlo en una sesion revocada seria resucitarla, y por eso el caso de uso nunca
 * llega ahi con una.
 */
function sessionInCompany(session: Session, companyId: CompanyId): Session {
  return new Session({
    id: session.id,
    userId: session.userId,
    companyId,
    tokenHash: session.tokenHash,
    issuedAt: session.issuedAt,
    expiresAt: session.expiresAt,
    absoluteExpiresAt: session.absoluteExpiresAt,
    ...(session.deviceLabel === undefined ? {} : { deviceLabel: session.deviceLabel }),
  });
}
