import test from "node:test";
import assert from "node:assert/strict";
import { OrderNumber, WorkOrder, WorkOrderCommands } from "../../dist/index.js";
import { props } from "../domain/fixtures.mjs";
import { customer, engine, item, line, named, other, scope } from "./support.mjs";

/** Cada campo como dato no enumerable: propio, o heredado del prototipo. */
const hidden = (fields) =>
  Object.defineProperties(
    {},
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value }])),
  );
const inherited = (fields) => Object.create(fields);

/** Agrega un getter de prototipo que nadie pidio y que falla si alguien lo lee. */
const noisy = (fields) =>
  Object.assign(
    Object.create({
      get unrelated() {
        throw new Error("read an unsupported field");
      },
    }),
    fields,
  );

for (const [name, wrap] of [
  ["non-enumerable", hidden],
  ["inherited", inherited],
  ["plain next to a throwing unrelated getter", noisy],
]) {
  test(`open order honors ${name} fields, nested ones too`, async () => {
    const e = engine();
    const service = wrap({ serviceId: "s1", snapshot: wrap({ name: "Reballing" }) });
    const input = wrap(
      e.openInput({
        customer: wrap({ partyId: "party-1", snapshot: wrap({ name: "Acme" }) }),
        items: [wrap({ ...item(), identifiers: [wrap({ type: "imei", value: "1" })] })],
        lines: [wrap(line("l1", { service, steps: [wrap({ id: "s1", label: "Probar" })] }))],
      }),
    );
    const { order } = await WorkOrderCommands.openOrder(e.unitOfWork, scope, input);

    assert.deepEqual(order.customer, {
      partyId: "party-1",
      snapshot: { name: "Acme", attributes: {} },
    });
    assert.deepEqual(order.items[0].identifiers, [{ type: "imei", value: "1" }]);
    assert.deepEqual(order.lines[0].service, { serviceId: "s1", snapshot: { name: "Reballing" } });
    assert.deepEqual(order.lines[0].steps, [{ id: "s1", label: "Probar", done: false }]);
    const [entry] = await e.history(order.id);
    assert.equal(entry.details.customer.partyId, "party-1");
    assert.equal(entry.details.lines[0].service.snapshot.name, "Reballing");

    const changed = await WorkOrderCommands.changeLineScope(
      e.unitOfWork,
      scope,
      wrap({
        idempotencyKey: "scope",
        orderId: order.id,
        expectedRevision: order.revision,
        lineId: "l1",
        scope: wrap({ description: "Otra" }),
      }),
    );
    assert.equal(changed.order.lines[0].description, "Otra");
  });
}

test("each supported field is read exactly once", async () => {
  const e = engine();
  const reads = {};
  const counted = (path, fields) =>
    Object.defineProperties(
      {},
      Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [
          key,
          {
            enumerable: true,
            get() {
              reads[`${path}.${key}`] = (reads[`${path}.${key}`] ?? 0) + 1;
              return value;
            },
          },
        ]),
      ),
    );
  const input = counted(
    "input",
    e.openInput({
      customer: counted("customer", customer),
      items: [counted("item", item())],
      lines: [counted("line", line())],
    }),
  );

  await WorkOrderCommands.openOrder(e.unitOfWork, scope, input);

  assert.ok(Object.keys(reads).length > 0);
  assert.deepEqual(
    Object.entries(reads).filter(([, count]) => count !== 1),
    [],
  );
});

test("S21: a line without a service reference is accepted", async () => {
  const e = engine();
  const order = await e.open({ lines: [line()] });

  assert.equal(order.lines[0].description, "Reparar");
  assert.equal("service" in order.lines[0], false);
});

test("S29: the repository rejects a second order with the same number in a company", async () => {
  const e = engine();
  const insert = (who, id) =>
    e.unitOfWork.run(who, (tx) =>
      tx.orders.insert(WorkOrder.create(props({ id, number: new OrderNumber(1000) }))),
    );
  assert.equal(await insert(scope, "o1"), true);

  await assert.rejects(insert(scope, "o2"), named("OrderNumberTakenError"));
  assert.equal(await insert(scope, "o1"), false);
  assert.equal(await insert(other, "o2"), true);
  const count = await e.unitOfWork.runRead(scope, (tx) => tx.orders.count({}));
  assert.equal(count, 1);
});
