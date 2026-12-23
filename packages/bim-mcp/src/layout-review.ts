// SPDX-License-Identifier: Apache-2.0
import { reviewLayouts, type ModelState } from "@permitzip/bim-kernel";

/** The same advisory applies before design and after direct script edits, including deletions. */
export function layoutBrief(model: ModelState, partial = false) {
  if (partial) return { coverage: "partial", hint: "Read the whole model before comparing client layouts." };
  const rows = [...reviewLayouts(model).values()].map((row) => ({
    ...row,
    uses: row.uses?.slice(0, 6),
    missingUses: row.missingUses?.slice(0, 6),
  }));
  const warnings = rows.filter((row) => row.state !== "matches");
  const matches = rows.filter((row) => row.state === "matches");
  return {
    coverage: rows.length ? "recorded_scopes_only" : "no_layout_record",
    hint: "Check current client feedback, prior issues and markups before designing. Flag differences and explain proposed exceptions. A missing review is not approval.",
    total: rows.length,
    warning_count: warnings.length,
    warnings: warnings.slice(0, 12),
    reviewed: matches.slice(0, 12),
    ...(warnings.length > 12 || matches.length > 12
      ? { more: "Read the remaining client.layout.v1 records with ctx.decisions.query." }
      : {}),
  };
}
