/** Unidad de trabajo que no confirma hasta que se la suelta. */
export function holding(unitOfWork) {
  let reached;
  let release;
  const done = new Promise((resolve) => (reached = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const held = {
    run: (who, work) =>
      unitOfWork.run(who, async (tx) => {
        const result = await work(tx);
        reached();
        await gate;
        return result;
      }),
  };
  return { held, done, release };
}

export async function isWaiting(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  return !settled;
}
