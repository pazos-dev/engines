import type { Direction, TrackingMode } from "../../domain/index.js";
import type { GrantSubjectDto } from "../grants/index.js";

/** Resultado de un hecho que registro una garantia (con replay exacto del guardado). */
export interface GrantFactOutcomeDto {
  readonly outcome: "grant";
  readonly grantId: string;
  readonly direction: Direction;
  readonly eventKind: "product-delivery" | "service-delivery" | "goods-receipt";
  readonly factId: string;
  readonly subject: GrantSubjectDto;
  readonly occurredAt?: string;
}

/** Resultado de una devolucion: nunca crea garantia, conserva contexto para reclamos/transferencias. */
export interface ReturnFactOutcomeDto {
  readonly outcome: "no-grant";
  readonly reason: "return-fact";
  readonly eventKind: "customer-return" | "supplier-return";
  readonly factId: string;
  readonly sourceDocumentId: string | null;
  readonly sourceLineId: string | null;
  readonly partyId: string | null;
  readonly sellableId: string | null;
  readonly quantity: string;
  readonly unitIds: readonly string[];
  readonly occurredAt: string | null;
  readonly tracking: TrackingMode;
  readonly policyId: string | null;
}

export type WarrantyFactConsumeResult = GrantFactOutcomeDto | ReturnFactOutcomeDto;
