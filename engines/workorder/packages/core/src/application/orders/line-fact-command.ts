import { CompanyScope, OrderId } from "../../domain/index.js";
import type { Line } from "../../domain/index.js";
import type { OutboxMessage } from "../shared/index.js";
import { runCommand, saveOrder } from "./command-support.js";
import type { LineInput, OrderDto } from "./dto.js";
import { WorkOrderApplicationError } from "./errors.js";
import { orderToDto } from "./mappers.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "./ports.js";

export interface LineFactCommand<F extends { sameFact(other: F): boolean }, D> {
  readonly operation: string;
  readonly input: LineInput;
  readonly payload: Readonly<Record<string, unknown>>;
  create(actorId: string, at: Date): F;
  find(tx: WorkOrderTransaction): Promise<F | null>;
  conflict(): Error;
  insert(tx: WorkOrderTransaction, fact: F): Promise<boolean>;
  apply(line: Line, fact: F): Line;
  messages?(fact: F, companyId: string): readonly OutboxMessage[];
  toDto(fact: F): D;
}

/**
 * Registra un hecho inmutable de una linea. Su id es permanente y distinto de la clave idempotente:
 * mismos datos repiten el resultado, datos distintos son conflicto, aun con revision vieja (R6).
 */
export async function recordLineFact<F extends { sameFact(other: F): boolean }, D>(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  command: LineFactCommand<F, D>,
): Promise<{
  readonly status: "applied" | "replayed";
  readonly order: OrderDto;
  readonly fact: D;
}> {
  const { orderId, expectedRevision, lineId, idempotencyKey } = command.input;
  const { companyId } = CompanyScope.from(scope);
  const { status, value } = await runCommand<{ order: OrderDto; fact: D }>(
    unitOfWork,
    scope,
    command.operation,
    idempotencyKey,
    { orderId, expectedRevision, ...command.payload },
    async (tx, actorId, at) => {
      const fact = command.create(actorId, at);
      const existing = await command.find(tx);
      if (existing !== null && !existing.sameFact(fact)) throw command.conflict();
      const current = await tx.orders.findById(new OrderId(orderId));
      if (current === null) throw WorkOrderApplicationError.orderNotFound();
      const subject = { kind: "order", id: orderId } as const;
      if (existing !== null) {
        return {
          subject,
          revision: current.revision,
          result: { order: orderToDto(current), fact: command.toDto(existing) },
          replayed: true,
        };
      }
      current.requireRevision(expectedRevision);
      const next = current.updateLine(lineId, (line) => command.apply(line, fact));
      if (!(await command.insert(tx, fact))) throw WorkOrderApplicationError.idTaken();
      const saved = await saveOrder(tx, companyId, next, current);
      for (const message of command.messages?.(fact, companyId) ?? []) {
        await tx.outbox.enqueue(message);
      }
      return {
        subject,
        revision: saved.revision,
        result: { order: orderToDto(saved), fact: command.toDto(fact) },
      };
    },
  );
  return { status, ...value };
}
