import type { ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "./showcase";

/** The id the cached build is made under. A copy whose text contains it is rebuilt under its own id instead. */
const TEMPLATE_ID = "showcase-template-copy-source";

let template: string | null | undefined;

/**
 * A fresh, independent `createShowcaseDemoModel()` under `modelId`. The first
 * call builds the Showcase (several seconds, growing with every Showcase
 * sheet) and keeps it as text; each call after that parses a new copy, so no
 * caller can change another's records or share nested objects with it.
 *
 * If the built Showcase ever names its own model id, a copy would keep the
 * wrong one: then every call builds afresh under the id asked for.
 */
export function copyOfShowcase(modelId = "showcase-demo"): ModelState {
  if (template === undefined) {
    const { modelId: builtId, ...contents } = createShowcaseDemoModel(TEMPLATE_ID);
    const text = JSON.stringify(contents);
    template = text.includes(builtId) ? null : text;
  }
  if (template === null) return createShowcaseDemoModel(modelId);
  return { ...(JSON.parse(template) as Omit<ModelState, "modelId">), modelId };
}
