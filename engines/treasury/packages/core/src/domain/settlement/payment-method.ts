/** Catalogo cerrado de medios de pago y cobro (DT1). */
export const PAYMENT_METHODS = Object.freeze([
  "cash",
  "transfer",
  "card",
  "check",
  "other",
] as const);

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return PAYMENT_METHODS.some((method) => method === value);
}
