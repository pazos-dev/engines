import type { ChallengePurpose, IdentityChallenge } from "../../domain/challenge/index.js";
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
 *
 * `update` reemplaza un usuario **ya guardado** con el mismo `id`, que es la escritura de las
 * transiciones que devuelve el agregado: hoy la verificacion de correo (T9). Tampoco es un alta, un
 * id que no esta no se crea, porque cambiar el estado de alguien que no existe es un hecho que nunca
 * ocurrio. El adaptador lo resuelve con un `UPDATE ... WHERE id = $1` y lo reporta como error de
 * invariante si no toco ninguna fila.
 */
export interface UserRepository {
  findByEmail(email: Email): Promise<User | null>;

  findById(userId: UserId): Promise<User | null>;

  insert(user: User): Promise<UserInsertion>;

  update(user: User): Promise<void>;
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

/**
 * Un desafio guardado junto con el usuario al que pertenece.
 *
 * `IdentityChallenge` no lleva `userId`: el agregado es el token, su proposito y su estado, y para
 * quien se emitio es una relacion de la tabla. El puerto devuelve el par porque el caso de uso
 * necesita las dos cosas —consumir el desafio y verificar o resetear al usuario— y una segunda
 * lectura solo para averiguar el dueno seria una consulta de mas (L11).
 */
export interface IdentityChallengeRecord {
  readonly userId: UserId;
  readonly challenge: IdentityChallenge;
}

/**
 * Los desafios de identidad (D31): un solo uso, con proposito, guardados por el hash de su token.
 *
 * `findByTokenHash` busca por hash **y** proposito. La misma tabla guarda verificaciones y resets, y
 * un token de recuperacion presentado como verificacion de correo no tiene que encontrar nada: el
 * proposito filtra en el adaptador y el agregado lo vuelve a exigir al consumir. Devuelve la fila
 * tal como esta —consumida o vencida incluidas— porque quien decide si todavia sirve es el agregado,
 * que es el que tiene la regla del borde del tiempo y la del consumo unico. Sin fila responde
 * `null`, que no es un error. El token crudo no llega nunca aca: llega su hash, asi que una base
 * filtrada no entrega enlaces usables.
 *
 * `insert` guarda un desafio recien emitido.
 *
 * `markConsumed` persiste el consumo que el agregado ya decidio: recibe el registro con su
 * `consumedAt` puesto y el adaptador lo escribe con un `UPDATE` por hash y proposito. No decide
 * nada; marcar consumido un desafio que no lo esta seria inventar un hecho.
 *
 * `deleteByUserAndPurpose` borra **todos** los desafios del usuario para ese proposito —consumidos o
 * no— cuando se emite uno nuevo. Es la regla que impide acumular enlaces de recuperacion vivos: con
 * dos vivos, el usuario que consumio uno no sabe cual de los dos sigue sirviendo, y quien tenga el
 * otro conserva una llave. El borrado no pierde historia que sirva: un desafio consumido ya no
 * concede nada.
 */
export interface IdentityChallengeRepository {
  findByTokenHash(
    tokenHash: string,
    purpose: ChallengePurpose,
  ): Promise<IdentityChallengeRecord | null>;

  insert(record: IdentityChallengeRecord): Promise<void>;

  markConsumed(record: IdentityChallengeRecord): Promise<void>;

  deleteByUserAndPurpose(userId: UserId, purpose: ChallengePurpose): Promise<void>;
}
