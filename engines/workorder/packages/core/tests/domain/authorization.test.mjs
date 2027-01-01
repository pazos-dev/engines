import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { hour, line, named, open, qty } from "./fixtures.mjs";

const { Authorization } = core;

const dto = (extra = {}) => ({
  id: "a1",
  orderId: "o1",
  decision: "approved",
  decidedBy: "Juan",
  channel: "phone",
  lines: [{ lineId: "l1", revision: 1 }],
  at: hour(1),
  actorId: "ana",
  ...extra,
});
const customerOrder = () => open({ lines: [line()] });

test("S22: a decision is frozen and copies its instant and pairs", () => {
  const source = dto();
  const record = Authorization.decide(source);
  source.lines[0].revision = 9;
  record.at.setTime(0);

  assert.ok(Object.isFrozen(record));
  assert.ok(Object.isFrozen(record.lines[0]));
  assert.equal(record.lines[0].revision, 1);
  assert.equal(record.at.getTime(), hour(1).getTime());
});

test("R2: a changed scope cannot be started or completed until authorized again", () => {
  const approved = customerOrder().applyDecision(Authorization.decide(dto()));
  const started = approved.updateLine("l1", (current) => current.start());
  const changed = started.updateLine("l1", (current) =>
    current.changeScope({ quantity: qty("2") }, hour(2)),
  );

  assert.throws(() => changed.line("l1").start(), named("InvalidLineTransitionError"));
  assert.throws(() => changed.line("l1").complete(), named("InvalidLineTransitionError"));
});

test("S22: an order only applies its own customer decisions", () => {
  const order = customerOrder();
  const foreign = Authorization.decide(dto({ orderId: "o2" }));
  const internal = Authorization.internal(dto());

  assert.throws(() => order.applyDecision(foreign), named("AuthorizationOrderMismatchError"));
  assert.throws(() => order.applyDecision(internal), named("InvalidAuthorizationError"));
});

test("S22: the reason given with an approval is kept", () => {
  const record = Authorization.decide(dto({ reason: "warranty exception approved" }));

  assert.equal(record.reason, "warranty exception approved");
  assert.equal(Authorization.decide(dto()).reason, undefined);
  assert.throws(
    () => Authorization.decide(dto({ reason: " " })),
    named("AuthorizationReasonError"),
  );
});

test("R2: a decision list with an empty slot is rejected", () => {
  const lines = [, { lineId: "l1", revision: 1 }];
  assert.throws(
    () => Authorization.decide(dto({ lines })),
    named("InvalidAuthorizationLinesError"),
  );
});
