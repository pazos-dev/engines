import { CustomerError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

export interface CustomerDto {
  readonly partyId: string;
  readonly snapshot: { readonly name: string; readonly attributes?: Record<string, string> };
}

/** Cliente de Party como id opaco mas la foto de sus datos al recibir el trabajo. */
export class Customer {
  readonly partyId: string;
  readonly snapshot: {
    readonly name: string;
    readonly attributes: Readonly<Record<string, string>>;
  };

  constructor(dto: CustomerDto) {
    const invalid = () => CustomerError.invalid();
    this.partyId = TextRules.requireText(dto?.partyId, invalid);
    this.snapshot = Object.freeze({
      name: TextRules.requireText(dto.snapshot?.name, invalid),
      attributes: TextRules.requireAttributes(dto.snapshot.attributes ?? {}, invalid),
    });
    Object.freeze(this);
  }
}
