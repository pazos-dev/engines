import type { CustomerDto } from "../shared/index.js";

export interface CreateIntakeDto {
  readonly id: string;
  readonly customer: CustomerDto;
  readonly receivedAt: Date;
  readonly receivedBy: string;
}
