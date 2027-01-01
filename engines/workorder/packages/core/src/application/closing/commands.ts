import { CompanyScope } from "../../domain/index.js";
import { cancelUpcomingAppointments } from "../appointments/commands.js";
import { capture } from "../orders/capture.js";
import { changeOrder } from "../orders/command-support.js";
import type { OrderChangeResult } from "../orders/dto.js";
import { handoverMessage, orderClosedMessage, outputToStockMessage } from "../orders/events.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type {
  CloseOrderInput,
  RecordHandoverInput,
  RecordReentryInput,
  ReopenOrderInput,
} from "./dto.js";

/** Cierre, entrega, reingreso y reapertura: hechos aparte del estado tecnico (R1). */
export class ClosingCommands {
  private constructor() {}

  static closeOrder(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CloseOrderInput,
  ): Promise<OrderChangeResult> {
    input = capture.closeOrder(input);
    const { reason } = input;
    const content = reason === undefined ? {} : { reason };
    const { companyId } = CompanyScope.from(scope);
    return changeOrder(
      unitOfWork,
      scope,
      "close-order",
      input,
      content,
      async (order, actorId, at, _newId, tx) => {
        // La orden ya esta bloqueada: un cronometro que arranca confirma antes o la ve cerrada (R8).
        const openTimers = await tx.timeEntries.count({ orderId: order.id.value, open: true });
        const closed = order.close({ ...content, openTimers, at, actorId });
        const cancelled = await cancelUpcomingAppointments(tx, order.id, actorId);
        return {
          order: closed,
          ...(cancelled.length === 0 ? {} : { details: { cancelledAppointmentIds: cancelled } }),
          messages: (saved) => [
            orderClosedMessage(companyId, saved),
            // Solo las que este cierre mando a stock: cada una sale una vez.
            ...saved.outputs
              .filter((output) => output.stocked)
              .filter((output) =>
                order.outputs.some((old) => old.id.equals(output.id) && !old.stocked),
              )
              .map((output) => outputToStockMessage(companyId, saved, output)),
          ],
        };
      },
    );
  }

  static recordHandover(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordHandoverInput,
  ): Promise<OrderChangeResult> {
    input = capture.recordHandover(input);
    const { things, receivedBy } = input;
    const { companyId } = CompanyScope.from(scope);
    return changeOrder(
      unitOfWork,
      scope,
      "record-handover",
      input,
      { things, receivedBy },
      (order, actorId, at, newId) => {
        const id = newId();
        return {
          order: order.handOver({ id, things, receivedBy, at, actorId }),
          details: { handoverId: id },
          messages: (saved) =>
            saved.handovers
              .filter((handover) => handover.id === id)
              .map((handover) => handoverMessage(companyId, saved, handover)),
        };
      },
    );
  }

  /** No publica eventos: el host es quien lo informa (S35). */
  static recordReentry(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RecordReentryInput,
  ): Promise<OrderChangeResult> {
    input = capture.recordReentry(input);
    const { things, broughtBy } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "record-reentry",
      input,
      { things, broughtBy },
      (order, actorId, at, newId) => {
        const id = newId();
        return {
          order: order.recordReentry({ id, things, broughtBy, at, actorId }),
          details: { reentryId: id },
        };
      },
    );
  }

  static reopenOrder(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ReopenOrderInput,
  ): Promise<OrderChangeResult> {
    input = capture.reopenOrder(input);
    const { reason } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "reopen-order",
      input,
      { reason },
      (order, actorId, at) => ({ order: order.reopen({ reason, at, actorId }) }),
    );
  }
}
