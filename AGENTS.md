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
- Antes de publicar, `pnpm check` verde. El repositorio no tiene CI todavia: la verificacion es local.
