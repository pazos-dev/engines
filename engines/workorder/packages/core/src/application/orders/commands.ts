import { Intake, IntakeId, WorkOrder } from "../../domain/index.js";
import type { CompanyScope } from "../../domain/index.js";
import { copyFromTemplate } from "../templates/copy.js";
import { timedLineIds } from "../time/timed-lines.js";
import { capture } from "./capture.js";
import {
  appendAuthorization,
  changeOrder,
  internalAuthorization,
  runCommand,
} from "./command-support.js";
import type {
  AddItemInput,
  AddLineInput,
  AssignLineInput,
  ChangeLineScopeInput,
  CheckLineStepInput,
  IntakeDto,
  LineInput,
  LineReasonInput,
  OpenIntakeInput,
  OpenIntakeResult,
  OpenOrderInput,
  OrderChangeResult,
  OrderDto,
  RescheduleInput,
  SetLineItemsInput,
  SetLineStepsInput,
} from "./dto.js";
import { WorkOrderApplicationError } from "./errors.js";
import { lineCommand } from "./line-command.js";
import { intakeToDto, orderToDto } from "./mappers.js";
import { requireOrigin, requireOriginal } from "./origin.js";
import type { WorkOrderUnitOfWork } from "./ports.js";

/**
 * Comandos de ingresos y ordenes. Cada uno nombra su operacion: el host nunca entrega una funcion
 * que reemplace una linea. Autorizar vive en
 * AuthorizationCommands; los avances y consumos, en ExecutionCommands y MaterialCommands.
 */
export class WorkOrderCommands {
  private constructor() {}

  static async openIntake(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: OpenIntakeInput,
  ): Promise<OpenIntakeResult> {
    input = capture.openIntake(input);
    const { customer } = input;
    const { status, value } = await runCommand<IntakeDto>(
      unitOfWork,
      scope,
      "open-intake",
      input.idempotencyKey,
      { customer },
      async (tx, actorId, at) => {
        const id = tx.idGenerator.newId();
        const intake = Intake.create({ id, customer, receivedAt: at, receivedBy: actorId });
        if (!(await tx.intakes.insert(intake))) throw WorkOrderApplicationError.idTaken();
        return { subject: { kind: "intake", id }, revision: 1, result: intakeToDto(intake) };
      },
    );
    return { status, intake: value };
  }

  static async openOrder(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: OpenOrderInput,
  ): Promise<OrderChangeResult> {
    input = capture.openOrder(input);
    const { type, customer, intakeId, description, place, items, lines, outputs, promisedAt } =
      input;
    const { originalOrderId, template } = input;
    const content = { type, customer, intakeId, description, place, items, lines, outputs };
    const business = { ...content, originalOrderId, promisedAt, template };
    const { status, value } = await runCommand<OrderDto>(
      unitOfWork,
      scope,
      "open-order",
      input.idempotencyKey,
      business,
      async (tx, actorId, at) => {
        let intake: Intake | null = null;
        if (intakeId !== undefined) {
          intake = await tx.intakes.findById(new IntakeId(intakeId));
          if (intake === null) throw WorkOrderApplicationError.intakeNotFound();
        }
        const original = await requireOriginal(tx, originalOrderId);
        for (const item of items ?? []) await requireOrigin(tx, item?.origin);
        const copy = template === undefined ? undefined : await copyFromTemplate(tx, template);
        const order = WorkOrder.create({
          id: tx.idGenerator.newId(),
          number: await tx.numbers.next(),
          type,
          ...(customer === undefined ? {} : { customer }),
          ...(intake === null ? {} : { intake }),
          ...(original === undefined ? {} : { original }),
          ...(description === undefined ? {} : { description }),
          ...(place === undefined ? {} : { place }),
          ...(items === undefined ? {} : { items }),
          ...(lines === undefined ? {} : { lines }),
          ...(copy === undefined ? {} : { copiedLines: copy.lines }),
          ...(outputs === undefined ? {} : { outputs }),
          openedAt: at,
          openedBy: actorId,
          promisedAt,
        });
        if (!(await tx.orders.insert(order))) throw WorkOrderApplicationError.idTaken();
        const newId = () => tx.idGenerator.newId();
        const recorded = await appendAuthorization(
          tx,
          internalAuthorization(null, order, actorId, at, newId),
        );
        return {
          subject: { kind: "order", id: order.id.value },
          revision: order.revision,
          result: orderToDto(order),
          details: { number: order.number.value, ...copy?.details, ...recorded },
        };
      },
    );
    return { status, order: value };
  }

  static addItem(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AddItemInput,
  ): Promise<OrderChangeResult> {
    input = capture.addItem(input);
    const { item } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "add-item",
      input,
      { item },
      async (order, _actorId, at, _newId, tx) => {
        await requireOrigin(tx, item?.origin, order.id.value);
        return { order: order.addItem(item, at, await timedLineIds(tx, order.id)) };
      },
    );
  }

  static addLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AddLineInput,
  ): Promise<OrderChangeResult> {
    input = capture.addLine(input);
    const { line } = input;
    return changeOrder(unitOfWork, scope, "add-line", input, { line }, (order) => ({
      order: order.addLine(line),
    }));
  }

  /** Reprogramar exige motivo y guarda cuanto se habia esperado (S33). */
  static reschedule(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RescheduleInput,
  ): Promise<OrderChangeResult> {
    input = capture.reschedule(input);
    const { promisedAt, reason } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "reschedule",
      input,
      { promisedAt, reason },
      (order, actorId, at) => {
        const next = order.reschedule({ promisedAt, reason, at, actorId });
        const change = next.deadlineChanges.at(-1);
        const details = {
          previousPromisedAt: change?.previousPromisedAt.toISOString(),
          waitedMs: change?.waitedMs,
        };
        return { order: next, details };
      },
    );
  }

  static startLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: LineInput,
  ): Promise<OrderChangeResult> {
    input = capture.line(input);
    return lineCommand(unitOfWork, scope, "start-line", input, {}, (line) => line.start());
  }

  /** Solo sirve cuando lo ejecutado ya alcanza el objetivo, p. ej. tras reducirlo (R4). */
  static completeLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: LineInput,
  ): Promise<OrderChangeResult> {
    input = capture.line(input);
    return lineCommand(unitOfWork, scope, "complete-line", input, {}, (line) => line.complete());
  }

  static holdLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: LineReasonInput,
  ): Promise<OrderChangeResult> {
    input = capture.lineReason(input);
    const { reason } = input;
    return lineCommand(unitOfWork, scope, "hold-line", input, { reason }, (line, at) =>
      line.hold(reason, at),
    );
  }

  static resumeLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: LineInput,
  ): Promise<OrderChangeResult> {
    input = capture.line(input);
    return lineCommand(unitOfWork, scope, "resume-line", input, {}, (line, at) => line.resume(at));
  }

  static cancelLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: LineReasonInput,
  ): Promise<OrderChangeResult> {
    input = capture.lineReason(input);
    const { reason } = input;
    return lineCommand(unitOfWork, scope, "cancel-line", input, { reason }, (line, at) =>
      line.cancel(reason, at),
    );
  }

  static changeLineScope(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ChangeLineScopeInput,
  ): Promise<OrderChangeResult> {
    input = capture.changeLineScope(input);
    const changes = input.scope;
    return lineCommand(
      unitOfWork,
      scope,
      "change-line-scope",
      input,
      { scope: changes },
      (line, at, order) => line.changeScope(changes, at, { reopened: order.reopened }),
    );
  }

  static setLineItems(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: SetLineItemsInput,
  ): Promise<OrderChangeResult> {
    input = capture.setLineItems(input);
    const { lineId, itemIds } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "set-line-items",
      input,
      { lineId, itemIds },
      async (order, _actorId, at, _newId, tx) => {
        const timed = (await timedLineIds(tx, order.id)).has(lineId);
        const options = { reopened: order.reopened, timed };
        return { order: order.updateLine(lineId, (line) => line.workOn(itemIds, at, options)) };
      },
    );
  }

  static assignLine(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AssignLineInput,
  ): Promise<OrderChangeResult> {
    input = capture.assignLine(input);
    const { assignees } = input;
    return lineCommand(unitOfWork, scope, "assign-line", input, { assignees }, (line) =>
      line.assign(assignees),
    );
  }

  static setLineSteps(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: SetLineStepsInput,
  ): Promise<OrderChangeResult> {
    input = capture.setLineSteps(input);
    const { steps } = input;
    return lineCommand(unitOfWork, scope, "set-line-steps", input, { steps }, (line) =>
      line.withSteps(steps),
    );
  }

  static checkLineStep(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CheckLineStepInput,
  ): Promise<OrderChangeResult> {
    input = capture.checkLineStep(input);
    const { stepId, done } = input;
    return lineCommand(unitOfWork, scope, "check-line-step", input, { stepId, done }, (line) =>
      line.checkStep(stepId, done),
    );
  }
}
