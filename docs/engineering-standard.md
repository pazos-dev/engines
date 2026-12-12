# Estandar de ingenieria del monorepo

Vale para **los tres motores** — `inventory`, `contability` y `catalog` — y para todo paquete adentro
de `engines/*/packages/`. Un motor no puede tener un estandar mas laxo que otro. Lo que cada motor
decide aparte es su arquitectura, su vocabulario y su especificacion; esto, no.

## 1. Antes de abrir un PR

Ningun cambio se propone sin haber pasado por el estandar de ingenieria pragmatica del motor:

| Motor | Skill que manda |
| --- | --- |
| `inventory` | `.agents/skills/pragmatic-engineering/SKILL.md` |
| `catalog` | `skills/pragmatic-engineering/SKILL.md` |
| `contability` | este documento, mas `clean-code-architecture` y `typescript-best-practices` de `.agents/skills/` |

El orden es siempre el mismo: **leer el codigo y las instrucciones existentes**, reusar la regla o el
value object que ya existe, escribir la solucion completa mas chica, y recien despues correr las
comprobaciones. La plantilla de PR tiene el checklist; si un item no se cumple, va con su razon.

## 2. Lo que exige la herramienta

```bash
pnpm lint           # oxlint sobre todo el repo
pnpm format         # prettier --write sobre codigo
pnpm format:check   # lo mismo, sin escribir: es el gate
pnpm check          # build, typecheck y test de los tres motores
```

**Errores** (rompen el gate):

| Regla | Que rechaza |
| --- | --- |
| `eslint/no-unused-vars` | variables, imports y parametros sin usar (los parametros que sobran por contrato empiezan con `_`) |
| `eslint/prefer-const` | `let` que nunca se reasigna |
| `eslint/no-useless-catch` | `catch` que solo relanza: el error se deja pasar |
| `typescript/consistent-type-imports` | imports que solo se usan como tipo y no dicen `import type` |
| `typescript/no-explicit-any` | `any` explicito |

**Advertencias** (se ven, no rompen): `typescript/no-non-null-assertion` y `eslint/max-lines` (300
lineas reales, sin contar blancos ni comentarios).

**Formato**: una sola configuracion en `prettier.config.mjs` (raiz). Comillas dobles, punto y coma,
`printWidth` 100, `tabWidth` 2. El Markdown no se formatea a proposito: la prosa se escribe a mano.

### Por que oxlint y no eslint

`catalog` compila con TypeScript 7 y `typescript-eslint` declara `typescript >=4.8.4 <6.1.0`: no puede
parsearlo. `oxlint` no depende de TypeScript, asi que cubre los tres motores con una sola corrida. El
dia que `typescript-eslint` soporte TypeScript 7 se puede revisar, pero el estandar escrito aca no
cambia.

### Excepciones declaradas

Tres reglas estan apagadas en `.oxlintrc.json` porque contradicen codigo deliberado, no porque molesten:

- `eslint/no-sparse-arrays` — hay una prueba que **verifica** que un arreglo con huecos se rechaza.
- `unicorn/no-useless-spread` y `unicorn/no-useless-fallback-in-spread` — hay copias defensivas
  (`[...(mapa.get(id) ?? [])]`) que existen justamente para poder mutar la coleccion mientras se la
  recorre.

Agregar una excepcion es una decision, no una comodidad: va aca con su razon.

## 3. Lo que ninguna herramienta puede chequear

Estas son las reglas de escritura del repo. El linter no las ve; la revision del PR si.

1. **Inspeccionar antes de escribir.** Leer el concepto que se toca, su `rules`, sus errores, su
   `index.ts` y las pruebas que ya lo cubren. Buscar la regla existente antes de inventar otra.
2. **La solucion completa mas chica.** Sin capas, repositorios genericos, eventos ni patrones que no
   tengan una necesidad concreta detras. Cada clase, archivo e interfaz justifica una
   responsabilidad distinta.
3. **Exportaciones con nombre**, un `index.ts` de barril por carpeta. Nada de `export default` en el
   codigo de un motor.
4. **ESM `NodeNext`**: los imports relativos terminan en `.js`; los tipos entran por `import type`.
5. **Inmutabilidad**: las entidades tienen campos `readonly`, validan al construir y se congelan
   (`Object.freeze(this)`). No se mutan despues.
6. **Comentarios solo cuando la razon no esta en el codigo**: una restriccion, una regla de negocio,
   una decision que de otro modo pareceria arbitraria. No hay JSDoc que repita la firma, ni narracion
   del flujo, ni `@param`/`@returns`.
7. **Errores**: una clase por concepto con constructores con nombre, extendiendo `DomainError` o
   `ApplicationError`. Nada de casts, capturas vacias ni valores por defecto que escondan un fallo.
8. **El dominio no conoce el mundo**: sin framework, I/O, reloj ni base de datos. Los puertos viven en
   `application`.
9. **Pruebas que afirman comportamiento observable**, por la interfaz publica, no por el almacenamiento
   interno. Cada regla nueva: su caso, sus bordes y sus errores. Nada de mocks: fakes funcionales.
10. **Sin dependencias nuevas sin preguntar.** Tampoco cambios de contrato publico, de esquema
    persistido, de estructura de carpetas ni del catalogo de errores.
11. **No se debilita un chequeo** para que pase. Si una prueba falla, se arregla la causa; nunca se
    saltea, se borra ni se afloja la asercion.
12. **Se reporta lo que se verifico de verdad**: que corrio, que no, y con que resultado.

## 4. Idioma

- Identificadores, API publica y mensajes de commit: **ingles**.
- Comentarios de codigo: **español** (sin acentos en los archivos que ya vienen asi).
- README, docs y este documento: **español con acentos**.
- Nombres de prueba: el que ya use el motor (`inventory` en ingles, `catalog` en español). No se mezcla
  dentro de un mismo motor.
