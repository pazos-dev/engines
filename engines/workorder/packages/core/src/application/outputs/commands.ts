import type { CompanyScope } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { changeOrder } from "../orders/command-support.js";
import type { OrderChangeResult } from "../orders/dto.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type {
  AddOutputInput,
  ChangePlannedDestinationInput,
  RecordDestinationInput,
} from "./dto.js";

/** Comandos de salidas y del destino de entradas y salidas (S20, R3). */
export class OutputCommands {
  private constructor() {}

  static addOutput(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AddOutputInput,
  ): Promise<OrderChangeResult> {
    input = capture.addOutput(input);
    const { output } = input;
    return changeOrder(unitOfWork, scope, "add-output", input, { output }, (order) => ({
      order: order.addOutput(output),
    }));
  }

  static changePlannedDestination(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ChangePlannedDestinationInput,
  ): Promise<OrderChangeResult> {
    input = capture.changePlannedDestination(input);
    const { target, destination, reason } = input;
    const content = { target, destination, reason };
    return changeOrder(
      unitOfWork,
      scope,
      "change-planned-destination",
      input,
      content,
      (order) => ({ order: order.changePlannedDestination(content) }),
    );
  }

  static recordDestination(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordDestinationInput,
  ): Promise<OrderChangeResult> {
    input = capture.recordDestination(input);
    const { target, destination, reason } = input;
    const content = { target, destination, ...(reason === undefined ? {} : { reason }) };
    return changeOrder(
      unitOfWork,
      scope,
      "record-destination",
      input,
      content,
      (order, actorId, at) => ({ order: order.recordDestination({ ...content, at, actorId }) }),
    );
  }
}
