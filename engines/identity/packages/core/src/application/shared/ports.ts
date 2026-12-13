import type { CredentialAlgorithm } from "../../domain/credential/index.js";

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
 * `hash` recalcula el hash de un token que llega en un request, para poder buscarlo por igualdad.
 * El contrato que lo hace util: la misma entrada da el mismo string siempre, sea que venga de
 * `issue` o de una llamada suelta, y ese string entra en la forma de hash que exige el dominio.
 *
 * El hash de un token es un digest barato y no `PasswordHasher`: se verifica en cada request, y el
 * costo de scrypt esta pensado para una contrasena que se prueba una vez por login.
 */
export interface TokenGenerator {
  issue(): Promise<IssuedToken>;

  hash(token: string): Promise<string>;
}
