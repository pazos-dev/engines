import type { ResolutionLineKind } from "../resolutions/index.js";

export interface ExecutionReferenceContract {
  readonly source: string;
  readonly resourceType: string;
}

export type ExecutableExecutionKind = "repair" | "replacement" | "refund" | "other";

/**
 * Contratos de referencia opaca por tipo de linea ejecutable. Warranty no importa WorkOrder ni
 * Billing: solo fija la fuente y el tipo de recurso que el host debe referenciar.
 */
export const EXECUTION_REFERENCE_CONTRACTS: Readonly<
  Record<ExecutableExecutionKind, ExecutionReferenceContract>
> = Object.freeze({
  repair: Object.freeze({ source: "workorder", resourceType: "work-order" }),
  replacement: Object.freeze({ source: "host", resourceType: "replacement-delivery" }),
  refund: Object.freeze({ source: "billing", resourceType: "refund-confirmation" }),
  other: Object.freeze({ source: "host", resourceType: "evidence" }),
});

export function isExecutableExecutionKind(
  kind: ResolutionLineKind,
): kind is ExecutableExecutionKind {
  return kind === "repair" || kind === "replacement" || kind === "refund" || kind === "other";
}

export function executionReferenceContractFor(
  kind: ExecutableExecutionKind,
): ExecutionReferenceContract {
  return EXECUTION_REFERENCE_CONTRACTS[kind];
}
