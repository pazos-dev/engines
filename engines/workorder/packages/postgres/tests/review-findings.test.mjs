import test from "node:test";
import {
  AuthorizationCommands,
  ClosingCommands,
  ExecutionCommands,
  MaterialCommands,
  OutputCommands,
} from "@pazos-dev/workorder-core";

import { qty } from "../../core/tests/domain/fixtures.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, scope } from "./support/environment.mjs";

const thing = (id, kind = "item") => ({ kind, id });

test("parity: handover units, delivered destinations and late compensations", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const results = [];
    const send = async (api, command, order, extra) =>
      (
        await api[command](unitOfWork, scope, {
          idempotencyKey: env.key(),
          orderId: order.id,
          expectedRevision: order.revision,
          ...extra,
        })
      ).order;
    const dispose = (order, target, destination = "returned_unrepaired") =>
      send(OutputCommands, "recordDestination", order, {
        target,
        destination,
        reason: "sin arreglo",
      });
    const fact = (order, factId, kind, extra = {}) =>
      send(MaterialCommands, "recordMaterialFact", order, {
        lineId: "l1",
        factId,
        kind,
        materialRef: "flux",
        quantity: qty("1"),
        unit: "ml",
        ...extra,
      });
    const handOver = (order, things) =>
      send(ClosingCommands, "recordHandover", order, { things, receivedBy: "Juan" });

    const finish = async (order) => {
      const approved = await send(AuthorizationCommands, "authorizeLines", order, {
        decidedBy: "cliente",
        channel: "phone",
        lines: [{ lineId: "l1", revision: order.lines[0].revision }],
      });
      const started = await run("startLine", approved, { lineId: "l1" });
      return send(ExecutionCommands, "recordExecution", started, {
        lineId: "l1",
        executionId: "x1",
        quantity: qty("1"),
        effectiveAt: hour(1),
      });
    };

    let order = await env.open({
      items: [item("i1")],
      lines: [line("l1", { itemIds: ["i1"] })],
      outputs: [
        {
          id: "out1",
          kind: "board",
          label: "Placa",
          description: "Reparada",
          itemIds: ["i1"],
          replacesItem: true,
          plannedDestination: "returned_repaired",
        },
      ],
    });
    at(hour(1));
    order = await fact(order, "u1", "used", { quantity: qty("3") });
    order = await finish(order);
    order = await dispose(order, thing("i1"));
    order = await dispose(order, thing("out1", "output"));
    order = await send(ClosingCommands, "closeOrder", order, {});
    results.push(await failure(handOver(order, [thing("i1"), thing("out1", "output")])));
    order = await handOver(order, [thing("out1", "output")]);
    order = await send(ClosingCommands, "reopenOrder", order, { reason: "volvio" });
    results.push(await failure(dispose(order, thing("out1", "output"), "to_stock")));
    // Linea reabierta: la compensacion sale sin esperar a que vuelva a terminar.
    order = await run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
    order = await fact(order, "r1", "returned", { reversesFactId: "u1" });
    results.push(order, await env.messages());
    return results;
  });
});

test("parity: a unit sent to stock stays there after reopening", async () => {
  await parity(async (env) => {
    const { unitOfWork, at } = env;
    const results = [];
    const send = async (api, command, order, extra) =>
      (
        await api[command](unitOfWork, scope, {
          idempotencyKey: env.key(),
          orderId: order.id,
          expectedRevision: order.revision,
          ...extra,
        })
      ).order;
    const dispose = (order, target, destination) =>
      send(OutputCommands, "recordDestination", order, { target, destination, reason: "motivo" });
    const replacement = (id, itemIds) => ({
      id,
      kind: "board",
      label: "Placa",
      description: "Reparada",
      itemIds,
      replacesItem: true,
      plannedDestination: "to_stock",
    });

    let order = await env.open({ items: [item("i1"), item("i2")], lines: [], outputs: [] });
    at(hour(1));
    order = await send(OutputCommands, "addOutput", order, {
      output: { ...replacement("p1", ["i1"]), replacesItem: false },
    });
    order = await dispose(order, thing("i1"), "to_stock");
    order = await dispose(order, thing("i2"), "returned_repaired");
    order = await dispose(order, thing("p1", "output"), "to_stock");
    order = await send(ClosingCommands, "closeOrder", order, { reason: "listo" });
    order = await send(ClosingCommands, "reopenOrder", order, { reason: "volvio" });
    results.push(
      await failure(
        send(OutputCommands, "addOutput", order, { output: replacement("r1", ["i1"]) }),
      ),
    );
    results.push(await failure(dispose(order, thing("i1"), "returned_repaired")));
    order = await send(OutputCommands, "addOutput", order, {
      output: replacement("r2", ["i2"]),
    });
    order = await dispose(order, thing("r2", "output"), "to_stock");
    results.push(await failure(send(ClosingCommands, "closeOrder", order, { reason: "listo" })));
    results.push(order, await env.messages());
    return results;
  });
});
