import type { ChallengePurpose, IdentityChallenge } from "../../domain/challenge/index.js";
import type { Credential, LockoutPolicy, LockoutState } from "../../domain/credential/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { UserSettings } from "../../domain/settings/index.js";
import type { CompanyId, Email, UserId } from "../../domain/shared/index.js";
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

  /** Las preferencias guardadas, ya migradas a la version vigente, o `null` si la columna esta nula. */
  findSettings(userId: UserId): Promise<UserSettings | null>;

  insert(user: User): Promise<UserInsertion>;

  update(user: User): Promise<void>;

  /** Persiste el jsonb validado por el value object; la base aplica sus restricciones de dominio. */
  updateSettings(userId: UserId, settings: UserSettings): Promise<void>;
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
 * hashea, no compara, no interpreta los parametros y no decide si hay que rehashear. Tampoco toca
 * las columnas de D34: reiniciar el contador de fuerza bruta es una decision del caso de uso, no un
 * efecto de guardar un hash.
 *
 * `recordFailedAttempt` y `resetLockout` son las dos escrituras de D34 sobre esa misma fila (S4, A5).
 * Son operaciones propias y no un `save` con el estado adentro a proposito: el contador se mueve con
 * **una sola sentencia** —`failed_attempts + 1` y `locked_until` calculado en la base—, asi que dos
 * instancias del backend sumando a la vez no pierden incrementos. Un `save` de la copia leida en el
 * caso de uso seria leer-modificar-escribir, que es exactamente la carrera que S4 pide cerrar.
 */
export interface CredentialRepository {
  findByUserId(userId: UserId): Promise<Credential | null>;

  save(credential: Credential): Promise<void>;

  /**
   * Suma un intento fallido y devuelve el estado que quedo guardado (S4, D34).
   *
   * El id es el del usuario porque `user_id` es la clave primaria de `credential`: una credencial por
   * usuario. `now` y `policy` vienen del caso de uso —el adaptador no lee el reloj ni decide la
   * formula— y la sentencia incrementaliza el contador, fija `locked_until` cuando los intentos
   * llegan al umbral y **no** lo extiende si ya hay un bloqueo vigente. La formula es la de
   * `LockoutRules`; el adaptador la escribe en SQL y devuelve el instante que la base guardo, que es
   * el que vale entre instancias.
   *
   * Una credencial que ya no esta es una fila que desaparecio despues de leerla: el adaptador falla
   * en vez de inventar una fila nueva, porque un contador de fuerza bruta sobre una credencial que no
   * existe no protege nada.
   */
  recordFailedAttempt(userId: UserId, now: Date, policy: LockoutPolicy): Promise<LockoutState>;

  /**
   * Borra el contador y el bloqueo de una credencial (S4, D34).
   *
   * Es lo que corre un login exitoso, y solo cuando la credencial tenia algo que reiniciar. No es un
   * `delete`: la fila queda y los intentos vuelven a cero. Reiniciar algo que ya esta en cero no es
   * un error, porque no hay ningun hecho que se haya perdido.
   */
  resetLockout(userId: UserId): Promise<void>;
}

/**
 * La membresia que el login exige antes de emitir la sesion (S14).
 *
 * El host elige **en que** compania se entra —es la que la persona selecciono en la pantalla—, pero
 * no puede dar fe de la pertenencia: eso es un hecho guardado. Mientras el login confio en la
 * palabra del host, cualquiera con una contrasena valida emitia una sesion para una compania de la
 * que no era miembro, y la sesion lleva la compania adentro (S2).
 *
 * `findByUserAndCompany` devuelve la membresia **con su estado**, sin filtrar por activa: una
 * membresia suspendida es una fila que existe y que el caso de uso tiene que rechazar, no una fila
 * ausente. Sin fila responde `null`, que tampoco es un error: quien llama decide que significa. La
 * pareja `(companyId, userId)` es la del indice de D16.
 */
export interface MembershipReader {
  findByUserAndCompany(companyId: CompanyId, userId: UserId): Promise<Membership | null>;
}

/**
 * La unidad de trabajo de los casos de uso de identidad: el limite de transaccion que hace de un
 * conjunto de escrituras un solo hecho (S11, S4).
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
 * pide `runLocked` (S4), que es la misma transaccion con la fila del usuario tomada. Tampoco
 * reintenta ni elige el aislamiento —reintentar trabajo que ya corrio es del adaptador— y no anida:
 * una llamada adentro de otra escribe en la transaccion que ya esta abierta.
 *
 * El mismo puerto sirve al login: la transaccion que comprueba la credencial, revoca la sesion
 * anterior y emite la nueva es una sola, y los puertos que participan de ella son los que el host
 * comparte sobre la misma conexion (S4).
 */
export interface UserUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;

  /**
   * La misma unidad de trabajo, con las filas de compania (en orden estable de id) tomadas antes
   * que la del usuario (T23, A13). Es el orden company -> user que evita deadlocks con las
   * mutaciones de compania y permite que una operacion de usuario serialice contra ellas.
   *
   * El adaptador abre una transaccion, toma `FOR NO KEY UPDATE` sobre cada compania ordenada y
   * recien entonces sobre el usuario. Si el puerto no ofrece esta variante, el caso de uso cae a
   * `runLocked` y conserva su comportamiento basico.
   */
  runLockedWithCompanies?<T>(
    userId: UserId,
    companyIds: readonly CompanyId[],
    work: () => Promise<T>,
  ): Promise<T>;

  /**
   * La misma unidad de trabajo, con la fila del usuario tomada hasta que `work` termine (S4, S6).
   *
   * El bloqueo es de la fila —`FOR NO KEY UPDATE` sobre `user(id)` en el adaptador (T22), no un mutex
   * del proceso—, asi que serializa contra cualquier otra transaccion que pida la misma fila, venga
   * del proceso que venga. La fuerza compatible con el `FOR KEY SHARE` de las FK de auditoria evita el
   * deadlock 40P01 con las mutaciones de compania. Un login que emite la sesion unica del usuario y una baja que lo suspende no
   * pueden intercalarse a la mitad.
   *
   * El bloqueo **no** vuelve fresca la lectura que se hizo afuera: lo unico que garantiza es que nada
   * cambia mientras `work` corre. Por eso `work` tiene que releer lo que va a escribir y decidir con
   * esa lectura; la copia que traia de antes es una copia vieja con otro estado posible.
   *
   * Adentro de `work` no corre scrypt (L11): el costo del KDF se paga antes de pedir el bloqueo, y el
   * bloqueo no es un lugar donde esperar 232 ms.
   */
  runLocked<T>(userId: UserId, work: () => Promise<T>): Promise<T>;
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
 * `consumeOnce` reclama el desafio en una sola escritura condicionada por hash, proposito, estado y
 * vencimiento. Devuelve el registro ya consumido si la base gano la carrera, o `null` si no existe,
 * ya fue consumido o vencio. El adaptador hace el `UPDATE ... WHERE` y el caso de uso no reconstruye
 * la garantia con una lectura separada.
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

  consumeOnce(
    tokenHash: string,
    purpose: ChallengePurpose,
    now: Date,
  ): Promise<IdentityChallengeRecord | null>;

  deleteByUserAndPurpose(userId: UserId, purpose: ChallengePurpose): Promise<void>;
}

/**
 * La unidad de trabajo por usuario (S7, D33, L33), sin SQL adentro.
 *
 * Existe por la misma razon que `CompanyUnitOfWork` existe para el cupo: "lee la sesion viva, revocala
 * y escribe la nueva" son tres llamadas, y una transaccion sola **no serializa**. Dos logins del mismo
 * usuario a la vez leen los dos la misma sesion vieja, los dos la revocan y los dos insertan: el unico
 * parcial de `session` —`(user_id) where revoked_at is null and closed_at is null`— rechaza al segundo
 * con un `23505` crudo, que el core no puede traducir a nada util y el usuario ve como un error del
 * servidor.
 *
 * Lo que serializa es este adaptador tomando
 * `SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE` **antes** del trabajo, igual que D16 lo hace
 * con la fila de la compania. Esa fuerza (T22) serializa escritores sin chocar con el `FOR KEY SHARE`
 * de las FK de auditoria que antes cerraban el ciclo usuario -> compania -> usuario (40P01). El que llega segundo espera a que el primero commitee, y cuando entra ya ve la
 * sesion que el primero dejo: la revoca normalmente y su alta pasa. El resultado es el de S7 —una sola
 * viva, la ultima— sin un solo `catch` sobre el error del unico.
 *
 * `runLocked` es atomicidad **mas** el bloqueo del usuario, y el trabajo corre entero adentro: la lectura
 * de la viva, la revocacion, el barrido de la que vencio y el alta. Un usuario sin fila falla en vez de
 * correr sin bloqueo, porque un `FOR NO KEY UPDATE` que no bloqueo nada es peor que un error.
 *
 * No hay `run` sin bloqueo a proposito: el unico uso de este puerto es el login, y ofrecer la variante sin
 * serializar es ofrecer la carrera. El bloqueo es **por usuario** y no global: dos personas distintas
 * entrando a la vez no se esperan (D24 es por inquilino y esto es por persona).
 */
export interface UserUnitOfWork {
  runLocked<T>(userId: UserId, work: () => Promise<T>): Promise<T>;
}
