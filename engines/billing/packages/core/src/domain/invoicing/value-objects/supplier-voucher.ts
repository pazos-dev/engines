import { InvoiceError } from "../invoice-errors.js";

export interface SupplierVoucherInput {
  readonly typeCode: string;
  readonly series: string;
  readonly number: string;
}

export interface SupplierVoucherIdentity {
  readonly partyId: string;
  readonly typeCode: string;
  readonly series: string;
  readonly number: string;
}

/** Identificacion original del comprobante de un proveedor, conservada en facturas de compra. */
export class SupplierVoucher {
  readonly typeCode: string;
  readonly series: string;
  readonly number: string;

  constructor(input: unknown) {
    if (typeof input !== "object" || input === null) {
      throw InvoiceError.invalidSupplierVoucher("expected an object");
    }
    const candidate = input as Partial<SupplierVoucherInput>;
    this.typeCode = requireText(candidate.typeCode, "typeCode");
    this.series = requireText(candidate.series, "series");
    this.number = requireText(candidate.number, "number");
    Object.freeze(this);
  }
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidSupplierVoucher(`${field} must be a non-empty string`);
  }
  return value.trim();
}
