// SPDX-License-Identifier: Apache-2.0
import { clip, feet, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { CONTROL_POINT_KIND } from "../controls/points";
import { airBalanceOf } from "./balance";
import { sequenceIndexOf, type SequenceProblemKind } from "./resolve";
import { SEQUENCE_STEP_KIND } from "./steps";

/**
 * Sequence checks. They read the index the sheets print, so a finding names
 * exactly what prints MISSING.
 *
 *   sequence-step-reference-gone   its unit, a section, a point or that point's device is gone
 *   sequence-step-no-value         a live value in its text has nothing to read
 *   sequence-exhaust-over-outdoor  the design balance pulls the building negative in some case
 */

const READS = ["part", "part_type", "service_link", CONTROL_POINT_KIND, SEQUENCE_STEP_KIND] as const;

function at(ctx: RuleContext, id: string | undefined) {
  const el = id === undefined ? undefined : ctx.model.elements[id];
  const body = el ? ctx.body(el.id) : null;
  const c = body ? { x: (body.box.min.x + body.box.max.x) / 2, y: (body.box.min.y + body.box.max.y) / 2, z: body.box.min.z } : { x: 0, y: 0, z: 0 };
  return { level: el ? ctx.levelNameOf(el) : "", x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) };
}

/** A script that brought only some of the model would see points as gone. */
const partialModelReadIssue: RuleDef["partialModelReadIssue"] = (_model, scope) => {
  const missing = READS.filter((kind) => !scope.holdsAll(kind));
  return missing.length > 0 ? `To check a sequence of operation, include ${missing.join(", ")} in reads.kinds or set reads.all to true.` : null;
};

const stepRule = (id: string, title: string, severity: "error" | "warning", kinds: readonly SequenceProblemKind[], hint: string): RuleDef => ({
  id, version: 1, pack: "systems", severity, title, scope: "element", kinds: [SEQUENCE_STEP_KIND], reads: READS, partialModelReadIssue,
  run: (ctx, el) => {
    const s = sequenceIndexOf(ctx.model.elements).byId.get(el.id);
    for (const p of s?.problems ?? []) {
      if (kinds.includes(p.kind)) ctx.emit({ rule: id, severity, elementIds: [el.id, ...(s?.unit ? [s.unit.id] : [])], at: at(ctx, s?.unit?.id), message: clip(p.message), fix: { tool: "bim_run_script", hint } });
    }
  },
});

export const sequenceRules: readonly RuleDef[] = [
  stepRule("sequence-step-reference-gone", "A sequence step whose unit, section, point or device is gone", "error", ["no_unit", "no_section", "no_point", "no_device"], "give the step another point with sequence.setStep, or delete it"),
  stepRule("sequence-step-no-value", "A sequence step with a live value that is missing", "warning", ["no_value"], "set the point's setpoint with controls.setPoint, or the unit's airflow"),
  {
    id: "sequence-exhaust-over-outdoor", version: 1, pack: "systems", severity: "warning", scope: "element", kinds: ["part"], reads: READS, partialModelReadIssue,
    title: "Exhaust above outdoor air in a unit's design balance",
    run: (ctx, el) => {
      const { elements } = ctx.model;
      if (!sequenceIndexOf(elements).byUnit.has(el.id)) return;
      const balance = airBalanceOf(elements, el.id);
      // Units balanced together are reported once.
      if (!balance || [...balance.unitIds].sort()[0] !== el.id) return;
      for (const row of balance.rows) {
        if (row.short <= 0) continue;
        ctx.emit({
          rule: "sequence-exhaust-over-outdoor", severity: "warning", elementIds: [...balance.unitIds, ...balance.fans.map((f) => f.id)], at: at(ctx, el.id),
          message: clip(`${balance.units.join(", ")}, ${row.case.toLowerCase()}: exhaust ${Math.round(row.exhaust ?? 0).toLocaleString("en-US")} CFM is ${Math.round(row.short).toLocaleString("en-US")} CFM more than outdoor air, so the building is pulled negative`),
          fix: { tool: "bim_run_script", hint: "raise the unit's outdoor airflow, or stop part of the exhaust in that case" },
        });
      }
    },
  },
];
