import { TemplateError, TemplateId, WorkTemplate } from "../../domain/index.js";
import type { CompanyScope } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { changeOrder, runCommand } from "../orders/command-support.js";
import type { ApplyTemplateInput, OrderChangeResult } from "../orders/dto.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import { copyFromTemplate } from "./copy.js";
import type {
  CreateTemplateInput,
  RetireTemplateInput,
  ReviseTemplateInput,
  TemplateChangeResult,
  TemplateDto,
} from "./dto.js";
import { templateToDto } from "./mappers.js";

/** Comandos de plantillas de trabajo y su aplicacion a una orden. */
export class TemplateCommands {
  private constructor() {}

  static async createTemplate(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CreateTemplateInput,
  ): Promise<TemplateChangeResult> {
    input = capture.createTemplate(input);
    const { name, lines } = input;
    const { status, value } = await runCommand<TemplateDto>(
      unitOfWork,
      scope,
      "create-template",
      input.idempotencyKey,
      { name, lines },
      async (tx, actorId, at) => {
        const id = tx.idGenerator.newId();
        const template = WorkTemplate.create({ id, name, lines, at, actorId });
        if (!(await tx.templates.insert(template))) throw WorkOrderApplicationError.idTaken();
        return effect(template);
      },
    );
    return { status, template: value };
  }

  /** Crea una version nueva; las anteriores quedan y las ordenes ya copiadas no cambian (S25). */
  static async reviseTemplate(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ReviseTemplateInput,
  ): Promise<TemplateChangeResult> {
    input = capture.reviseTemplate(input);
    const { templateId, expectedVersion, name, lines } = input;
    const { status, value } = await runCommand<TemplateDto>(
      unitOfWork,
      scope,
      "revise-template",
      input.idempotencyKey,
      { templateId, expectedVersion, name, lines },
      async (tx, actorId, at) => {
        const current = await requireTemplate(tx, templateId, expectedVersion);
        const content = { name, lines, at, actorId };
        const next = current.revise(content);
        if (!(await tx.templates.appendVersion(current.id, content, expectedVersion))) {
          throw TemplateError.lostChange(expectedVersion);
        }
        return effect(next);
      },
    );
    return { status, template: value };
  }

  /** Una plantilla se retira, no se borra: sigue legible y ya no se aplica. */
  static async retireTemplate(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RetireTemplateInput,
  ): Promise<TemplateChangeResult> {
    input = capture.retireTemplate(input);
    const { templateId, expectedVersion } = input;
    const { status, value } = await runCommand<TemplateDto>(
      unitOfWork,
      scope,
      "retire-template",
      input.idempotencyKey,
      { templateId, expectedVersion },
      async (tx, actorId, at) => {
        const current = await requireTemplate(tx, templateId, expectedVersion);
        const next = current.retire({ at, actorId });
        if (!(await tx.templates.retire(current.id, { at, actorId }, expectedVersion))) {
          throw TemplateError.lostChange(expectedVersion);
        }
        return effect(next);
      },
    );
    return { status, template: value };
  }

  /** Copia las lineas de la plantilla al final de la orden, en un solo cambio. */
  static applyTemplate(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ApplyTemplateInput,
  ): Promise<OrderChangeResult> {
    input = capture.applyTemplate(input);
    const { templateId, version, lineIds } = input;
    return changeOrder(
      unitOfWork,
      scope,
      "apply-template",
      input,
      { templateId, version, lineIds },
      async (order, _actorId, _at, _newId, tx) => {
        const { lines, details } = await copyFromTemplate(tx, {
          templateId,
          ...(version === undefined ? {} : { version }),
          ...(lineIds === undefined ? {} : { lineIds }),
        });
        return { order: order.addCopiedLines(lines), details };
      },
    );
  }
}

async function requireTemplate(
  tx: WorkOrderTransaction,
  templateId: string,
  expectedVersion: number,
): Promise<WorkTemplate> {
  const template = await tx.templates.findForUpdate(new TemplateId(templateId));
  if (template === null) throw WorkOrderApplicationError.templateNotFound();
  template.requireVersion(expectedVersion);
  return template;
}

/** El historial de la plantilla anota la version que dejo el cambio. */
function effect(template: WorkTemplate) {
  return {
    subject: { kind: "template" as const, id: template.id.value },
    revision: template.version,
    result: templateToDto(template),
  };
}
