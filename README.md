# contability-platform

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

## Como se verifica

```bash
pnpm install
pnpm check          # typecheck, build y test de todos los motores
pnpm -r run test    # solo las pruebas
```

El repositorio **no tiene CI**: la verificacion es la de esa corrida y la declara quien la hizo.
