import { IdentityChallenge } from "../../domain/challenge/index.js";
import { Email, RESET_PASSWORD_TTL_MS } from "../../domain/shared/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock, TokenGenerator } from "../shared/index.js";
import type { IdentityChallengeRepository, UserRepository, UserUnitOfWork } from "./ports.js";

/** Lo que manda el host: el correo de quien dice haber olvidado su contrasena. */
export interface RequestPasswordResetInput {
  readonly email: string;
  readonly correlationId?: string | undefined;
}

/**
 * Lo que devuelve el pedido: el token crudo para que el host lo mande, o `null` si no hay nada que
 * mandar (D32).
 *
 * El campo esta siempre, con `null` cuando no hay token, para que la forma de la respuesta sea la
 * misma en los dos desenlaces. `null` y no una propiedad ausente porque un objeto sin la clave se
 * distingue de uno con ella en cualquier serializacion.
 */
export interface PasswordResetRequestResult {
  readonly token: string | null;
}

/**
 * Pedir un enlace de recuperacion de contrasena (D31, D32, T23/JD-B-004).
 *
 * **La regla que corta la enumeracion de cuentas**: una cuenta que existe y esta activa emite un
 * desafio y devuelve el token; una cuenta que no existe, que esta suspendida o que fue dada de baja
 * devuelve la misma forma, sin token, y no escribe nada. Por eso tambien se emite un token de
 * relleno en el camino sin cuenta.
 *
 * Un unico desafio vivo por usuario (D31): el borrado de los anteriores y la insercion del nuevo
 * corren en la misma unidad de trabajo bloqueada por usuario, asi que dos pedidos concurrentes no
 * dejan dos enlaces vivos. El estado del usuario se relee adentro del bloqueo para no emitir un
 * enlace a una cuenta que se suspendio mientras esperaba.
 */
export class RequestPasswordReset {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    challenges: IdentityChallengeRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: RequestPasswordResetInput,
    audit?: AuditWriter,
  ): Promise<PasswordResetRequestResult>;
  static async execute(
    users: UserRepository,
    challenges: IdentityChallengeRepository,
    tokens: TokenGenerator,
    clock: Clock,
    input: RequestPasswordResetInput,
    audit?: AuditWriter,
    unitOfWork?: UserUnitOfWork,
  ): Promise<PasswordResetRequestResult>;
  static async execute(...args: readonly unknown[]): Promise<PasswordResetRequestResult> {
    const resolved = resolveArguments(args);
    const { unitOfWork, users, challenges, tokens, clock, input, audit } = resolved;
    const email = new Email(input.email);

    const user = await users.findByEmail(email);

    if (user === null || !user.isActive) {
      // Token de relleno: se descarta, para que este camino cueste lo mismo que el otro.
      await tokens.issue();

      return { token: null };
    }

    const issued = await tokens.issue();
    const persist = async (): Promise<PasswordResetRequestResult> => {
      const current = await users.findById(user.id);

      if (current === null || !current.isActive) {
        return { token: null };
      }

      const now = clock.now();
      const challenge = new IdentityChallenge({
        tokenHash: issued.tokenHash,
        purpose: "reset_password",
        expiresAt: new Date(now.getTime() + RESET_PASSWORD_TTL_MS),
      });

      await challenges.deleteByUserAndPurpose(current.id, "reset_password");
      await challenges.insert({ userId: current.id, challenge });

      await audit?.record(
        AuditEntry.accepted({
          action: "password.reset_requested",
          resourceType: "user",
          resourceId: current.id.value,
          occurredAt: now.getTime(),
          actorUserId: current.id.value,
          correlationId: input.correlationId,
        }),
      );

      return { token: issued.token };
    };

    return unitOfWork === undefined ? persist() : unitOfWork.runLocked(user.id, persist);
  }
}

interface ResolvedArguments {
  readonly unitOfWork: UserUnitOfWork | undefined;
  readonly users: UserRepository;
  readonly challenges: IdentityChallengeRepository;
  readonly tokens: TokenGenerator;
  readonly clock: Clock;
  readonly input: RequestPasswordResetInput;
  readonly audit: AuditWriter | undefined;
}

function resolveArguments(args: readonly unknown[]): ResolvedArguments {
  if (isUnitOfWork(args[0])) {
    return {
      unitOfWork: args[0],
      users: args[1] as UserRepository,
      challenges: args[2] as IdentityChallengeRepository,
      tokens: args[3] as TokenGenerator,
      clock: args[4] as Clock,
      input: args[5] as RequestPasswordResetInput,
      audit: args[6] as AuditWriter | undefined,
    };
  }

  let unitOfWork: UserUnitOfWork | undefined;
  let audit: AuditWriter | undefined;

  for (const value of args.slice(5)) {
    if (isUnitOfWork(value)) {
      unitOfWork = value;
    } else if (isAuditWriter(value)) {
      audit = value;
    }
  }

  return {
    unitOfWork,
    users: args[0] as UserRepository,
    challenges: args[1] as IdentityChallengeRepository,
    tokens: args[2] as TokenGenerator,
    clock: args[3] as Clock,
    input: args[4] as RequestPasswordResetInput,
    audit,
  };
}

function isUnitOfWork(value: unknown): value is UserUnitOfWork {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { runLocked?: unknown }).runLocked === "function"
  );
}

function isAuditWriter(value: unknown): value is AuditWriter {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { record?: unknown }).record === "function"
  );
}
