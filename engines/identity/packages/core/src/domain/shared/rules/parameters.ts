/**
 * Los numeros que D13 dejo abiertos y que **T7** fija. Un solo lugar: los usan `Credential`,
 * `Session` e `IdentityChallenge` del dominio y los casos de uso de T8/T9.
 *
 * Ninguno es una decision de negocio: son costos medidos y plazos de seguridad.
 */

/**
 * Parametros de scrypt medidos antes de fijarlos (S8, S21, D38): **232 ms y 32 MB** de memoria por
 * hash en la maquina donde se decidio. Subirlos es cambiar este objeto, no migrar la base: los
 * parametros viajan adentro del string que produce el hasher (T8), asi que un hash viejo se reconoce
 * por su propio formato y se re-hashea en el proximo login.
 */
export const SCRYPT_PARAMETERS = Object.freeze({ N: 32768, r: 8, p: 1, keyLength: 64 });

/** Ventana de una sesion recien emitida o recien rotada (S1, S7, D39): 12 horas. */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Tope absoluto de una cadena de sesiones, contado desde su primera emision (S7, D13): 7 dias.
 * Rotar corre el vencimiento hacia adelante pero nunca pasa este instante; pasado el tope hay que
 * volver a entrar.
 *
 * Lo enforcementa el agregado (S16): `Session.open` lo deriva, el constructor rechaza una cadena mas
 * larga y `Session.rehydrate` es la unica puerta que lo saltea, porque es la de una fila guardada.
 */
export const SESSION_MAX_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Vida de una invitacion: 7 dias. No lo usa el dominio —`Invitation` recibe `expiresAt` del
 * llamador (T5, L17)— y queda como el numero de referencia que T12 va a pasar.
 */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Vida de un desafio de verificacion de correo (D31): 24 horas. */
export const VERIFY_EMAIL_TTL_MS = 24 * 60 * 60 * 1000;

/** Vida de un desafio de recuperacion de contrasena (D31): 30 minutos, no 24 horas. */
export const RESET_PASSWORD_TTL_MS = 30 * 60 * 1000;
