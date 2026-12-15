import type { CredentialAlgorithm } from "../../domain/credential/index.js";
import type { AuditEntry } from "./audit-entry.js";

/**
 * Reloj del host: la unica forma en que el core sabe que hora es.
 *
 * El core no lee el reloj del sistema (AGENTS.md): todo instante que necesita para decidir un
 * vencimiento o para fechar lo que escribe viene por aca. Quien implementa devuelve el instante
 * actual del host y no un valor cacheado, para que dos operaciones seguidas no vean la misma hora
 * por error. Los tests lo mueven sin dormir (L11), asi que `now()` puede devolver un instante fijo.
 *
 * El `Date` que devuelve es del llamador: el core no lo muta, y el host no puede usar el mismo
 * objeto para mover el reloj de nadie.
 */
export interface Clock {
  now(): Date;
}

/**
 * Generador de identificadores del host.
 *
 * Un identificador es opaco para el motor: el core lo envuelve en `UserId`, `SessionId` o el que
 * corresponda y nunca lo interpreta, lo ordena ni lo descompone. El contrato es uno solo: un string
 * no vacio, sin espacios alrededor, distinto en cada llamada mientras el host viva. El formato
 * —uuid, ksuid, secuencia— lo decide la implementacion, no este puerto.
 */
export interface IdGenerator {
  newId(): string;
}

/**
 * Lo que produce `TokenGenerator.issue`: el secreto que se le entrega al portador y el hash que se
 * persiste (D39).
 *
 * Los dos viajan juntos porque tienen que corresponderse: el core guarda el hash y devuelve el
 * crudo al host, que es quien lo pone en una cookie o en un encabezado. Separarlos invitaba a
 * guardar el crudo por error.
 */
export interface IssuedToken {
  /** El token crudo. Se entrega una sola vez y no se guarda en ningun lado. */
  readonly token: string;
  /** El hash del token crudo: esto, y solo esto, se persiste y se busca despues. */
  readonly tokenHash: string;
}

/**
 * Hasher de contrasenas (S8, S21, D38).
 *
 * El core no hashea ni compara: implementarlo aca seria meter `node:crypto` en un paquete que se
 * embebe en hosts que puede que no sean Node. Las condiciones del contrato son estas:
 *
 * - `hash` devuelve un string que **lleva adentro su propio algoritmo y sus parametros**, para que
 *   un hash viejo se reconozca por su formato y se re-hashee en el proximo login (D38).
 * - `verify` compara en **tiempo constante**: lo que tarda no puede delatar cuanto del hash acerto
 *   el intento. Un hash que no reconoce responde `false`; nunca deja pasar el intento por un error.
 * - `decoyHash` produce un hash de la **misma forma y el mismo costo** que uno real, de una
 *   contrasena que nadie conoce. Existe para pagar el costo de `verify` cuando la cuenta no existe
 *   (S15): sin eso, un login contra un correo desconocido contesta en microsegundos y uno contra un
 *   correo real en los 232 ms de scrypt, y esa diferencia es el oraculo de existencia que el login
 *   de T8 cierra. Se verifica contra el decoy, se descarta la respuesta y se devuelve el mismo
 *   error que una contrasena equivocada. No se guarda y no tiene que ser estable entre llamadas: lo
 *   unico que tiene que respetar es el algoritmo y los parametros de `hash` del dia.
 * - `needsRehash` responde si el hash guardado quedo atras respecto de los parametros de hoy. Un
 *   hash ilegible responde `true`: lo que no se puede leer hay que reemplazarlo, no conservarlo.
 *
 * El mismo string que produce `hash` es el que se guarda y el que despues recibe `verify`: el core
 * no lo arma, no lo parte y no lo interpreta.
 */
export interface PasswordHasher {
  /**
   * El algoritmo con el que `hash` produce su string (S21). El caso de uso lo persiste en
   * `Credential.algorithm` en vez de suponerlo, para que la fila diga que lo produjo.
   */
  readonly algorithm: CredentialAlgorithm;

  hash(plainPassword: string): Promise<string>;

  decoyHash(): Promise<string>;

  verify(plainPassword: string, storedHash: string): Promise<boolean>;

  needsRehash(storedHash: string): boolean;
}

/**
 * Emisor de tokens opacos con estado en servidor (D39): sin JWT y sin claims de permisos.
 *
 * `issue` devuelve el par crudo + hash. El crudo se le entrega al portador y **nunca se persiste**;
 * lo que se guarda es el hash, asi que revocar es borrar o marcar una fila y no queda un privilegio
 * vivo adentro de un token firmado.
 *
 * `issue` saca el token de un CSPRNG con **al menos 128 bits de entropia** (S15): es lo unico que
 * separa un token de un identificador adivinable, y un token adivinable no se puede revocar. Por eso
 * el token **no** se deriva del reloj ni de `IdGenerator`: los dos son predecibles por diseno —un
 * contador y una marca de tiempo— y cualquiera que los vea puede reconstruir el token que va a venir.
 *
 * `hash` recalcula el hash de un token que llega en un request, para poder buscarlo por igualdad, y
 * es un **digest rapido de una sola via, de la clase de sha-256** (S15). El contrato que lo hace
 * util: la misma entrada da el mismo string siempre, sea que venga de `issue` o de una llamada
 * suelta, y ese string entra en la forma de hash que exige el dominio. El KDF de contrasenas
 * (scrypt) queda **excluido**: su costo esta pensado para un secreto que una persona elige y se
 * prueba una vez por login, no para un bearer de alta entropia que se verifica en cada request.
 */
export interface TokenGenerator {
  issue(): Promise<IssuedToken>;

  hash(token: string): Promise<string>;
}

/**
 * Auditoria de seguridad del host (D37, T13).
 *
 * Un puerto propio de `identity` y no un mecanismo compartido con los otros motores: compartir eso es
 * una decision de kernel aparte, y por ahora un motor no importa el paquete de otro (AGENTS.md). El
 * core declara la forma de la entrada y **no** la escribe; el host guarda en su tabla
 * `security_audit` —o en la que tenga— con la implementacion que le corresponda.
 *
 * Las dos reglas que el adaptador tiene que honrar, y que no son negociables:
 *
 * 1. **Nunca un secreto.** Ni la contrasena, ni el token, ni el hash de ninguno de los dos, ni el
 *    correo en claro de un acto que tuvo un secreto en la mano. La entrada es un registro que se lee
 *    y se exporta; un secreto adentro de ella es un secreto filtrado. Los eventos de `IdentityEvents`
 *    ya cumplen esa regla, asi que derivar la entrada de un evento es seguro por construccion.
 * 2. **La escribe el host, no el dominio.** El agregado no conoce este puerto, no lo importa y no lo
 *    llama: quien escribe es la implementacion del host, y conviene que sea **en la misma transaccion
 *    que el hecho auditado**, porque un hecho escrito y no auditado es un hecho sin historia. Por eso
 *    la entrada no lleva un `payload` libre ni un campo `metadata`: un campo abierto es donde
 *    terminan los secretos.
 *
 * `record` no devuelve nada: si el host no puede escribir la entrada, la implementacion falla con su
 * propio error y esa falla es la del host, no una decision de negocio del motor.
 */
export interface AuditWriter {
  record(entry: AuditEntry): Promise<void>;
}
