import type ArticleRepository from "../../domain/article/articleRepository.js";
import type AttributeRepository from "../../domain/attribute/attributeRepository.js";
import type CategoryRepository from "../../domain/category/categoryRepository.js";
import Service from "../../domain/service/service.js";
import { InvalidServiceError } from "../../domain/service/serviceErrors.js";
import ServiceVariant, { type ServiceTargetValue } from "../../domain/service/serviceVariant.js";
import { AttributeNotFoundError, ArticleNotFoundError } from "../article/articleErrors.js";
import { CategoryNotFoundError } from "../category/categoryErrors.js";
import { newId } from "../shared/newId.js";
import {
  ServiceAlreadyExistsError,
  ServiceNotFoundError,
  ServiceStaleError,
} from "./serviceErrors.js";
import {
  copyServiceUpdateInput,
  informedVariantIdsOf,
  representsSameService,
} from "./serviceIdempotency.js";
import type ServiceRepository from "./serviceRepository.js";

export interface ServiceVariantInput {
  readonly id?: string;
  readonly name: string;
  readonly target: readonly ServiceTargetValue[];
  readonly estimatedTimeMin?: number | null;
}

export interface CreateServiceInput {
  readonly id?: string;
  readonly name: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariantInput[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

export interface UpdateServiceInput {
  readonly name?: string;
  readonly categoryId?: string | null;
  readonly estimatedTimeMin?: number | null;
  readonly variants?: readonly ServiceVariantInput[];
  readonly spareCategoryIds?: readonly string[];
  readonly sparePartIds?: readonly string[];
}

/** Lo que el que escribe exige del servicio guardado. */
export interface UpdateServiceExpectation {
  readonly expectedRevision: number;
}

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
 * El alta con id explícito es idempotente por contenido: un reintento idéntico
 * devuelve el guardado sin escribir y solo un contenido distinto es
 * `SERVICE_ALREADY_EXISTS`. La actualización exige la revisión leída; un
 * reintento de la misma actualización devuelve lo guardado y otra escritura con
 * la foto vieja es `SERVICE_STALE`.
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
    const informedVariantIds = informedVariantIdsOf(variants);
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

    if (requestedId !== undefined) {
      const stored = await this._serviceRepository.findById(requestedId);

      if (stored !== null) {
        if (representsSameService(stored, service, informedVariantIds)) {
          return stored;
        }

        throw new ServiceAlreadyExistsError(requestedId);
      }
    }

    await this._serviceRepository.insert(service);

    return service;
  }

  async update(
    id: string,
    input: UpdateServiceInput,
    expectation: UpdateServiceExpectation,
  ): Promise<Service> {
    const copiedInput = copyServiceUpdateInput(input);
    const informedVariantIds = informedVariantIdsOf(copiedInput.variants);
    const current = await this.existing(id);
    const service = await this.updated(current, copiedInput);

    try {
      await this._serviceRepository.update(service, expectation.expectedRevision);
    } catch (error) {
      if (!(error instanceof ServiceStaleError)) {
        throw error;
      }

      return this.appliedOrConflict(id, copiedInput, informedVariantIds, error);
    }

    return service;
  }

  async remove(id: string): Promise<void> {
    await this.existing(id);
    await this._serviceRepository.remove(id);
  }

  private async existing(id: string): Promise<Service> {
    const service = await this._serviceRepository.findById(id);

    if (service === null) {
      throw new ServiceNotFoundError(id);
    }

    return service;
  }

  private async appliedOrConflict(
    id: string,
    input: UpdateServiceInput,
    informedVariantIds: readonly (string | undefined)[],
    stale: ServiceStaleError,
  ): Promise<Service> {
    const state = await this._serviceRepository.stateOf(id);

    if (state === null) {
      throw new ServiceNotFoundError(id);
    }

    const candidate = await this.rebuiltOrNull(state.service, input);

    if (
      candidate === null ||
      !representsSameService(state.service, candidate, informedVariantIds)
    ) {
      throw stale;
    }

    return state.service;
  }

  private async rebuiltOrNull(
    current: Service,
    input: UpdateServiceInput,
  ): Promise<Service | null> {
    try {
      return await this.updated(current, input);
    } catch {
      return null;
    }
  }

  private async updated(current: Service, input: UpdateServiceInput): Promise<Service> {
    const {
      name: requestedName,
      categoryId: requestedCategoryId,
      estimatedTimeMin: requestedEstimatedTimeMin,
      variants: requestedVariants,
      spareCategoryIds: requestedSpareCategoryIds,
      sparePartIds: requestedSparePartIds,
    } = input;
    const service = new Service({
      id: current.id,
      name: requestedName === undefined ? current.name : requestedName,
      categoryId: requestedCategoryId === undefined ? current.categoryId : requestedCategoryId,
      estimatedTimeMin:
        requestedEstimatedTimeMin === undefined
          ? current.estimatedTimeMin
          : requestedEstimatedTimeMin,
      variants:
        requestedVariants === undefined ? current.variants : builtVariants(requestedVariants),
      spareCategoryIds:
        requestedSpareCategoryIds === undefined
          ? current.spareCategoryIds
          : requestedSpareCategoryIds,
      sparePartIds:
        requestedSparePartIds === undefined ? current.sparePartIds : requestedSparePartIds,
    });

    await this.validateCategories(service);
    await this.validateAttributes(service);
    await this.validateSpareParts(service);

    return service;
  }

  private async validateCategories(service: Service): Promise<void> {
    const { categoryId, spareCategoryIds } = service;

    if (spareCategoryIds.length === 0) {
      if (categoryId === null) {
        return;
      }

      if ((await this._categoryRepository.findById(categoryId)) === null) {
        throw new CategoryNotFoundError(categoryId);
      }

      return;
    }

    const categories = await this._categoryRepository.findAll();
    const existing = new Set(categories.map((category) => category.id));

    if (categoryId !== null && !existing.has(categoryId)) {
      throw new CategoryNotFoundError(categoryId);
    }

    for (const spareCategoryId of spareCategoryIds) {
      if (!existing.has(spareCategoryId)) {
        throw new CategoryNotFoundError(spareCategoryId);
      }
    }
  }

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
