// Siembra base del catalogo: atributos -> categorias -> articulos de repuesto,
// en un orden valido para memoria y Postgres. Los articulos usan la Category ya
// guardada y leida del repositorio, para que el constructor valide contra su
// lista efectiva de atributos.
import { Article, Attribute, Category } from "../../dist/index.js";
import {
  CATEGORY_IDS,
  EQUIPMENT,
  MARCA_ATTRIBUTE_ID,
  MODELO_ATTRIBUTE_ID,
  SPARE_TYPES,
  spareArticleId,
} from "./data.mjs";

async function saveCategories(repositories) {
  const marca = new Attribute(MARCA_ATTRIBUTE_ID, "Marca");
  const modelo = new Attribute(MODELO_ATTRIBUTE_ID, "Modelo");
  await repositories.attributes.save(marca);
  await repositories.attributes.save(modelo);

  const deviceAttributes = [MARCA_ATTRIBUTE_ID, MODELO_ATTRIBUTE_ID];
  await repositories.categories.save(
    new Category(CATEGORY_IDS.dispositivos, "Dispositivos", deviceAttributes),
  );

  for (const [id, name] of [
    [CATEGORY_IDS.celulares, "Celulares"],
    [CATEGORY_IDS.tablets, "Tablets"],
    [CATEGORY_IDS.notebooks, "Notebooks"],
  ]) {
    await repositories.categories.save(
      new Category(id, name, [], {
        parentId: CATEGORY_IDS.dispositivos,
        inheritedAttributeIds: deviceAttributes,
      }),
    );
  }

  await repositories.categories.save(new Category(CATEGORY_IDS.repuestos, "Repuestos", []));
  for (const [id, name] of [
    [CATEGORY_IDS.repPantallas, "Pantallas"],
    [CATEGORY_IDS.repBaterias, "Baterias"],
    [CATEGORY_IDS.repPlacas, "Placas"],
  ]) {
    await repositories.categories.save(
      new Category(id, name, [], {
        parentId: CATEGORY_IDS.repuestos,
        inheritedAttributeIds: [],
      }),
    );
  }

  const resolved = new Map();
  for (const id of Object.values(CATEGORY_IDS)) {
    const category = await repositories.categories.findById(id);
    if (category === null) {
      throw new Error(`no se pudo leer la categoria ${id} recien sembrada`);
    }
    resolved.set(id, category);
  }

  return { marca, modelo, categories: resolved };
}

async function insertSpareArticles(repositories, categories, articlesCount) {
  const articles = [];
  const articleIds = [];

  for (let index = 0; index < articlesCount; index += 1) {
    const type = SPARE_TYPES[index % SPARE_TYPES.length];
    const number = Math.floor(index / SPARE_TYPES.length) + 1;
    const item = EQUIPMENT[(index * 3) % EQUIPMENT.length];
    const id = spareArticleId(index);
    const name = `${type.label} ${item.brand} ${item.model} ${number}`;
    const category = categories.get(type.categoryId);
    const article = new Article({
      id,
      name,
      category,
      attributes: [],
      values: [],
      variants: [{ id: `v-${id}`, name, sku: `SKU-${id.toUpperCase()}`, attributes: [] }],
    });
    await repositories.articles.insert(article);
    articles.push(article);
    articleIds.push(id);
  }

  return { articles, articleIds };
}

export async function seedBaseCatalog(repositories, { articlesCount = 12 } = {}) {
  const { marca, modelo, categories } = await saveCategories(repositories);
  const { articles, articleIds } = await insertSpareArticles(
    repositories,
    categories,
    articlesCount,
  );

  return {
    attributes: { marca, modelo },
    categories,
    articles,
    articleIds,
  };
}
