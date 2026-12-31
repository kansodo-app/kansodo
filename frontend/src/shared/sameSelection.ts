// Selections are unique and their order has no effect on the saved setting.
export function sameSelection<T>(a: readonly T[] | null, b: readonly T[] | null) {
  return a === b || (!!a && !!b && a.length === b.length && a.every((item) => b.includes(item)));
}
