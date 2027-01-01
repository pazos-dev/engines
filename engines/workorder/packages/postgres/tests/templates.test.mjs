import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import { line, other, postgresEnvironment, qty, scope } from "./support/environment.mjs";

const { TemplateCommands, TemplateQueries, WorkOrderQueries } = core;

const service = {
  serviceId: "srv-1",
  variantId: "v1",
  snapshot: { name: "Cambio", variantName: "X", estimatedMinutes: 40 },
};
const content = (name = "Pantalla") => ({
  name,
  lines: [
    {
      description: "Desarmar",
      quantity: qty("2.50"),
      service,
      steps: [{ id: "s1", label: "Sacar tornillos" }],
      materials: [{ materialRef: "flux", quantity: qty("1.000"), unit: "ml" }],
      estimatedMinutes: 30,
    },
    { description: "Armar", quantity: qty("1") },
  ],
});

function templates(env) {
  const { unitOfWork, key } = env;
  const create = async (name, who = scope) =>
    (
      await TemplateCommands.createTemplate(unitOfWork, who, {
        idempotencyKey: key(),
        ...content(name),
      })
    ).template;
  const change = (template, extra) => ({
    idempotencyKey: key(),
    templateId: template.id,
    expectedVersion: template.version,
    ...extra,
  });
  const revise = async (template, name) =>
    (await TemplateCommands.reviseTemplate(unitOfWork, scope, change(template, content(name))))
      .template;
  const retire = async (template) =>
    (await TemplateCommands.retireTemplate(unitOfWork, scope, change(template))).template;
  const applyInput = (order, template, extra = {}) => ({
    idempotencyKey: key(),
    orderId: order.id,
    expectedRevision: order.revision,
    templateId: template.id,
    ...extra,
  });
  const apply = async (order, template, extra, who = scope) =>
    (await TemplateCommands.applyTemplate(unitOfWork, who, applyInput(order, template, extra)))
      .order;
  const list = (filter, page, who = scope) =>
    TemplateQueries.listTemplates(unitOfWork, who, filter, page);
  return { create, revise, retire, apply, applyInput, list };
}

test("parity: versions, retirement, application, listing and history", async () => {
  await parity(async (env) => {
    const { unitOfWork } = env;
    const kit = templates(env);
    const results = [];
    const first = await kit.create("uno");
    const second = await kit.create("dos");
    const third = await kit.create("tres");
    const revised = await kit.revise(first, "uno bis");
    results.push(first, second, third, revised);
    results.push(await failure(kit.revise(first, "tarde")));
    results.push(await failure(kit.revise({ id: "nope", version: 1 }, "x")));

    let order = await env.open({ template: { templateId: first.id, version: 1 } });
    results.push(order);
    const input = kit.applyInput(order, second, { lineIds: ["a", "b"] });
    const applied = await TemplateCommands.applyTemplate(unitOfWork, scope, input);
    results.push(applied, await TemplateCommands.applyTemplate(unitOfWork, scope, input));
    order = applied.order;
    order = await env.run("changeLineScope", order, {
      lineId: "a",
      scope: { quantity: qty("4") },
    });
    order = await env.run("addLine", order, { line: line("manual") });
    results.push(order);
    results.push(await failure(kit.apply(order, second, { lineIds: ["a", "c"] })));
    results.push(await failure(kit.apply(order, second, { version: 7 })));

    const retired = await kit.retire(second);
    results.push(retired, await failure(kit.apply(order, retired)));
    results.push(await failure(kit.revise(retired, "x")), await failure(kit.retire(retired)));

    const internal = await env.open({
      type: "internal",
      customer: undefined,
      items: [],
      description: "d",
      place: "p",
      lines: [],
      template: { templateId: third.id },
    });
    results.push(internal);
    results.push(await WorkOrderQueries.getOrder(unitOfWork, scope, order.id));
    results.push(await TemplateQueries.getTemplate(unitOfWork, scope, revised.id));
    results.push(await TemplateQueries.getTemplate(unitOfWork, other, revised.id));
    const page = await kit.list({}, { limit: 2, total: true });
    results.push(page, await kit.list({}, { limit: 2, cursor: page.nextCursor }));
    results.push(await kit.list({ retired: false }), await kit.list({ retired: true }));
    results.push(await kit.list({}, { total: true }, other));
    results.push(await failure(kit.apply(order, first, {}, other)));
    results.push(await TemplateQueries.templateHistory(unitOfWork, scope, second.id));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));
    return results;
  });
});

test("parity: every accepted estimate survives being copied to an order", async () => {
  await parity(async (env) => {
    const { template } = await TemplateCommands.createTemplate(env.unitOfWork, scope, {
      idempotencyKey: "big",
      name: "Larga",
      lines: [{ description: "x", quantity: qty("1"), estimatedMinutes: 3_000_000_000 }],
    });
    return env.open({ template: { templateId: template.id } });
  });
});

test("only one of two revisions of the same version is stored", async () => {
  await withDatabase(async ({ app }) => {
    const kit = templates(postgresEnvironment(app));
    const template = await kit.create("uno");
    const results = await Promise.allSettled([
      kit.revise(template, "a"),
      kit.revise(template, "b"),
    ]);
    assert.deepEqual(results.map((result) => result.reason?.name ?? "ok").toSorted(), [
      "StaleTemplateVersionError",
      "ok",
    ]);
  });
});

test("an application waits for a retirement in progress and then is rejected", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = templates(env);
    const template = await kit.create("uno");
    const order = await env.open({ lines: [] });
    const blocker = await admin.connect();
    let applying;
    try {
      await blocker.query("begin");
      await blocker.query("update workorder.work_templates set retired_at = now(), retired_by='x'");
      applying = failure(kit.apply(order, template));
      let settled = false;
      applying.then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(settled, false);
      await blocker.query("commit");
    } finally {
      blocker.release();
    }
    assert.equal(await applying, "TemplateRetiredError");
    assert.deepEqual((await WorkOrderQueries.getOrder(env.unitOfWork, scope, order.id)).lines, []);
  });
});

test("paging never skips a template whose creation commits after later ones", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = templates(env);
    await kit.create("cero");

    let reached;
    let release;
    const inserted = new Promise((resolve) => (reached = resolve));
    const gate = new Promise((resolve) => (release = resolve));
    const held = {
      run: (who, work) =>
        env.unitOfWork.run(who, async (repositories) => {
          const result = await work(repositories);
          reached();
          await gate;
          return result;
        }),
    };
    const pending = TemplateCommands.createTemplate(held, scope, {
      idempotencyKey: "held",
      ...content("pendiente"),
    });
    let others;
    let first;
    try {
      await inserted;
      others = Promise.all([kit.create("uno"), kit.create("dos")]);
      await Promise.race([others, new Promise((resolve) => setTimeout(resolve, 500))]);
      // Otra empresa no espera por la creacion pendiente.
      await kit.create("ajena", other);
      first = await kit.list({}, { limit: 2 });
    } finally {
      release();
    }
    await Promise.all([pending, others]);

    const walk = async (page) => {
      const items = [...page.items];
      for (let cursor = page.nextCursor; cursor !== undefined;) {
        const next = await kit.list({}, { limit: 2, cursor });
        items.push(...next.items);
        cursor = next.nextCursor;
      }
      return items.map((template) => template.id);
    };
    const seen = await walk(first);
    const all = await walk(await kit.list({}, { limit: 2 }));
    assert.equal(all.length, 4);
    assert.deepEqual(seen, all.slice(0, seen.length));
  });
});

test("versions are append-only and a template is never deleted", async () => {
  await withDatabase(async ({ app, admin }) => {
    const kit = templates(postgresEnvironment(app));
    await kit.create("uno");
    for (const statement of [
      "update workorder.work_template_versions set name = 'x'",
      "delete from workorder.work_template_versions",
      "delete from workorder.work_templates",
    ]) {
      await assert.rejects(admin.query(statement), /append-only/, statement);
    }
  });
});

test("opening a rework and applying its template to the original never deadlock", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = templates(env);
    const template = await kit.create("uno");
    let original = await env.open({ items: [], lines: [], description: "d", place: "p" });
    original = (
      await core.ClosingCommands.closeOrder(env.unitOfWork, scope, {
        idempotencyKey: env.key(),
        orderId: original.id,
        expectedRevision: original.revision,
        reason: "sin lineas",
      })
    ).order;
    const pause = () => new Promise((resolve) => setTimeout(resolve, 200));
    const blocker = await admin.connect();
    let settled;
    try {
      // El retrabajo se detiene al numerar, con sus bloqueos tomados, y recien ahi se aplica.
      await blocker.query("begin");
      await blocker.query("select 1 from workorder.order_counters for update");
      const opening = env.open({
        originalOrderId: original.id,
        template: { templateId: template.id },
      });
      settled = Promise.allSettled([opening]);
      await pause();
      const applying = kit.apply(original, template);
      settled = Promise.allSettled([opening, applying]);
      await pause();
      await blocker.query("commit");
    } finally {
      blocker.release();
    }
    const [opened, applied] = await settled;
    assert.equal(opened.reason, undefined);
    assert.equal(opened.value.originalOrderId, original.id);
    assert.equal(applied.reason?.name, "OrderClosedError", applied.reason?.message);
  });
});
