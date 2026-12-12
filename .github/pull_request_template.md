## Que cambia

<!-- Una o dos frases: el comportamiento, no los archivos. -->

## Checklist

- [ ] Lei el estandar de ingenieria del repo (`docs/engineering-standard.md`) y aplique la skill de
      ingenieria pragmatica del motor (`pragmatic-engineering` en `inventory` y `catalog`;
      `clean-code-architecture` + `typescript-best-practices` en `contability`).
- [ ] Inspeccione el codigo existente y reusé la regla o el value object que ya estaba en vez de
      duplicarlo.
- [ ] `pnpm lint` verde.
- [ ] `pnpm format:check` verde.
- [ ] `pnpm check` verde (build, typecheck y test de los tres motores).
- [ ] Agregue o extendi las pruebas del comportamiento que cambie, y afirman lo observable por la
      interfaz publica.
- [ ] Actualice la documentacion que describe lo que cambie (ayuda, comandos, `AGENTS.md`, specs).
- [ ] Ninguna dependencia nueva, ningun cambio de contrato publico, de esquema persistido ni del
      catalogo de errores sin decision previa.
- [ ] Ningun chequeo quedo debilitado, salteado ni borrado para que esto pasara.

## Que verifique

<!-- Que corriste, con que resultado, y que quedo sin verificar. -->

## Riesgo

<!-- Un item de la lista de riesgo de ODD con su razon, o "ninguno". -->
