import { Decimal } from "@pazos-dev/money";
import { Line } from "../lines/line.js";
import type { CopiedLineDto } from "../lines/dto.js";
import { LineRules } from "../lines/rules.js";
import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import type {
  CreateTemplateDto,
  StoredTemplateDto,
  StoredTemplateLineDto,
  TemplateContentDto,
  TemplateCopyDto,
  TemplateLine,
  TemplateLineDto,
  TemplateRetirement,
  TemplateVersion,
} from "./dto.js";
import { TemplateError } from "./errors.js";
import { TemplateId } from "./value-objects/template-id.js";

interface TemplateState {
  readonly id: TemplateId;
  readonly versions: readonly TemplateVersion[];
  readonly retired: TemplateRetirement | undefined;
}

/**
 * Plantilla de trabajo de la empresa. Cada cambio agrega una version con el contenido completo; las
 * anteriores quedan, y una plantilla se retira pero no se borra (S25).
 */
export class WorkTemplate {
  readonly id: TemplateId;
  readonly versions: readonly TemplateVersion[];
  readonly retired: TemplateRetirement | undefined;

  private constructor(state: TemplateState) {
    this.id = state.id;
    this.versions = Object.freeze([...state.versions]);
    this.retired = state.retired;
    Object.freeze(this);
  }

  static create(dto: CreateTemplateDto): WorkTemplate {
    return new WorkTemplate({
      id: new TemplateId(dto.id),
      versions: [bornVersion(1, dto)],
      retired: undefined,
    });
  }

  /** Reconstruccion validada: versiones en orden y despues el retiro; solo la usan adaptadores. */
  static rehydrate({ id, versions, retired }: StoredTemplateDto): WorkTemplate {
    const [first, ...changes] = versions.map((version) => ({
      ...version,
      lines: version.lines.map(restoredLine),
      at: new Date(version.at),
    }));
    if (first === undefined) throw TemplateError.unknownVersion();
    let template = WorkTemplate.create({ ...first, id });
    for (const change of changes) template = template.revise(change);
    if (retired === undefined) return template;
    return template.retire({ at: new Date(retired.at), actorId: retired.actorId });
  }

  /** Numero de la version vigente. */
  get version(): number {
    return this.versions.length;
  }

  requireVersion(expected: number): void {
    if (expected !== this.version) throw TemplateError.staleVersion(expected, this.version);
  }

  revise(dto: TemplateContentDto): WorkTemplate {
    this.requireActive();
    const versions = [...this.versions, bornVersion(this.version + 1, dto)];
    return new WorkTemplate({ ...this, versions });
  }

  retire({ at, actorId }: { readonly at: Date; readonly actorId: string }): WorkTemplate {
    this.requireActive();
    return new WorkTemplate({
      ...this,
      retired: Object.freeze({ at: requireTime(at), actorId: requireActor(actorId) }),
    });
  }

  /** Las lineas que una orden copia, marcadas con la plantilla y la version de la que salen. */
  copyLines({ version = this.version, lineIds, newId }: TemplateCopyDto): readonly CopiedLineDto[] {
    this.requireActive();
    const source = this.versions.find((entry) => entry.version === version);
    if (source === undefined) throw TemplateError.unknownVersion();
    const count = source.lines.length;
    if (lineIds !== undefined && !(Array.isArray(lineIds) && lineIds.length === count)) {
      throw TemplateError.invalidLineIds();
    }
    const template = Object.freeze({ templateId: this.id.value, version });
    return source.lines.map((line, index) => ({
      ...line,
      id: lineIds === undefined ? newId() : (lineIds[index] as string),
      template,
    }));
  }

  private requireActive(): void {
    if (this.retired !== undefined) throw TemplateError.retired();
  }
}

const requireActor = (actorId: string) =>
  TextRules.requireText(actorId, () => TemplateError.invalidActor());

const requireTime = (at: Date) =>
  InstantRules.requireInstant(at, () => TemplateError.invalidInstant()).getTime();

function bornVersion(version: number, dto: TemplateContentDto): TemplateVersion {
  const { lines } = dto;
  if (!Array.isArray(lines) || lines.length === 0) throw TemplateError.invalidLines();
  return Object.freeze({
    version,
    name: TextRules.requireText(dto.name, () => TemplateError.invalidName()),
    // Array.from convierte los huecos en undefined, que map saltearia.
    lines: Object.freeze(Array.from(lines as readonly TemplateLineDto[]).map(bornLine)),
    at: requireTime(dto.at),
    actorId: requireActor(dto.actorId),
  });
}

const restoredLine = (line: StoredTemplateLineDto): TemplateLineDto => ({
  ...line,
  quantity: Decimal.fromDecimal(line.quantity),
  materials: line.materials.map((material) => ({
    ...material,
    quantity: Decimal.fromDecimal(material.quantity),
  })),
});

/** Valida con las mismas reglas que una linea de orden, para que copiarla no pueda fallar. */
function bornLine(dto: TemplateLineDto): TemplateLine {
  if (typeof dto !== "object" || dto === null) throw TemplateError.invalidLines();
  const { estimatedMinutes } = dto;
  if (estimatedMinutes !== undefined && !LineRules.isEstimate(estimatedMinutes)) {
    throw TemplateError.invalidDuration();
  }
  const line = Line.create({ ...dto, id: "template-line" });
  return Object.freeze({
    description: line.description,
    quantity: line.quantity,
    ...(line.service === undefined ? {} : { service: line.service }),
    steps: Object.freeze(line.steps.map(({ id, label }) => Object.freeze({ id, label }))),
    materials: line.materials,
    ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
  });
}
