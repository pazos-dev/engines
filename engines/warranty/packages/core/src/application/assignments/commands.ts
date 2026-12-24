import {
  AssignmentId,
  CounterpartyId,
  PolicyId,
  SellableId,
  WarrantyPolicyAssignment,
} from "../../domain/index.js";
import type { IdGenerator } from "../shared/index.js";
import { PolicyApplicationError } from "../policies/errors.js";
import type { WarrantyPolicyStore } from "../policies/ports.js";
import { assignmentToDto } from "./mappers.js";
import { AssignmentApplicationError } from "./errors.js";
import type {
  AssignPoliciesBulkInput,
  AssignPoliciesBulkResultDto,
  AssignPolicyInput,
  AssignmentDto,
  BulkAssignmentItemDto,
} from "./dto.js";

export interface AssignmentCommandsOptions {
  readonly idGenerator: IdGenerator;
}

/** Comandos de asignaciones por sellable y tercero, simples y masivas idempotentes. */
export class AssignmentCommands {
  readonly #store: WarrantyPolicyStore;
  readonly #idGenerator: IdGenerator;

  constructor(store: WarrantyPolicyStore, options: AssignmentCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
  }

  async assignPolicy(input: AssignPolicyInput): Promise<AssignmentDto> {
    requireCommandObject(input, "assignPolicy");
    const policyId = PolicyId.from(input.policyId);
    const sellableId = SellableId.from(input.sellableId);
    const counterpartyId = optionalCounterparty(input.counterpartyId);
    const id =
      input.id === undefined
        ? AssignmentId.from(this.#idGenerator.newId())
        : AssignmentId.from(input.id);
    const assignment = WarrantyPolicyAssignment.create({
      id,
      policyId,
      sellableId,
      counterpartyId,
      active: input.active,
    });

    return this.#store.run(this.#store.scope, async () => {
      const policy = await this.#store.policies.findById(policyId);
      if (policy === null) {
        throw PolicyApplicationError.policyNotFound(policyId.value);
      }
      const result = await this.#store.assignments.insert(assignment);
      if (result.status === "existing") {
        throw AssignmentApplicationError.assignmentAlreadyExists(
          policyId.value,
          sellableId.value,
          counterpartyId?.value,
        );
      }
      return assignmentToDto(result.assignment);
    });
  }

  async assignPoliciesBulk(input: AssignPoliciesBulkInput): Promise<AssignPoliciesBulkResultDto> {
    requireCommandObject(input, "assignPoliciesBulk");
    const policyId = PolicyId.from(input.policyId);
    if (!Array.isArray(input.sellableIds)) {
      throw AssignmentApplicationError.invalidCommand("sellableIds must be a list");
    }
    const sellableIds = input.sellableIds.map((value) => SellableId.from(value));
    const counterpartyId = optionalCounterparty(input.counterpartyId);
    if (input.active !== undefined && typeof input.active !== "boolean") {
      throw AssignmentApplicationError.invalidCommand("active must be a boolean");
    }
    const active = input.active ?? true;

    return this.#store.run(this.#store.scope, async () => {
      const policy = await this.#store.policies.findById(policyId);
      if (policy === null) {
        throw PolicyApplicationError.policyNotFound(policyId.value);
      }
      const created: AssignmentDto[] = [];
      const existing: AssignmentDto[] = [];
      const items: BulkAssignmentItemDto[] = [];
      for (const sellableId of sellableIds) {
        const candidate = WarrantyPolicyAssignment.create({
          id: AssignmentId.from(this.#idGenerator.newId()),
          policyId,
          sellableId,
          counterpartyId,
          active,
        });
        const result = await this.#store.assignments.insert(candidate);
        const dto = assignmentToDto(result.assignment);
        if (result.status === "created") {
          created.push(dto);
        } else {
          existing.push(dto);
        }
        items.push({ sellableId: sellableId.value, status: result.status, assignment: dto });
      }
      return { policyId: policyId.value, created, existing, items };
    });
  }

  async activateAssignment(assignmentIdInput: string): Promise<AssignmentDto> {
    return this.#setAssignmentActive(assignmentIdInput, true);
  }

  async deactivateAssignment(assignmentIdInput: string): Promise<AssignmentDto> {
    return this.#setAssignmentActive(assignmentIdInput, false);
  }

  async #setAssignmentActive(assignmentIdInput: string, active: boolean): Promise<AssignmentDto> {
    const assignmentId = AssignmentId.from(assignmentIdInput);
    return this.#store.run(this.#store.scope, async () => {
      const current = await this.#store.assignments.findById(assignmentId);
      if (current === null) {
        throw AssignmentApplicationError.assignmentNotFound(assignmentId.value);
      }
      const updated = active ? current.activate() : current.deactivate();
      await this.#store.assignments.update(updated);
      return assignmentToDto(updated);
    });
  }
}

function requireCommandObject(value: unknown, command: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw AssignmentApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function optionalCounterparty(value: unknown): CounterpartyId | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return CounterpartyId.from(value);
}
