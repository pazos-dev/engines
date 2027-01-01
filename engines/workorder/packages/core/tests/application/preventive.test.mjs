import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { customer, engine, named, other, scope } from "./support.mjs";

const { PreventiveCommands, PreventiveQueries, TemplateCommands, WorkOrderQueries } = core;

const subject = (plannedDestination = "to_stock", extra = {}) => ({
  kind: "compressor",
  label: "Compresor",
  identifiers: [{ type: "serial", value: "C-1" }],
  plannedDestination,
  ...extra,
});
const monthly = (extra = {}) => ({
  startDate: "2027-01-31",
  every: 1,
  unit: "month",
  timeZone: "UTC",
  ...extra,
});
const daily = (extra = {}) =>
  monthly({ startDate: "2027-05-01", unit: "day", every: 10, ...extra });
const byKm = (extra = {}) => ({ every: qty("10000"), unit: "km", ...extra });
const content = (extra = {}) => ({
  name: "Servicio",
  type: "internal",
  subject: subject(),
  calendar: daily(),
  promiseAfterMinutes: 2880,
  ...extra,
});
const utc = (text) => new Date(`${text}Z`);

function setup() {
  const env = engine();
  const { unitOfWork, key } = env;
  const create = async (extra = {}, who = scope) =>
    (
      await PreventiveCommands.createPlan(unitOfWork, who, {
        idempotencyKey: key(),
        ...content(extra),
      })
    ).plan;
  const versioned = (plan, extra) => ({
    idempotencyKey: key(),
    planId: plan.id,
    expectedVersion: plan.version,
    ...extra,
  });
  const revise = async (plan, extra = {}) =>
    (await PreventiveCommands.revisePlan(unitOfWork, scope, versioned(plan, content(extra)))).plan;
  const deactivate = async (plan) =>
    (await PreventiveCommands.deactivatePlan(unitOfWork, scope, versioned(plan))).plan;
  const generate = (plan, idempotencyKey = key(), who = scope) =>
    PreventiveCommands.generateDue(unitOfWork, who, { idempotencyKey, planId: plan.id });
  const read = (plan, value, who = scope) =>
    PreventiveCommands.recordReading(unitOfWork, who, {
      idempotencyKey: key(),
      planId: plan.id,
      value: qty(value),
    });
  const get = (plan, who = scope) => PreventiveQueries.getPlan(unitOfWork, who, plan.id);
  const planHistory = (plan) => PreventiveQueries.planHistory(unitOfWork, scope, plan.id);
  const orders = async (who = scope) =>
    (await WorkOrderQueries.listOrders(unitOfWork, who, {}, { total: true })).total;
  /** Vencimientos que genera ahora: pares [primero, ultimo, cantidad]. */
  const due = async (plan) =>
    (await generate(plan)).occurrences.map((o) =>
      o.kind === "calendar"
        ? [o.firstDueDate, o.dueDate, o.covered]
        : [o.firstThreshold, o.threshold, o.covered],
    );
  return { ...env, create, revise, deactivate, generate, read, get, planHistory, orders, due };
}

test("a plan is versioned, audited and listed; an invalid one stores nothing", async () => {
  const env = setup();
  const plan = await env.create({ usage: byKm() });
  assert.equal(plan.version, 1);
  assert.deepEqual(plan.calendar, daily());
  assert.deepEqual(plan.usage, { every: "10000", unit: "km", startAt: "0" });
  assert.deepEqual(plan.subject.plannedDestination, "to_stock");
  assert.deepEqual(await env.get(plan), plan);
  assert.deepEqual(
    (await env.planHistory(plan)).map((entry) => [entry.operation, entry.revision, entry.actorId]),
    [["create-preventive-plan", 1, "ana"]],
  );
  const rejected = [
    [{ name: " " }, "InvalidPreventivePlanNameError"],
    [{ calendar: undefined }, "InvalidPreventiveTriggerError"],
    [{ calendar: daily({ timeZone: "Mars/Base" }) }, "InvalidTimeZoneError"],
    [{ calendar: daily({ startDate: "2027-02-29" }) }, "InvalidCalendarTriggerError"],
    [{ calendar: daily({ every: 0 }) }, "InvalidCalendarTriggerError"],
    [{ calendar: daily({ every: 1.5 }) }, "InvalidCalendarTriggerError"],
    [{ calendar: daily({ unit: "week" }) }, "InvalidCalendarTriggerError"],
    [{ usage: byKm({ every: qty("0") }) }, "InvalidUsageTriggerError"],
    [{ usage: byKm({ unit: "" }) }, "InvalidUsageTriggerError"],
    [{ usage: byKm({ startAt: qty("-1") }) }, "InvalidUsageTriggerError"],
    [{ promiseAfterMinutes: 0 }, "InvalidPromiseDelayError"],
    [{ promiseAfterMinutes: Number.MAX_SAFE_INTEGER }, "InvalidPromiseDelayError"],
    [{ subject: subject(undefined, { plannedDestination: undefined }) }, "InvalidDestinationError"],
    [{ subject: subject("returned_repaired") }, "DestinationNotAllowedError"],
    [{ subject: undefined }, "OrderWithoutItemsError"],
    [{ type: "customer" }, "InvalidOrderCustomerError"],
    [{ template: { templateId: "nope" } }, "TemplateNotFoundError"],
  ];
  for (const [extra, name] of rejected) {
    await assert.rejects(env.create(extra), named(name), JSON.stringify(Object.keys(extra)));
  }
  const page = await PreventiveQueries.listPlans(env.unitOfWork, scope, {}, { total: true });
  assert.equal(page.total, 1);
});

test("S34: a preventive subject never carries an origin, so generating claims no output", async () => {
  const env = setup();
  const plan = await env.create({
    subject: subject(undefined, { origin: { orderId: "o", outputId: "p" } }),
  });
  assert.equal("origin" in plan.subject, false);
  env.at(utc("2027-05-01T08:00:00"));
  const [order] = (await env.generate(plan)).orders;
  assert.equal("origin" in order.items[0], false);
});

test("nothing is generated before the due date; the due one is a normal order", async () => {
  const env = setup();
  const plan = await env.create({
    type: "customer",
    customer,
    subject: subject("returned_repaired"),
    description: "Mantenimiento",
    place: "Planta 2",
  });
  env.at(utc("2027-04-30T23:59:59"));
  assert.deepEqual(await env.due(plan), []);
  assert.equal(await env.orders(), 0);
  assert.equal((await env.planHistory(plan)).length, 1);

  env.at(utc("2027-05-01T08:00:00"));
  const { status, orders, occurrences } = await env.generate(plan);
  assert.equal(status, "applied");
  const [order] = orders;
  assert.equal(order.number, 1000);
  assert.equal(order.type, "customer");
  assert.equal(order.customer.partyId, "party-1");
  assert.equal(order.place, "Planta 2");
  assert.equal(order.openedAt, "2027-05-01T08:00:00.000Z");
  assert.equal(order.openedBy, "ana");
  assert.equal(order.promisedAt, "2027-05-03T08:00:00.000Z");
  assert.equal(order.items[0].plannedDestination, "returned_repaired");
  assert.equal(order.items[0].label, "Compresor");
  assert.deepEqual(
    [occurrences[0].kind, occurrences[0].dueDate, occurrences[0].orderId],
    ["calendar", "2027-05-01", order.id],
  );
  assert.equal((await env.get(plan)).lastDueDate, "2027-05-01");
  const [entry] = await env.history(order.id);
  assert.equal(entry.operation, "generate-preventive");
  assert.deepEqual([entry.details.preventivePlanId, entry.details.planVersion], [plan.id, 1]);
  assert.equal(entry.details.occurrences[0].dueDate, "2027-05-01");
  assert.equal((await env.planHistory(plan)).at(-1).operation, "generate-preventive");
});

test("a plan without a thing opens an order with description and place, authorized if internal", async () => {
  const env = setup();
  const { template } = await TemplateCommands.createTemplate(env.unitOfWork, scope, {
    idempotencyKey: "t",
    name: "Revision",
    lines: [{ description: "Revisar", quantity: qty("1") }],
  });
  const plan = await env.create({
    subject: undefined,
    description: "Tablero",
    place: "Sala",
    template: { templateId: template.id },
  });
  env.at(utc("2027-05-01T00:00:00"));
  const [order] = (await env.generate(plan)).orders;
  assert.deepEqual([order.items, order.description, order.place], [[], "Tablero", "Sala"]);
  assert.deepEqual(
    order.lines.map((l) => [l.description, l.status, l.template]),
    [["Revisar", "authorized", { templateId: template.id, version: 1 }]],
  );
});

test("a retired template stops generation without consuming the occurrence or a number", async () => {
  const env = setup();
  const { template } = await TemplateCommands.createTemplate(env.unitOfWork, scope, {
    idempotencyKey: "t",
    name: "Revision",
    lines: [{ description: "Revisar", quantity: qty("1") }],
  });
  await assert.rejects(
    env.create({ template: { templateId: template.id, version: 2 } }),
    named("UnknownTemplateVersionError"),
  );
  const plan = await env.create({ template: { templateId: template.id, version: 1 } });
  await TemplateCommands.retireTemplate(env.unitOfWork, scope, {
    idempotencyKey: "r",
    templateId: template.id,
    expectedVersion: 1,
  });
  env.at(utc("2027-05-01T00:00:00"));
  await assert.rejects(env.generate(plan), named("TemplateRetiredError"));
  assert.equal(await env.orders(), 0);
  assert.equal((await env.get(plan)).lastDueDate, undefined);
  await assert.rejects(
    env.create({ template: { templateId: template.id } }),
    named("TemplateRetiredError"),
  );
  const fixed = await env.revise(plan);
  assert.equal((await env.generate(fixed)).orders[0].number, 1000);
});

test("monthly plans keep the anchor day and fall on the last day of shorter months", async () => {
  const env = setup();
  const plan = await env.create({ calendar: monthly() });
  const steps = [
    ["2027-01-31T00:00:00", "2027-01-31"],
    ["2027-02-27T23:59:00", null],
    ["2027-02-28T00:00:00", "2027-02-28"],
    ["2027-03-30T23:59:00", null],
    ["2027-03-31T00:00:00", "2027-03-31"],
    ["2027-04-30T00:00:00", "2027-04-30"],
  ];
  for (const [instant, date] of steps) {
    env.at(utc(instant));
    assert.deepEqual(await env.due(plan), date === null ? [] : [[date, date, 1]], instant);
  }
  const leap = await env.create({ calendar: monthly({ startDate: "2028-01-31", every: 1 }) });
  env.at(utc("2028-02-29T00:00:00"));
  assert.deepEqual(await env.due(leap), [["2028-01-31", "2028-02-29", 2]]);
  const yearly = await env.create({ calendar: monthly({ startDate: "2028-02-29", every: 12 }) });
  env.at(utc("2029-02-28T00:00:00"));
  assert.deepEqual(await env.due(yearly), [["2028-02-29", "2029-02-28", 2]]);
});

test("dates turn at midnight of the plan time zone, across a daylight saving change", async () => {
  const env = setup();
  const plan = await env.create({
    calendar: daily({ startDate: "2027-03-13", every: 1, timeZone: "America/New_York" }),
  });
  const steps = [
    ["2027-03-13T04:59:59", null],
    ["2027-03-13T05:00:00", "2027-03-13"],
    ["2027-03-14T04:59:59", null],
    ["2027-03-14T05:00:00", "2027-03-14"],
    // Desde el 14 rige el horario de verano: la medianoche local es una hora antes en UTC.
    ["2027-03-15T03:59:59", null],
    ["2027-03-15T04:00:00", "2027-03-15"],
  ];
  for (const [instant, date] of steps) {
    env.at(utc(instant));
    assert.deepEqual(await env.due(plan), date === null ? [] : [[date, date, 1]], instant);
  }
});

test("overdue calendar occurrences are grouped into one order", async () => {
  const env = setup();
  const plan = await env.create();
  env.at(utc("2027-06-05T00:00:00"));
  assert.deepEqual(await env.due(plan), [["2027-05-01", "2027-05-31", 4]]);
  assert.equal(await env.orders(), 1);
  env.at(utc("2027-06-30T00:00:00"));
  assert.deepEqual(await env.due(plan), [["2027-06-10", "2027-06-30", 3]]);
  assert.equal(await env.orders(), 2);
});

test("generating again never duplicates, with the same key, another one or at once", async () => {
  const env = setup();
  const plan = await env.create({ usage: byKm() });
  env.at(utc("2027-05-01T00:00:00"));
  await env.read(plan, "10000");
  const first = await env.generate(plan, "k");
  assert.deepEqual([first.orders.length, first.occurrences.length], [1, 2]);
  assert.deepEqual(await env.generate(plan, "k"), { ...first, status: "replayed" });
  assert.deepEqual((await env.generate(plan)).orders, []);
  assert.equal(await env.orders(), 1);

  env.at(utc("2027-05-11T00:00:00"));
  const at = await Promise.all([env.generate(plan), env.generate(plan), env.generate(plan)]);
  assert.deepEqual(at.map((result) => result.orders.length).toSorted(), [0, 0, 1]);
  assert.equal(await env.orders(), 2);
});

test("calendar and usage due together open one order that both occurrences point to", async () => {
  const env = setup();
  const plan = await env.create({ usage: byKm() });
  env.at(utc("2027-05-11T00:00:00"));
  await env.read(plan, "25000");
  const { orders, occurrences } = await env.generate(plan);
  assert.equal(orders.length, 1);
  assert.equal(await env.orders(), 1);
  const [order] = orders;
  assert.deepEqual(
    occurrences.map((o) => [o.kind, o.dueDate ?? o.threshold, o.covered, o.orderId]),
    [
      ["calendar", "2027-05-11", 2, order.id],
      ["usage", "20000", 2, order.id],
    ],
  );
  const listed = await PreventiveQueries.listOccurrences(env.unitOfWork, scope, plan.id);
  assert.deepEqual(listed.items, occurrences);
  const stored = await env.get(plan);
  assert.deepEqual([stored.lastDueDate, stored.lastThreshold], ["2027-05-11", "20000"]);
  const history = await env.history(order.id);
  assert.deepEqual(
    history.map((entry) => entry.operation),
    ["generate-preventive"],
  );
  assert.deepEqual(
    history[0].details.occurrences.map((o) => [o.kind, o.dueDate ?? o.threshold]),
    [
      ["calendar", "2027-05-11"],
      ["usage", "20000"],
    ],
  );
});

test("a threshold count beyond the safe integers is rejected and generates nothing", async () => {
  const env = setup();
  const usage = byKm({ every: qty("1") });
  const plan = await env.create({ usage });
  env.at(utc("2027-05-01T00:00:00"));
  await env.read(plan, "9007199254740992");
  const history = await env.planHistory(plan);
  await assert.rejects(env.generate(plan), named("UsageCountOutOfRangeError"));
  assert.equal(await env.orders(), 0);
  const stored = await env.get(plan);
  assert.deepEqual([stored.lastDueDate, stored.lastThreshold], [undefined, undefined]);
  assert.deepEqual(await env.planHistory(plan), history);
  const edge = await env.create({ calendar: undefined, usage });
  await env.read(edge, "9007199254740991");
  const { orders, occurrences } = await env.generate(edge);
  assert.deepEqual([orders[0].number, occurrences[0].covered], [1000, Number.MAX_SAFE_INTEGER]);
});

test("an idempotency key reused for another plan is a conflict", async () => {
  const env = setup();
  const first = await env.create();
  const second = await env.create();
  env.at(utc("2027-05-01T00:00:00"));
  await env.generate(first, "k");
  await assert.rejects(env.generate(second, "k"), { code: "IDEMPOTENCY_KEY_CONFLICT" });
  assert.equal(await env.orders(), 1);
});

test("revising a plan never generates a covered date again", async () => {
  const env = setup();
  const plan = await env.create();
  env.at(utc("2027-05-11T00:00:00"));
  assert.deepEqual(await env.due(plan), [["2027-05-01", "2027-05-11", 2]]);
  const revised = await env.revise(plan, { calendar: daily({ every: 1 }) });
  assert.equal(revised.version, 2);
  assert.deepEqual(
    revised.versions.map((v) => v.calendar.every),
    [10, 1],
  );
  assert.deepEqual(await env.due(revised), []);
  env.at(utc("2027-05-13T00:00:00"));
  assert.deepEqual(await env.due(revised), [["2027-05-12", "2027-05-13", 2]]);
  await assert.rejects(env.revise(plan), named("StalePreventivePlanVersionError"));
});

test("usage generates one order for the thresholds crossed since the last one", async () => {
  const env = setup();
  const plan = await env.create({ calendar: undefined, usage: byKm({ startAt: qty("500") }) });
  assert.deepEqual(await env.due(plan), []);
  await env.read(plan, "10499.9");
  assert.deepEqual(await env.due(plan), []);
  await env.read(plan, "10500");
  assert.deepEqual(await env.due(plan), [["10500", "10500", 1]]);
  assert.deepEqual(await env.due(plan), []);
  await env.read(plan, "45000");
  assert.deepEqual(await env.due(plan), [["20500", "40500", 3]]);
  const stored = await env.get(plan);
  assert.deepEqual([stored.lastReading, stored.lastThreshold], ["45000", "40500"]);
});

test("a reading lower than the last is rejected and changes nothing", async () => {
  const env = setup();
  const plan = await env.create({ calendar: undefined, usage: byKm() });
  const { status, reading } = await env.read(plan, "100.5");
  assert.deepEqual(
    [status, reading.value, reading.actorId, reading.planId],
    ["applied", "100.5", "ana", plan.id],
  );
  await env.read(plan, "100.50");
  const history = await env.planHistory(plan);
  await assert.rejects(env.read(plan, "100.4"), named("UsageReadingBelowLastError"));
  await assert.rejects(env.read(plan, "-1"), named("InvalidUsageReadingError"));
  assert.equal((await env.get(plan)).lastReading, "100.50");
  assert.deepEqual(await env.planHistory(plan), history);
  const calendarOnly = await env.create();
  await assert.rejects(env.read(calendarOnly, "1"), named("UsageNotTrackedError"));
});

test("revising a usage plan keeps covered thresholds and its unit", async () => {
  const env = setup();
  const plan = await env.create({ calendar: undefined, usage: byKm() });
  await env.read(plan, "20000");
  assert.deepEqual(await env.due(plan), [["10000", "20000", 2]]);
  const revised = await env.revise(plan, {
    calendar: undefined,
    usage: byKm({ every: qty("5000") }),
  });
  assert.deepEqual(await env.due(revised), []);
  await env.read(revised, "25000");
  assert.deepEqual(await env.due(revised), [["25000", "25000", 1]]);
  await assert.rejects(
    env.revise(revised, { usage: byKm({ unit: "h" }) }),
    named("UsageUnitChangedError"),
  );
});

test("a deactivated plan generates nothing and accepts no changes", async () => {
  const env = setup();
  const plan = await env.create({ usage: byKm() });
  env.at(utc("2027-05-01T00:00:00"));
  const off = await env.deactivate(plan);
  assert.deepEqual(off.deactivated, { at: "2027-05-01T00:00:00.000Z", actorId: "ana" });
  assert.deepEqual(await env.due(off), []);
  assert.equal(await env.orders(), 0);
  await assert.rejects(env.read(off, "1"), named("InactivePreventivePlanError"));
  await assert.rejects(env.revise(off), named("InactivePreventivePlanError"));
  await assert.rejects(env.deactivate(off), named("InactivePreventivePlanError"));
  const active = await env.create();
  const ids = async (filter) =>
    (await PreventiveQueries.listPlans(env.unitOfWork, scope, filter)).items.map((p) => p.id);
  assert.deepEqual(await ids({ active: true }), [active.id]);
  assert.deepEqual(await ids({ active: false }), [off.id]);
  assert.deepEqual(await ids({}), [off.id, active.id]);
});

test("plans are isolated by company and queries page with a cursor", async () => {
  const env = setup();
  const plans = [await env.create(), await env.create(), await env.create()];
  assert.equal(await env.get(plans[0], other), null);
  await assert.rejects(env.generate(plans[0], "x", other), named("PreventivePlanNotFoundError"));
  await assert.rejects(env.read(plans[0], "1", other), named("PreventivePlanNotFoundError"));
  const list = (page) => PreventiveQueries.listPlans(env.unitOfWork, scope, {}, page);
  const first = await list({ limit: 2, total: true });
  assert.deepEqual([first.items.length, first.total], [2, 3]);
  const next = await list({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(
    next.items.map((p) => p.id),
    [plans[2].id],
  );
  assert.equal(next.nextCursor, undefined);

  for (const instant of ["2027-05-01T00:00:00", "2027-05-11T00:00:00"]) {
    env.at(utc(instant));
    await env.generate(plans[0]);
  }
  const occurrences = (plan, page, who = scope) =>
    PreventiveQueries.listOccurrences(env.unitOfWork, who, plan.id, page);
  const page = await occurrences(plans[0], { limit: 1, total: true });
  assert.deepEqual([page.items[0].dueDate, page.total], ["2027-05-01", 2]);
  const rest = await occurrences(plans[0], { limit: 1, cursor: page.nextCursor });
  assert.deepEqual([rest.items[0].dueDate, rest.nextCursor], ["2027-05-11", undefined]);
  await assert.rejects(
    occurrences(plans[1], { cursor: page.nextCursor }),
    named("InvalidPageCursorError"),
  );
  assert.deepEqual((await occurrences(plans[0], {}, other)).items, []);
  await assert.rejects(
    PreventiveQueries.listPlans(env.unitOfWork, scope, { active: "yes" }),
    named("InvalidOrderQueryError"),
  );
});
