import type { ScriptContext } from "./context";
import type { ScriptBranchRebaseResolution } from "./output";
import type { SliceBranchInfo } from "./slice";
import { ScriptBuildError, recordBranchAction, workingSlice } from "./working";

/**
 * Script-first hosted branching kit: inspect the active hosted branch, list
 * hosted branches on the model, create a new branch, switch the thread's
 * active branch, pull/rebase Main into the active branch, propose merging
 * the current branch into Main, or close a finished branch (read-only, history kept).
 *
 * Branch lifecycle actions (`create`, `checkout`, `rebaseFromMain`, `proposeMerge`, `close`)
 * are mutually exclusive with model edits and part-type definitions: run a branch
 * action in its own script first, then run edit scripts on that branch.
 */

export { ScriptBuildError };

export interface BranchCreateSpec {
  readonly name: string;
  readonly fromRevision?: number;
}

export interface BranchCheckoutSpec {
  /** Branch id, exact branch name, or `"main"`. */
  readonly target: string;
}

export interface BranchProposeMergeSpec {
  readonly summary?: string;
}

export interface BranchCloseSpec {
  /** Branch id, composite `<model>~<branch id>`, or exact branch name. Never `"main"`. */
  readonly target: string;
  /** Why the branch is closed (shown on the approval and in the result). */
  readonly reason?: string;
}

export type BranchRebaseResolution = ScriptBranchRebaseResolution;

export interface BranchRebaseFromMainSpec {
  readonly summary?: string;
  /** Optional explicit conflict resolutions (`ours` = Main, `theirs` = branch, `custom` = explicit `value`). */
  readonly resolutions?: readonly BranchRebaseResolution[];
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateBranchText(raw: unknown, label: string, maxLen: number): string {
  if (typeof raw !== "string") throw new ScriptBuildError(`${label} must be a non-empty string.`);
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new ScriptBuildError(`${label} must not be empty.`);
  if (trimmed.length > maxLen) throw new ScriptBuildError(`${label} must be at most ${maxLen} characters (got ${trimmed.length}).`);
  if (hasControlChars(trimmed)) throw new ScriptBuildError(`${label} must not contain control characters.`);
  return trimmed;
}

export const branches = {
  /** Returns the current hosted branch metadata for this script run, or `null` when on Main. */
  current(ctx: ScriptContext): SliceBranchInfo | null {
    return workingSlice(ctx, "branches.current")?.branch ?? null;
  },

  /** Returns all hosted branches known on this model slice (empty when on a server without branches or when none exist). */
  list(ctx: ScriptContext): readonly SliceBranchInfo[] {
    const known = workingSlice(ctx, "branches.list")?.branches;
    return known ? [...known] : [];
  },

  /** Requests creating a new hosted branch and switching this thread onto it. */
  create(ctx: ScriptContext, spec: BranchCreateSpec): void {
    const name = validateBranchText(spec?.name, "Branch name", 80);
    if (spec.fromRevision !== undefined) {
      if (typeof spec.fromRevision !== "number" || !Number.isInteger(spec.fromRevision) || spec.fromRevision < 0) {
        throw new ScriptBuildError("fromRevision must be a non-negative integer.");
      }
    }
    recordBranchAction(ctx, "branches.create", {
      action: "create",
      name,
      ...(spec.fromRevision !== undefined ? { fromRevision: spec.fromRevision } : {}),
    });
  },

  /** Requests switching this thread onto an existing open branch (by id or exact name), or `"main"` to return to Main. */
  checkout(ctx: ScriptContext, spec: BranchCheckoutSpec): void {
    const target = validateBranchText(spec?.target, "Checkout target", 80);
    recordBranchAction(ctx, "branches.checkout", { action: "checkout", target });
  },

  /** Requests proposing a merge of the current hosted branch into Main (a person approves the merge). */
  proposeMerge(ctx: ScriptContext, spec?: BranchProposeMergeSpec): void {
    let summary: string | undefined;
    if (spec?.summary !== undefined) {
      summary = validateBranchText(spec.summary, "Merge summary", 400);
    }
    recordBranchAction(ctx, "branches.proposeMerge", {
      action: "propose_merge",
      ...(summary !== undefined ? { summary } : {}),
    });
  },

  /** Requests pulling/rebasing Main's latest changes into the current open hosted branch, optionally supplying explicit conflict resolutions (`ours` = Main, `theirs` = branch, `custom`). */
  rebaseFromMain(ctx: ScriptContext, spec?: BranchRebaseFromMainSpec): void {
    let summary: string | undefined;
    if (spec?.summary !== undefined) {
      summary = validateBranchText(spec.summary, "Rebase summary", 400);
    }
    let resolutions: BranchRebaseResolution[] | undefined;
    if (spec?.resolutions !== undefined) {
      if (!Array.isArray(spec.resolutions)) {
        throw new ScriptBuildError("resolutions must be an array of { elementId, field?, choose, value? }.");
      }
      if (spec.resolutions.length > 500) {
        throw new ScriptBuildError(`resolutions supports at most 500 entries (got ${spec.resolutions.length}).`);
      }
      resolutions = spec.resolutions.map((entry, idx) => {
        if (!entry || typeof entry !== "object") {
          throw new ScriptBuildError(`resolutions[${idx}] must be an object.`);
        }
        const elementId = validateBranchText(entry.elementId, `resolutions[${idx}].elementId`, 200);
        const field = entry.field !== undefined ? validateBranchText(entry.field, `resolutions[${idx}].field`, 200) : undefined;
        if (entry.choose !== "ours" && entry.choose !== "theirs" && entry.choose !== "custom") {
          throw new ScriptBuildError(`resolutions[${idx}].choose must be "ours", "theirs", or "custom".`);
        }
        return {
          elementId,
          ...(field !== undefined ? { field } : {}),
          choose: entry.choose,
          ...(entry.value !== undefined ? { value: entry.value } : {}),
        };
      });
    }
    recordBranchAction(ctx, "branches.rebaseFromMain", {
      action: "rebase_from_main",
      ...(summary !== undefined ? { summary } : {}),
      ...(resolutions && resolutions.length > 0 ? { resolutions } : {}),
    });
  },

  /**
   * Requests closing a hosted branch (by id, composite id or exact name). A closed branch keeps its
   * history and becomes read-only; closing is never a delete. Main, merged or already-closed branches,
   * and branches the person may not edit, are refused. A person approves every close.
   */
  close(ctx: ScriptContext, spec: BranchCloseSpec): void {
    const target = validateBranchText(spec?.target, "Close target", 200);
    if (target.toLowerCase() === "main") {
      throw new ScriptBuildError("Main can't be closed. Name the branch to close (its id or exact name); see branches.list(ctx).");
    }
    let reason: string | undefined;
    if (spec.reason !== undefined) {
      reason = validateBranchText(spec.reason, "Close reason", 400);
    }
    recordBranchAction(ctx, "branches.close", {
      action: "close",
      target,
      ...(reason !== undefined ? { reason } : {}),
    });
  },
};
