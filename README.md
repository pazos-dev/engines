# engines

Los motores de contabilidad en un solo monorepo. Vivieron en tres repos separados y hoy comparten
estructura, toolchain y una sola corrida de verificacion, porque al final se comunican entre si y un
cambio de borde toca mas de un motor.

## Los motores

| Carpeta | Motor | Paquetes |
| --- | --- | --- |
| `engines/inventory` | Inventario: existencias, reservas, movimientos, disponible y reconstruccion desde el historial | `@pazos-dev/inventory-core`, `@pazos-dev/inventory-postgres` |
| `engines/contability` | Contabilidad | `@pazos-dev/contability-core`, `@pazos-dev/contability-postgres` |
| `engines/catalog` | Catalogo de articulos | `catalog` |

Cada motor conserva su `AGENTS.md`, su `odd/` (documento de la feature y su bitacora), sus `docs/` y su
`design/`. Nada de eso se unifico: se movio entero, con su historia.

## Estructura

```text
engines/
  inventory/        packages/{core,postgres,bench}
  contability/      packages/{core,adapter-postgres}
  catalog/          (paquete plano: falta mudarlo a packages/catalog)
pnpm-workspace.yaml
```

`catalog` es el unico motor que todavia no tiene la forma `packages/`: su codigo vive en la raiz de su
carpeta. Mudarlo es un cambio estructural de ese motor y se hace aparte, no en la mudanza de historial.

`engines/identity` es el cuarto motor y todavia **no tiene paquetes**: nace con su plan cerrado
(`engines/identity/odd/tasks/identity-engine.md`) y su `AGENTS.md`, y el codigo se escribe a partir de ese
plan. No figura en el workspace hasta que exista `packages/core`.

## Como se verifica

```bash
pnpm install
pnpm check          # build, typecheck y test de todos los motores
pnpm -r run test    # solo las pruebas
pnpm lint           # oxlint sobre todo el repo
pnpm format         # prettier sobre el codigo
pnpm format:check   # lo mismo, sin escribir: es el gate
```

**El orden de `check` no es alfabetico, es causal**: cada adaptador typechequea contra las
declaraciones ya construidas del core de su motor, asi que primero se construye y despues se
typechequea. En los repos separados esto quedaba escondido por un `dist/` de corridas anteriores; en
un clon limpio, no.

Esa corrida es tambien la de CI: `.github/workflows/check.yml` corre `pnpm lint`, `pnpm check` y
`pnpm format:check` en cada push a `main` y en cada pull request, con un PostgreSQL 18 como servicio para
los adaptadores que prueban contra un motor de verdad.

## Como se publica

Un core se publica con un tag que lo nombre y con su version en el `package.json` del paquete:

```bash
git tag contability-core-v0.1.0
git push origin contability-core-v0.1.0
```

`.github/workflows/publish.yml` corre el mismo gate que un PR (`pnpm lint`, `pnpm check:structure`,
`pnpm check`), se niega a publicar si el tag y la version no coinciden, se saltea si esa version ya
esta en el registry y publica con trusted publishing de npm por OIDC, sin token de larga vida. Cada
paquete necesita su trusted publisher configurado en npmjs.com apuntando a este repositorio y al
workflow `publish.yml`; sin eso el paso de publicacion rechaza y nada sale. La corrida manual
(`workflow_dispatch`) hace lo mismo, eligiendo el core.

`@pazos-dev/inventory-core` sigue en `0.0.0` y el workflow se niega a publicar ese marcador. Los
adaptadores `*-postgres` todavia no se publican: su nombre y su version son una decision aparte.

**Un solo estandar para los tres motores**: `docs/engineering-standard.md` tiene las reglas de escritura,
las que impone el linter y el paso obligatorio por la ingenieria pragmatica del motor antes de proponer
un cambio. `pnpm lint` es `oxlint`, no `eslint`: `catalog` compila con TypeScript 7 y `typescript-eslint`
todavia no lo soporta. El formato cubre el codigo de todos los paquetes desde una configuracion en la
raiz; el Markdown queda afuera a proposito.
