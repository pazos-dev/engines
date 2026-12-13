import type { Credential } from "../../domain/credential/index.js";
import type { Email, UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";

/**
 * Resultado del alta de un usuario.
 *
 * `emailTaken` no es un error del puerto: el choque contra `user(email_normalizado)` (D35) es un
 * hecho que el repositorio informa, y el caso de uso lo traduce a su propio error con nombre. Asi
 * quedan cubiertas las dos carreras —la que el caso de uso ve antes de escribir y la que decide la
 * clave unica— sin que el adaptador conozca el vocabulario de los errores.
 */
export type UserInsertion =
  { readonly status: "inserted" } | { readonly status: "emailTaken"; readonly user: User };

/**
 * Lectura y alta de usuarios: lo minimo que necesita un caso de uso de identidad.
 *
 * `findByEmail` busca por la forma normalizada del `Email`, que es sobre la que D35 declara el
 * unico: `Ana@Example.COM` y `ana@example.com` son la misma persona, y el adaptador no tiene que
 * normalizar nada porque el valor ya viene normalizado. Un usuario que no existe responde `null` y
 * no es un error.
 *
 * `findById` es la lectura que pide una sesion ya emitida: el token identifica la sesion y no el
 * correo, asi que validarla o rotarla necesita al usuario por id. Tambien responde `null` cuando no
 * hay fila: quien llama decide si eso es un error (un usuario ausente no esta activo).
 *
 * `insert` escribe y responde que paso. Es un alta y no un upsert: reemplazar a alguien que ya
 * existe por la misma direccion convertiria un choque de identidad en un cambio silencioso de dueno.
 */
export interface UserRepository {
  findByEmail(email: Email): Promise<User | null>;

  findById(userId: UserId): Promise<User | null>;

  insert(user: User): Promise<UserInsertion>;
}

/**
 * La credencial de un usuario: una sola por usuario (S8, S21, D38).
 *
 * `findByUserId` es la lectura que necesitan entrar y cambiar la contrasena: en los dos casos el
 * usuario ya esta identificado —por su correo en el login, por su sesion en el cambio— y lo que
 * falta es el hash guardado para que el hasher lo verifique. Sin fila responde `null`; una cuenta
 * sin credencial no puede probar nada y el caso de uso lo trata como un intento fallido.
 *
 * `save` crea o reemplaza esa fila unica. Es lo que necesita el cambio de contrasena de T8 y lo que
 * necesita el login cuando el hash guardado quedo atras y hay que rehacerlo (D38). El adaptador
 * guarda el string tal como lo produjo el hasher junto con el `algorithm` que lo acompana: no
 * hashea, no compara, no interpreta los parametros y no decide si hay que rehashear.
 */
export interface CredentialRepository {
  findByUserId(userId: UserId): Promise<Credential | null>;

  save(credential: Credential): Promise<void>;
}
