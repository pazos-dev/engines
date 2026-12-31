import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the order domain, application and memory store", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "AUTHORIZATION_DECISIONS",
    "ApplicationError",
    "Authorization",
    "AuthorizationCommands",
    "AuthorizationError",
    "AuthorizationId",
    "AuthorizationQueries",
    "CompanyScope",
    "CompanyScopeError",
    "CustomerError",
    "DomainError",
    "IdempotencyError",
    "Intake",
    "IntakeError",
    "IntakeId",
    "ItemError",
    "ItemId",
    "LINE_STATUSES",
    "LineError",
    "LineId",
    "NOTE_KINDS",
    "Note",
    "NoteCommands",
    "NoteError",
    "NoteId",
    "NoteQueries",
    "ORDER_TYPES",
    "OrderError",
    "OrderId",
    "OrderNumber",
    "PAGE_DEFAULT_LIMIT",
    "PAGE_MAX_LIMIT",
    "PaginationError",
    "TECHNICAL_STATUSES",
    "WorkOrder",
    "WorkOrderApplicationError",
    "WorkOrderCommands",
    "WorkOrderQueries",
    "createMemoryWorkOrderStore",
  ]);
});
