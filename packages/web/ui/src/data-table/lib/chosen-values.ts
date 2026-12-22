/**
 * The choices held in a select column's filter value. TanStack types that
 * value as `unknown`; a lone text value reads as one choice, and anything that
 * is not text is dropped.
 */
export function readChosenValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return typeof value === "string" && value !== "" ? [value] : [];
}
