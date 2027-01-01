import { TemplateId } from "../../domain/index.js";
import type { CopiedLineDto } from "../../domain/index.js";
import type { TemplateApplication } from "../orders/dto.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction } from "../orders/ports.js";

/** Lineas a copiar y lo que el historial de la orden anota sobre su origen. */
export async function copyFromTemplate(
  tx: WorkOrderTransaction,
  application: TemplateApplication,
): Promise<{
  readonly lines: readonly CopiedLineDto[];
  readonly details: Readonly<Record<string, unknown>>;
}> {
  // Una entrada que no es objeto la rechaza el id, como el resto de los datos invalidos.
  const { templateId, version, lineIds } = application ?? {};
  // Bloqueada: no se retira ni cambia de version mientras se copia.
  const template = await tx.templates.findForUpdate(new TemplateId(templateId));
  if (template === null) throw WorkOrderApplicationError.templateNotFound();
  const lines = template.copyLines({
    ...(version === undefined ? {} : { version }),
    ...(lineIds === undefined ? {} : { lineIds }),
    newId: () => tx.idGenerator.newId(),
  });
  const appliedTemplate = {
    templateId,
    version: version ?? template.version,
    lineIds: lines.map((line) => line.id),
  };
  return { lines, details: { appliedTemplate } };
}
