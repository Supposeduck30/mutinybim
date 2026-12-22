/** @jest-environment node */
import { DEFAULT_SETTINGS, shareUnchangedRecords, type ModelState } from "../src";

const level = (id: string, elevationMm: number, version = 1) => ({ id, kind: "level", version, name: id, elevationMm, authoredRev: {}, tags: ["a", { b: null }] });
const model = (elements: object[], connections: object[] = []) => ({
  modelId: "m", revision: 3, elements: Object.fromEntries(elements.map(el => [(el as { id: string }).id, el])), connections, settings: { ...DEFAULT_SETTINGS },
}) as unknown as ModelState;
const wire = (state: ModelState) => JSON.parse(JSON.stringify(state)) as ModelState;

test("records that say the same are the held ones; the result says exactly what arrived, in its order", () => {
  const link = (id: string, to: string) => ({ id, a: { elementId: "one", connectorId: "x" }, b: { elementId: to, connectorId: "y" } });
  const held = model([level("one", 0), level("two", 3000), level("gone", 9000)], [link("c1", "two"), link("c2", "gone")]);
  // Same version as the held record, another height: edited once on each branch.
  const next = wire({ ...model([level("new", 1), level("two", 4000), level("one", 0)], [link("c1", "two"), link("c2", "one")]), modelId: "m~b", revision: 9 as ModelState["revision"] });
  const shared = shareUnchangedRecords(held, next);
  expect(JSON.stringify(shared)).toBe(JSON.stringify(next));
  expect(shared.elements.one).toBe(held.elements.one);
  expect(shared.elements.two).toBe(next.elements.two);
  expect(shared.elements.new).toBe(next.elements.new);
  expect("gone" in shared.elements).toBe(false);
  expect(shared.connections[0]).toBe(held.connections[0]);
  expect(shared.connections[1]).toBe(next.connections[1]);
  expect(shared.settings).toBe(held.settings);
});

test("any difference inside a record keeps the one that arrived", () => {
  const base = { id: "r", kind: "level", version: 1, name: "r", list: [1, { deep: [true, null] }], values: { a: 1 } };
  const differs = [{ version: 2 }, { list: [1, { deep: [true, 0] }] }, { list: [1] }, { list: { 0: 1, 1: { deep: [true, null] } } }, { values: { b: 1 } }, { values: { a: 1, b: undefined } }, { values: { a: "1" } }, { values: null }, { extra: 1 }];
  for (const change of differs) {
    const held = model([base]), next = model([{ ...structuredClone(base), ...change }]);
    expect(shareUnchangedRecords(held, next).elements.r).toBe(next.elements.r);
    expect(shareUnchangedRecords(next, held).elements.r).toBe(held.elements.r);
  }
  expect(shareUnchangedRecords(null, model([base])).elements.r).toBe(base);
});
