/** Vida de una clave de idempotencia: 24 horas. La limpieza por lotes es del host (T14). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
