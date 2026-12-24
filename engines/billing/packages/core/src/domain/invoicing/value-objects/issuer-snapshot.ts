import { InvoiceError } from "../invoice-errors.js";

export type IssuerSnapshotValue = Readonly<Record<string, unknown>>;

/** Snapshot fiscal/comercial opaco entregado por el host, copiado y congelado en profundidad. */
export class IssuerSnapshot {
  readonly value: IssuerSnapshotValue;

  constructor(input: unknown) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw InvoiceError.invalidIssuerSnapshot();
    }
    const cloned = cloneValue(input);
    if (typeof cloned !== "object" || cloned === null || Array.isArray(cloned)) {
      throw InvoiceError.invalidIssuerSnapshot();
    }
    this.value = cloned as IssuerSnapshotValue;
    Object.freeze(this);
  }
}

function cloneValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw InvoiceError.invalidIssuerSnapshot();
    }
    return value;
  }
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => cloneValue(entry)));
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw InvoiceError.invalidIssuerSnapshot();
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw InvoiceError.invalidIssuerSnapshot();
      }
      result[key] = cloneValue(entry);
    }
    return Object.freeze(result);
  }
  throw InvoiceError.invalidIssuerSnapshot();
}
