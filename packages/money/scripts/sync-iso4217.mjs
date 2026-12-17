// Regenera src/currency/currency-catalog.ts desde la lista oficial ISO 4217.
// Uso:
//   pnpm sync:iso4217                        descarga la lista actual de SIX Group
//   pnpm sync:iso4217 --input <archivo.xml>  usa una copia ya descargada
//   pnpm sync:iso4217 --output <archivo.ts>  escribe en otra ruta (por ejemplo, una prueba)
// La tabla generada es el dato canónico de runtime; no editarla a mano.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const SOURCE_URL =
  "https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml";
const OUTPUT = fileURLToPath(new URL("../src/currency/currency-catalog.ts", import.meta.url));
const NO_MINOR_UNIT = "N.A.";
const NO_UNIVERSAL_CURRENCY = "No universal currency";
const UNITS_PATTERN = /^(?:N\.A\.|[0-6])$/;
const DOCUMENT_END = "</ISO_4217>";
// La lista ISO 4217 nunca tuvo menos de ~160 monedas con decimales. Una tabla muy por debajo de eso
// es una fuente mutilada, no una reforma monetaria; una tabla incompleta pero verosímil no se publica.
const MIN_DECIMAL_CURRENCIES = 100;

function fail(message) {
  console.error(message);
  process.exit(1);
}

// Comparación por orden de bytes para que la regeneración no dependa del locale de ICU.
function byCodePoint(left, right) {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

async function loadXml() {
  const inputIndex = process.argv.indexOf("--input");
  if (inputIndex === -1) {
    const response = await fetch(SOURCE_URL);
    if (!response.ok) fail(`No se pudo descargar la lista ISO 4217: HTTP ${response.status}`);
    return response.text();
  }

  const path = process.argv[inputIndex + 1];
  if (typeof path !== "string" || path.length === 0) fail("--input requiere una ruta de archivo");
  return readFile(path, "utf8");
}

function resolveOutput() {
  const outputIndex = process.argv.indexOf("--output");
  if (outputIndex === -1) return OUTPUT;
  const path = process.argv[outputIndex + 1];
  if (typeof path !== "string" || path.length === 0) fail("--output requiere una ruta de archivo");
  return path;
}

function parse(xml) {
  // Una descarga cortada conserva HTTP 200 y emitiría una tabla más chica y verosímil.
  if (!xml.trimEnd().endsWith(DOCUMENT_END)) {
    fail(`La lista está truncada: no termina en ${DOCUMENT_END}`);
  }

  const published = /<ISO_4217[^>]*\bPblshd="([^"]+)"/.exec(xml)?.[1];
  if (published === undefined)
    fail("La lista no declara la fecha de publicación (ISO_4217/@Pblshd)");

  const entries = [...xml.matchAll(/<CcyNtry>([\s\S]*?)<\/CcyNtry>/g)].map((match) => match[1]);
  if (entries.length === 0) fail("La lista no contiene entradas CcyNtry");

  const scales = new Map();
  const withoutMinorUnit = new Set();

  for (const entry of entries) {
    const name = /<CcyNm[^>]*>([^<]*)<\/CcyNm>/.exec(entry)?.[1]?.trim();
    const code = /<Ccy>([^<]+)<\/Ccy>/.exec(entry)?.[1];

    if (code === undefined) {
      // Territorios sin moneda propia son legítimos; cualquier otra cosa es un defecto.
      if (name === NO_UNIVERSAL_CURRENCY) continue;
      fail(`Entrada ISO 4217 sin código de moneda: ${name ?? "sin CcyNm"}`);
    }

    const units = /<CcyMnrUnts>([^<]+)<\/CcyMnrUnts>/.exec(entry)?.[1];
    if (units === undefined) fail(`La entrada ${code} no declara unidad menor`);
    if (!UNITS_PATTERN.test(units)) fail(`Unidad menor no reconocida para ${code}: ${units}`);

    if (units === NO_MINOR_UNIT) {
      if (scales.has(code)) fail(`La moneda ${code} aparece con y sin unidad menor decimal`);
      withoutMinorUnit.add(code);
      continue;
    }

    if (withoutMinorUnit.has(code))
      fail(`La moneda ${code} aparece con y sin unidad menor decimal`);

    const scale = Number(units);
    const known = scales.get(code);
    if (known !== undefined && known !== scale) {
      fail(`La moneda ${code} aparece con dos escalas distintas: ${known} y ${scale}`);
    }
    scales.set(code, scale);
  }

  if (scales.size < MIN_DECIMAL_CURRENCIES) {
    fail(
      `La tabla quedó incompleta: ${scales.size} monedas con escala decimal ` +
        `(mínimo esperado ${MIN_DECIMAL_CURRENCIES}). No se escribió el catálogo.`,
    );
  }

  return {
    published,
    scales: [...scales].toSorted(([left], [right]) => byCodePoint(left, right)),
    withoutMinorUnit: [...withoutMinorUnit].toSorted(byCodePoint),
  };
}

function render({ published, scales, withoutMinorUnit }, sha256) {
  const scaleLines = scales.map(([code, scale]) => `  ${code}: ${scale},`).join("\n");
  const withoutLines = withoutMinorUnit.map((code) => `  "${code}",`).join("\n");

  return `// Generado por scripts/sync-iso4217.mjs. No editar a mano.
// Fuente: lista "list one" de ISO 4217 publicada por SIX Group, Pblshd ${published}.
// SHA-256 del XML de origen: ${sha256}
// Regenerar con: pnpm sync:iso4217
//
// Solo los códigos con unidad menor decimal llevan escala. Los códigos cuya unidad menor oficial no
// es una escala decimal (metales preciosos, SDR, testing y otros códigos no decimales) se guardan
// aparte para que el error pueda decir por qué. El SHA-256 de arriba es procedencia, no un chequeo de
// runtime: el tripwire contra un cambio no buscado de la tabla es tests/currency-catalog.test.mjs
// (IC11), que fija las escalas distintas de 2 y los códigos sin unidad menor decimal. Cambiarlos
// exige actualizar esa prueba a propósito.

/** Fecha de publicación de la lista ISO 4217 incorporada, tal como la declara su fuente. */
export const ISO_4217_PUBLISHED = "${published}";

/** Una moneda ISO 4217 con unidad menor decimal y su escala oficial. */
export interface IsoCurrencyEntry {
  readonly code: string;
  readonly scale: number;
}

const SCALES: Readonly<Record<string, number>> = Object.freeze({
${scaleLines}
});

const WITHOUT_MINOR_UNIT: ReadonlySet<string> = new Set([
${withoutLines}
]);

/** Escala oficial de un código ISO 4217 con unidad menor decimal; undefined en otro caso. */
export function isoScaleOf(code: string): number | undefined {
  return Object.hasOwn(SCALES, code) ? SCALES[code] : undefined;
}

/** true cuando el código es ISO 4217 pero declara que no tiene unidad menor decimal. */
export function isoHasNoMinorUnit(code: string): boolean {
  return WITHOUT_MINOR_UNIT.has(code);
}

/** Todas las monedas ISO 4217 con unidad menor decimal, ordenadas por código. */
export function listIsoCurrencies(): readonly IsoCurrencyEntry[] {
  return Object.entries(SCALES).map(([code, scale]) => ({ code, scale }));
}

/** Todos los códigos ISO 4217 sin unidad menor decimal, ordenados por código. */
export function listIsoCurrenciesWithoutMinorUnit(): readonly string[] {
  return [...WITHOUT_MINOR_UNIT].toSorted();
}
`;
}

const xml = await loadXml();
const table = parse(xml);
const sha256 = createHash("sha256").update(xml, "utf8").digest("hex");
const output = resolveOutput();

await writeFile(output, render(table, sha256), "utf8");

console.log(
  `ISO 4217 (publicada ${table.published}): ${table.scales.length} monedas con escala decimal, ` +
    `${table.withoutMinorUnit.length} sin unidad menor decimal.`,
);
console.log(`Escrito ${output}`);
