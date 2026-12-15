/**
 * Limite de derivaciones concurrentes con cola FIFO.
 *
 * Cuando un trabajo termina, el cupo pasa directo al siguiente de la cola sin bajar `active`: asi
 * dos llamadas que llegan a la vez no pueden ver un hueco que todavia no se reservo.
 */
export class BoundedConcurrency {
  readonly #max: number;
  readonly #queue: Array<() => void> = [];
  #active = 0;

  constructor(max: number) {
    this.#max = max;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    await this.#acquire();
    try {
      return await work();
    } finally {
      this.#release();
    }
  }

  #acquire(): Promise<void> {
    if (this.#active < this.#max) {
      this.#active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.#queue.push(resolve);
    });
  }

  #release(): void {
    const next = this.#queue.shift();
    if (next === undefined) {
      this.#active -= 1;
      return;
    }
    next();
  }
}
