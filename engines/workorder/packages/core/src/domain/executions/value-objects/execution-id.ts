import { TextRules } from "../../shared/rules/text.js";
import { ExecutionError } from "../errors.js";

/** Identidad de negocio permanente de una ejecucion, provista por el host (R4). */
export class ExecutionId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => ExecutionError.invalidId());
    Object.freeze(this);
  }
}
