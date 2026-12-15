import { Credential } from "../../domain/credential/index.js";
import { IdentityChallenge } from "../../domain/challenge/index.js";
import { Email, UserId, VERIFY_EMAIL_TTL_MS } from "../../domain/shared/index.js";
import { User } from "../../domain/user/index.js";
import { IdentityEvents } from "../shared/index.js";
import type {
  Clock,
  IdentityEvent,
  IdGenerator,
  PasswordHasher,
  TokenGenerator,
} from "../shared/index.js";
import { RegistrationError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type {
  CredentialRepository,
  IdentityChallengeRepository,
  UserRepository,
  UserUnitOfWork,
} from "./ports.js";

/** Lo que pide el host para dar de alta a alguien: la contrasena en texto plano. */
export interface RegisterInput {
  readonly email: string;
  readonly password: string;
}

/**
 * Lo que devuelve el alta: un hecho, no un error (S12).
 *
 * `alreadyRegistered` no lleva ni el usuario ni el correo que lo provoco. El motor dice que no hay
 * alta nueva; **que se le cuenta a quien pregunto lo decide el host**, que es el unico que conoce el
 * canal. Asi el alta deja de ser un oraculo de existencia sin que el motor mienta: el mismo
 * resultado cubre el correo con dueno y la carrera que decide la clave unica, y el host responde lo
 * mismo en los dos casos (la doctrina que `RequestPasswordReset` formaliza en T9).
 *
 * `registered` lleva un objeto propio y no la entidad suelta: los eventos de dominio de T13
 * (`UserRegistered`) entran aca sin cambiar la firma del caso de uso ni la de quien lo llama. El
 * token crudo de verificacion solo sale por este resultado para que el host lo transporte; nunca se
 * guarda ni se envia desde el core.
 */
export type RegistrationResult =
  | {
      readonly status: "registered";
      readonly user: User;
      readonly verificationToken: string;
      readonly events: readonly IdentityEvent[];
    }
  | { readonly status: "alreadyRegistered" };

/**
 * Alta de un usuario: la persona, su correo normalizado y su credencial (S5, S8).
 *
 * No hay contenedor de inyeccion (D7): los puertos entran por parametro y los compone el host. El
 * orden importa y es el de la firma del trabajo, no el de la escritura:
 *
 * 1. El `Email` se construye primero, asi que un correo mal formado muere en el dominio y no llega
 *    a ningun puerto.
 * 2. La contrasena se valida sin tocarla: ausente e invalida son dos errores distintos (L13).
 * 3. Se hashea **antes** de preguntar si el correo ya tiene dueno. El orden es el contrato (S12):
 *    hashear despues dejaria que el tiempo total de la respuesta conteste la pregunta que el
 *    resultado ya no contesta, y un oraculo por reloj es tan util como uno por error. Tambien deja
 *    el costo de scrypt afuera de la transaccion (L11).
 * 4. La consulta de existencia y las tres escrituras corren adentro de **una** unidad de trabajo: el
 *    chequeo, el usuario, la credencial y el challenge de verificacion son una sola operacion.
 * 5. El usuario, su credencial y el challenge `verify_email` se escriben juntos. Un corte en el medio
 *    revierte la transaccion entera; el token crudo solo se devuelve despues de insertar el hash.
 *
 * Idempotencia de S7/D43: **no se cablea aca a proposito**. El pedido trae la contrasena en texto
 * plano, asi que una huella determinista del payload guardaria un derivado sin sal de la contrasena
 * en la tabla de idempotencia (o exigiria un digest con clave que el motor no tiene); ademas un alta
 * repetida ya se colapsa al unico de correo y responde `alreadyRegistered`. Queda documentado como
 * diferido hasta que exista un puerto de huella con clave del host.
 */
export class Register {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    credentials: CredentialRepository,
    challenges: IdentityChallengeRepository,
    hasher: PasswordHasher,
    ids: IdGenerator,
    tokens: TokenGenerator,
    clock: Clock,
    input: RegisterInput,
  ): Promise<RegistrationResult> {
    const email = new Email(input.email);
    const password = requirePlainPassword(input.password, {
      missing: () => RegistrationError.missingPassword(),
      invalid: () => RegistrationError.invalidPassword(),
      tooLong: () => RegistrationError.passwordTooLong(),
    });

    // Fuera de la unidad de trabajo y antes de mirar si el correo existe: el costo es el mismo para
    // un correo libre que para uno tomado (S12), y scrypt no corre adentro de una transaccion (L11).
    const passwordHash = await hasher.hash(password);

    return unitOfWork.run<RegistrationResult>(async () => {
      if ((await users.findByEmail(email)) !== null) {
        return { status: "alreadyRegistered" };
      }

      // El estado va explicito: el alta crea usuarios activos, no deja que el default del agregado
      // decida por la capa de aplicacion.
      const user = new User({ id: new UserId(ids.newId()), email, status: "active" });
      const insertion = await users.insert(user);

      if (insertion.status === "emailTaken") {
        return { status: "alreadyRegistered" };
      }

      const issued = await tokens.issue();
      const now = clock.now();
      await credentials.save(
        new Credential({
          userId: user.id,
          passwordHash,
          algorithm: hasher.algorithm,
          updatedAt: now,
        }),
      );
      await challenges.insert({
        userId: user.id,
        challenge: new IdentityChallenge({
          tokenHash: issued.tokenHash,
          purpose: "verify_email",
          expiresAt: new Date(now.getTime() + VERIFY_EMAIL_TTL_MS),
        }),
      });

      return {
        status: "registered",
        user,
        verificationToken: issued.token,
        events: IdentityEvents.of(
          IdentityEvents.userRegistered({ userId: user.id.value, occurredAt: now.getTime() }),
        ),
      };
    });
  }
}
