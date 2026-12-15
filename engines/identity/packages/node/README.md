# @pazos-dev/identity-node

Implementaciones de referencia para Node de los puertos criptográficos de
[`@pazos-dev/identity-core`](https://www.npmjs.com/package/@pazos-dev/identity-core): `PasswordHasher` y
`TokenGenerator` con `node:crypto` y sin dependencias de terceros.

## `ScryptPasswordHasher`

- Formato del hash: `scrypt$N$r$p$salt$hash`, con salt y clave en base64url. El string lleva adentro el
  algoritmo y sus parámetros, y respeta la forma de hash secreto del core (32..512 caracteres).
- Valores por defecto: `N=32768` (2^15), `r=8`, `p=1`, `keyLength=64` y salt aleatorio de 16 bytes por
  contraseña. Salen de `SCRYPT_PARAMETERS` del core y se pueden cambiar por constructor.
- `verify` usa los parámetros guardados en el string, compara con `timingSafeEqual` y devuelve `false`
  para hashes malformados, de otro algoritmo o con parámetros imposibles; nunca lanza por un hash que no
  reconoce.
- `needsRehash` devuelve `true` para hashes malformados, de otro algoritmo o con parámetros más débiles
  que los actuales; uno con parámetros iguales o más fuertes queda en `false`.
- `decoyHash` **no se cachea**: arma un hash con los parámetros actuales y salt/digest aleatorios. Sirve
  para pagar el mismo costo de `verify` cuando la cuenta no existe sin derivar dos veces.
- Límite de entrada: contraseña no vacía (regla `PlainPassword`) y hasta 512 caracteres. Pasarse lanza
  `PasswordHasherError` con `code: "PASSWORD_TOO_LONG"`; una entrada inválida usa
  `code: "PASSWORD_INVALID"`.
- Concurrencia: las derivaciones scrypt corren de forma asíncrona en el threadpool de libuv, con un
  límite de 4 concurrentes por defecto y cola FIFO para el resto. El límite se configura con
  `maxConcurrency`.
- scrypt se invoca con `maxmem` explícito: el valor por defecto de Node no alcanza para `N=2^15, r=8`.

```ts
import { ScryptPasswordHasher } from "@pazos-dev/identity-node";

const hasher = new ScryptPasswordHasher({ maxConcurrency: 4 });
const stored = await hasher.hash("una contraseña larga");
const ok = await hasher.verify("una contraseña larga", stored);
```

## `CryptoTokenGenerator`

- `issue()` devuelve `{ token, tokenHash }`: el token son 32 bytes (256 bits) de `crypto.randomBytes`
  en base64url (43 caracteres) y `tokenHash` es su digest sha-256 en base64url (43 caracteres).
- `hash(token)` devuelve el mismo digest determinista, de una sola vía y de la clase de sha-256 (no
  scrypt).
- Ninguna función registra ni devuelve el token fuera de `issue`.

```ts
import { CryptoTokenGenerator } from "@pazos-dev/identity-node";

const tokens = new CryptoTokenGenerator();
const issued = await tokens.issue(); // token solo va al portador; tokenHash se persiste
const tokenHash = await tokens.hash(presentedToken);
```

## Compatibilidad

El paquete está en versión `0.0.0` hasta su primera publicación y depende de
`@pazos-dev/identity-core` por `workspace:*`. Su superficie exacta está fijada por
`tests/public-api.test.mjs`; el uso completo junto al adaptador PostgreSQL está en el
[README del motor](../../README.md).

## Pruebas

```bash
pnpm --filter @pazos-dev/identity-node run test
```

`pretest` reconstruye `dist` y `node:test` corre sobre el paquete compilado.
