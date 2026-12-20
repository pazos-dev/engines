/** Orden por punto de codigo, igual que el `collate "C"` de Postgres sobre UTF-8. */
export function compareIds(left: string, right: string): number {
  const leftPoints = Array.from(left);
  const rightPoints = Array.from(right);
  const shared = Math.min(leftPoints.length, rightPoints.length);

  for (let index = 0; index < shared; index += 1) {
    const leftPoint = (leftPoints[index] ?? "").codePointAt(0) ?? 0;
    const rightPoint = (rightPoints[index] ?? "").codePointAt(0) ?? 0;
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }
  return leftPoints.length - rightPoints.length;
}
