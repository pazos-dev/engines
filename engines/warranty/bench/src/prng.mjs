// PRNG Mulberry32 de 32 bits: reproducible y suficiente para generar datasets sinteticos.
export function createPrng(seed) {
  let state = seed >>> 0;

  function nextUint32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return (value ^ (value >>> 14)) >>> 0;
  }

  function int(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new Error("invalid PRNG range");
    }
    const span = max - min + 1;
    return min + Math.floor((nextUint32() / 0x100000000) * span);
  }

  function pick(values) {
    if (!Array.isArray(values) || values.length === 0) {
      throw new Error("cannot pick from an empty list");
    }
    return values[int(0, values.length - 1)];
  }

  return Object.freeze({ nextUint32, int, pick });
}
