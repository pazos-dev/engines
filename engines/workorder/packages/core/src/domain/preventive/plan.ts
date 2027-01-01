import { InstantRules } from "../shared/rules/instant.js";
import { TextRules } from "../shared/rules/text.js";
import { bornContent, restoredContent } from "./content.js";
import type {
  CreatePreventivePlanDto,
  PreventiveChangeDto,
  PreventiveContent,
  PreventiveDue,
  PreventiveProgress,
  PreventiveStamp,
  PreventiveVersion,
  StoredPreventivePlanDto,
} from "./dto.js";
import { PreventivePlanError } from "./errors.js";
import { PreventiveRules } from "./rules.js";
import { PreventivePlanId } from "./value-objects/preventive-plan-id.js";

interface PlanState {
  readonly id: PreventivePlanId;
  readonly versions: readonly PreventiveVersion[];
  readonly deactivated: PreventiveStamp | undefined;
}

/**
 * Plan de mantenimiento preventivo de la empresa (S28). Cada cambio agrega una version con el
 * contenido completo; un plan se desactiva pero no se borra.
 */
export class PreventivePlan {
  readonly id: PreventivePlanId;
  readonly versions: readonly PreventiveVersion[];
  readonly deactivated: PreventiveStamp | undefined;

  private constructor(state: PlanState) {
    this.id = state.id;
    this.versions = Object.freeze([...state.versions]);
    this.deactivated = state.deactivated;
    Object.freeze(this);
  }

  static create(dto: CreatePreventivePlanDto): PreventivePlan {
    return new PreventivePlan({
      id: new PreventivePlanId(dto.id),
      versions: [bornVersion(1, dto)],
      deactivated: undefined,
    });
  }

  /** Reconstruccion validada: versiones en orden y despues la baja; solo la usan adaptadores. */
  static rehydrate({ id, versions, deactivated }: StoredPreventivePlanDto): PreventivePlan {
    const [first, ...changes] = versions.map(({ content, at, actorId }) => ({
      content: restoredContent(content),
      at: new Date(at),
      actorId,
    }));
    if (first === undefined) throw PreventivePlanError.invalidTrigger("a plan needs a version");
    let plan = PreventivePlan.create({ ...first, id });
    for (const change of changes) plan = plan.revise(change);
    if (deactivated === undefined) return plan;
    return plan.deactivate({ at: new Date(deactivated.at), actorId: deactivated.actorId });
  }

  /** Numero de la version vigente. */
  get version(): number {
    return this.versions.length;
  }

  get content(): PreventiveContent {
    // Un plan siempre tiene al menos una version.
    return (this.versions[this.versions.length - 1] as PreventiveVersion).content;
  }

  requireVersion(expected: number): void {
    if (expected !== this.version) {
      throw PreventivePlanError.staleVersion(expected, this.version);
    }
  }

  requireActive(): void {
    if (this.deactivated !== undefined) throw PreventivePlanError.inactive();
  }

  revise(dto: PreventiveChangeDto): PreventivePlan {
    this.requireActive();
    const next = bornVersion(this.version + 1, dto);
    // Las lecturas y los umbrales ya cubiertos estan en la unidad de la primera version que la uso.
    const unit = this.versions.find((entry) => entry.content.usage)?.content.usage?.unit;
    if (unit !== undefined && next.content.usage && next.content.usage.unit !== unit) {
      throw PreventivePlanError.usageUnitChanged();
    }
    return new PreventivePlan({ ...this, versions: [...this.versions, next] });
  }

  deactivate({ at, actorId }: { readonly at: Date; readonly actorId: string }): PreventivePlan {
    this.requireActive();
    return new PreventivePlan({
      ...this,
      deactivated: Object.freeze({ at: requireTime(at), actorId: requireActor(actorId) }),
    });
  }

  /** Como mucho un vencimiento agrupado por disparador; desactivado no vence nada. */
  due(at: Date, progress: PreventiveProgress): readonly PreventiveDue[] {
    if (this.deactivated !== undefined) return [];
    const now = new Date(requireTime(at));
    const { calendar, usage } = this.content;
    return [
      calendar && PreventiveRules.calendarDue(calendar, now, progress.lastDueDate),
      usage && PreventiveRules.usageDue(usage, progress.lastReading, progress.lastThreshold),
    ].filter((due) => due !== undefined);
  }
}

const requireActor = (actorId: string) =>
  TextRules.requireText(actorId, () => PreventivePlanError.invalidActor());

const requireTime = (at: Date) =>
  InstantRules.requireInstant(at, () => PreventivePlanError.invalidInstant()).getTime();

function bornVersion(version: number, dto: PreventiveChangeDto): PreventiveVersion {
  const at = requireTime(dto.at);
  const actorId = requireActor(dto.actorId);
  const content = bornContent(dto.content, new Date(at), actorId);
  return Object.freeze({ version, content, at, actorId });
}
