import { CompanyScope, OrderId } from "../../domain/index.js";
import type { WorkOrder } from "../../domain/index.js";
import type { OutboxMessage } from "../shared/index.js";
import { runCommand, saveOrder } from "./command-support.js";
import type { LineInput, OrderDto } from "./dto.js";
import { WorkOrderApplicationError } from "./errors.js";
import { orderToDto } from "./mappers.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "./ports.js";

/** La orden puede faltar solo si el hecho ya estaba guardado (id repetido en otra orden). */
export type FactContext<F> = { readonly tx: WorkOrderTransaction } & (
  | { readonly existing: F; readonly current: WorkOrder | null }
  | { readonly existing: null; readonly current: WorkOrder }
);

export interface LineFactCommand<F extends { sameFact(other: F): boolean }, D> {
  readonly operation: string;
  readonly input: LineInput;
  readonly payload: Readonly<Record<string, unknown>>;
  create(actorId: string, at: Date, context: FactContext<F>): F | Promise<F>;
  find(tx: WorkOrderTransaction): Promise<F | null>;
  conflict(): Error;
  insert(tx: WorkOrderTransaction, fact: F): Promise<boolean>;
  /** Comprobaciones contra otros datos, solo para un hecho nuevo. */
  validate?(tx: WorkOrderTransaction, fact: F): Promise<void>;
  apply(order: WorkOrder, fact: F): WorkOrder;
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
  const { orderId, expectedRevision, idempotencyKey } = command.input;
  const { companyId } = CompanyScope.from(scope);
  const { status, value } = await runCommand<{ order: OrderDto; fact: D }>(
    unitOfWork,
    scope,
    command.operation,
    idempotencyKey,
    { orderId, expectedRevision, ...command.payload },
    async (tx, actorId, at) => {
      const existing = await command.find(tx);
      const current = await tx.orders.findById(new OrderId(orderId));
      let context: FactContext<F>;
      if (existing !== null) context = { tx, existing, current };
      else if (current !== null) context = { tx, existing, current };
      else throw WorkOrderApplicationError.orderNotFound();
      const fact = await command.create(actorId, at, context);
      if (existing !== null && !existing.sameFact(fact)) throw command.conflict();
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
      await command.validate?.(tx, fact);
      const next = command.apply(current, fact);
      if (!(await command.insert(tx, fact))) throw WorkOrderApplicationError.idTaken();
      const { order: saved, stops } = await saveOrder(tx, companyId, next, current, actorId, at);
      for (const message of command.messages?.(fact, companyId) ?? []) {
        await tx.outbox.enqueue(message);
      }
      return {
        subject,
        revision: saved.revision,
        result: { order: orderToDto(saved), fact: command.toDto(fact) },
        consequences: stops,
      };
    },
    (tx) => tx.orders.findForUpdate(new OrderId(orderId)),
  );
  return { status, ...value };
}
