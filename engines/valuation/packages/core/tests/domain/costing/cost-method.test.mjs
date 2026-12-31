import test from "node:test";
import assert from "node:assert/strict";
import {
  COST_METHODS,
  CostMethodConfig,
  CostMethodConfigError,
  CostMethodConfigId,
  CostMethodResolver,
  DomainError,
  WarehouseId,
} from "../../../dist/index.js";

function config(id, method, warehouseId, recordedAt) {
  return CostMethodConfig.create({
    id: CostMethodConfigId.from(id),
    method,
    ...(warehouseId !== undefined ? { warehouseId: WarehouseId.from(warehouseId) } : {}),
    recordedAt,
  });
}

test("cost method configuration resolves warehouse override over company default", () => {
  assert.deepEqual(COST_METHODS, ["weighted-average", "fifo"]);
  const companyDefault = config(
    "config-default",
    "weighted-average",
    undefined,
    "2026-01-01T00:00:00.000Z",
  );
  const override = config("config-warehouse-1", "fifo", "warehouse-1", "2026-01-02T00:00:00.000Z");
  const configs = [companyDefault, override];

  assert.equal(CostMethodResolver.resolve(configs, WarehouseId.from("warehouse-1")), "fifo");
  assert.equal(
    CostMethodResolver.resolve(configs, WarehouseId.from("warehouse-2")),
    "weighted-average",
  );
  assert.equal(companyDefault.method, "weighted-average");
  assert.equal(companyDefault.warehouseId, undefined);
  assert.equal(override.warehouseId.value, "warehouse-1");
  assert.equal(Object.isFrozen(companyDefault), true);
  assert.equal(Object.isFrozen(override), true);
  assert.equal(
    companyDefault.equals(config("config-default", "fifo", undefined, "2026-02-01T00:00:00.000Z")),
    true,
  );
});

test("the latest snapshot wins within the same scope and missing configuration fails with a named error", () => {
  const older = config("config-old", "fifo", undefined, "2026-01-01T00:00:00.000Z");
  const newer = config("config-new", "weighted-average", undefined, "2026-02-01T00:00:00.000Z");
  assert.equal(
    CostMethodResolver.resolve([newer, older], WarehouseId.from("warehouse-1")),
    "weighted-average",
  );
  assert.throws(
    () => CostMethodResolver.resolve([], WarehouseId.from("warehouse-1")),
    (error) =>
      error instanceof DomainError &&
      error instanceof CostMethodConfigError &&
      error.name === "MissingCostMethodConfigError",
  );
  assert.throws(
    () =>
      CostMethodConfig.create({
        id: CostMethodConfigId.from("config-invalid"),
        method: "lifo",
        recordedAt: "2026-01-01T00:00:00.000Z",
      }),
    (error) => error instanceof DomainError && error.name === "InvalidCostMethodError",
  );
  assert.throws(
    () =>
      CostMethodConfig.create({
        id: CostMethodConfigId.from("config-invalid-date"),
        method: "fifo",
        recordedAt: "not-a-date",
      }),
    (error) =>
      error instanceof DomainError && error.name === "InvalidCostMethodConfigRecordedAtError",
  );
});
