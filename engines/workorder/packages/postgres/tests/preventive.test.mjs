import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import { customer, other, postgresEnvironment, qty, scope } from "./support/environment.mjs";

const { PreventiveCommands, PreventiveQueries, TemplateCommands, WorkOrderQueries } = core;

const content = (extra = {}) => ({
  name: "Servicio",
  type: "internal",
  subject: { kind: "compressor", label: "Compresor", plannedDestination: "to_stock" },
  calendar: {
    startDate: "2026-03-01",
    every: 1,
    unit: "month",
    timeZone: "America/New_York",
  },
  usage: { every: qty("100.5"), unit: "h" },
  promiseAfterMinutes: 60,
  ...extra,
});

function preventive(env) {
  const { unitOfWork, key } = env;
  const create = async (extra = {}, who = scope) =>
    (
      await PreventiveCommands.createPlan(unitOfWork, who, {
        idempotencyKey: key(),
        ...content(extra),
      })
    ).plan;
  const versioned = (plan) => ({
    idempotencyKey: key(),
    planId: plan.id,
    expectedVersion: plan.version,
  });
  const revise = async (plan, extra = {}) =>
    (
      await PreventiveCommands.revisePlan(unitOfWork, scope, {
        ...content(extra),
        ...versioned(plan),
      })
    ).plan;
  const deactivate = async (plan) =>
    (await PreventiveCommands.deactivatePlan(unitOfWork, scope, versioned(plan))).plan;
  const generate = (plan, idempotencyKey = key(), who = scope, unit = unitOfWork) =>
    PreventiveCommands.generateDue(unit, who, { idempotencyKey, planId: plan.id });
  const read = (plan, value, who = scope, unit = unitOfWork) =>
    PreventiveCommands.recordReading(unit, who, {
      idempotencyKey: key(),
      planId: plan.id,
      value: qty(value),
    });
  return { create, revise, deactivate, generate, read };
}

/** Dias despues del inicio del reloj de pruebas, 2026-03-01T10:00Z. */
const day = (n) => new Date(Date.UTC(2026, 2, 1 + n, 10));

test("parity: plans, readings, generation, revision, deactivation, queries and history", async () => {
  await parity(async (env) => {
    const { unitOfWork, at } = env;
    const kit = preventive(env);
    const results = [];
    const { template } = await TemplateCommands.createTemplate(unitOfWork, scope, {
      idempotencyKey: "t",
      name: "Revision",
      lines: [{ description: "Revisar", quantity: qty("1.50") }],
    });
    const first = await kit.create({ template: { templateId: template.id } });
    const second = await kit.create({
      type: "customer",
      customer,
      subject: undefined,
      description: "Tablero",
      place: "Sala",
      usage: undefined,
    });
    results.push(first, second);
    results.push(await failure(kit.create({ calendar: undefined, usage: undefined })));
    results.push(await failure(kit.create({ template: { templateId: "nope" } })));

    results.push(await kit.generate(first, "g1"), await kit.generate(first, "g1"));
    results.push(await kit.read(first, "250.50"), await failure(kit.read(first, "250.4")));
    results.push(await failure(kit.read(second, "1")));
    at(day(95));
    results.push(await kit.generate(first), await kit.generate(first), await kit.generate(second));
    const revised = await kit.revise(first, { usage: { every: qty("50"), unit: "h" } });
    results.push(revised, await failure(kit.revise(first)));
    results.push(await failure(kit.revise(revised, { usage: { every: qty("1"), unit: "km" } })));
    results.push(await kit.generate(revised));
    await kit.read(revised, "300");
    results.push(await kit.generate(revised));
    results.push(await kit.deactivate(second), await kit.generate(second));
    results.push(await failure(kit.deactivate({ ...second, version: 1 })));

    const plans = (filter, page, who = scope) =>
      PreventiveQueries.listPlans(unitOfWork, who, filter, page);
    const page = await plans({}, { limit: 1, total: true });
    results.push(page, await plans({}, { limit: 1, cursor: page.nextCursor }));
    results.push(await plans({ active: true }, { total: true }));
    results.push(await plans({ active: false }, { total: true }));
    results.push(await plans({}, { total: true }, other));
    const occurrences = (plan, options) =>
      PreventiveQueries.listOccurrences(unitOfWork, scope, plan.id, options);
    const some = await occurrences(first, { limit: 2, total: true });
    results.push(some, await occurrences(first, { cursor: some.nextCursor }));
    results.push(await PreventiveQueries.getPlan(unitOfWork, scope, first.id));
    results.push(await PreventiveQueries.getPlan(unitOfWork, other, first.id));
    results.push(await failure(kit.generate(first, "x", other)));
    results.push(await PreventiveQueries.planHistory(unitOfWork, scope, first.id));
    results.push(await WorkOrderQueries.listOrders(unitOfWork, scope, {}, { total: true }));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, some.items[0].orderId));
    return results;
  });
});

test("parity: a threshold count beyond the safe integers opens no order", async () => {
  const results = await parity(async (env) => {
    const { unitOfWork } = env;
    const kit = preventive(env);
    const usage = { every: qty("1"), unit: "h" };
    const plan = await kit.create({ usage });
    await kit.read(plan, "9007199254740992");
    const rejected = await failure(kit.generate(plan));
    const huge = await kit.create({ calendar: undefined, usage });
    await kit.read(huge, "100000000000000000000");
    const beyondBigint = await failure(kit.generate(huge));
    const orders = await WorkOrderQueries.listOrders(unitOfWork, scope, {}, { total: true });
    const stored = await PreventiveQueries.getPlan(unitOfWork, scope, plan.id);
    const edge = await kit.create({ calendar: undefined, usage });
    await kit.read(edge, "9007199254740991");
    const accepted = await kit.generate(edge);
    return [rejected, beyondBigint, orders.total, stored, accepted];
  });
  const [rejected, beyondBigint, total, stored, accepted] = results;
  assert.deepEqual(
    [rejected, beyondBigint, total],
    ["UsageCountOutOfRangeError", "UsageCountOutOfRangeError", 0],
  );
  assert.deepEqual([stored.lastDueDate, stored.lastThreshold], [undefined, undefined]);
  assert.deepEqual(
    [accepted.orders[0].number, accepted.occurrences[0].covered],
    [1000, Number.MAX_SAFE_INTEGER],
  );
});

const orderCount = async (env) =>
  (await WorkOrderQueries.listOrders(env.unitOfWork, scope, {}, { total: true })).total;

test("concurrent generations of one plan open each occurrence once", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = preventive(env);
    const plan = await kit.create();
    await kit.read(plan, "101");
    const results = await Promise.all([1, 2, 3, 4].map(() => kit.generate(plan)));
    assert.deepEqual(results.map((result) => result.orders.length).toSorted(), [0, 0, 0, 1]);
    assert.deepEqual(results.map((result) => result.occurrences.length).toSorted(), [0, 0, 0, 2]);
    assert.equal(await orderCount(env), 1);

    // Vencidas las claves idempotentes, la misma clave tampoco repite la orden.
    env.at(day(31));
    assert.equal((await kit.generate(plan, "monthly")).orders.length, 1);
    await admin.query("delete from workorder.idempotency_keys");
    const again = await kit.generate(plan, "monthly");
    assert.deepEqual([again.status, again.orders], ["applied", []]);
    assert.equal(await orderCount(env), 2);
  });
});

/** Unidad de trabajo que no confirma hasta que se la suelta. */
function holding(unitOfWork) {
  let reached;
  let release;
  const done = new Promise((resolve) => (reached = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const held = {
    run: (who, work) =>
      unitOfWork.run(who, async (tx) => {
        const result = await work(tx);
        reached();
        await gate;
        return result;
      }),
  };
  return { held, done, release };
}

async function isWaiting(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  return !settled;
}

test("a generation and a lower reading wait for the reading in progress", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = preventive(env);
    const plan = await kit.create({ calendar: undefined });
    const { held, done, release } = holding(env.unitOfWork);
    const reading = kit.read(plan, "200", scope, held);
    let generating;
    let lower;
    try {
      await done;
      generating = kit.generate(plan);
      lower = failure(kit.read(plan, "150"));
      assert.equal(await isWaiting(generating), true);
    } finally {
      release();
    }
    await reading;
    assert.equal((await generating).occurrences[0].threshold, "100.5");
    assert.equal(await lower, "UsageReadingBelowLastError");
  });
});

test("versions, readings and occurrences are append-only and scoped by company", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = preventive(env);
    const plan = await kit.create();
    await kit.read(plan, "101");
    await kit.generate(plan);
    for (const statement of [
      "update workorder.preventive_plan_versions set actor_id = 'x'",
      "delete from workorder.preventive_plan_versions",
      "update workorder.preventive_readings set value = 0",
      "delete from workorder.preventive_readings",
      "update workorder.preventive_occurrences set covered = 9",
      "delete from workorder.preventive_occurrences",
      "delete from workorder.preventive_plans",
    ]) {
      await assert.rejects(admin.query(statement), /append-only/, statement);
    }
    for (const column of ["due_date", "threshold"]) {
      await assert.rejects(
        admin.query(
          `insert into workorder.preventive_occurrences (company_id, plan_id, sequence, kind,
             due_date, first_due_date, threshold, first_threshold, covered, plan_version, order_id,
             actor_id, at)
           select company_id, plan_id, 99, kind, due_date, first_due_date, threshold,
             first_threshold, covered, plan_version, order_id, actor_id, at
             from workorder.preventive_occurrences where ${column} is not null`,
        ),
        new RegExp(`duplicate key.*_${column}_key`),
      );
    }
    for (const table of ["preventive_plans", "preventive_readings", "preventive_occurrences"]) {
      const { rows } = await app.query(`select count(*)::int as total from workorder.${table}`);
      assert.equal(rows[0].total, 0, table);
    }
    assert.equal(await PreventiveQueries.getPlan(env.unitOfWork, other, plan.id), null);
  });
});
