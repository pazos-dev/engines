// Misma cota que la forma de hash secreto del core (32..512): una contrasena que no entra en esa
// forma tampoco tiene por que pagar un KDF.
export const MAX_PASSWORD_LENGTH = 512;

// Cuatro derivaciones concurrentes son 128 MB con los parametros por defecto (32 MB cada una).
// El resto espera en cola en vez de saturar el threadpool de libuv.
export const DEFAULT_MAX_CONCURRENCY = 4;
