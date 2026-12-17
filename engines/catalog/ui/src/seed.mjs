// Siembra coherente por tipo y cantidad sobre el backend activo.
import { Article, Attribute, Category } from "../../dist/index.js";
import { CATEGORY_IDS, SPARE_CATEGORY_IDS } from "../../bench/src/data.mjs";
import { defaultArticleIds, makeServiceInputs, toService } from "../../bench/src/dataset.mjs";
import { seedInvalidError } from "./errors.mjs";

export const SEED_KINDS = Object.freeze(["services", "articles", "categories", "attributes"]);
export const MAX_SEED_AMOUNT = 5000;

export function parseSeedRequest(body) {
  const { kind, amount } = body;

  if (typeof kind !== "string" || !SEED_KINDS.includes(kind)) {
    throw seedInvalidError(`kind tiene que ser ${SEED_KINDS.join("|")}, no ${String(kind)}`);
  }

  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_SEED_AMOUNT) {
    throw seedInvalidError(
      `amount tiene que ser un entero entre 1 y ${MAX_SEED_AMOUNT}, no ${String(amount)}`,
    );
  }

  return { kind, amount };
}

async function seedServices(backend, counters, amount) {
  const startIndex = counters.service + 1;
  counters.service += amount;
  const inputs = makeServiceInputs(amount, {
    startIndex,
    seed: 42,
    articleIds: defaultArticleIds(12),
    idPrefix: "svc-ui",
  });

  for (const input of inputs) {
    await backend.repositories.services.insert(toService(input));
  }

  return inputs.slice(0, 5).map((input) => input.id);
}

async function spareCategoriesOf(backend) {
  const categories = [];

  for (const id of SPARE_CATEGORY_IDS) {
    const category = await backend.repositories.categories.findById(id);

    if (category === null) {
      throw seedInvalidError(`no existe la categoría base ${id}: reiniciá los datos`);
    }

    categories.push(category);
  }

  return categories;
}

async function seedArticles(backend, counters, amount) {
  const categories = await spareCategoriesOf(backend);
  const ids = [];

  for (let offset = 0; offset < amount; offset += 1) {
    const number = counters.article + 1;
    counters.article = number;
    const id = `art-ui-${number}`;
    const category = categories[offset % categories.length];
    const name = `Repuesto ${category.name} #${number}`;
    const article = new Article({
      id,
      name,
      category,
      attributes: [],
      values: [],
      variants: [{ id: `v-${id}`, name, sku: `SKU-UI-${id}`, attributes: [] }],
    });

    await backend.repositories.articles.insert(article);
    ids.push(id);
  }

  return ids.slice(0, 5);
}

async function seedCategories(backend, counters, amount) {
  const parent = await backend.repositories.categories.findById(CATEGORY_IDS.repuestos);

  if (parent === null) {
    throw seedInvalidError(
      `no existe la categoría base ${CATEGORY_IDS.repuestos}: reiniciá los datos`,
    );
  }

  const ids = [];

  for (let offset = 0; offset < amount; offset += 1) {
    const number = counters.category + 1;
    counters.category = number;
    const id = `cat-ui-${number}`;

    await backend.repositories.categories.save(
      new Category(id, `Categoría de repuesto #${number}`, [], {
        parentId: CATEGORY_IDS.repuestos,
      }),
    );
    ids.push(id);
  }

  return ids.slice(0, 5);
}

async function seedAttributes(backend, counters, amount) {
  const ids = [];

  for (let offset = 0; offset < amount; offset += 1) {
    const number = counters.attribute + 1;
    counters.attribute = number;
    const id = `a-ui-${number}`;

    await backend.repositories.attributes.save(new Attribute(id, `Atributo extra #${number}`));
    ids.push(id);
  }

  return ids.slice(0, 5);
}

export async function seedBackend(backend, counters, { kind, amount }) {
  if (kind === "services") {
    return await seedServices(backend, counters, amount);
  }

  if (kind === "articles") {
    return await seedArticles(backend, counters, amount);
  }

  if (kind === "categories") {
    return await seedCategories(backend, counters, amount);
  }

  return await seedAttributes(backend, counters, amount);
}
