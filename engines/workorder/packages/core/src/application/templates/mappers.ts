import type { TemplateLine, WorkTemplate } from "../../domain/index.js";
import type { TemplateDto, TemplateLineViewDto } from "./dto.js";

function lineToDto(line: TemplateLine): TemplateLineViewDto {
  const { description, service, steps, estimatedMinutes } = line;
  return {
    description,
    quantity: line.quantity.toDecimal(),
    ...(service === undefined ? {} : { service }),
    steps,
    materials: line.materials.map((material) => ({
      ...material,
      quantity: material.quantity.toDecimal(),
    })),
    ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
  };
}

export function templateToDto(template: WorkTemplate): TemplateDto {
  const { retired, versions } = template;
  return {
    id: template.id.value,
    version: template.version,
    // Una plantilla siempre tiene al menos una version.
    name: versions[versions.length - 1]?.name ?? "",
    versions: versions.map((entry) => ({
      version: entry.version,
      name: entry.name,
      lines: entry.lines.map(lineToDto),
      actorId: entry.actorId,
      at: new Date(entry.at).toISOString(),
    })),
    ...(retired === undefined
      ? {}
      : { retired: { at: new Date(retired.at).toISOString(), actorId: retired.actorId } }),
  };
}
