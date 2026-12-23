// SPDX-License-Identifier: Apache-2.0
import type { Finding } from "@permitzip/bim-lint";

/** Two linked files can reuse a GlobalId. Keep the public finding id intact for existing references. */
export function clashComparisonKey(f: Finding): string {
  if (!f.linked?.length) return f.id;
  const sources = f.linked.map(link => JSON.stringify([link.modelId, link.globalId])).sort();
  return JSON.stringify([f.id, f.ruleVersion, sources]);
}
