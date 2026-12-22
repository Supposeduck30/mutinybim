// SPDX-License-Identifier: Apache-2.0
import { fillTemplate, parseFieldTemplate, renderFieldBlock, type ElementId, type ModelState } from "@permitzip/bim-kernel";

/**
 * Live text that reads several elements: `{sat.setpoint}` reads the element
 * `refs.sat` names. A token with no value prints MISSING and is listed.
 */

export const MISSING = "MISSING";

export interface LiveText {
  readonly template: string;
  readonly refs: Readonly<Record<string, string>>;
}
export interface FilledText {
  readonly text: string;
  /** The tokens that read nothing, as written ("sat.setpoint"). */
  readonly unresolved: readonly string[];
  readonly dependsOn: readonly string[];
}

export function fillLiveText(model: Pick<ModelState, "elements">, live: LiveText): FilledText {
  const unresolved = new Set<string>();
  const dependsOn = new Set<string>();
  const value = (path: string): string => {
    const dot = path.indexOf(".");
    const id = live.refs[dot < 0 ? path : path.slice(0, dot)];
    if (id === undefined) return "";
    dependsOn.add(id);
    const read = renderFieldBlock(model, { template: `{${dot < 0 ? "name" : path.slice(dot + 1)}}`, subjectId: id as ElementId });
    for (const d of read.dependsOn) dependsOn.add(d);
    return read.unresolved.length > 0 ? "" : read.text;
  };
  const lines = live.template.split(/\r?\n/).map((line) => {
    const parsed = parseFieldTemplate(line);
    if (!parsed.ok) return line;
    const fallbacks = new Set(parsed.parts.flatMap((p) => (p.kind === "field" && p.fallback !== undefined ? [p.path] : [])));
    return fillTemplate(parsed.parts, (path) => {
      const v = value(path);
      if (v || fallbacks.has(path)) return v;
      unresolved.add(path);
      return MISSING;
    }).text.trimEnd();
  });
  return { text: lines.join("\n"), unresolved: [...unresolved], dependsOn: [...dependsOn].sort() };
}
