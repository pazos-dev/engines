import type { Decimal } from "@pazos-dev/money";

export interface CreateExecutionDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly quantity: Decimal;
  readonly effectiveAt: Date;
  readonly actorId: string;
  readonly recordedAt: Date;
  /** Revision de alcance de la linea y autorizacion que la cubria (S36). */
  readonly lineRevision: number;
  readonly authorizationId: string;
}
