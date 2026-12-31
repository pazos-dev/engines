import { TextRules } from "../../shared/rules/text.js";
import { MaterialError } from "../errors.js";

/** Identidad de negocio permanente de un hecho material, provista por el host (R6). */
export class MaterialFactId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => MaterialError.invalidId());
    Object.freeze(this);
  }
}
