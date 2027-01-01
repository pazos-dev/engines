import { Decimal } from "@pazos-dev/money";
import { Authorization, CompanyScope, OrderError, OrderId } from "../../domain/index.js";
import type { WorkOrder } from "../../domain/index.js";
import { stopFinishedTimers } from "../time/stop-finished.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/index.js";
import { IdempotencyError } from "../shared/index.js";
import type { OutboxMessage } from "../shared/index.js";
import type { OrderChangeInput, OrderChangeResult, OrderDto } from "./dto.js";
import { WorkOrderApplicationError } from "./errors.js";
import { materialFactMessage } from "./events.js";
import { orderToDto } from "./mappers.js";
import type {
  HistoryEntry,
  HistorySubject,
  WorkOrderTransaction,
  WorkOrderUnitOfWork,
} from "./ports.js";

const IDEMPOTENCY_SCOPE = "workorder";

type Details = Readonly<Record<string, unknown>>;

/** Lo que un comando hace una vez que reclamo su clave. */
export interface Effect<T> {
  readonly subject: HistorySubject;
  readonly revision: number;
  readonly result: T;
  /** Lo que este cambio provoco por si solo: se anota despues de su propia entrada. */
  readonly consequences?: readonly HistoryEntry[];
  /** Datos que la operacion agrega al historial ademas de su entrada. */
  readonly details?: Details;
  /** El hecho ya estaba registrado: no se audita de nuevo. */
  readonly replayed?: boolean;
  /** false: el comando no cambio nada y no deja historial. */
  readonly audited?: boolean;
}

/** Entrada de negocio en forma JSON estable: instantes ISO y cantidades sin ceros sobrantes. */
function toPlain(value: unknown): unknown {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : "invalid date";
  }
  if (value instanceof Decimal) {
    return value
      .toDecimal()
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");
  }
  if (Array.isArray(value)) return value.map(toPlain);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, toPlain(entry)]),
  );
}

export function requireActor({ actorId }: CompanyScope): string {
  if (actorId === undefined) {
    throw WorkOrderApplicationError.actorRequired();
  }
  return actorId;
}

/**
 * Comando reintentable (docs/idempotencia.md): reclamo, efecto, historial y resultado guardado en
 * la misma unidad de trabajo, con el autor y la hora del reloj del backend.
 */
export async function runCommand<T>(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  key: string,
  business: Details,
  apply: (tx: WorkOrderTransaction, actorId: string, at: Date) => Promise<Effect<T>>,
  /** Bloqueos que se toman antes de leer la hora del comando. */
  lock?: (tx: WorkOrderTransaction) => Promise<unknown>,
): Promise<{ readonly status: "applied" | "replayed"; readonly value: T }> {
  const authorized = CompanyScope.from(scope);
  const actorId = requireActor(authorized);
  if (typeof key !== "string" || key.trim() === "") {
    throw IdempotencyError.invalidKey();
  }
  const details = toPlain(business) as Details;
  return unitOfWork.run(authorized, async (tx) => {
    const identity = { scope: IDEMPOTENCY_SCOPE, operation, key };
    const claim = await tx.idempotency.claim({
      ...identity,
      fingerprint: sha256Hex(canonicalJson(details)),
    });
    if (claim.status === "replayed") {
      if (claim.result === null) throw IdempotencyError.recordIncomplete(operation);
      return { status: "replayed", value: claim.result as T };
    }
    await lock?.(tx);
    // Copia: el reloj puede reutilizar su Date mientras el efecto espera.
    const at = new Date(tx.clock.now().getTime());
    const effect = await apply(tx, actorId, at);
    if (effect.replayed !== true && effect.audited !== false) {
      await tx.history.append({
        subject: effect.subject,
        operation,
        revision: effect.revision,
        actorId,
        at: at.toISOString(),
        details: { ...details, ...effect.details },
      });
      for (const entry of effect.consequences ?? []) await tx.history.append(entry);
    }
    const completed = await tx.idempotency.complete({
      ...identity,
      claimId: claim.claimId,
      resultRef: effect.subject.id,
      result: effect.result,
    });
    if (!completed) throw IdempotencyError.recordIncomplete(operation);
    return { status: effect.replayed === true ? "replayed" : "applied", value: effect.result };
  });
}

/**
 * Deja registradas, con su autor, las revisiones que una orden interna acaba de crear autorizadas
 * (R2); undefined si no hay ninguna.
 */
export function internalAuthorization(
  previous: WorkOrder | null,
  next: WorkOrder,
  actorId: string,
  at: Date,
  newId: () => string,
): Authorization | undefined {
  if (next.type !== "internal") return undefined;
  const known = new Set(previous?.lines.map((line) => `${line.revision}:${line.id.value}`));
  const lines = next.lines
    .filter((line) => !known.has(`${line.revision}:${line.id.value}`))
    .map((line) => ({ lineId: line.id.value, revision: line.revision }));
  if (lines.length === 0) return undefined;
  return Authorization.internal({ id: newId(), orderId: next.id.value, lines, at, actorId });
}

export async function appendAuthorization(
  tx: WorkOrderTransaction,
  authorization: Authorization | undefined,
): Promise<Details> {
  if (authorization === undefined) return {};
  if (!(await tx.authorizations.insert(authorization))) throw WorkOrderApplicationError.idTaken();
  return { authorizationId: authorization.id.value };
}

/** Lo que un cambio de orden produce. */
export interface OrderChange {
  readonly order: WorkOrder;
  /** Decision externa a registrar junto con la orden. */
  readonly authorization?: Authorization;
  readonly details?: Details;
  /** Hechos a publicar en la misma transaccion, segun la orden ya guardada. */
  readonly messages?: (saved: WorkOrder) => readonly OutboxMessage[];
}

/**
 * Unico guardado de una orden existente: compara la revision, borra las claves de las entradas que
 * ya salieron del taller (R7), corta los cronometros de las lineas que terminaron (R8) y publica los
 * hechos materiales de las lineas done o cancelled (R5). `at` es la hora del comando, leida con la
 * orden ya bloqueada; `stops` son las entradas de historial de los cortes, que anota quien llama.
 */
export async function saveOrder(
  tx: WorkOrderTransaction,
  companyId: string,
  changed: WorkOrder,
  current: WorkOrder,
  actorId: string,
  at: Date,
): Promise<{ readonly order: WorkOrder; readonly stops: readonly HistoryEntry[] }> {
  const { order, facts } = changed.releaseMaterialFacts();
  if (!(await tx.orders.update(order, current.revision))) {
    throw OrderError.staleRevision(current.revision, current.revision);
  }
  // En la misma transaccion que la entrega o el cierre.
  for (const itemId of order.departedItemIds()) await tx.secrets.delete(order.id, itemId);
  const stops = await stopFinishedTimers(tx, order, current, actorId, at);
  for (const fact of facts) await tx.outbox.enqueue(materialFactMessage(companyId, fact));
  return { order, stops };
}

/** Toda mutacion de una orden existente exige expectedRevision (R6). */
export async function changeOrder(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  input: OrderChangeInput,
  payload: Details,
  change: (
    order: WorkOrder,
    actorId: string,
    at: Date,
    newId: () => string,
    tx: WorkOrderTransaction,
  ) => OrderChange | Promise<OrderChange>,
): Promise<OrderChangeResult> {
  const { orderId, expectedRevision } = input;
  const { companyId } = CompanyScope.from(scope);
  const { status, value } = await runCommand<OrderDto>(
    unitOfWork,
    scope,
    operation,
    input.idempotencyKey,
    { orderId, expectedRevision, ...payload },
    async (tx, actorId, at) => {
      const current = await tx.orders.findById(new OrderId(orderId));
      if (current === null) throw WorkOrderApplicationError.orderNotFound();
      current.requireRevision(expectedRevision);
      const newId = () => tx.idGenerator.newId();
      const changed = await change(current, actorId, at, newId, tx);
      const { order: next, stops } = await saveOrder(
        tx,
        companyId,
        changed.order,
        current,
        actorId,
        at,
      );
      for (const message of changed.messages?.(next) ?? []) await tx.outbox.enqueue(message);
      const recorded = await appendAuthorization(
        tx,
        changed.authorization ?? internalAuthorization(current, next, actorId, at, newId),
      );
      return {
        subject: { kind: "order", id: orderId },
        revision: next.revision,
        result: orderToDto(next),
        details: { ...changed.details, ...recorded },
        consequences: stops,
      };
    },
    (tx) => tx.orders.findForUpdate(new OrderId(orderId)),
  );
  return { status, order: value };
}
