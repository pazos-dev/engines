/** Cifrador funcional de prueba: reversible, atado al contexto y sin claves reales. */
export function fakeCipher() {
  const calls = [];
  const bind = ({ companyId, orderId, itemId }) => JSON.stringify([companyId, orderId, itemId]);
  return {
    calls,
    async encrypt(plaintext, context) {
      calls.push(["encrypt", context]);
      const sealed = JSON.stringify([bind(context), [...plaintext].toReversed().join("")]);
      return `sealed:${Buffer.from(sealed).toString("base64")}`;
    },
    async decrypt(ciphertext, context) {
      calls.push(["decrypt", context]);
      const [bound, reversed] = JSON.parse(
        Buffer.from(ciphertext.slice("sealed:".length), "base64").toString(),
      );
      if (bound !== bind(context)) throw new Error("wrong context");
      return [...reversed].toReversed().join("");
    },
  };
}
