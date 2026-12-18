import { withPackSet, type PackSet } from "@permitzip/bim-kernel/packs";
import { KIT_ENTRIES, KIT_EXAMPLES, allKitRecipes, kitDeclarations, kitFunctionIndex, searchReference } from "@permitzip/bim-script";
import { MAX_GREP_CONTEXT } from "./source-inspect";
import type { QuickJSHandle } from "quickjs-emscripten";

export const programmableDiscovery = () => process.env.MUTINYBIM_REFERENCE_INDEX === "programmable";

export const scriptExport = "export default defineScript({kind,reads,parameters,run(ctx,values)})";
export const scriptRules = {
  levels: "ctx.model.levels()",
  parts: "parts.part+ctx.parts.define->equipment.place",
  reads: "spaces:walls, routes:segments/fittings/systems",
  provenance: "strictProvenance; blocking_decisions: ctx.decisions.supersede",
  native_first: "documents.diagram/schedule/formSchedule/placeLegend, cost.takeoff",
  see_values: "ctx.report:50/16KB; await",
  units: "Kit:units.*; ctx.edit:mm",
} as const;

export const discoveryGuide = {
  module: `import { defineScript } from "@permitzip/bim-script";\n${scriptExport}`,
  rules: scriptRules,
  discover: "Use up to 16 reads in 250 ms and 24 MB. For add-ons pass target_add_ons:[id]. Repeat with offset=next_offset (6000 chars/page). Mixed rows use {key,value} or {key,json_part}.",
  kit: "kit.list returns up to 32 names. kit.signature and kit.example may return null. Use names from kit.examples. Open recipes with kit.topic(name).",
  sample: "kit => kit.recipes.map(r => [r.task, r.name])",
  workflow: "Copy the closest example. Check, preview and apply only with approval. Change only what was asked. Use system-wide setters or ctx.note only if requested.",
};

export const DISCOVERY_LIMIT = 6000;

// Preserve declaration order and duplicates, merging overlapping context.
export function grepDeclarations(term: string, context = 0): string {
  const needle = term.trim().toLowerCase();
  const radius = Math.min(context, MAX_GREP_CONTEXT);
  const lines = kitDeclarations().split("\n");
  const result: string[] = [];
  let remaining = DISCOVERY_LIMIT - JSON.stringify({ result, truncated: false }).length;
  let end = 0;
  for (const [index, line] of lines.entries()) {
    if (!line.toLowerCase().includes(needle)) continue;
    const start = Math.max(end, index - radius);
    end = index + 1 + radius;
    for (const line of lines.slice(start, end)) {
      remaining -= JSON.stringify(line).length + (result.length ? 1 : 0);
      if (remaining < 0) return JSON.stringify({ result, truncated: true });
      result.push(line);
    }
  }
  return JSON.stringify({ result, truncated: false });
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

// Pick one format for the entire batch, even if a large item comes late.
// Reserve the same continuation width as page() for both lists and named lists.
function needsKeyedRows(batch: object): boolean {
  if (isList(batch)) {
    const total = batch.length;
    const header = JSON.stringify({ result: [], offset: 0, total_rows: total, next_offset: total > 9999 ? total : null });
    const available = DISCOVERY_LIMIT - header.length + 1; // count the offset digits below
    return batch.some((item, i) => {
      if (typeof item !== "string" && (!item || typeof item !== "object")) return false;
      return JSON.stringify(item).length + String(i).length > available;
    });
  }
  const entries = Object.entries(batch);
  if (!entries.every(([, rows]) => isList(rows))) return true;
  const lists = entries as [string, unknown[]][];
  const total = lists.reduce((max, [, rows]) => Math.max(max, rows.length), 0);
  const empty = Object.fromEntries(lists.map(([key]) => [key, []]));
  const header = JSON.stringify({ result: empty, offset: 0, total_rows: total, next_offset: total > 9999 ? total : null });
  const available = DISCOVERY_LIMIT - header.length + 1;
  if (available <= 0) return true;
  const rowSizes = new Array<number>(total).fill(0);
  for (const [, rows] of lists) {
    for (let i = 0; i < rows.length; i++) rowSizes[i] = (rowSizes[i] ?? 0) + JSON.stringify(rows[i]).length;
  }
  return rowSizes.some((size, i) => size + String(i).length > available);
}

type BatchRow = { key: string | number; value: unknown } | { key: string | number; json_part: string };

// Keep each lookup intact when possible. JSON fragments also handle oversized
// nested values without requiring a separate cursor for every level.
function batchRows(batch: object) {
  const rows: BatchRow[] = [];
  for (const [name, value] of Object.entries(batch)) {
    const key = isList(batch) ? Number(name) : name;
    // Reserve the envelope, paging hint and row labels. Re-encoding serialized
    // JSON at most doubles quotes and backslashes.
    const available = DISCOVERY_LIMIT - 256 - JSON.stringify(key).length;
    if (available < 256) throw new Error("Discovery key too long. Use shorter keys to page this batch.");
    const json = JSON.stringify(value);
    if (json.length <= available) {
      rows.push({ key, value });
    } else {
      const size = Math.floor(available / 2);
      for (let i = 0; i < json.length; i += size) rows.push({ key, json_part: json.slice(i, i + size) });
    }
  }
  return rows;
}

// Page whole rows only. Parallel lists share a row offset, so a batched query
// keeps its keys and each list can be reconstructed by concatenating its pages.
function page(output: string, offset: number): string {
  if (output.length <= DISCOVERY_LIMIT && offset === 0) return output;
  const narrow = "Discovery exceeds 6000 characters. Use text.slice(0, 2000) or return a list of short rows such as kit.lines('WallSpec'). Repeat with offset=next_offset to page lists.";
  if (output.length > 256_000) throw new Error(narrow);
  const batch: unknown = JSON.parse(output).result;
  if (!batch || typeof batch !== "object") {
    throw new Error(offset ? "Offset requires a list or object." : narrow + " Wrap long text in [text] to page it.");
  }
  const keyed = needsKeyedRows(batch);
  const value = keyed ? batchRows(batch) : batch;
  const paging = keyed ? "Join any json_part strings by key in order, then JSON.parse. Repeat with offset=next_offset." : undefined;
  const columns: [string, unknown[]][] = [];
  let total = 0;
  const entries: [string, unknown][] = Object.entries(isList(value) ? { rows: value } : value);
  for (const [key, rows] of entries) {
    if (!isList(rows)) throw new Error(narrow);
    columns.push([key, rows]);
    total = Math.max(total, rows.length);
  }
  if (offset >= total) throw new Error("Offset is past the last row. Use next_offset from the previous page.");

  function render(end: number): string {
    const result = isList(value) ? value.slice(offset, end)
      : Object.fromEntries(columns.map(([key, rows]) => [key, rows.slice(offset, end)]));
    return JSON.stringify({ result, offset, total_rows: total, next_offset: end < total ? end : null, paging });
  }

  // Reserve space for the longest continuation marker, then count encoded
  // items and separators for the requested page.
  let end = offset;
  let remaining = DISCOVERY_LIMIT - render(offset).length - (Math.max(String(total).length, 4) - String(offset).length);
  while (end < total) {
    for (const [, rows] of columns) {
      if (end < rows.length) remaining -= JSON.stringify(rows[end]).length + (end === offset ? 0 : 1);
    }
    if (remaining < 0) break;
    end++;
  }
  if (end === offset) throw new Error(narrow);
  return render(end);
}

// Fresh WASM runtime per call. Only primitive strings cross the boundary.
// No model, file, saved script, network or module loader is provided to the guest.
export async function discover(source: string, searchHits: (query: string) => readonly unknown[], referenceTopic: (name: string) => unknown, offset = 0, packs?: PackSet): Promise<string> {
  const { getQuickJS } = await import("quickjs-emscripten");
  const engine = await getQuickJS();
  const vm = engine.newContext();
  try {
    vm.runtime.setMemoryLimit(24 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    // The 250 ms bound is for the guest's own code. A host lookup can build a lazy index the first time,
    // so its time extends the deadline; at most 16 reads bound the host work.
    let deadline = performance.now() + 250;
    const expired = () => performance.now() > deadline;
    const timeout = "Discovery exceeded 250 ms. Narrow the search before processing results.";
    vm.runtime.setInterruptHandler(expired);
    let refusal: string | undefined;
    const refuse = (message: string) => {
      refusal = message;
      return { error: vm.newError(message) };
    };
    let remaining = 16;
    let readText = false;
    let declarations: string[] | undefined;
    const read = vm.newFunction("read", (op, arg, offsetArg) => {
      if (expired()) return refuse(timeout);
      const started = performance.now();
      try {
        return hostRead(op, arg, offsetArg);
      } finally {
        deadline += performance.now() - started;
      }
    });
    const hostRead = (op: QuickJSHandle, arg: QuickJSHandle, offsetArg: QuickJSHandle | undefined) => {
      if (--remaining < 0 || !op || !arg || vm.typeof(op) !== "string" || vm.typeof(arg) !== "string") {
        return refuse("Expected string arguments and at most 16 reads");
      }
      const name = vm.getString(arg);
      if (name.length > 200) return refuse("Lookup too long");
      const operation = vm.getString(op);
      switch (operation) {
        case "list": {
          const start = offsetArg && vm.typeof(offsetArg) === "number" ? vm.getNumber(offsetArg) : NaN;
          if (!Number.isSafeInteger(start) || start < 0) return refuse("Expected a nonnegative integer list offset");
          const listed = kitFunctionIndex().list(name, start);
          if (start === 0 && !listed.names.length && !name.includes(".")) {
            const names = searchReference(name, 32).filter(hit => hit.kind === "function").map(hit => hit.name);
            return vm.newString(JSON.stringify({ names, next: null }));
          }
          return vm.newString(JSON.stringify(listed));
        }
        case "signature": return vm.newString(JSON.stringify(kitFunctionIndex().find(name)?.signature ?? null));
        case "search": return vm.newString(JSON.stringify(searchHits(name)));
        case "topic": return vm.newString(JSON.stringify(referenceTopic(name) ?? null));
        case "example": return vm.newString(JSON.stringify(KIT_EXAMPLES.find(e => e.name === name)?.source ?? null));
        case "text":
        case "lines": {
          readText ||= operation === "text";
          const term = name.trim().toLowerCase();
          if (!term) return refuse("Supply a nonempty keyword, e.g. kit.lines('WallSpec'). For nearby lines use { grep: 'WallSpec', context: 3 } without discover.");
          declarations ??= kitDeclarations().split("\n");
          return vm.newString(JSON.stringify(declarations.filter(line => line.toLowerCase().includes(term))));
        }
        case "functions": return vm.newString(JSON.stringify(KIT_ENTRIES.map(({ name, summary, signature }) => ({ name, summary, signature }))));
        case "recipes": return vm.newString(JSON.stringify(allKitRecipes()));
        case "examples": return vm.newString(JSON.stringify(KIT_EXAMPLES.map(({ name, title, builds }) => ({ name, title, builds }))));
        default: return refuse("Unknown lookup");
      }
    };
    // Pack scopes are synchronous. All guest reads run during evaluation, after WASM startup.
    // Capture JSON helpers and pass hostRead/hostQuery as arguments so globals stay clean.
    const result = withPackSet(packs, () => {
      const runner = vm.evalCode(`
        ((hostRead, hostQuery) => {
          const parse = JSON.parse;
          const stringify = JSON.stringify;
          const create = Object.create;
          const join = Array.prototype.join;
          const get = (op, arg = "", start = 0) => parse(hostRead(op, arg, start));
          const kit = {
            list: (prefix, start = 0) => get("list", prefix, start), signature: n => get("signature", n),
            search: q => get("search", q), topic: n => get("topic", n),
            example: n => get("example", n), lines: term => get("lines", term),
            declarations: term => join.call(get("text", term), "\\n")
          };
          for (const key of ["functions", "recipes", "examples"]) {
            let rows;
            Object.defineProperty(kit, key, {get() { return rows ??= get(key); }});
          }
          const fn = Function('"use strict"; return (' + hostQuery + '\\n)');
          const value = fn()(kit);
          if (value === undefined || typeof value?.then === "function") return "";
          const envelope = create(null);
          envelope.result = value;
          return stringify(envelope);
        })
      `, "discover.js", { type: "global" });
      if (runner.error) {
        read.dispose();
        return runner;
      }
      const query = vm.newString(source);
      try {
        return vm.callFunction(runner.value, vm.undefined, read, query);
      } finally {
        query.dispose();
        runner.value.dispose();
        read.dispose();
      }
    });
    if (result.error) {
      const raw = result.error.consume(handle => vm.getString(handle).trim().slice(0, 300));
      if (refusal) throw new Error(refusal);
      if (expired()) throw new Error(timeout);
      const detail = raw || "Query threw an error.";
      let hint = 'Pass a synchronous JS arrow, e.g. kit => kit.search("wall").';
      if (!source.includes("=>")) hint = 'For keywords use { search: "wall" }. ' + hint;
      else if (detail.includes("null")) hint = "kit.topic and kit.example can return null. Check the name or use optional chaining.";
      else if (detail.includes("not a function")) {
        hint = 'kit.topic returns an object or null. kit.search returns a list. For commands use { command: "..." } separately.';
        if (readText) hint = "kit.declarations returns text. Use kit.lines(term) for array methods. kit.topic returns an object or null.";
      }
      throw new Error(`${detail} ${hint}`);
    }
    const output = result.value.consume(handle => vm.getString(handle));
    if (refusal) throw new Error(refusal);
    if (expired()) throw new Error(timeout);
    if (!output || output === "{}") throw new Error("Return a synchronous JSON value from kit => ...");
    return page(output, offset);
  } finally {
    vm.dispose();
  }
}
