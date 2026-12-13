import type { Credential } from "../../domain/credential/index.js";
import type { Email, UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";

/**
 * Resultado del alta de un usuario.
 *
 * `emailTaken` no es un error del puerto: el choque contra `user(email_normalizado)` (D35) es un
 * hecho que el repositorio informa, y el caso de uso lo traduce a su propio resultado con nombre.
 * Asi quedan cubiertas las dos carreras —la que el caso de uso ve antes de escribir y la que decide
 * la clave unica— sin que el adaptador conozca el vocabulario de los casos de uso.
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

/**
 * La unidad de trabajo del alta: el limite de transaccion que hace de usuario + credencial un solo
 * hecho (S11).
 *
 * `run` ejecuta `work` adentro de una transaccion y la confirma si `work` termina, o la revierte
 * entera si lanza. Los puertos que se usen adentro tienen que escribir sobre esa misma conexion; eso
 * lo garantiza el adaptador y no este contrato, pero es lo que convierte dos escrituras sueltas en
 * una: un corte en el medio no deja un usuario creado sin contrasena —el estado que hoy no puede
 * entrar y que ningun alta posterior repara—. Declarar la pareja como una unidad de trabajo es una
 * decision estructural y no una nota al pie, porque la alternativa (que el host se acuerde de
 * envolver la llamada) es exactamente el silencio que S11 cierra.
 *
 * `run` no bloquea filas por si sola: el caso de uso que necesite serializar contra otra transaccion
 * (S4, S6) pide su variante bloqueada cuando ese caso exista, sobre esta misma forma. Tampoco
 * reintenta ni elige el aislamiento —reintentar trabajo que ya corrio es del adaptador— y no anida:
 * una llamada adentro de otra escribe en la transaccion que ya esta abierta.
 *
 * El mismo puerto sirve al login de T8: la transaccion que verifica la credencial, emite la sesion y
 * revoca la anterior es una sola, y los puertos que participan de ella son los que el host comparte
 * sobre la misma conexion (S4).
 */
export interface UserUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}
