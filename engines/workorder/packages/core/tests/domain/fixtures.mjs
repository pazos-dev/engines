import { Decimal } from "@pazos-dev/money";
import { OrderNumber, WorkOrder } from "../../dist/index.js";

export const OPENED = new Date("2026-03-01T10:00:00.000Z");
export const PROMISED = new Date("2026-03-05T18:00:00.000Z");
export const hour = (n) => new Date(OPENED.getTime() + n * 3600000);
export const qty = (text) => Decimal.fromDecimal(text);
export const customer = { partyId: "party-1", snapshot: { name: "Acme" } };
export const item = (id = "i1", plannedDestination = "returned_repaired") => ({
  id,
  kind: "board",
  label: "Placa",
  plannedDestination,
});
export const line = (id = "l1", extra = {}) => ({
  id,
  description: "Reparar",
  quantity: qty("1"),
  ...extra,
});
export const props = (extra = {}) => ({
  id: "o1",
  number: new OrderNumber(1000),
  type: "customer",
  customer,
  items: [item()],
  openedAt: OPENED,
  openedBy: "actor-1",
  promisedAt: PROMISED,
  ...extra,
});
export const open = (extra = {}) => WorkOrder.create(props(extra));
export const named = (name) => (error) => error.name === name;
