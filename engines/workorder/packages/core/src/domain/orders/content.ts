/** Invariantes del contenido de una orden y como nace cada parte. */
import type { Authorization } from "../authorizations/authorization.js";
import { AuthorizationError } from "../authorizations/errors.js";
import type { Item } from "../items/item.js";
import type { Customer } from "../shared/value-objects/customer.js";
import type { CopiedLineDto, CreateLineDto } from "../lines/dto.js";
import { Line } from "../lines/line.js";
import type { CreateOutputDto } from "../outputs/dto.js";
import { OutputError } from "../outputs/errors.js";
import { Output } from "../outputs/output.js";
import { OrderError } from "./errors.js";
import type { OrderType } from "./rules.js";
import type { OrderId } from "./value-objects/order-id.js";
import { requireAllowedDestination } from "./things.js";

interface Content {
  readonly items: readonly Item[];
  readonly lines: readonly Line[];
  readonly outputs: readonly Output[];
  readonly description: string | undefined;
  readonly place: string | undefined;
}

/** Una salida nace solo con un destino que su tipo de orden admite. */
function bornOutput(type: OrderType, output: Output): Output {
  requireAllowedDestination(type, output.plannedDestination);
  return output;
}

export function requireExternalItem(
  order: { readonly id: { readonly value: string }; readonly type: OrderType },
  item: Item,
): void {
  if (item.origin?.orderId === order.id.value) throw OrderError.selfOrigin();
  requireAllowedDestination(order.type, item.plannedDestination);
}

/** Lineas nuevas: las cargadas a mano y despues las copiadas de una plantilla (S25). */
export function bornLines(
  type: OrderType,
  created: readonly CreateLineDto[] = [],
  copied: readonly CopiedLineDto[] = [],
): readonly Line[] {
  // El spread convierte los huecos en undefined, que map saltearia.
  return [
    ...[...created].map((dto) => Line.create(dto)),
    ...copied.map((dto) => Line.copy(dto)),
  ].map((line) => bornLine(type, line));
}

/** En una orden interna cada revision nace autorizada (R2). */
export function bornLine(type: OrderType, line: Line): Line {
  return type === "internal" && line.status === "pending" ? line.authorize() : line;
}

/** Las lineas ante una cosa nueva; lo que cambia de revision nace como cualquier alcance (R2). */
export function linesBeforeItemAdded(
  { type, items, lines }: { readonly type: OrderType } & Pick<Content, "items" | "lines">,
  at: Date,
  timedLineIds: ReadonlySet<string>,
): readonly Line[] {
  const had = items.map((item) => item.id);
  return lines.map((line) => {
    const next = line.beforeItemAdded(had, at, timedLineIds.has(line.id.value));
    return next.revision === line.revision ? next : bornLine(type, next);
  });
}

export function requireConsistentContent(state: Content): void {
  const itemIds = new Set(state.items.map((item) => item.id.value));
  if (itemIds.size !== state.items.length) {
    throw OrderError.duplicateItem();
  }
  if (itemIds.size === 0 && (state.description === undefined || state.place === undefined)) {
    throw OrderError.withoutItems();
  }
  if (new Set(state.lines.map((line) => line.id.value)).size !== state.lines.length) {
    throw OrderError.duplicateLine();
  }
  if (new Set(state.outputs.map((output) => output.id.value)).size !== state.outputs.length) {
    throw OrderError.duplicateOutput();
  }
  if (
    [...state.lines, ...state.outputs].some((e) => e.itemIds.some((id) => !itemIds.has(id.value)))
  ) {
    throw OrderError.unknownItem();
  }
}

/** Las lineas ya decididas; falla si alguna cambio de revision (S22, R2). */
export function decidedLines(
  order: {
    readonly id: OrderId;
    readonly type: OrderType;
    readonly closed: boolean;
    line(lineId: string): Line;
  },
  authorization: Authorization,
): ReadonlyMap<string, Line> {
  if (order.type === "internal") throw AuthorizationError.internalOrder();
  if (order.closed) throw OrderError.closed();
  if (authorization.source !== "customer") throw AuthorizationError.invalid();
  if (!authorization.orderId.equals(order.id)) throw AuthorizationError.orderMismatch();
  const { decision, reason = "", at } = authorization;
  const decided = new Map<string, Line>();
  for (const { lineId, revision } of authorization.lines) {
    const current = order.line(lineId.value);
    if (current.revision !== revision) {
      throw AuthorizationError.staleLineRevision(revision, current.revision);
    }
    decided.set(
      lineId.value,
      decision === "approved" ? current.authorize() : current.reject(reason, at),
    );
  }
  return decided;
}

export function bornOutputs(
  type: OrderType,
  dtos: readonly CreateOutputDto[] = [],
): readonly Output[] {
  if (!Array.isArray(dtos)) throw OutputError.invalid();
  // Array.from convierte los huecos en undefined, que map saltearia.
  return Array.from(dtos as readonly CreateOutputDto[]).map((dto) =>
    bornOutput(type, Output.create(dto)),
  );
}

/** El retrabajo liga a una orden cerrada y, si es de cliente, del mismo cliente (S31). */
export function originalIdOf(
  original:
    | { readonly id: OrderId; readonly closed: boolean; readonly customer: Customer | undefined }
    | undefined,
  customer: Customer | undefined,
): OrderId | undefined {
  if (original === undefined) return undefined;
  if (!original.closed) throw OrderError.originalNotClosed();
  if (customer !== undefined && original.customer?.partyId !== customer.partyId) {
    throw OrderError.originalMismatch();
  }
  return original.id;
}
