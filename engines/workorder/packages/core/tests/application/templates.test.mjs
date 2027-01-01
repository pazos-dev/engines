import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { engine, line, named, other, scope } from "./support.mjs";

const { AuthorizationQueries, ClosingCommands, TemplateCommands } = core;
const { TemplateQueries, WorkOrderCommands } = core;
const service = {
  serviceId: "srv-1",
  variantId: "v1",
  snapshot: { name: "Cambio de pantalla", estimatedMinutes: 40 },
};
const content = (extra = {}) => ({
  name: "Cambio de pantalla",
  lines: [
    {
      description: "Desarmar",
      quantity: qty("1"),
      service,
      steps: [{ id: "s1", label: "Sacar tornillos" }],
      materials: [{ materialRef: "flux", quantity: qty("2.50"), unit: "ml" }],
      estimatedMinutes: 30,
    },
    { description: "Armar", quantity: qty("2") },
  ],
  ...extra,
});

function setup() {
  const env = engine();
  const { unitOfWork, key } = env;
  const create = async (extra = {}, who = scope) =>
    (
      await TemplateCommands.createTemplate(unitOfWork, who, {
        idempotencyKey: key(),
        ...content(),
        ...extra,
      })
    ).template;
  const change = (template, extra) => ({
    idempotencyKey: key(),
    templateId: template.id,
    expectedVersion: template.version,
    ...extra,
  });
  const revise = async (template, extra = {}) =>
    (
      await TemplateCommands.reviseTemplate(
        unitOfWork,
        scope,
        change(template, { ...content(), ...extra }),
      )
    ).template;
  const retire = async (template) =>
    (await TemplateCommands.retireTemplate(unitOfWork, scope, change(template))).template;
  const applyInput = (order, template, extra = {}) => ({
    idempotencyKey: key(),
    orderId: order.id,
    expectedRevision: order.revision,
    templateId: template.id,
    ...extra,
  });
  const apply = async (order, template, extra) =>
    (await TemplateCommands.applyTemplate(unitOfWork, scope, applyInput(order, template, extra)))
      .order;
  const getTemplate = (id, who = scope) => TemplateQueries.getTemplate(unitOfWork, who, id);
  const list = (filter, page, who = scope) =>
    TemplateQueries.listTemplates(unitOfWork, who, filter, page);
  const templateHistory = (id, who = scope) => TemplateQueries.templateHistory(unitOfWork, who, id);
  return { ...env, create, revise, retire, apply, applyInput, getTemplate, list, templateHistory };
}

const expectedLines = [
  {
    description: "Desarmar",
    quantity: "1",
    service,
    steps: [{ id: "s1", label: "Sacar tornillos" }],
    materials: [{ materialRef: "flux", quantity: "2.50", unit: "ml" }],
    estimatedMinutes: 30,
  },
  { description: "Armar", quantity: "2", steps: [], materials: [] },
];

test("create defines version 1 with lines, steps, materials and duration, audited once", async () => {
  const env = setup();
  const input = { idempotencyKey: "t", ...content() };
  const first = await TemplateCommands.createTemplate(env.unitOfWork, scope, input);
  const again = await TemplateCommands.createTemplate(env.unitOfWork, scope, input);
  assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
  assert.deepEqual(again.template, first.template);
  const { id, ...template } = first.template;
  const version = {
    version: 1,
    name: "Cambio de pantalla",
    lines: expectedLines,
    actorId: "ana",
    at: "2026-03-01T10:00:00.000Z",
  };
  assert.deepEqual(template, { version: 1, name: version.name, versions: [version] });
  assert.deepEqual(await env.getTemplate(id), first.template);
  const history = await env.templateHistory(id);
  assert.deepEqual(
    history.map((e) => [e.subject.kind, e.operation, e.revision, e.actorId]),
    [["template", "create-template", 1, "ana"]],
  );
  await assert.rejects(
    TemplateCommands.createTemplate(env.unitOfWork, scope, { ...input, name: "Otra" }),
    named("IdempotencyKeyConflictError"),
  );
});

test("invalid template content is rejected and nothing is stored", async () => {
  const env = setup();
  const one = (extra) => ({
    lines: [{ description: "x", quantity: qty("1"), ...extra }],
  });
  const cases = [
    [{ name: " " }, "InvalidTemplateNameError"],
    [{ lines: [] }, "InvalidTemplateLinesError"],
    [{ lines: "x" }, "InvalidTemplateLinesError"],
    // eslint-disable-next-line no-sparse-arrays
    [{ lines: [, content().lines[0]] }, "InvalidTemplateLinesError"],
    [one({ description: "" }), "InvalidLineDescriptionError"],
    [one({ quantity: qty("0") }), "InvalidLineQuantityError"],
    [one({ service: { serviceId: "s" } }), "InvalidLineServiceError"],
    [one({ steps: [{ id: "s", label: "" }] }), "InvalidLineStepError"],
    [one({ materials: [{ materialRef: "m" }] }), "InvalidPlannedMaterialError"],
    [one({ estimatedMinutes: 0 }), "InvalidTemplateDurationError"],
    [one({ estimatedMinutes: 1.5 }), "InvalidTemplateDurationError"],
  ];
  for (const [extra, name] of cases) {
    await assert.rejects(env.create(extra), named(name), name);
  }
  assert.deepEqual((await env.list({}, { total: true })).total, 0);
});

test("a change creates a new version, previous ones remain, and needs expectedVersion", async () => {
  const env = setup();
  const first = await env.create();
  const input = {
    idempotencyKey: "rev",
    templateId: first.id,
    expectedVersion: 1,
    name: "Pantalla v2",
    lines: [{ description: "Todo", quantity: qty("1") }],
  };
  const revised = await TemplateCommands.reviseTemplate(env.unitOfWork, scope, input);
  assert.equal(revised.template.version, 2);
  assert.equal(revised.template.name, "Pantalla v2");
  assert.deepEqual(revised.template.versions[0], first.versions[0]);
  const replay = await TemplateCommands.reviseTemplate(env.unitOfWork, scope, input);
  assert.deepEqual([replay.status, replay.template], ["replayed", revised.template]);
  await assert.rejects(env.revise(first), named("StaleTemplateVersionError"));
  await assert.rejects(env.retire(first), named("StaleTemplateVersionError"));
  await assert.rejects(env.revise({ id: "nope", version: 1 }), named("TemplateNotFoundError"));
  assert.deepEqual(await env.getTemplate(first.id), revised.template);
  const history = await env.templateHistory(first.id);
  assert.deepEqual(
    history.map((e) => [e.operation, e.revision]),
    [
      ["create-template", 1],
      ["revise-template", 2],
    ],
  );
});

test("a retired template stays readable but is not revised, retired or applied again", async () => {
  const env = setup();
  const template = await env.create();
  const order = await env.open({ lines: [] });
  const retired = await env.retire(template);
  assert.deepEqual(retired.retired, { at: "2026-03-01T10:00:00.000Z", actorId: "ana" });
  assert.deepEqual(retired.versions, template.versions);
  assert.deepEqual(await env.getTemplate(template.id), retired);
  await assert.rejects(env.revise(retired), named("TemplateRetiredError"));
  await assert.rejects(env.retire(retired), named("TemplateRetiredError"));
  await assert.rejects(env.apply(order, retired), named("TemplateRetiredError"));
  await assert.rejects(env.apply(order, retired, { version: 1 }), named("TemplateRetiredError"));
  await assert.rejects(
    env.open({ lines: [], template: { templateId: template.id } }),
    named("TemplateRetiredError"),
  );
  assert.deepEqual(await env.get(order.id).then((o) => o.lines), []);
  const history = await env.templateHistory(template.id);
  assert.equal(history.at(-1).operation, "retire-template");
});

const copied = (id, index, version = 1, status = "pending") => ({
  id,
  description: expectedLines[index].description,
  quantity: expectedLines[index].quantity,
  executedQuantity: "0",
  materials: expectedLines[index].materials,
  ...(index === 0 ? { service, estimatedMinutes: 30 } : {}),
  itemIds: [],
  steps: index === 0 ? [{ id: "s1", label: "Sacar tornillos", done: false }] : [],
  assignees: [],
  status,
  revision: 1,
  template: { templateId: "memory-1", version },
});

test("opening with a template copies pending lines that never follow the template", async () => {
  const env = setup();
  const template = await env.create();
  const order = await env.open({ template: { templateId: template.id, lineIds: ["a", "b"] } });
  assert.deepEqual(order.lines.slice(1), [copied("a", 0), copied("b", 1)]);
  assert.equal(order.lines[0].id, "l1");
  assert.equal(order.lines[0].template, undefined);
  assert.equal(order.revision, 1);
  await env.revise(template, { lines: [{ description: "Otra", quantity: qty("9") }] });
  await env.retire(await env.getTemplate(template.id));
  assert.deepEqual((await env.get(order.id)).lines, order.lines);
  const [opened] = await env.history(order.id);
  assert.deepEqual(opened.details.template, { templateId: template.id, lineIds: ["a", "b"] });
  assert.deepEqual(opened.details.appliedTemplate, {
    templateId: template.id,
    version: 1,
    lineIds: ["a", "b"],
  });
});

test("applying appends lines with generated ids, one revision, and replays", async () => {
  const env = setup();
  const template = await env.create();
  const order = await env.open();
  const input = env.applyInput(order, template);
  const first = await TemplateCommands.applyTemplate(env.unitOfWork, scope, input);
  const ids = first.order.lines.slice(1).map((l) => l.id);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.every((id) => typeof id === "string" && id !== ""));
  assert.deepEqual(first.order.lines.slice(1), [copied(ids[0], 0), copied(ids[1], 1)]);
  assert.equal(first.order.revision, order.revision + 1);
  await env.revise(template);
  const again = await TemplateCommands.applyTemplate(env.unitOfWork, scope, input);
  assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
  assert.deepEqual(again.order, first.order);
  assert.deepEqual((await env.get(order.id)).lines, first.order.lines);
  const history = await env.history(order.id);
  assert.deepEqual(
    history.map((e) => e.operation),
    ["open-order", "apply-template"],
  );
  assert.deepEqual(history[1].details.appliedTemplate, {
    templateId: template.id,
    version: 1,
    lineIds: ids,
  });
});

test("applying takes the current version unless an earlier one is named", async () => {
  const env = setup();
  const template = await env.create();
  await env.revise(template, { lines: [{ description: "Nueva", quantity: qty("1") }] });
  let order = await env.open({ lines: [] });
  order = await env.apply(order, template, { lineIds: ["a"] });
  order = await env.apply(order, template, { version: 1, lineIds: ["b", "c"] });
  assert.deepEqual(
    order.lines.map((l) => [l.id, l.description, l.template.version]),
    [
      ["a", "Nueva", 2],
      ["b", "Desarmar", 1],
      ["c", "Armar", 1],
    ],
  );
});

test("a rejected application leaves the order unchanged", async () => {
  const env = setup();
  const template = await env.create();
  const order = await env.open();
  const cases = [
    [{ templateId: "nope" }, "TemplateNotFoundError"],
    [{ version: 2 }, "UnknownTemplateVersionError"],
    [{ version: "1" }, "UnknownTemplateVersionError"],
    [{ lineIds: ["a"] }, "InvalidTemplateLineIdsError"],
    [{ lineIds: "ab" }, "InvalidTemplateLineIdsError"],
    [{ lineIds: ["a", "l1"] }, "DuplicateOrderLineError"],
    [{ lineIds: ["a", ""] }, "InvalidLineIdError"],
    [{ expectedRevision: 9 }, "StaleOrderRevisionError"],
    [{ orderId: "nope" }, "OrderNotFoundError"],
  ];
  for (const [extra, name] of cases) {
    await assert.rejects(env.apply(order, template, extra), named(name), name);
  }
  assert.deepEqual((await env.get(order.id)).lines, order.lines);
  assert.equal((await env.history(order.id)).length, 1);
  await assert.rejects(env.open({ template: null }), named("InvalidTemplateIdError"));

  const empty = await env.open({ lines: [], items: [], description: "x", place: "y" });
  const closed = (
    await ClosingCommands.closeOrder(env.unitOfWork, scope, {
      idempotencyKey: env.key(),
      orderId: empty.id,
      expectedRevision: 1,
      reason: "nada",
    })
  ).order;
  await assert.rejects(env.apply(closed, template), named("OrderClosedError"));
});

test("internal orders get copied lines born authorized, with their record", async () => {
  const env = setup();
  const template = await env.create();
  const open = await env.open({ type: "internal", customer: undefined, lines: [] });
  const order = await env.apply(open, template, { lineIds: ["a", "b"] });
  assert.deepEqual(
    order.lines.map((l) => l.status),
    ["authorized", "authorized"],
  );
  const opened = await env.open({
    type: "internal",
    customer: undefined,
    lines: [],
    template: { templateId: template.id },
  });
  assert.deepEqual(
    opened.lines.map((l) => l.status),
    ["authorized", "authorized"],
  );
  for (const each of [order, opened]) {
    const records = await AuthorizationQueries.listAuthorizations(env.unitOfWork, scope, each.id);
    assert.deepEqual(
      records.map((r) => [r.source, r.lines.map((l) => l.lineId)]),
      [["internal", each.lines.map((l) => l.id)]],
    );
  }
});

test("a copied line keeps its origin through changes and hosts cannot claim one", async () => {
  const env = setup();
  const template = await env.create();
  let order = await env.open({
    lines: [],
    template: { templateId: template.id, lineIds: ["a", "b"] },
  });
  order = await env.run("changeLineScope", order, { lineId: "a", scope: { quantity: qty("3") } });
  assert.deepEqual(order.lines[0].template, { templateId: template.id, version: 1 });
  assert.equal(order.lines[0].estimatedMinutes, 30);
  const forged = line("c", { template: { templateId: "x", version: 1 }, estimatedMinutes: 5 });
  order = (
    await WorkOrderCommands.addLine(env.unitOfWork, scope, {
      idempotencyKey: env.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      line: forged,
    })
  ).order;
  assert.equal("template" in order.lines[2], false);
  assert.equal("estimatedMinutes" in order.lines[2], false);
});

test("templates are listed with a cursor bound to company and filter", async () => {
  const env = setup();
  const created = [];
  for (const name of ["a", "b", "c"]) created.push(await env.create({ name }));
  await env.retire(created[1]);
  const page = await env.list({}, { limit: 2, total: true });
  assert.deepEqual([page.items.map((t) => t.name), page.total], [["a", "b"], 3]);
  const rest = await env.list({}, { limit: 2, cursor: page.nextCursor });
  assert.deepEqual([rest.items.map((t) => t.name), rest.nextCursor], [["c"], undefined]);
  const active = await env.list({ retired: false });
  assert.deepEqual(
    active.items.map((t) => t.name),
    ["a", "c"],
  );
  assert.deepEqual(
    (await env.list({ retired: true })).items.map((t) => t.name),
    ["b"],
  );
  await assert.rejects(
    env.list({ retired: false }, { cursor: page.nextCursor }),
    named("InvalidPageCursorError"),
  );
  await assert.rejects(
    env.list({}, { cursor: page.nextCursor }, other),
    named("InvalidPageCursorError"),
  );
  await assert.rejects(env.list({ retired: "no" }), named("InvalidOrderQueryError"));
});

test("another company neither sees nor uses a template, and changes need an actor", async () => {
  const env = setup();
  const template = await env.create();
  assert.equal(await env.getTemplate(template.id, other), null);
  assert.equal(await env.templateHistory(template.id, other), null);
  assert.deepEqual((await env.list({}, {}, other)).items, []);
  await assert.rejects(
    env.open({ lines: [], template: { templateId: template.id } }, other),
    named("TemplateNotFoundError"),
  );
  await assert.rejects(env.create({}, { companyId: "c1" }), named("ActorRequiredError"));
});
