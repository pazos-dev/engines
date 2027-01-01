import type { OrderChangeInput } from "../orders/dto.js";

export type SetSecretInput = OrderChangeInput & {
  readonly itemId: string;
  /** PIN, patron o contrasena, tal cual: el motor no lo interpreta. */
  readonly secret: string;
};

export type RemoveSecretInput = OrderChangeInput & { readonly itemId: string };

/** Sin clave idempotente: cada lectura se audita y nada se guarda para repetirla. */
export interface ReadSecretInput {
  readonly orderId: string;
  readonly itemId: string;
}

export interface SecretDto extends ReadSecretInput {
  readonly secret: string;
}
