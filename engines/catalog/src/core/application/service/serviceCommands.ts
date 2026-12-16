import type ArticleRepository from "../../domain/article/articleRepository.js";
import type AttributeRepository from "../../domain/attribute/attributeRepository.js";
import type CategoryRepository from "../../domain/category/categoryRepository.js";
import Service from "../../domain/service/service.js";
import { InvalidServiceError } from "../../domain/service/serviceErrors.js";
import ServiceVariant, { type ServiceTargetValue } from "../../domain/service/serviceVariant.js";
import type ServiceRepository from "../../domain/service/serviceRepository.js";
import { AttributeNotFoundError, ArticleNotFoundError } from "../article/articleErrors.js";
import { CategoryNotFoundError } from "../category/categoryErrors.js";
import { newId } from "../shared/newId.js";
import { ServiceAlreadyExistsError, ServiceNotFoundError } from "./serviceErrors.js";

/** Datos de una variante en el alta o en la actualización. */
export interface ServiceVariantInput {
  readonly id?: string;
  readonly name: string;
  readonly target: readonly ServiceTargetValue[];
  readonly estimatedTimeMin?: number | null;
}

/** Datos para dar de alta un servicio. */
export interface CreateServiceInput {
  readonly id?: string;
  readonly name: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariantInput[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

/** Cambios de un servicio; lo omitido conserva y `null` limpia los opcionales. */
export interface UpdateServiceInput {
  readonly name?: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariantInput[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

/** Copia las listas informadas para que el llamador no las cambie mientras se espera. */
const copiedList = (ids: readonly string[] | undefined): readonly string[] | undefined =>
  ids === undefined ? undefined : Array.isArray(ids) ? [...ids] : ids;

/** Copia los pares del objetivo; una entrada no-lista pasa tal cual al guard del dominio. */
const copiedTarget = (target: readonly ServiceTargetValue[]): readonly ServiceTargetValue[] =>
  Array.isArray(target)
    ? target.map((pair) => ({ attributeId: pair.attributeId, value: pair.value }))
    : target;

/** Copia las variantes informadas con sus objetivos, antes de la primera espera. */
const copiedVariants = (
  variants: readonly ServiceVariantInput[] | undefined,
): readonly ServiceVariantInput[] | undefined => {
  if (variants === undefined) {
    return undefined;
  }

  if (!Array.isArray(variants)) {
    return variants;
  }

  return variants.map((variant) => ({
    ...(variant.id === undefined ? {} : { id: variant.id }),
    name: variant.name,
    target: copiedTarget(variant.target),
    ...(variant.estimatedTimeMin === undefined
      ? {}
      : { estimatedTimeMin: variant.estimatedTimeMin }),
  }));
};

/** Construye las variantes del agregado; un no-lista lo rechaza el constructor de `Service`. */
const builtVariants = (
  requested: readonly ServiceVariantInput[] | undefined,
): readonly ServiceVariant[] => {
  if (requested === undefined) {
    return [];
  }

  if (!Array.isArray(requested)) {
    throw new InvalidServiceError("las variantes deben ser una lista");
  }

  return requested.map(
    (variant) =>
      new ServiceVariant({
        id: variant.id === undefined ? newId() : variant.id,
        name: variant.name,
        target: variant.target,
        ...(variant.estimatedTimeMin === undefined
          ? {}
          : { estimatedTimeMin: variant.estimatedTimeMin }),
      }),
  );
};

/**
 * Casos de uso de servicio: alta, actualización y baja.
 *
 * El agregado se construye antes de la primera espera y las referencias se
 * validan con una sola lectura por puerto: un rechazo nunca deja nada escrito.
 */
export default class ServiceCommands {
  private readonly _serviceRepository: ServiceRepository;
  private readonly _categoryRepository: CategoryRepository;
  private readonly _attributeRepository: AttributeRepository;
  private readonly _articleRepository: ArticleRepository;

  constructor(
    serviceRepository: ServiceRepository,
    categoryRepository: CategoryRepository,
    attributeRepository: AttributeRepository,
    articleRepository: ArticleRepository,
  ) {
    this._serviceRepository = serviceRepository;
    this._categoryRepository = categoryRepository;
    this._attributeRepository = attributeRepository;
    this._articleRepository = articleRepository;
  }

  async create(input: CreateServiceInput): Promise<Service> {
    const {
      id: requestedId,
      name,
      categoryId,
      estimatedTimeMin,
      variants,
      spareCategoryIds,
      sparePartIds,
    } = input;
    const id = requestedId === undefined ? newId() : requestedId;
    // El agregado se construye antes de cualquier espera: la entrada ya quedó
    // copiada y una entrada inválida no llega a consultar ningún puerto.
    const service = new Service({
      id,
      name,
      ...(categoryId === undefined ? {} : { categoryId }),
      ...(estimatedTimeMin === undefined ? {} : { estimatedTimeMin }),
      variants: builtVariants(variants),
      ...(spareCategoryIds === undefined ? {} : { spareCategoryIds }),
      ...(sparePartIds === undefined ? {} : { sparePartIds }),
    });

    await this.validateCategories(service);
    await this.validateAttributes(service);
    await this.validateSpareParts(service);

    if (
      requestedId !== undefined &&
      (await this._serviceRepository.findById(requestedId)) !== null
    ) {
      throw new ServiceAlreadyExistsError(requestedId);
    }

    await this._serviceRepository.save(service);

    return service;
  }

  async update(id: string, input: UpdateServiceInput): Promise<Service> {
    const {
      name: requestedName,
      categoryId: requestedCategoryId,
      estimatedTimeMin: requestedEstimatedTimeMin,
      variants: requestedVariants,
      spareCategoryIds: requestedSpareCategoryIds,
      sparePartIds: requestedSparePartIds,
    } = input;
    // Se copia la entrada antes de la primera espera, igual que en el alta.
    const variantsCopy = copiedVariants(requestedVariants);
    const spareCategoryIdsCopy = copiedList(requestedSpareCategoryIds);
    const sparePartIdsCopy = copiedList(requestedSparePartIds);

    const current = await this.existing(id);
    const service = new Service({
      id: current.id,
      name: requestedName === undefined ? current.name : requestedName,
      categoryId: requestedCategoryId === undefined ? current.categoryId : requestedCategoryId,
      estimatedTimeMin:
        requestedEstimatedTimeMin === undefined
          ? current.estimatedTimeMin
          : requestedEstimatedTimeMin,
      variants: variantsCopy === undefined ? current.variants : builtVariants(variantsCopy),
      spareCategoryIds:
        spareCategoryIdsCopy === undefined ? current.spareCategoryIds : spareCategoryIdsCopy,
      sparePartIds: sparePartIdsCopy === undefined ? current.sparePartIds : sparePartIdsCopy,
    });

    await this.validateCategories(service);
    await this.validateAttributes(service);
    await this.validateSpareParts(service);
    await this._serviceRepository.save(service);

    return service;
  }

  async remove(id: string): Promise<void> {
    await this.existing(id);
    await this._serviceRepository.remove(id);
  }

  /** Devuelve el servicio o corta el caso de uso si no existe. */
  private async existing(id: string): Promise<Service> {
    const service = await this._serviceRepository.findById(id);

    if (service === null) {
      throw new ServiceNotFoundError(id);
    }

    return service;
  }

  /** Valida categoría objetivo y categorías de repuesto con una sola lectura. */
  private async validateCategories(service: Service): Promise<void> {
    if (service.categoryId === null && service.spareCategoryIds.length === 0) {
      return;
    }

    const categories = await this._categoryRepository.findAll();
    const existing = new Set(categories.map((category) => category.id));

    if (service.categoryId !== null && !existing.has(service.categoryId)) {
      throw new CategoryNotFoundError(service.categoryId);
    }

    for (const categoryId of service.spareCategoryIds) {
      if (!existing.has(categoryId)) {
        throw new CategoryNotFoundError(categoryId);
      }
    }
  }

  /** Valida los atributos del objetivo de las variantes con una sola lectura. */
  private async validateAttributes(service: Service): Promise<void> {
    if (service.variants.length === 0) {
      return;
    }

    const attributes = await this._attributeRepository.findAll();
    const existing = new Set(attributes.map((attribute) => attribute.id));

    for (const variant of service.variants) {
      for (const pair of variant.target) {
        if (!existing.has(pair.attributeId)) {
          throw new AttributeNotFoundError(pair.attributeId);
        }
      }
    }
  }

  /** Valida los artículos extra con una sola lectura batch. */
  private async validateSpareParts(service: Service): Promise<void> {
    if (service.sparePartIds.length === 0) {
      return;
    }

    const articles = await this._articleRepository.findByIds(service.sparePartIds);
    const existing = new Set(articles.map((article) => article.id));

    for (const articleId of service.sparePartIds) {
      if (!existing.has(articleId)) {
        throw new ArticleNotFoundError(articleId);
      }
    }
  }
}
