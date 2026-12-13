/**
 * Para que se emitio un desafio (D31).
 *
 * Dos propositos, una tabla y ninguna logica compartida: verificar el correo y recuperar la
 * contrasena tienen plazos distintos y casos de uso distintos, pero el objeto que se guarda es el
 * mismo tipo.
 */
export type ChallengePurpose = "verify_email" | "reset_password";

export interface IdentityChallengeProps {
  /**
   * Hash del token opaco que viajo por correo.
   *
   * El token crudo no entra al dominio (D31, D32): lo genera el llamador, lo hashea y manda el
   * correo. Aca solo se guarda el hash.
   */
  readonly tokenHash: string;
  readonly purpose: ChallengePurpose;
  /** Vencimiento que fija el llamador segun el proposito (`VERIFY_EMAIL_TTL_MS`/`RESET_PASSWORD_TTL_MS`). */
  readonly expiresAt: Date;
  /** Cuando se uso. Ausente significa sin usar; presente pero invalido es un error. */
  readonly consumedAt?: Date;
}
