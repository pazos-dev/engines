import { Decimal } from "@pazos-dev/money";

import type { PurchaseTaxTreatment } from "../calculation/index.js";
import { ValidityWindow } from "../shared/index.js";
import { TaxDefinitionError } from "./errors.js";

export interface TaxDefinitionProps {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
  readonly validFrom: Date;
  readonly validUntil?: Date | null | undefined;
  readonly version: number;
}

/** Definicion tributaria versionada y aislada por empresa; una fila es un snapshot inmutable. */
export class TaxDefinition {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly rate: Decimal;
  readonly purchaseTreatment: PurchaseTaxTreatment;
  readonly validFrom: Date;
  readonly validUntil: Date | null;
  readonly version: number;

  constructor(props: TaxDefinitionProps) {
    if (typeof props !== "object" || props === null) {
      throw TaxDefinitionError.invalidId();
    }
    const id = requireText(props.id, TaxDefinitionError.invalidId);
    const code = requireText(props.code, TaxDefinitionError.invalidCode);
    const name = requireText(props.name, TaxDefinitionError.invalidName);
    if (!(props.rate instanceof Decimal)) {
      throw TaxDefinitionError.invalidRate();
    }
    if (props.rate.compare(Decimal.fromDecimal("0")) < 0) {
      throw TaxDefinitionError.invalidRate();
    }
    if (props.purchaseTreatment !== "credit" && props.purchaseTreatment !== "cost") {
      throw TaxDefinitionError.invalidTreatment();
    }
    if (
      typeof props.version !== "number" ||
      !Number.isInteger(props.version) ||
      props.version < 1
    ) {
      throw TaxDefinitionError.invalidVersion();
    }
    const validity = new ValidityWindow({
      validFrom: props.validFrom,
      validUntil: props.validUntil ?? null,
    });

    this.id = id;
    this.code = code;
    this.name = name;
    this.rate = props.rate;
    this.purchaseTreatment = props.purchaseTreatment;
    this.validFrom = validity.validFrom;
    this.validUntil = validity.validUntil;
    this.version = props.version;
    Object.freeze(this);
  }
}

function requireText(value: unknown, create: () => TaxDefinitionError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}
