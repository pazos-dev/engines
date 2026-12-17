import { describe, expect, it } from "vitest";

import {
  ArticleNotFoundError,
  AttributeNotFoundError,
} from "../../../../src/core/application/article/articleErrors.js";
import { CategoryNotFoundError } from "../../../../src/core/application/category/categoryErrors.js";
import ServiceCommands, {
  type CreateServiceInput,
  type ServiceVariantInput,
  type UpdateServiceInput,
} from "../../../../src/core/application/service/serviceCommands.js";
import {
  ServiceAlreadyExistsError,
  ServiceNotFoundError,
  ServiceStaleError,
} from "../../../../src/core/application/service/serviceErrors.js";
import ApplicationError from "../../../../src/core/application/shared/applicationError.js";
import Article from "../../../../src/core/domain/article/article.js";
import type {
  ArticleFilter,
  ArticlePage,
} from "../../../../src/core/domain/article/articleQuery.js";
import type ArticleRepository from "../../../../src/core/domain/article/articleRepository.js";
import type { ArticleState } from "../../../../src/core/domain/article/articleRepository.js";
import Attribute from "../../../../src/core/domain/attribute/attribute.js";
import type AttributeRepository from "../../../../src/core/domain/attribute/attributeRepository.js";
import Category from "../../../../src/core/domain/category/category.js";
import type {
  CategoryFilter,
  CategoryPage,
} from "../../../../src/core/domain/category/categoryQuery.js";
import type CategoryRepository from "../../../../src/core/domain/category/categoryRepository.js";
import { InvalidServiceError } from "../../../../src/core/domain/service/serviceErrors.js";
import type Service from "../../../../src/core/domain/service/service.js";
import type {
  ServiceFilter,
  ServicePage,
} from "../../../../src/core/application/service/serviceQuery.js";
import type ServiceRepository from "../../../../src/core/application/service/serviceRepository.js";
import type { ServiceState } from "../../../../src/core/application/service/serviceRepository.js";
import InMemoryArticleRepository from "../../../../src/infrastructure/inMemoryArticleRepository.js";
import InMemoryAttributeRepository from "../../../../src/infrastructure/inMemoryAttributeRepository.js";
import InMemoryCategoryRepository from "../../../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryServiceRepository from "../../../../src/infrastructure/inMemoryServiceRepository.js";

/** Los adaptadores reales del motor y los casos de uso sobre ellos. */
interface Scenario {
  categories: InMemoryCategoryRepository;
  attributes: InMemoryAttributeRepository;
  articles: InMemoryArticleRepository;
  services: InMemoryServiceRepository;
  commands: ServiceCommands;
}

/** Un artículo real de la categoría de artículos de prueba. */
const articleOf = (id: string): Article =>
  new Article({
    id,
    name: `Artículo ${id}`,
    category: new Category("cat-articulos", "Artículos", []),
    attributes: [],
    values: [],
    variants: [{ id: `var-${id}`, name: `Variante ${id}`, sku: `SKU-${id}`, attributes: [] }],
  });

/** Guarda las referencias base y devuelve el escenario completo. */
const scenario = async (): Promise<Scenario> => {
  const categories = new InMemoryCategoryRepository("catalogo-test");
  await categories.save(new Category("cat-pantalla", "Pantallas", []));
  await categories.save(new Category("cat-repuesto", "Repuestos", []));
  await categories.save(new Category("cat-otra", "Otra", []));

  const attributes = new InMemoryAttributeRepository("catalogo-test");
  await attributes.save(new Attribute("at-marca", "Marca"));
  await attributes.save(new Attribute("at-modelo", "Modelo", true));

  const articles = new InMemoryArticleRepository("catalogo-test");
  await articles.insert(articleOf("art-1"));
  await articles.insert(articleOf("art-2"));

  const services = new InMemoryServiceRepository("catalogo-test");

  return {
    categories,
    attributes,
    articles,
    services,
    commands: new ServiceCommands(services, categories, attributes, articles),
  };
};

/** Datos completos de un servicio: sirve para editar o borrar sobre algo válido. */
const completeInput = (): CreateServiceInput => ({
  id: "srv-1",
  name: "Cambio de pantalla",
  categoryId: "cat-pantalla",
  estimatedTimeMin: 60,
  variants: [
    {
      id: "var-1",
      name: "Pantalla Samsung",
      target: [{ attributeId: "at-marca", value: "Samsung" }],
      estimatedTimeMin: 45,
    },
  ],
  spareCategoryIds: ["cat-repuesto"],
  sparePartIds: ["art-1"],
});

/** Captura el rechazo: hay reglas que exigen distinguir un código de otro. */
const rejectionOf = async (operation: () => Promise<unknown>): Promise<Error> => {
  try {
    await operation();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }

    throw error;
  }

  throw new Error("se esperaba un rechazo");
};

/** Delega en el adaptador real de servicios y cuenta cada operación. */
class CountingServiceRepository implements ServiceRepository {
  private readonly _inner: InMemoryServiceRepository;
  private _findByIdCalls = 0;
  private _findAllCalls = 0;
  private _stateOfCalls = 0;
  private _insertCalls = 0;
  private _updateCalls = 0;
  private _removeCalls = 0;
  private _searchCalls = 0;

  constructor(inner: InMemoryServiceRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findAllCalls(): number {
    return this._findAllCalls;
  }

  get stateOfCalls(): number {
    return this._stateOfCalls;
  }

  get insertCalls(): number {
    return this._insertCalls;
  }

  get updateCalls(): number {
    return this._updateCalls;
  }

  get removeCalls(): number {
    return this._removeCalls;
  }

  get searchCalls(): number {
    return this._searchCalls;
  }

  async findById(id: string): Promise<Service | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Service[]> {
    this._findAllCalls += 1;
    return this._inner.findAll();
  }

  async stateOf(id: string): Promise<ServiceState | null> {
    this._stateOfCalls += 1;
    return this._inner.stateOf(id);
  }

  async insert(service: Service): Promise<void> {
    this._insertCalls += 1;
    await this._inner.insert(service);
  }

  async update(service: Service, expectedRevision: number): Promise<void> {
    this._updateCalls += 1;
    await this._inner.update(service, expectedRevision);
  }

  async remove(id: string): Promise<void> {
    this._removeCalls += 1;
    await this._inner.remove(id);
  }

  async search(filter: ServiceFilter): Promise<ServicePage> {
    this._searchCalls += 1;
    return this._inner.search(filter);
  }
}

/** Delega en el adaptador real de categorías y cuenta cada operación. */
class CountingCategoryRepository implements CategoryRepository {
  private readonly _inner: InMemoryCategoryRepository;
  private _findByIdCalls = 0;
  private _findAllCalls = 0;
  private _saveCalls = 0;
  private _removeCalls = 0;
  private _searchCalls = 0;
  private _findSubtreeCalls = 0;

  constructor(inner: InMemoryCategoryRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findAllCalls(): number {
    return this._findAllCalls;
  }

  get saveCalls(): number {
    return this._saveCalls;
  }

  get removeCalls(): number {
    return this._removeCalls;
  }

  get searchCalls(): number {
    return this._searchCalls;
  }

  get findSubtreeCalls(): number {
    return this._findSubtreeCalls;
  }

  async findById(id: string): Promise<Category | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Category[]> {
    this._findAllCalls += 1;
    return this._inner.findAll();
  }

  async save(category: Category): Promise<void> {
    this._saveCalls += 1;
    await this._inner.save(category);
  }

  async remove(id: string): Promise<void> {
    this._removeCalls += 1;
    await this._inner.remove(id);
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    this._searchCalls += 1;
    return this._inner.search(filter);
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    this._findSubtreeCalls += 1;
    return this._inner.findSubtree(categoryId);
  }
}

/** Delega en el adaptador real de atributos y cuenta cada operación. */
class CountingAttributeRepository implements AttributeRepository {
  private readonly _inner: InMemoryAttributeRepository;
  private _findByIdCalls = 0;
  private _findAllCalls = 0;
  private _saveCalls = 0;
  private _removeCalls = 0;

  constructor(inner: InMemoryAttributeRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findAllCalls(): number {
    return this._findAllCalls;
  }

  get saveCalls(): number {
    return this._saveCalls;
  }

  get removeCalls(): number {
    return this._removeCalls;
  }

  async findById(id: string): Promise<Attribute | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findAll(): Promise<readonly Attribute[]> {
    this._findAllCalls += 1;
    return this._inner.findAll();
  }

  async save(attribute: Attribute): Promise<void> {
    this._saveCalls += 1;
    await this._inner.save(attribute);
  }

  async remove(id: string): Promise<void> {
    this._removeCalls += 1;
    await this._inner.remove(id);
  }
}

/** Delega en el adaptador real de artículos y cuenta cada operación. */
class CountingArticleRepository implements ArticleRepository {
  private readonly _inner: InMemoryArticleRepository;
  private _findByIdCalls = 0;
  private _findByIdsCalls = 0;
  private _stateOfCalls = 0;
  private _findByVariantSkuCalls = 0;
  private _insertCalls = 0;
  private _updateCalls = 0;
  private _removeCalls = 0;
  private _searchCalls = 0;

  constructor(inner: InMemoryArticleRepository) {
    this._inner = inner;
  }

  get findByIdCalls(): number {
    return this._findByIdCalls;
  }

  get findByIdsCalls(): number {
    return this._findByIdsCalls;
  }

  get stateOfCalls(): number {
    return this._stateOfCalls;
  }

  get findByVariantSkuCalls(): number {
    return this._findByVariantSkuCalls;
  }

  get insertCalls(): number {
    return this._insertCalls;
  }

  get updateCalls(): number {
    return this._updateCalls;
  }

  get removeCalls(): number {
    return this._removeCalls;
  }

  get searchCalls(): number {
    return this._searchCalls;
  }

  async findById(id: string): Promise<Article | null> {
    this._findByIdCalls += 1;
    return this._inner.findById(id);
  }

  async findByIds(ids: readonly string[]): Promise<readonly Article[]> {
    this._findByIdsCalls += 1;
    return this._inner.findByIds(ids);
  }

  async stateOf(id: string): Promise<ArticleState | null> {
    this._stateOfCalls += 1;
    return this._inner.stateOf(id);
  }

  async findByVariantSku(sku: string): Promise<Article | null> {
    this._findByVariantSkuCalls += 1;
    return this._inner.findByVariantSku(sku);
  }

  async insert(article: Article): Promise<void> {
    this._insertCalls += 1;
    await this._inner.insert(article);
  }

  async update(article: Article, expectedRevision: number): Promise<void> {
    this._updateCalls += 1;
    await this._inner.update(article, expectedRevision);
  }

  async remove(id: string): Promise<void> {
    this._removeCalls += 1;
    await this._inner.remove(id);
  }

  async search(filter: ArticleFilter): Promise<ArticlePage> {
    this._searchCalls += 1;
    return this._inner.search(filter);
  }
}

/** Los adaptadores reales envueltos por contadores: miran cada lectura y escritura. */
interface CountingScenario {
  stored: InMemoryServiceRepository;
  services: CountingServiceRepository;
  categories: CountingCategoryRepository;
  attributes: CountingAttributeRepository;
  articles: CountingArticleRepository;
  commands: ServiceCommands;
}

const countingScenario = async (): Promise<CountingScenario> => {
  const inner = await scenario();
  const services = new CountingServiceRepository(inner.services);
  const categories = new CountingCategoryRepository(inner.categories);
  const attributes = new CountingAttributeRepository(inner.attributes);
  const articles = new CountingArticleRepository(inner.articles);

  return {
    stored: inner.services,
    services,
    categories,
    attributes,
    articles,
    commands: new ServiceCommands(services, categories, attributes, articles),
  };
};

describe("ServiceCommands.create", () => {
  it("guarda un servicio mínimo con los valores por defecto del dominio", async () => {
    const { commands, services } = await scenario();

    const created = await commands.create({ name: "Desbloqueo" });

    expect(created.id).not.toBe("");
    expect(created.name).toBe("Desbloqueo");
    expect(created.categoryId).toBeNull();
    expect(created.estimatedTimeMin).toBeNull();
    expect(created.variants).toEqual([]);
    expect(created.spareCategoryIds).toEqual([]);
    expect(created.sparePartIds).toEqual([]);
    expect(await services.findById(created.id)).toBe(created);
  });

  it("guarda un servicio completo con variantes, tiempos y repuestos", async () => {
    const { commands, services } = await scenario();

    const created = await commands.create({
      id: "srv-completo",
      name: "Cambio de pantalla",
      categoryId: "cat-pantalla",
      estimatedTimeMin: 60,
      variants: [
        {
          id: "var-1",
          name: "Pantalla Samsung",
          target: [{ attributeId: "at-marca", value: "Samsung" }],
          estimatedTimeMin: 45,
        },
        {
          name: "Pantalla Samsung A02",
          target: [
            { attributeId: "at-marca", value: "Samsung" },
            { attributeId: "at-modelo", value: "A02" },
          ],
        },
      ],
      spareCategoryIds: ["cat-repuesto"],
      sparePartIds: ["art-1", "art-2"],
    });

    expect(created.id).toBe("srv-completo");
    expect(created.categoryId).toBe("cat-pantalla");
    expect(created.estimatedTimeMin).toBe(60);
    expect(created.variants.map((variant) => variant.id)[0]).toBe("var-1");
    expect(created.variants[1]?.id).not.toBe("");
    expect(created.variants[1]?.id).not.toBe("var-1");
    expect(created.variants[0]?.target).toEqual([{ attributeId: "at-marca", value: "Samsung" }]);
    expect(created.variants[0]?.estimatedTimeMin).toBe(45);
    expect(created.variants[1]?.estimatedTimeMin).toBeNull();
    expect(created.spareCategoryIds).toEqual(["cat-repuesto"]);
    expect(created.sparePartIds).toEqual(["art-1", "art-2"]);
    expect(await services.findById("srv-completo")).toBe(created);
  });

  it("guardó el id explícito libre", async () => {
    const { commands, services } = await scenario();

    const created = await commands.create({ id: "srv-1", name: "Desbloqueo" });

    expect(created.id).toBe("srv-1");
    expect((await services.findById("srv-1"))?.name).toBe("Desbloqueo");
    expect((await services.stateOf("srv-1"))?.revision).toBe(1);
  });

  it("rechaza un id tomado con contenido distinto sin escribir ni pisar lo guardado", async () => {
    const counting = await countingScenario();
    const stored = await counting.commands.create({ id: "srv-1", name: "Original" });

    const rejection = await rejectionOf(() =>
      counting.commands.create({ id: "srv-1", name: "Otro nombre" }),
    );

    expect(rejection).toBeInstanceOf(ServiceAlreadyExistsError);
    expect(rejection).toMatchObject({ code: "SERVICE_ALREADY_EXISTS" });
    expect(counting.services.insertCalls).toBe(1);
    expect(counting.services.updateCalls).toBe(0);
    expect(await counting.stored.findById("srv-1")).toBe(stored);
    expect(await counting.stored.stateOf("srv-1")).toEqual({ service: stored, revision: 1 });
  });

  it("devuelve el guardado en un reintento idéntico con variantes sin id informado y repuestos", async () => {
    const counting = await countingScenario();
    const input: CreateServiceInput = {
      id: "srv-1",
      name: "Cambio de pantalla",
      categoryId: "cat-pantalla",
      estimatedTimeMin: 60,
      variants: [
        {
          name: "Pantalla Samsung",
          target: [{ attributeId: "at-marca", value: "Samsung" }],
          estimatedTimeMin: 45,
        },
      ],
      spareCategoryIds: ["cat-repuesto"],
      sparePartIds: ["art-1"],
    };

    const stored = await counting.commands.create(input);
    const retry = await counting.commands.create(input);

    expect(retry).toBe(stored);
    expect(retry.variants[0]?.id).toBe(stored.variants[0]?.id);
    expect(counting.services.insertCalls).toBe(1);
    expect(counting.services.updateCalls).toBe(0);
    expect(await counting.stored.stateOf("srv-1")).toEqual({ service: stored, revision: 1 });
  });

  it("devuelve el guardado en un reintento idéntico con el id de la variante informado", async () => {
    const counting = await countingScenario();
    const stored = await counting.commands.create(completeInput());

    const retry = await counting.commands.create(completeInput());

    expect(retry).toBe(stored);
    expect(retry.variants[0]?.id).toBe("var-1");
    expect(counting.services.insertCalls).toBe(1);
    expect(counting.services.updateCalls).toBe(0);
  });

  it("rechaza el mismo id cuando el contenido informado cambia", async () => {
    const counting = await countingScenario();
    const stored = await counting.commands.create(completeInput());
    const base = completeInput();
    const differentInputs: readonly CreateServiceInput[] = [
      { ...base, name: "Otro nombre" },
      { ...base, categoryId: "cat-otra" },
      { ...base, estimatedTimeMin: 90 },
      { ...base, spareCategoryIds: ["cat-otra"] },
      { ...base, sparePartIds: ["art-2"] },
      {
        ...base,
        variants: [
          {
            id: "var-1",
            name: "Otra variante",
            target: [{ attributeId: "at-marca", value: "Samsung" }],
            estimatedTimeMin: 45,
          },
        ],
      },
      {
        ...base,
        variants: [
          {
            id: "var-1",
            name: "Pantalla Samsung",
            target: [{ attributeId: "at-marca", value: "Apple" }],
            estimatedTimeMin: 45,
          },
        ],
      },
      {
        ...base,
        variants: [
          {
            id: "var-1",
            name: "Pantalla Samsung",
            target: [{ attributeId: "at-marca", value: "Samsung" }],
            estimatedTimeMin: 30,
          },
        ],
      },
      {
        ...base,
        variants: [
          {
            id: "var-otra",
            name: "Pantalla Samsung",
            target: [{ attributeId: "at-marca", value: "Samsung" }],
            estimatedTimeMin: 45,
          },
        ],
      },
    ];

    for (const input of differentInputs) {
      const rejection = await rejectionOf(() => counting.commands.create(input));

      expect(rejection).toBeInstanceOf(ServiceAlreadyExistsError);
      expect(rejection).toMatchObject({ code: "SERVICE_ALREADY_EXISTS" });
    }

    expect(counting.services.insertCalls).toBe(1);
    expect(counting.services.updateCalls).toBe(0);
    expect(await counting.stored.findById("srv-1")).toBe(stored);
  });

  it("rechaza un id explícito tomado sin pisar el servicio guardado", async () => {
    const { commands, services } = await scenario();
    const stored = await commands.create({ id: "srv-1", name: "Original" });

    const rejection = await rejectionOf(() =>
      commands.create({ id: "srv-1", name: "Otro nombre" }),
    );

    expect(rejection).toBeInstanceOf(ServiceAlreadyExistsError);
    expect(rejection).toMatchObject({ code: "SERVICE_ALREADY_EXISTS" });
    expect(rejection.message).toBe("Ya existe el servicio srv-1");
    expect(await services.findById("srv-1")).toBe(stored);
    expect((await services.findAll()).length).toBe(1);
  });

  it("rechaza un nombre vacío y un tiempo cero sin leer ni escribir ningún puerto", async () => {
    const counting = await countingScenario();

    const blankName = await rejectionOf(() =>
      counting.commands.create({
        name: "   ",
        categoryId: "cat-pantalla",
        variants: [{ name: "Variante", target: [{ attributeId: "at-marca", value: "Samsung" }] }],
        sparePartIds: ["art-1"],
      }),
    );
    const zeroTime = await rejectionOf(() =>
      counting.commands.create({ name: "Válido", estimatedTimeMin: 0 }),
    );

    for (const rejection of [blankName, zeroTime]) {
      expect(rejection).toBeInstanceOf(InvalidServiceError);
      expect(rejection).toMatchObject({ code: "SERVICE_INVALID" });
    }

    expect(counting.categories.findAllCalls).toBe(0);
    expect(counting.categories.findByIdCalls).toBe(0);
    expect(counting.categories.saveCalls).toBe(0);
    expect(counting.attributes.findAllCalls).toBe(0);
    expect(counting.attributes.findByIdCalls).toBe(0);
    expect(counting.attributes.saveCalls).toBe(0);
    expect(counting.articles.findByIdsCalls).toBe(0);
    expect(counting.articles.findByIdCalls).toBe(0);
    expect(counting.articles.insertCalls).toBe(0);
    expect(counting.services.findByIdCalls).toBe(0);
    expect(counting.services.insertCalls).toBe(0);
    expect(counting.services.updateCalls).toBe(0);
    expect(counting.services.removeCalls).toBe(0);
    expect(await counting.stored.findAll()).toEqual([]);
  });

  it("rechaza una categoría objetivo inexistente sin guardar nada", async () => {
    const { commands, services } = await scenario();

    const rejection = await rejectionOf(() =>
      commands.create({ id: "srv-1", name: "Cambio", categoryId: "cat-fantasma" }),
    );

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBeNull();
  });

  it("rechaza una categoría de repuesto inexistente sin guardar nada", async () => {
    const { commands, services } = await scenario();

    const rejection = await rejectionOf(() =>
      commands.create({
        id: "srv-1",
        name: "Cambio",
        categoryId: "cat-pantalla",
        spareCategoryIds: ["cat-repuesto", "cat-fantasma"],
      }),
    );

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(rejection.message).toContain("cat-fantasma");
    expect(await services.findById("srv-1")).toBeNull();
  });

  it("rechaza un atributo de objetivo inexistente sin guardar nada", async () => {
    const { commands, services } = await scenario();

    const rejection = await rejectionOf(() =>
      commands.create({
        id: "srv-1",
        name: "Cambio",
        variants: [
          {
            name: "Variante",
            target: [
              { attributeId: "at-marca", value: "Samsung" },
              { attributeId: "at-fantasma", value: "X" },
            ],
          },
        ],
      }),
    );

    expect(rejection).toBeInstanceOf(AttributeNotFoundError);
    expect(rejection).toMatchObject({ code: "ATTRIBUTE_NOT_FOUND" });
    expect(rejection.message).toContain("at-fantasma");
    expect(await services.findById("srv-1")).toBeNull();
  });

  it("rechaza un artículo extra inexistente sin guardar nada", async () => {
    const { commands, services } = await scenario();

    const rejection = await rejectionOf(() =>
      commands.create({
        id: "srv-1",
        name: "Cambio",
        sparePartIds: ["art-1", "art-fantasma"],
      }),
    );

    expect(rejection).toBeInstanceOf(ArticleNotFoundError);
    expect(rejection).toMatchObject({ code: "ARTICLE_NOT_FOUND" });
    expect(rejection.message).toContain("art-fantasma");
    expect(await services.findById("srv-1")).toBeNull();
  });

  it("valida categorías, atributos y artículos con una sola lectura de cada puerto", async () => {
    const counting = await countingScenario();

    await counting.commands.create({
      name: "Cambio de pantalla",
      categoryId: "cat-pantalla",
      spareCategoryIds: ["cat-repuesto", "cat-otra"],
      variants: [
        {
          name: "Por marca",
          target: [{ attributeId: "at-marca", value: "Samsung" }],
        },
        {
          name: "Por modelo",
          target: [
            { attributeId: "at-marca", value: "Samsung" },
            { attributeId: "at-modelo", value: "A02" },
          ],
        },
      ],
      sparePartIds: ["art-1", "art-2"],
    });

    expect(counting.categories.findAllCalls).toBe(1);
    expect(counting.categories.findByIdCalls).toBe(0);
    expect(counting.attributes.findAllCalls).toBe(1);
    expect(counting.attributes.findByIdCalls).toBe(0);
    expect(counting.articles.findByIdsCalls).toBe(1);
    expect(counting.articles.findByIdCalls).toBe(0);
    expect(counting.services.insertCalls).toBe(1);
    expect(counting.services.findByIdCalls).toBe(0);
  });

  it("con solo categoryId valida con findById una vez y no lee findAll", async () => {
    const counting = await countingScenario();

    await counting.commands.create({ name: "Cambio", categoryId: "cat-pantalla" });

    expect(counting.categories.findByIdCalls).toBe(1);
    expect(counting.categories.findAllCalls).toBe(0);
    expect(counting.services.insertCalls).toBe(1);
  });

  it("no lee ningún puerto cuando no hay referencias que validar", async () => {
    const counting = await countingScenario();

    await counting.commands.create({ name: "Desbloqueo" });

    expect(counting.categories.findAllCalls).toBe(0);
    expect(counting.categories.findByIdCalls).toBe(0);
    expect(counting.attributes.findAllCalls).toBe(0);
    expect(counting.attributes.findByIdCalls).toBe(0);
    expect(counting.articles.findByIdsCalls).toBe(0);
    expect(counting.articles.findByIdCalls).toBe(0);
    expect(counting.services.findByIdCalls).toBe(0);
    expect(counting.services.insertCalls).toBe(1);
  });

  it("rechaza variantes que no son una lista con InvalidServiceError y sin TypeError", async () => {
    const { commands } = await scenario();

    const rejection = await rejectionOf(() =>
      commands.create({
        name: "Cambio",
        variants: null as unknown as readonly ServiceVariantInput[],
      }),
    );

    expect(rejection).toBeInstanceOf(InvalidServiceError);
    expect(rejection).toMatchObject({ code: "SERVICE_INVALID" });
  });
});

describe("ServiceCommands.update", () => {
  it("conserva lo omitido y reemplaza el servicio guardado sin cambiar el id", async () => {
    const { commands, services } = await scenario();
    const stored = await commands.create(completeInput());

    const updated = await commands.update(
      "srv-1",
      { name: "Pantalla premium" },
      { expectedRevision: 1 },
    );

    expect(updated.id).toBe("srv-1");
    expect(updated.name).toBe("Pantalla premium");
    expect(updated.categoryId).toBe("cat-pantalla");
    expect(updated.estimatedTimeMin).toBe(60);
    expect(updated.variants.map((variant) => variant.id)).toEqual(["var-1"]);
    expect(updated.variants[0]).toBe(stored.variants[0]);
    expect(updated.spareCategoryIds).toEqual(["cat-repuesto"]);
    expect(updated.sparePartIds).toEqual(["art-1"]);
    expect(await services.findById("srv-1")).toBe(updated);
    expect((await services.findAll()).length).toBe(1);
    expect(stored.name).toBe("Cambio de pantalla");
    expect(await services.stateOf("srv-1")).toEqual({ service: updated, revision: 2 });
  });

  it("cambia solo la categoría y el tiempo informados", async () => {
    const { commands } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update(
      "srv-1",
      {
        categoryId: "cat-otra",
        estimatedTimeMin: 90,
      },
      { expectedRevision: 1 },
    );

    expect(updated.name).toBe("Cambio de pantalla");
    expect(updated.categoryId).toBe("cat-otra");
    expect(updated.estimatedTimeMin).toBe(90);
    expect(updated.variants.map((variant) => variant.id)).toEqual(["var-1"]);
    expect(updated.spareCategoryIds).toEqual(["cat-repuesto"]);
    expect(updated.sparePartIds).toEqual(["art-1"]);
  });

  it("limpia la categoría con null explícito", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update("srv-1", { categoryId: null }, { expectedRevision: 1 });

    expect(updated.categoryId).toBeNull();
    expect(updated.name).toBe("Cambio de pantalla");
    expect(await services.findById("srv-1")).toBe(updated);
  });

  it("limpia el tiempo estimado con null explícito", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update(
      "srv-1",
      { estimatedTimeMin: null },
      { expectedRevision: 1 },
    );

    expect(updated.estimatedTimeMin).toBeNull();
    expect(updated.name).toBe("Cambio de pantalla");
    expect(await services.findById("srv-1")).toBe(updated);
  });

  it("reemplaza el juego de variantes conservando el id informado y generando el ausente", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update(
      "srv-1",
      {
        variants: [
          {
            id: "var-2",
            name: "Por marca",
            target: [{ attributeId: "at-marca", value: "Apple" }],
          },
          {
            name: "Por modelo",
            target: [
              { attributeId: "at-marca", value: "Apple" },
              { attributeId: "at-modelo", value: "iPhone 15" },
            ],
          },
        ],
      },
      { expectedRevision: 1 },
    );

    expect(updated.variants.map((variant) => variant.id)[0]).toBe("var-2");
    expect(updated.variants[1]?.id).not.toBe("");
    expect(updated.variants[1]?.id).not.toBe("var-2");
    expect(updated.variants[1]?.id).not.toBe("var-1");
    expect(updated.variants.map((variant) => variant.target)).toEqual([
      [{ attributeId: "at-marca", value: "Apple" }],
      [
        { attributeId: "at-marca", value: "Apple" },
        { attributeId: "at-modelo", value: "iPhone 15" },
      ],
    ]);
    expect(await services.findById("srv-1")).toBe(updated);
  });

  it("deja el servicio sin variantes cuando se informa una lista vacía", async () => {
    const { commands } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update("srv-1", { variants: [] }, { expectedRevision: 1 });

    expect(updated.variants).toEqual([]);
  });

  it("limpia las categorías de repuesto y los artículos extra con listas vacías", async () => {
    const { commands } = await scenario();
    await commands.create(completeInput());

    const updated = await commands.update(
      "srv-1",
      {
        spareCategoryIds: [],
        sparePartIds: [],
      },
      { expectedRevision: 1 },
    );

    expect(updated.spareCategoryIds).toEqual([]);
    expect(updated.sparePartIds).toEqual([]);
  });

  it("rechaza una categoría objetivo inexistente y deja intacto el servicio guardado", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());
    const stored = await services.findById("srv-1");

    const rejection = await rejectionOf(() =>
      commands.update(
        "srv-1",
        { name: "Otro", categoryId: "cat-fantasma" },
        { expectedRevision: 1 },
      ),
    );

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(stored);
  });

  it("rechaza una categoría de repuesto inexistente y deja intacto el servicio guardado", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());
    const stored = await services.findById("srv-1");

    const rejection = await rejectionOf(() =>
      commands.update("srv-1", { spareCategoryIds: ["cat-fantasma"] }, { expectedRevision: 1 }),
    );

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(stored);
  });

  it("rechaza un atributo de objetivo inexistente y deja intacto el servicio guardado", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());
    const stored = await services.findById("srv-1");

    const rejection = await rejectionOf(() =>
      commands.update(
        "srv-1",
        {
          variants: [
            {
              name: "Variante",
              target: [{ attributeId: "at-fantasma", value: "X" }],
            },
          ],
        },
        { expectedRevision: 1 },
      ),
    );

    expect(rejection).toBeInstanceOf(AttributeNotFoundError);
    expect(rejection).toMatchObject({ code: "ATTRIBUTE_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(stored);
  });

  it("rechaza un artículo extra inexistente y deja intacto el servicio guardado", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());
    const stored = await services.findById("srv-1");

    const rejection = await rejectionOf(() =>
      commands.update("srv-1", { sparePartIds: ["art-fantasma"] }, { expectedRevision: 1 }),
    );

    expect(rejection).toBeInstanceOf(ArticleNotFoundError);
    expect(rejection).toMatchObject({ code: "ARTICLE_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(stored);
  });

  it("revalida las referencias aunque no hayan cambiado en la entrada", async () => {
    const { commands, services, categories } = await scenario();
    await commands.create(completeInput());
    const stored = await services.findById("srv-1");
    await categories.remove("cat-pantalla");

    const rejection = await rejectionOf(() =>
      commands.update("srv-1", { name: "Otro" }, { expectedRevision: 1 }),
    );

    expect(rejection).toBeInstanceOf(CategoryNotFoundError);
    expect(rejection).toMatchObject({ code: "CATEGORY_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(stored);
  });

  it("rechaza actualizar un servicio inexistente con SERVICE_NOT_FOUND", async () => {
    const counting = await countingScenario();

    const rejection = await rejectionOf(() =>
      counting.commands.update("srv-9", { name: "Otro" }, { expectedRevision: 1 }),
    );

    expect(rejection).toBeInstanceOf(ServiceNotFoundError);
    expect(rejection).toMatchObject({ code: "SERVICE_NOT_FOUND" });
    expect(rejection.message).toBe("No existe el servicio srv-9");
    expect(counting.services.findByIdCalls).toBe(1);
    expect(counting.services.insertCalls).toBe(0);
    expect(counting.services.updateCalls).toBe(0);
  });

  it("rechaza con SERVICE_STALE una revisión vencida y contenido distinto sin escribir", async () => {
    const counting = await countingScenario();
    await counting.commands.create(completeInput());
    const applied = await counting.commands.update(
      "srv-1",
      { name: "Primera actualización" },
      { expectedRevision: 1 },
    );

    const rejection = await rejectionOf(() =>
      counting.commands.update("srv-1", { name: "Otra actualización" }, { expectedRevision: 1 }),
    );

    expect(rejection).toBeInstanceOf(ServiceStaleError);
    expect(rejection).toMatchObject({
      code: "SERVICE_STALE",
      serviceId: "srv-1",
      expectedRevision: 1,
    });
    expect(rejection.message).toBe("El servicio srv-1 cambió: se esperaba la revisión 1");
    expect(await counting.stored.findById("srv-1")).toBe(applied);
    expect(await counting.stored.stateOf("srv-1")).toEqual({ service: applied, revision: 2 });
  });

  it("reconoce como aplicado el reintento de una actualización con variantes sin id informado", async () => {
    const counting = await countingScenario();
    await counting.commands.create(completeInput());
    const input: UpdateServiceInput = {
      name: "Cambio de pantalla premium",
      variants: [
        {
          name: "Por marca",
          target: [{ attributeId: "at-marca", value: "Apple" }],
        },
        {
          name: "Por modelo",
          target: [
            { attributeId: "at-marca", value: "Apple" },
            { attributeId: "at-modelo", value: "iPhone 15" },
          ],
        },
      ],
    };
    const applied = await counting.commands.update("srv-1", input, { expectedRevision: 1 });

    const retry = await counting.commands.update("srv-1", input, { expectedRevision: 1 });

    expect(retry).toBe(applied);
    expect(retry.variants.map((variant) => variant.name)).toEqual(["Por marca", "Por modelo"]);
    expect(await counting.stored.findById("srv-1")).toBe(applied);
    expect(await counting.stored.stateOf("srv-1")).toEqual({ service: applied, revision: 2 });
  });

  it("reconoce como aplicado el reintento de una actualización con el id de la variante informado", async () => {
    const counting = await countingScenario();
    await counting.commands.create(completeInput());
    const input: UpdateServiceInput = {
      variants: [
        {
          id: "var-2",
          name: "Por marca",
          target: [{ attributeId: "at-marca", value: "Apple" }],
        },
      ],
    };
    const applied = await counting.commands.update("srv-1", input, { expectedRevision: 1 });

    const retry = await counting.commands.update("srv-1", input, { expectedRevision: 1 });

    expect(retry).toBe(applied);
    expect(retry.variants.map((variant) => variant.id)).toEqual(["var-2"]);
    expect(await counting.stored.findById("srv-1")).toBe(applied);
    expect(await counting.stored.stateOf("srv-1")).toEqual({ service: applied, revision: 2 });
  });
});

describe("ServiceCommands.remove", () => {
  it("borra el servicio pedido", async () => {
    const { commands, services } = await scenario();
    await commands.create({ id: "srv-1", name: "Desbloqueo" });

    await commands.remove("srv-1");

    expect(await services.findById("srv-1")).toBeNull();
  });

  it("rechaza borrar un id inexistente sin tocar los demás servicios", async () => {
    const { commands, services } = await scenario();
    const kept = await commands.create({ id: "srv-1", name: "Desbloqueo" });

    const rejection = await rejectionOf(() => commands.remove("srv-9"));

    expect(rejection).toBeInstanceOf(ServiceNotFoundError);
    expect(rejection).toMatchObject({ code: "SERVICE_NOT_FOUND" });
    expect(await services.findById("srv-1")).toBe(kept);
  });
});

describe("ServiceCommands: copia de la entrada", () => {
  it("copia las listas y objetivos del alta antes de esperar el puerto", async () => {
    const { commands, services } = await scenario();
    const target = [{ attributeId: "at-marca", value: "Samsung" }];
    const variant = { name: "Pantalla Samsung", target };
    const variants: ServiceVariantInput[] = [variant];
    const spareCategoryIds = ["cat-repuesto"];
    const sparePartIds = ["art-1"];
    const input: CreateServiceInput = {
      id: "srv-1",
      name: "Cambio de pantalla",
      categoryId: "cat-pantalla",
      variants,
      spareCategoryIds,
      sparePartIds,
    };

    const pending = commands.create(input);
    spareCategoryIds.push("cat-otra");
    sparePartIds.push("art-2");
    target[0] = { attributeId: "at-marca", value: "Mutado" };
    variant.name = "Mutada";
    variants.push({ name: "Otra", target: [{ attributeId: "at-marca", value: "Apple" }] });

    const created = await pending;
    const stored = await services.findById("srv-1");

    expect(created.variants).toHaveLength(1);
    expect(created.variants[0]?.name).toBe("Pantalla Samsung");
    expect(created.variants[0]?.target).toEqual([{ attributeId: "at-marca", value: "Samsung" }]);
    expect(created.spareCategoryIds).toEqual(["cat-repuesto"]);
    expect(created.sparePartIds).toEqual(["art-1"]);
    expect(stored?.name).toBe("Cambio de pantalla");
  });

  it("copia listas, variantes y objetivos de la actualización antes de leer el guardado", async () => {
    const { commands, services } = await scenario();
    await commands.create(completeInput());
    const target = [
      { attributeId: "at-marca", value: "Samsung" },
      { attributeId: "at-modelo", value: "A02" },
    ];
    const variant = { id: "var-2", name: "Pantalla nueva", target };
    const variants: ServiceVariantInput[] = [variant];
    const spareCategoryIds = ["cat-otra"];
    const sparePartIds = ["art-2"];

    const pending = commands.update(
      "srv-1",
      {
        name: "Actualizado",
        variants,
        spareCategoryIds,
        sparePartIds,
      },
      { expectedRevision: 1 },
    );
    target[0] = { attributeId: "at-marca", value: "Mutado" };
    variant.name = "Mutada";
    variants.push({ name: "Otra", target: [{ attributeId: "at-marca", value: "Apple" }] });
    spareCategoryIds.push("cat-repuesto");
    sparePartIds.push("art-1");

    const updated = await pending;
    const stored = await services.findById("srv-1");

    expect(updated.name).toBe("Actualizado");
    expect(updated.variants).toHaveLength(1);
    expect(updated.variants[0]?.id).toBe("var-2");
    expect(updated.variants[0]?.name).toBe("Pantalla nueva");
    expect(updated.variants[0]?.target).toEqual([
      { attributeId: "at-marca", value: "Samsung" },
      { attributeId: "at-modelo", value: "A02" },
    ]);
    expect(updated.spareCategoryIds).toEqual(["cat-otra"]);
    expect(updated.sparePartIds).toEqual(["art-2"]);
    expect(stored).toBe(updated);
  });
});

describe("ServiceCommands: errores de aplicación", () => {
  it("publica clases y códigos estables", async () => {
    const { commands } = await scenario();
    await commands.create({ id: "srv-1", name: "Desbloqueo" });

    await expect(commands.remove("srv-9")).rejects.toThrow(ApplicationError);
    await expect(commands.remove("srv-9")).rejects.toThrow(
      expect.objectContaining({ code: "SERVICE_NOT_FOUND" }),
    );
    await expect(commands.create({ id: "srv-1", name: "Otro" })).rejects.toThrow(ApplicationError);
    await expect(commands.create({ id: "srv-1", name: "Otro" })).rejects.toThrow(
      expect.objectContaining({ code: "SERVICE_ALREADY_EXISTS" }),
    );
    await expect(
      commands.update("srv-1", { name: "Otro" }, { expectedRevision: 9 }),
    ).rejects.toThrow(ServiceStaleError);
    await expect(
      commands.update("srv-1", { name: "Otro" }, { expectedRevision: 9 }),
    ).rejects.toThrow(expect.objectContaining({ code: "SERVICE_STALE" }));
  });
});
