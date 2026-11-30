import { retainArchivedMappings } from "../utilities/archived-mappings";

test("preserves archived roots and messages without mutating input", () => {
  const mappings = { a: { root: "a", metadata: { archived: true } }, b: { root: "a" }, c: { root: "c" }, d: { root: "c" } };
  expect(retainArchivedMappings(mappings)).toEqual({ a: mappings.a, b: mappings.b });
  expect(Object.keys(mappings)).toHaveLength(4);
});
test("handles empty mappings", () => {
  expect(retainArchivedMappings({})).toEqual({});
});
