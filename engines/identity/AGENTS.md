# AGENTS.md — motor de identidad, tenencia y autorización

Este archivo manda dentro de `engines/identity/`. El estándar de ingeniería del repositorio
(`docs/engineering-standard.md`, en la raíz) rige igual acá.

## Qué es

El motor de identidad del monorepo `engines`. Responde tres preguntas y solo tres:

| Concepto | Pregunta | Dónde vive |
| --- | --- | --- |
| Autenticación | ¿Quién sos y cómo lo probás? | Acá: `Credential`, `Session` |
| Autorización | ¿Qué podés hacer en esta compañía? | Acá: `Membership`, `Role`, `Permission` |
| Entitlement | ¿La compañía contrató ese módulo? | **Afuera**, en el host |

Un usuario puede tener permiso para facturar y su compañía no tener contratado el módulo contable. Son
dos chequeos distintos y se componen en el borde: `puede = permiso AND entitlement`.

## Antes de escribir código

Leer `odd/tasks/identity-engine.md` completo, hasta `## Log`. Ahí están las 21 specs (S1–S21), las 18
tareas (T1–T18) y las 43 decisiones (D1–D43) con su razón. **Las decisiones están cerradas.** Si una
tarea choca con una decisión, se pregunta; no se re-decide en silencio ni se "mejora" por el camino.

Estado del motor: diseño cerrado, **cero código escrito**. La primera tarea es T1.

## Reglas que no se negocian

Son las que hacen que este motor sea seguro. Ninguna se relaja por comodidad ni para cerrar una tarea.

- **Secretos bearer** (token de sesión, de invitación, de challenge): opacos, hasheados en reposo,
  comparación de tiempo constante, un solo uso donde corresponde. Nunca en logs, nunca en la auditoría.
- **Cupo y ownership** se serializan con `SELECT ... FOR UPDATE` sobre la fila de `company`, antes de
  contar y antes de leer `maxUsers`. Contar dentro de una transacción no alcanza.
- **Invariantes del owner**: la compañía nunca queda sin un owner activo; el último no abandona ni es
  degradado; un `admin` no toca al owner.
- **Anti-escalada**: nadie asigna ni modifica un rol con permisos que exceden los propios.
- **Permisos efectivos** = unión de los roles de la membresía ∩ catálogo habilitado por la compañía.
- **El motor no conoce el negocio**: las claves de permisos (`inventory.stock.transfer`, …) las registra
  el host al construir el motor. Acá no existe ninguna clave de otro módulo.
- **El core no hace I/O**: ni correo, ni reloj del sistema, ni base. Recibe `Clock`, `SeatLimitReader`,
  `AuditWriter`, `PasswordHasher`, `TokenGenerator`, `IdGenerator` y el catálogo por parámetro.
- **Sin singletons ni estado de módulo**: la instancia única, si hace falta, la arma el host.
- **Password**: scrypt de `node:crypto` con `Credential.algorithm` persistido. Argon2id, si algún día
  entra, es una implementación nueva del mismo puerto y una migración perezosa al re-hashear en el
  próximo login.

## Forma del código

Copiar `engines/inventory/packages/core`, que es la referencia del monorepo para este motor:

```text
packages/core/src/
  domain/<agregado>/{<entidad>.ts,dto.ts,errors.ts,rules.ts,index.ts,value-objects/}
  domain/shared/{errors/,value-objects/,rules/}
  application/<area>/{commands.ts,queries.ts,ports.ts,errors.ts,index.ts}
  application/shared/{errors/,pagination/}
```

- Un `index.ts` de barril por carpeta, exportaciones con nombre, archivos en kebab-case.
- Entidades inmutables: campos `readonly`, validación al construir, `Object.freeze(this)`.
- Ids como `class XId { readonly value: string }`, sin branded types.
- Errores: `DomainError` → `ApplicationError` → `<Agregado>Error`, con constructores nombrados.
- Casos de uso: clases con métodos estáticos que reciben los puertos. **No hay contenedor de
  inyección de dependencias**: la composición la hace el host.
- ESM `NodeNext`, imports relativos con `.js`, tipos por `import type`.
- `catalog` **no** es la referencia de forma (camelCase, paquete plano).

## Tests

`node:test` sobre el `dist/` ya construido, descubiertos por `scripts/run-tests.mjs`; cero tests es exit
1. `tests/public-api.test.mjs` afirma la lista exacta de símbolos exportados. Sin mocks: fakes
funcionales de los puertos. Los tests de integración corren contra PostgreSQL real con
`IDENTITY_TEST_DATABASE_URL` (default `postgres://postgres@127.0.0.1:5432/postgres`), una base
descartable por test.

## Comandos

Desde la raíz del monorepo (nunca inventar scripts):

```bash
pnpm install
pnpm check          # build → typecheck → test de todos los motores
pnpm lint           # oxlint
pnpm format:check   # gate de prettier
pnpm -r --filter "@pazos-dev/identity-*" run test   # solo este motor
```

## Idioma

Identificadores, API pública, nombres de test y mensajes de commit en inglés. Comentarios de código en
español, sin acentos. README y documentos en español, con acentos. No se mezclan idiomas dentro del
motor.

## Publicación

Tag `identity-core-v*`, versión `0.0.0` mientras no se publique (el workflow se niega a publicar ese
marcador). El trusted publisher de npm lo configura el humano, no el agente. Publicar, pushear o abrir
un PR son decisiones del humano.
