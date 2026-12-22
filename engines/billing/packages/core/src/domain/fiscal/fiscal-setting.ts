import { FISCAL_DOCUMENT_KINDS } from "./fiscal-operation.js";
import type { FiscalDocumentKind } from "./fiscal-operation.js";
import { FiscalError } from "./errors.js";

export interface FiscalSettingProps {
  readonly documentKind: FiscalDocumentKind;
  readonly fiscalRequired: boolean;
}

/** Configuracion fiscal por empresa y tipo de documento; default no requerido. */
export class FiscalSetting {
  readonly documentKind: FiscalDocumentKind;
  readonly fiscalRequired: boolean;

  constructor(props: FiscalSettingProps) {
    if (typeof props !== "object" || props === null) {
      throw FiscalError.invalidSetting("expected an object");
    }
    if (!FISCAL_DOCUMENT_KINDS.includes(props.documentKind)) {
      throw FiscalError.invalidDocumentKind(props.documentKind);
    }
    if (typeof props.fiscalRequired !== "boolean") {
      throw FiscalError.invalidSetting("fiscalRequired must be a boolean");
    }
    this.documentKind = props.documentKind;
    this.fiscalRequired = props.fiscalRequired;
    Object.freeze(this);
  }
}
