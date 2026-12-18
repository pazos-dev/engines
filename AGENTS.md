# AGENTS.md

Este repositorio junta los motores de contabilidad que antes vivian en repos separados. **Cada motor
conserva su propio `AGENTS.md`** en `engines/<motor>/AGENTS.md`, y ese archivo manda adentro de su
carpeta: ahi estan su vocabulario, sus decisiones y su estandar.

Lo que vale para todo el repositorio:

- Un paquete publicable por artefacto: el core de cada motor y cada adaptador en su propio paquete,
  adentro de `engines/<motor>/packages/`.
- TypeScript estricto, ESM `NodeNext`, exportaciones con nombre, un `index.ts` de barril por carpeta.
- Un motor no importa el paquete de otro motor. Se comunican por identificadores opacos, y compartir
  codigo es una decision aparte que todavia no se tomo.
- `pnpm check` en la raiz corre typecheck, build y test de todos los motores. Un cambio que cruza dos
  motores se verifica entero en una sola corrida, que es la razon de existir de este repositorio.
- **El estandar de ingenieria es uno solo y vive en `docs/engineering-standard.md`**: reglas de
  escritura, reglas que impone el linter y el paso obligatorio por la ingenieria pragmatica del motor
  antes de proponer un cambio. Ningun motor puede tener un estandar mas laxo.
- `pnpm lint` (oxlint) y `pnpm format:check` (prettier) son gates, igual que `pnpm check`. Un cambio
  que no los pasa no esta listo.
- Antes de publicar, `pnpm check`, `pnpm lint` y `pnpm format:check` verdes. CI corre esas mismas
  corridas (`.github/workflows/check.yml`, push a `main` y pull requests), con un PostgreSQL de
  servicio para los adaptadores que prueban contra un motor de verdad.
- **Tablero del ERP modular (obligatorio)**: el trabajo del plan `odd/tasks/erp-modular.md` se marca
  en `odd/tasks/estado.md`. Antes de tocar código de un motor, el agente lee el plan de la tarea en la
  carpeta correspondiente (`engines/<motor>/odd/tasks/`, `packages/money/odd/tasks/` o
  `docs/odd/tasks/`) y, al arrancar y al cerrar cada task, actualiza el tablero con la fecha y el
  commit según la regla y la leyenda que viven ahí. Sin verificación observada no se marca `hecho`.
  Cada motor tiene además su issue espejo en GitHub (`pazos-dev/engines`, link en el tablero), que
  se actualiza en el mismo paso que el tablero.
