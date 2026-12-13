import { Credential } from "../../domain/credential/index.js";
import { Email, UserId } from "../../domain/shared/index.js";
import { User } from "../../domain/user/index.js";
import type { Clock, IdGenerator, PasswordHasher } from "../shared/index.js";
import { RegistrationError } from "./errors.js";
import type { CredentialRepository, UserRepository } from "./ports.js";

/** Lo que pide el host para dar de alta a alguien: la contrasena en texto plano. */
export interface RegisterInput {
  readonly email: string;
  readonly password: string;
}

/**
 * Lo que devuelve el alta.
 *
 * Un objeto propio y no la entidad suelta: los eventos de dominio de T13 (`UserRegistered`) entran
 * aca sin cambiar la firma del caso de uso ni la de quien lo llama.
 */
export interface RegistrationResult {
  readonly user: User;
}

/**
 * Alta de un usuario: la persona, su correo normalizado y su credencial (S5, S8).
 *
 * No hay contenedor de inyeccion (D7): los puertos entran por parametro y los compone el host. El
 * orden importa y es el de la firma del trabajo, no el de la escritura:
 *
 * 1. El `Email` se construye primero, asi que un correo mal formado muere en el dominio y no llega
 *    a ningun puerto.
 * 2. La contrasena se valida sin tocarla: ausente e invalida son dos errores distintos (L13).
 * 3. Se pregunta si el correo ya tiene dueno. Esta consulta no es la garantia —la garantia es el
 *    unico de D35— pero evita pagar el hash y escribir para nada.
 * 4. Se hashea **antes** de escribir: el costo de scrypt no corre adentro de una escritura (L11).
 * 5. Se escribe el usuario y despues su credencial. Si el unico de D35 responde en el medio —dos
 *    altas simultaneas del mismo correo—, el resultado es el mismo error con nombre, no una fila
 *    duplicada.
 *
 * La atomicidad de las dos escrituras no es del core: el adaptador envuelve la llamada en una
 * transaccion y comparte la conexion entre los dos puertos (T14). Sin eso, un corte entre las dos
 * deja un usuario sin credencial que no puede entrar; es un riesgo conocido y anotado, no un
 * silencio.
 */
export class Register {
  private constructor() {}

  static async execute(
    users: UserRepository,
    credentials: CredentialRepository,
    hasher: PasswordHasher,
    ids: IdGenerator,
    clock: Clock,
    input: RegisterInput,
  ): Promise<RegistrationResult> {
    const email = new Email(input.email);
    const password = Register.plainPassword(input.password);

    if ((await users.findByEmail(email)) !== null) {
      throw RegistrationError.emailTaken(email);
    }

    const passwordHash = await hasher.hash(password);

    // El estado va explicito: el alta crea usuarios activos, no deja que el default del agregado
    // decida por la capa de aplicacion.
    const user = new User({ id: new UserId(ids.newId()), email, status: "active" });
    const insertion = await users.insert(user);

    if (insertion.status === "emailTaken") {
      throw RegistrationError.emailTaken(email);
    }

    await credentials.save(
      new Credential({
        userId: user.id,
        passwordHash,
        algorithm: hasher.algorithm,
        updatedAt: clock.now(),
      }),
    );

    return { user };
  }

  /**
   * La contrasena que se va a hashear, sin modificarla.
   *
   * Ausente y presente-pero-invalida son dos errores distintos (L13) y ninguno se arregla solo: no
   * se recorta —un espacio puede ser parte de la contrasena—, no se completa y no se cambia por
   * vacio. La longitud y la fuerza son politica del host; el core solo exige algo que valga la pena
   * hashear.
   */
  private static plainPassword(value: string | undefined): string {
    if (value === undefined) {
      throw RegistrationError.missingPassword();
    }

    if (typeof value !== "string" || value.trim() === "") {
      throw RegistrationError.invalidPassword();
    }

    return value;
  }
}
