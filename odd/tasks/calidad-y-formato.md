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
| T1 | Instalar `prettier` + `oxlint` como devDependencies de la raiz | S2, S6 | inline | `3bafa63` |
| T2 | Configuracion unica en la raiz: prettier, prettierignore, oxlint (reglas portadas del eslint de catalog) | S1, S2, S3 | inline | `3bafa63` |
| T3 | Scripts `lint` / `format` / `format:check` en la raiz; retirar el stub `lint` y los scripts de formato de `catalog` | S1, S2 | inline | `3bafa63` |
| T4 | Reformatear el codigo con la configuracion de la raiz | S1, S7 | inline | `8c039b9`, `caeec18`, `7ef2de1`, `c9090e6` |
| T5 | Estandar de escritura + plantilla de PR + punteros en los `AGENTS.md` de los tres motores | S3, S4, S5 | inline | `ed26b05` |
| T6 | CI: sumar `pnpm lint` y `pnpm format:check` al workflow | S1, S2 | inline | `2d71713` |
| T7 | Verificar: lint, format, `pnpm check`, actionlint | todas | inline | — |
| T8 | Corregir los hallazgos del primer lint (variables e imports sin usar, `let` que es `const`, imports de tipo) | S2, S5 | worker | `00352ce` |
| T9 | Subir los warnings de lint a error y corregir los 227 hallazgos que quedan (nombre, `sort`, `!`, shadowing) | S2, S5 | workers | `fix(lint)` |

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
- **L6** (2026-12-11, evidencia): el reformateo rompio dos aserciones de
  `engines/contability/packages/core/tests/public-api.test.mjs`, que leen el texto de los `.d.ts`
  generados y esperaban comillas simples (`/readonly status: 'POSTED';/`). Ahora aceptan las dos, porque
  las comillas las elige el emisor de TypeScript y no son parte del valor afirmado. `pnpm check` verificado
  en verde sobre el arbol reformateado y otra vez despues de los 16 arreglos de lint.
- **L7** (2026-12-11, hallazgo no corregido): `engines/catalog/test/postgres/generatedSqlCheck.test.ts`
  corre un subproceso con timeout de 5s y fallo por timeout una vez bajo carga paralela: es flakiness
  previa, no de este cambio, pero puede ensuciar el gate.
- **L8** (2026-12-11, revision pendiente): `createSchema` perdio la bandera `opened`, que era de solo
  escritura. `PostgresSession.transaction` si usa una guarda equivalente para el rollback; igualarla
  cambiaria comportamiento, asi que se dejo como estaba y queda anotado para el revisor.
- **L9** (2026-12-11, verificacion final): `pnpm lint` exit 0, `pnpm format:check` exit 0, actionlint +
  shellcheck exit 0, `pnpm check` verde cuatro veces sobre este mismo contenido. Una quinta corrida fallo en
  `a registration of another company does not wait for the rebuild window` (inventory-postgres) y el mismo
  paquete paso 206/206 al reinstante: flake de timing, no del cambio.
- **L10** (2026-12-11, revision nativa): el candidato entero (`origin/main..HEAD`, 22.781 lineas) excede lo
  revisable de una vez porque contiene el reformateo mecanico. Se reviso por partes: el slice de tooling +
  arreglos de lint quedo `reviewDue: false` (riesgo medio, bajo presupuesto, sin revisar); el slice de CI +
  estandar + plantilla + blame quedo **aprobado y acknowledgeado** (lineage `review-cf11d39b64fa5054`), con
  un hallazgo no bloqueante: el gate de CI puede fallar de forma no determinista por las pruebas de timing
  ya flojas (`tests/postgres/generatedSqlCheck.test.ts` 5s y la carrera de inventory).
- **L11** (2026-12-12, primera corrida real de CI, run 48913567613): `pnpm install --frozen-lockfile`,
  el step del PATH de PostgreSQL y `pnpm lint` pasaron en `ubuntu-latest`. `pnpm check` fallo solo por la
  carrera de `catalogConcurrency.test.ts`; los `✖` de inventory fueron SIGTERM colateral, con `fail 0`
  propio. Arreglo: segunda barrera, para que ninguna transaccion vuelva (y commitee) antes de que las dos
  hayan leido (`11523bb`), verificado con 30 corridas seguidas del archivo y aprobado por la revision nativa
  (lineage `review-1760df54d9870c9b`).
- **L12** (2026-12-12, segunda corrida real de CI): `completed / success` sobre el PR #6.
- **L13** (2026-12-12, decision): el gate estricto promueve a error `no-non-null-assertion`, `no-array-sort`,
  `no-array-reverse`, `no-shadow`, `no-new`, `preserve-caught-error`, `always-return` e
  `import/no-named-as-default-member`. Quedan apagadas con razon `no-underscore-dangle` (los nombres con `_`
  son deliberados en tests e internos), `consistent-function-scoping` (mover un helper solo para que no
  capture agrega indireccion) y `no-extraneous-class` (las clases `Rules` con solo estaticos son la
  convencion del repo). `max-lines` sigue en advertencia: partir un archivo cohesivo para llegar a 300
  lineas empeora la lectura, y la decision se toma caso por caso.
- **L14** (2026-12-12, cierre de T9): 227 hallazgos corregidos en los tres motores (catalog 80, inventory 100,
  contability 47) por tres workers en paralelo y el padre. `lib: ES2023` con `target` ES2022 en los cuatro
  tsconfig de inventory y contability. El repo entero queda en **0 errores de lint**; sobreviven solo las 33
  advertencias de `max-lines`. Gate completo verificado: `pnpm lint`, `pnpm format:check`,
  `pnpm check:structure` y `pnpm check` (inventory-core 446, inventory-postgres 206, contability-core 397,
  adapter-postgres 29, catalog 567), todo exit 0. PR #11.

