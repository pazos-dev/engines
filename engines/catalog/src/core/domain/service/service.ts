import ServiceGuard from "./serviceGuard.js";
import { InvalidServiceError } from "./serviceErrors.js";
import ServiceVariant from "./serviceVariant.js";

export interface ServiceData {
  readonly id: string;
  readonly name: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariant[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

/**
 * Servicio de reparación del catálogo, separado de `Article` (S1).
 *
 * El constructor es la única puerta: cualquier servicio válido pasó por acá. No
 * tiene mutadores; para cambiarlo se construye otro.
 */
export default class Service {
  private readonly _id: string;
  private readonly _name: string;
  private readonly _categoryId: string | null;
  private readonly _estimatedTimeMin: number | null;
  private readonly _variants: readonly ServiceVariant[];
  private readonly _spareCategoryIds: readonly string[];
  private readonly _sparePartIds: readonly string[];

  constructor({
    id,
    name,
    categoryId = null,
    estimatedTimeMin = null,
    variants = [],
    spareCategoryIds = [],
    sparePartIds = [],
  }: ServiceData) {
    ServiceGuard.validId(id);
    ServiceGuard.validName(name);
    ServiceGuard.validCategoryId(categoryId);
    ServiceGuard.validEstimatedTimeMin(estimatedTimeMin);
    ServiceGuard.validVariants(variants);
    ServiceGuard.validIdList(spareCategoryIds, "categorías de repuesto");
    ServiceGuard.validIdList(sparePartIds, "repuestos extra");

    const signatures = new Set<string>();
    const copiedVariants: ServiceVariant[] = [];

    for (const variant of variants) {
      if (!(variant instanceof ServiceVariant)) {
        throw new InvalidServiceError("cada variante debe ser un ServiceVariant");
      }

      if (signatures.has(variant.signature)) {
        throw new InvalidServiceError(
          `el objetivo de la variante ${variant.id} está repetido en el servicio`,
        );
      }

      signatures.add(variant.signature);
      copiedVariants.push(variant);
    }

    this._id = id;
    this._name = name;
    this._categoryId = categoryId;
    this._estimatedTimeMin = estimatedTimeMin;
    // Copias congeladas: quien construye ya no puede romper los invariantes por atrás.
    this._variants = Object.freeze(copiedVariants);
    this._spareCategoryIds = Object.freeze([...new Set(spareCategoryIds)]);
    this._sparePartIds = Object.freeze([...new Set(sparePartIds)]);
    Object.freeze(this);
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  /** Categoría a la que se ofrece; `null` aplica a todo el catálogo (S3). */
  get categoryId(): string | null {
    return this._categoryId;
  }

  /** Tiempo estimado propio; `null` si no declara (S10). */
  get estimatedTimeMin(): number | null {
    return this._estimatedTimeMin;
  }

  /** Variantes por marca/modelo; vacío significa servicio general (S4). */
  get variants(): readonly ServiceVariant[] {
    return this._variants;
  }

  /** Categorías cuyos subárboles aportan repuestos candidatos (S6). */
  get spareCategoryIds(): readonly string[] {
    return this._spareCategoryIds;
  }

  /** Artículos extra puntuales sumados a los repuestos candidatos (S6). */
  get sparePartIds(): readonly string[] {
    return this._sparePartIds;
  }
}
