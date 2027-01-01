import test from "node:test";
import {
  ClosingCommands,
  OutputCommands,
  SecretCommands,
  TimeCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { fakeCipher } from "../../core/tests/application/secret-cipher.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, scope } from "./support/environment.mjs";

const thing = (id, kind = "item") => ({ kind, id });

test("parity: re-entry of delivered things, its rejections and its replay", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const results = [];
    const change = (order, extra) => ({
      idempotencyKey: env.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      ...extra,
    });
    const send = async (api, command, order, extra) =>
      (await api[command](unitOfWork, scope, change(order, extra))).order;
    const dispose = (order, target) =>
      send(OutputCommands, "recordDestination", order, {
        target,
        destination: "returned_unrepaired",
        reason: "sin arreglo",
      });
    const timer = (order) =>
      TimeCommands.startTimer(unitOfWork, scope, {
        idempotencyKey: env.key(),
        orderId: order.id,
        lineId: "l2",
        technicianId: "tec",
      });
    const secret = (order) =>
      SecretCommands.setSecret(
        unitOfWork,
        scope,
        change(order, { itemId: "i1", secret: "1234" }),
        fakeCipher(),
      );

    let order = await env.open({
      items: [item("i1"), item("i2")],
      lines: [],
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
        {
          id: "part1",
          kind: "part",
          label: "Bateria",
          description: "Retirada",
          itemIds: ["i2"],
          replacesItem: false,
          plannedDestination: "returned_repaired",
        },
      ],
    });
    at(hour(1));
    order = await dispose(order, thing("i1"));
    order = await dispose(order, thing("i2"));
    order = await dispose(order, thing("out1", "output"));
    order = await dispose(order, thing("part1", "output"));
    order = await send(ClosingCommands, "closeOrder", order, { reason: "nada que hacer" });
    order = await send(ClosingCommands, "recordHandover", order, {
      things: [thing("out1", "output"), thing("part1", "output")],
      receivedBy: "Juan",
    });
    order = await send(ClosingCommands, "reopenOrder", order, { reason: "volvio" });
    order = await run("addLine", order, { line: line("l2", { itemIds: ["i1"] }) });
    order = await run("cancelLine", order, { lineId: "l2", reason: "no" });
    results.push(await failure(secret(order)));
    results.push(
      await failure(
        send(ClosingCommands, "recordReentry", order, {
          things: [thing("i2")],
          broughtBy: "Juan",
        }),
      ),
    );

    const input = change(order, { things: [thing("i1")], broughtBy: "Juan" });
    const back = await ClosingCommands.recordReentry(unitOfWork, scope, input);
    results.push(back, await ClosingCommands.recordReentry(unitOfWork, scope, input));
    order = (await secret(back.order)).order;
    order = await run("addLine", order, { line: line("l3", { itemIds: ["i1"] }) });
    order = await run("setLineItems", order, { lineId: "l3", itemIds: ["i2"] });
    order = await run("cancelLine", order, { lineId: "l3", reason: "no" });
    results.push(await failure(timer(order)));
    for (const target of [
      thing("i1"),
      thing("i2"),
      thing("out1", "output"),
      thing("part1", "output"),
    ]) {
      order = await dispose(order, target);
    }
    order = await send(ClosingCommands, "closeOrder", order, { reason: "listo" });
    // La salida no volvio; la entrada si.
    results.push(
      await failure(
        send(ClosingCommands, "recordHandover", order, {
          things: [thing("out1", "output")],
          receivedBy: "Juan",
        }),
      ),
    );
    order = await send(ClosingCommands, "recordHandover", order, {
      things: [thing("i1")],
      receivedBy: "Juan",
    });
    order = await send(ClosingCommands, "recordReentry", order, {
      things: [thing("i1"), thing("out1", "output")],
      broughtBy: "Ana",
    });
    results.push(
      order,
      await WorkOrderQueries.getOrder(unitOfWork, scope, order.id),
      await WorkOrderQueries.history(unitOfWork, scope, order.id),
      await env.messages(),
    );
    return results;
  });
});
