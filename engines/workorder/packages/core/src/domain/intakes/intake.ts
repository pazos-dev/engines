import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { Customer } from "../shared/value-objects/customer.js";
import type { CreateIntakeDto } from "./dto.js";
import { IntakeError } from "./errors.js";
import { IntakeId } from "./value-objects/intake-id.js";

/** Ingreso: agrupa las ordenes recibidas juntas de un mismo cliente; cada cosa puede ser una orden. */
export class Intake {
  readonly id: IntakeId;
  readonly customer: Customer;
  readonly receivedBy: string;
  readonly #receivedAt: Date;

  private constructor(dto: CreateIntakeDto) {
    const invalid = () => IntakeError.invalidReceipt();
    this.id = new IntakeId(dto.id);
    this.customer = new Customer(dto.customer);
    this.receivedBy = TextRules.requireText(dto.receivedBy, invalid);
    this.#receivedAt = InstantRules.requireInstant(dto.receivedAt, invalid);
    Object.freeze(this);
  }

  static create(dto: CreateIntakeDto): Intake {
    return new Intake(dto);
  }

  get receivedAt(): Date {
    return new Date(this.#receivedAt.getTime());
  }
}
