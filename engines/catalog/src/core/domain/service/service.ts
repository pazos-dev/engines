import ServiceGuard from "./serviceGuard.js";
import ServiceRules from "./serviceRules.js";
import type ServiceVariant from "./serviceVariant.js";

export interface ServiceData {
  readonly id: string;
  readonly name: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariant[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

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

    this._id = id;
    this._name = name;
    this._categoryId = categoryId;
    this._estimatedTimeMin = estimatedTimeMin;
    // Copias congeladas: la entrada del llamador no puede romper los invariantes.
    this._variants = Object.freeze([...variants]);
    this._spareCategoryIds = Object.freeze([...ServiceRules.uniqueIds(spareCategoryIds)]);
    this._sparePartIds = Object.freeze([...ServiceRules.uniqueIds(sparePartIds)]);
    Object.freeze(this);
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  get categoryId(): string | null {
    return this._categoryId;
  }

  get estimatedTimeMin(): number | null {
    return this._estimatedTimeMin;
  }

  get variants(): readonly ServiceVariant[] {
    return this._variants;
  }

  get spareCategoryIds(): readonly string[] {
    return this._spareCategoryIds;
  }

  get sparePartIds(): readonly string[] {
    return this._sparePartIds;
  }
}
