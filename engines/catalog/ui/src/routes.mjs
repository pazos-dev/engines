// Handlers de la API JSON sobre el backend activo del playground.
import { invalidBodyError, serviceNotFoundError } from "./errors.mjs";
import { readJsonBody } from "./http.mjs";
import { parseSeedRequest, seedBackend } from "./seed.mjs";
import {
  articleJson,
  attributeJson,
  categoryJson,
  pageJson,
  resolutionJson,
  serviceJson,
} from "./serialize.mjs";

const ARTICLE_LIST_LIMIT = 500;

/** Estado visible de la UI: conteos y catálogos base del backend activo. */
export async function statePayload(backend) {
  const { repositories } = backend;
  const [services, categories, attributes, articlePage] = await Promise.all([
    repositories.services.findAll(),
    repositories.categories.findAll(),
    repositories.attributes.findAll(),
    repositories.articles.search({ offset: 0, limit: ARTICLE_LIST_LIMIT, counts: "exact" }),
  ]);

  return {
    backend: backend.name,
    company: backend.company,
    ...(backend.catalogName === undefined ? {} : { catalogName: backend.catalogName }),
    counts: {
      services: services.length,
      categories: categories.length,
      attributes: attributes.length,
      articles: articlePage.total ?? articlePage.items.length,
    },
    categories: categories.map(categoryJson),
    attributes: attributes.map(attributeJson),
    articles: articlePage.items.map(articleJson),
  };
}

function pageInputOf(searchParams) {
  const input = {};
  const limit = searchParams.get("limit");

  if (limit !== null) {
    input.limit = Number(limit);
  }

  const cursor = searchParams.get("cursor");

  if (cursor !== null) {
    input.cursor = cursor;
  }

  return input;
}

export async function getState(manager) {
  return await statePayload(manager.current);
}

export async function changeBackend(manager, { request }) {
  const body = await readJsonBody(request);

  if (body.backend !== "memory" && body.backend !== "postgres") {
    throw invalidBodyError('backend tiene que ser "memory" o "postgres"');
  }

  await manager.switchTo(body.backend);

  return await statePayload(manager.current);
}

export async function resetBackend(manager) {
  await manager.reset();

  return await statePayload(manager.current);
}

export async function seedData(manager, { request }) {
  const parsed = parseSeedRequest(await readJsonBody(request));
  const backend = manager.current;
  const sampleIds = await seedBackend(backend, manager.counters, parsed);

  return {
    kind: parsed.kind,
    amount: parsed.amount,
    sampleIds,
    state: await statePayload(backend),
  };
}

export async function searchServices(manager, { url }) {
  const input = pageInputOf(url.searchParams);
  const text = url.searchParams.get("text");

  if (text !== null) {
    input.text = text;
  }

  return pageJson(await manager.current.queries.search(input));
}

export async function createService(manager, { request }) {
  const service = await manager.current.commands.create(await readJsonBody(request));

  return { service: serviceJson(service) };
}

export async function getService(manager, { id }) {
  const state = await manager.current.repositories.services.stateOf(id);

  if (state === null) {
    throw serviceNotFoundError(id);
  }

  return { service: serviceJson(state.service), revision: state.revision };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function updateService(manager, { request, id }) {
  const body = await readJsonBody(request);
  const { input, expectedRevision } = body;

  if (!isPlainObject(input)) {
    throw invalidBodyError("input tiene que ser un objeto JSON");
  }

  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw invalidBodyError("expectedRevision tiene que ser un entero mayor o igual a 1");
  }

  const service = await manager.current.commands.update(id, input, { expectedRevision });

  return { service: serviceJson(service) };
}

export async function removeService(manager, { id }) {
  await manager.current.commands.remove(id);

  return { removed: id };
}

export async function offeredServices(manager, { url }) {
  const categoryId = url.searchParams.get("categoryId");

  if (categoryId === null || categoryId.trim() === "") {
    throw invalidBodyError("falta categoryId");
  }

  const page = await manager.current.queries.offeredTo(categoryId, pageInputOf(url.searchParams));

  return pageJson(page);
}

export async function resolveVariant(manager, { request }) {
  const body = await readJsonBody(request);
  const { serviceId, values } = body;

  if (typeof serviceId !== "string" || serviceId.trim() === "") {
    throw invalidBodyError("serviceId tiene que ser un texto no vacío");
  }

  const resolution = await manager.current.queries.resolveFor(serviceId, values);

  return resolutionJson(resolution);
}
