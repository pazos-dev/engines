import { MaterialFact, MaterialFactId } from "../../domain/index.js";
import type { CompanyScope } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import { recordLineFact } from "../orders/line-fact-command.js";
import { requireOrigin } from "../orders/origin.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { MaterialFactResult, RecordMaterialFactInput } from "./dto.js";
import { materialFactToDto } from "./mappers.js";

export class MaterialCommands {
  private constructor() {}

  /** Se acepta en cualquier estado de la linea: registra lo que ya paso (R5). */
  static async recordMaterialFact(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordMaterialFactInput,
  ): Promise<MaterialFactResult> {
    input = capture.recordMaterialFact(input);
    const { orderId, lineId, factId, kind, materialRef, quantity, unit, origin } = input;
    const { reversesFactId } = input;
    const { status, order, fact } = await recordLineFact(unitOfWork, scope, {
      operation: "record-material-fact",
      input,
      payload: { lineId, factId, kind, materialRef, quantity, unit, reversesFactId, origin },
      create: (actorId, at, { existing }) => {
        const dto = {
          id: factId,
          orderId,
          lineId,
          kind,
          materialRef,
          quantity,
          unit,
          actorId,
          recordedAt: at,
          ...(reversesFactId === undefined ? {} : { reversesFactId }),
          ...(origin === undefined ? {} : { origin }),
        };
        // Las devoluciones anteriores a S36 no tienen referencia y se repiten sin ella.
        return existing !== null && existing.reversesFactId === undefined
          ? MaterialFact.repeat(dto)
          : MaterialFact.create(dto);
      },
      find: (tx) => tx.materialFacts.findById(new MaterialFactId(factId)),
      conflict: () => WorkOrderApplicationError.materialFactConflict(),
      insert: (tx, created) => tx.materialFacts.insert(created),
      // La publicacion la decide el guardado de la orden, segun el estado de la linea.
      // El bloqueo de la orden serializa las reversiones de un mismo consumo.
      validate: async (tx, created) => {
        await requireOrigin(tx, origin, orderId);
        created.requireReversible(await tx.materialFacts.listByOrder(created.orderId));
      },
      apply: (current, created) => current.recordMaterial(lineId, created),
      toDto: materialFactToDto,
    });
    return { status, order, fact };
  }
}
