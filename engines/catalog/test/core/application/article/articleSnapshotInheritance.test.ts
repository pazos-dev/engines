import { describe, expect, it } from "vitest";

import ArticleCommands from "../../../../src/core/application/article/articleCommands.js";
import CategoryCommands from "../../../../src/core/application/category/categoryCommands.js";
import Attribute from "../../../../src/core/domain/attribute/attribute.js";
import InMemoryArticleRepository from "../../../../src/infrastructure/inMemoryArticleRepository.js";
import InMemoryAttributeRepository from "../../../../src/infrastructure/inMemoryAttributeRepository.js";
import InMemoryCategoryRepository from "../../../../src/infrastructure/inMemoryCategoryRepository.js";
import InMemoryCompatibilityRepository from "../../../../src/infrastructure/inMemoryCompatibilityRepository.js";

/** El motor sobre los tres adaptadores reales en memoria. */
interface Scenario {
  attributes: InMemoryAttributeRepository;
  categories: InMemoryCategoryRepository;
  articles: InMemoryArticleRepository;
  categoryCommands: CategoryCommands;
  articleCommands: ArticleCommands;
}

/**
 * Un padre que declara `Marca` y una hija que declara `Pulgada` y hereda `Marca`.
 *
 * Los atributos se guardan con id fijo —el alta por nombre generaría ids
 * aleatorios—, así la prueba puede nombrar la lista que espera.
 */
const scenario = async (): Promise<Scenario> => {
  const attributes = new InMemoryAttributeRepository("catalogo-test");
  const categories = new InMemoryCategoryRepository("catalogo-test");
  const articles = new InMemoryArticleRepository("catalogo-test");

  await attributes.save(new Attribute("a-marca", "Marca"));
  await attributes.save(new Attribute("a-color", "Color"));
  await attributes.save(new Attribute("a-pulgada", "Pulgada"));

  const categoryCommands = new CategoryCommands(categories, attributes);
  const articleCommands = new ArticleCommands(
    articles,
    categories,
    attributes,
    new InMemoryCompatibilityRepository("catalogo-test"),
  );

  await categoryCommands.create({
    id: "cat-disp",
    name: "Dispositivos",
    attributes: ["Marca"],
  });
  await categoryCommands.create({
    id: "cat-pant",
    name: "Pantallas",
    attributes: ["Pulgada"],
    parentId: "cat-disp",
  });

  return { attributes, categories, articles, categoryCommands, articleCommands };
};

/** Los valores de una pantalla: la marca se hereda del padre y la pulgada es propia. */
const valores = (marca: string, pulgada: string) => [
  { attribute: "Marca", value: marca },
  { attribute: "Pulgada", value: pulgada },
];

/**
 * La herencia es dinámica al leer la categoría, pero el artículo copia sus
 * atributos al construirse y nadie los reescribe (S8).
 *
 * `Article` y `ArticleCommands` no cambian con la jerarquía: lo que se prueba acá
 * es que el motor no migra ni revalida los snapshots ya guardados.
 */
describe("Artículos y herencia de categorías: el snapshot no se toca (S8)", () => {
  it("conserva los atributos del artículo cuando el padre suma uno nuevo", async () => {
    const { categories, articles, categoryCommands, articleCommands } = await scenario();

    const created = await articleCommands.create({
      id: "p-1",
      name: "Pantalla A02",
      categoryId: "cat-pant",
      values: valores("Samsung", '6.1"'),
    });

    // Lo heredado primero y lo propio después: la lista efectiva al construir.
    expect(created.attributes).toEqual([
      { attributeId: "a-marca", value: "Samsung" },
      { attributeId: "a-pulgada", value: '6.1"' },
    ]);

    // El padre suma `Color`: la hija lo hereda en el acto, el artículo no.
    await categoryCommands.update("cat-disp", { attributes: ["Marca", "Color"] });

    const parent = await categories.findById("cat-disp");
    const child = await categories.findById("cat-pant");

    expect(parent?.attributeIds).toEqual(["a-marca", "a-color"]);
    expect(child?.attributeIds).toEqual(["a-marca", "a-color", "a-pulgada"]);

    const stored = await articles.findById("p-1");
    const state = await articles.stateOf("p-1");

    // El snapshot guardado sigue siendo el del alta: no se reescribe ni se migra.
    expect(stored?.attributes).toEqual([
      { attributeId: "a-marca", value: "Samsung" },
      { attributeId: "a-pulgada", value: '6.1"' },
    ]);
    expect(stored?.type).toBe("simple");
    // La revisión no sube: nadie volvió a escribir el artículo (S8).
    expect(state?.revision).toBe(1);
  });

  it("un artículo nuevo sobre la hija sí hereda el atributo agregado al padre", async () => {
    const { categoryCommands, articleCommands } = await scenario();

    await articleCommands.create({
      id: "p-1",
      name: "Pantalla A02",
      categoryId: "cat-pant",
      values: valores("Samsung", '6.1"'),
    });

    await categoryCommands.update("cat-disp", { attributes: ["Marca", "Color"] });

    // La misma alta, después del cambio del padre, arma la lista efectiva nueva.
    const later = await articleCommands.create({
      id: "p-2",
      name: "Pantalla A10",
      categoryId: "cat-pant",
      values: [...valores("Xiaomi", '6.5"'), { attribute: "Color", value: "Negro" }],
    });

    expect(later.attributes).toEqual([
      { attributeId: "a-marca", value: "Xiaomi" },
      { attributeId: "a-color", value: "Negro" },
      { attributeId: "a-pulgada", value: '6.5"' },
    ]);
  });
});
