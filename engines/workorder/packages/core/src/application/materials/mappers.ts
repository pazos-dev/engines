import type { MaterialFact } from "../../domain/index.js";
import type { MaterialFactDto } from "./dto.js";

export function materialFactToDto(fact: MaterialFact): MaterialFactDto {
  return {
    factId: fact.id.value,
    orderId: fact.orderId.value,
    lineId: fact.lineId.value,
    kind: fact.kind,
    materialRef: fact.materialRef,
    quantity: fact.quantity.toDecimal(),
    unit: fact.unit,
    actorId: fact.actorId,
    recordedAt: fact.recordedAt.toISOString(),
    ...(fact.reversesFactId === undefined ? {} : { reversesFactId: fact.reversesFactId }),
    ...(fact.origin === undefined ? {} : { origin: fact.origin }),
  };
}
