# `@pazos-dev/money`

Kernel monetario compartido entre los motores: conceptos y aritmética, sin decisiones de negocio.

Librería pura e independiente: sin dependencias de ejecución, sin base de datos, sin reloj ni acceso a
red. Sabe redondear y repartir dinero, pero no decide en qué momento un documento necesita redondearse
ni cómo distribuir los costos de una compra; esas decisiones pertenecen a los motores que la consumen.

- Plan y specs: [`odd/tasks/money-kernel.md`](./odd/tasks/money-kernel.md)
- Scripts: `pnpm --filter @pazos-dev/money run build` · `typecheck` · `test` · `sync:iso4217`
