# error handling

Throw exceptions by default; use a result type only when the outcome is a business decision.

## In this repo

- One error class per concept, extending `DomainError` or `ApplicationError`, with named static
  constructors for each case. `error.name` is the stable identifier a host matches on.

  ```ts
  export class LineError extends DomainError {
    static invalidQuantity(): LineError {
      return new LineError(
        'La cantidad de la linea debe ser positiva y exacta',
        'InvalidLineQuantityError',
      );
    }
  }
  ```

- `DomainError` is the single catch point for any business rule broken; adapters translate it to
  their vocabulary. `ApplicationError` is also a business error.
- Do not add one class per case, and do not rename an existing `name` value: hosts may match on it.
- Guard clauses and early returns over nesting. A rule that decides should fail, not return a
  nullable result. An execution beyond the line target, a transition outside the R1 table or a stale
  `expectedRevision` fails with a named error. No error message carries the device access secret (R7).
- Domain never throws transport errors (no HTTP status, no SQL codes).
- Catch only to recover, translate, clean up or add context; preserve the cause. If you wrap, pass
  the original error along.
- Validate before mutating or persisting; here that means constructing the entity before touching
  the repository.
- Non-failure outcomes at a boundary are values, not exceptions: `null` for absence, a discriminated
  result for a decision. Reserve throwing for invalid input.
- Unknown external results are an explicit state, not a rejection; reconcile before retrying.
- Do not log inside the core; the host decides where a failure is reported.
