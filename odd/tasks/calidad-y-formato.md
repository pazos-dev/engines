# Calidad y formato para todos los motores

Formato y lint para todo el codigo del monorepo, no solo `catalog`, y un estandar de escritura
explicito que cualquier PR tiene que cumplir.

## Specs

- **S1** — «no solo catañog tiene que estar formateado todo elncodigo se tiene quenformatesr.»: el
  formato cubre el codigo de todos los motores y todos los paquetes, con una sola configuracion en la
  raiz. `engines/catalog` deja de ser el unico con formatter.
- **S2** — «instala lint y prettier como desarrollo y aadelo»: `prettier` y el linter viven en
  `devDependencies` de la raiz del workspace, y se pueden correr desde ahi (`pnpm lint`,
  `pnpm format`, `pnpm format:check`). El stub `lint` de `catalog` que hoy hace `exit 1` desaparece.
- **S3** — «añadede reglas de escritura de codigo»: existe un documento con las reglas de escritura
  que el linter no puede imponer, y las que si impone quedan declaradas en la configuracion.
- **S4** — «qie se haya tenido que pasar pornpragmatic rpogramin antes de subir la pr tiene que estar
  chekeada como pro ejemplo dejarlo implicito en lampr pornlasnskills»: la plantilla de PR incluye el
  paso por `pragmatic-engineering` como item obligatorio, y las instrucciones de los agentes lo
  repiten.
- **S5** — «y esas son las reglas parantodos los core»: las reglas aplican a `inventory`,
  `contability` y `catalog` por igual; un motor no puede tener un estandar mas laxo.
- **S6** — Decision del 2026-12-11: el linter del repo es `oxlint`, no `eslint`. Razon tecnica:
  `typescript-eslint@8.75` declara `typescript >=4.8.4 <6.1.0` y `catalog` compila con
  `typescript@7.0.2`, asi que no puede parsearlo. `oxlint` no depende de TypeScript y cubre los tres
  motores.
- **S7** — Decision del 2026-12-11: el reformateo cubre codigo (`.ts`, `.tsx`, `.mjs`, `.js`, `.json`,
  `.yaml`, `.yml`) y no toca Markdown: 387 archivos de codigo, 66 de docs quedan intactos.

## Tasks

| ID | Que | Specs | Ruta | Commit |
| --- | --- | --- | --- | --- |
| T1 | Instalar `prettier` + `oxlint` como devDependencies de la raiz | S2, S6 | inline | `chore(tooling)` |
| T2 | Configuracion unica en la raiz: prettier, prettierignore, oxlint (reglas portadas del eslint de catalog) | S1, S2, S3 | inline | `chore(tooling)` |
| T3 | Scripts `lint` / `format` / `format:check` en la raiz; retirar el stub `lint` y los scripts de formato de `catalog` | S1, S2 | inline | `chore(tooling)` |
| T4 | Reformatear el codigo con la configuracion de la raiz | S1, S7 | inline | `style(prettier)` |
| T5 | Estandar de escritura + plantilla de PR + punteros en los `AGENTS.md` de los tres motores | S3, S4, S5 | inline | `docs(standard)` |
| T6 | CI: sumar `pnpm lint` y `pnpm format:check` al workflow | S1, S2 | inline | `ci(check)` |
| T7 | Verificar: lint, format, `pnpm check`, actionlint | todas | inline | — |
| T8 | Corregir los 18 hallazgos del primer lint (variables e imports sin usar, `let` que es `const`, imports de tipo) | S2, S5 | worker | `fix(lint)` |

## Log

- **L1** (2026-12-11, pedido original, textual): «no solo catañog tiene que estar formateado todo
  elncodigo se tiene quenformatesr. instala lint y prettier como desarrollo y aadelo añadede reglas de
  escritura de codigo y qie se haya tenido que pasar pornpragmatic rpogramin antes de subir la pr
  tiene que estar chekeada como pro ejemplo dejarlo implicito en lampr pornlasnskills. y esas son las
  reglas parantodos los core»
- **L2** (2026-12-11, evidencia): `typescript-eslint@8.75.0` peer `typescript >=4.8.4 <6.1.0`;
  `engines/catalog` usa `typescript@7.0.2`; el resto, `5.9.3`. `oxlint@1.97.0` no depende de TS.
- **L3** (2026-12-11, evidencia): con la config declarada de `catalog` casi todo el repo tiene drift:
  453 archivos, 387 de codigo y 66 de Markdown. `catalog` corria `prettier --check .` sin tomar
  `config/prettier.config.mjs` (prettier no lo descubre: no esta en la raiz del paquete), asi que su
  gate medía contra los defaults.
- **L4** (2026-12-11, decision del humano): linter = `oxlint` para todo el repo; reformateo = solo
  codigo, 387 archivos, en un commit de estilo aparte.
- **L5** (2026-12-11, evidencia): primer `pnpm lint` sobre el repo reformateado: 18 errores reales
  (10 variables/imports/parametros sin usar, 6 imports que deberian ser `import type`, 2 `let` que
  nunca se reasignan). Tres reglas de `unicorn`/`eslint` quedaron apagadas con razon documentada:
  `no-sparse-arrays` choca con una prueba que verifica el rechazo de arreglos con huecos, y
  `no-useless-spread` / `no-useless-fallback-in-spread` chocan con copias defensivas deliberadas.
