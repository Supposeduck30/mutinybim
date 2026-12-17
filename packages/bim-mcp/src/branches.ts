import { randomUUID } from "node:crypto";
import { branchAcceptsEdits, branchModelId, parseBranchModelId, type BranchRef, type MergeConflict } from "@permitzip/bim-kernel";
import type { ScriptBranchRebaseResolution, SliceBranchInfo } from "@permitzip/bim-script";
import type { AgentSession } from "@permitzip/bim-sync";
import type { Extra } from "./caller";
import type { ModelAccess, ModelArgs, ToolResult } from "./host";

/**
 * Hosted model branching contracts and standalone session helpers for MCP tools.
 *
 * Host applications (such as hosted thread workspaces with durable branch
 * bookmarks) can supply their own `BranchActions` implementation; standalone
 * servers fall back to `sessionBranchActions`, which talks directly to the
 * model server via `branch_create` / `branch_list` / `branch_rebase` / `branch_close` / `merge_preview`
 * and tracks the caller's active branch in memory.
 */

export type AgentBranchResult =
  | {
      readonly status: "started";
      readonly branch: BranchRef;
      readonly thread: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "checked_out";
      readonly branch: BranchRef | null;
      readonly thread: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "rebased" | "up_to_date";
      readonly branch: BranchRef;
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly string[];
      readonly message: string;
    }
  | {
      readonly status: "conflict";
      readonly branch: BranchRef;
      readonly previousBaseRevision: number;
      readonly baseRevision: number;
      readonly branchHead: number;
      readonly mainHead: number;
      readonly autoMergedIds: readonly string[];
      readonly conflicts: readonly MergeConflict[];
      readonly message: string;
    }
  | {
      readonly status: "closed";
      /** The branch as the model server saved it (`state: "closed"`): history kept, read-only. */
      readonly branch: BranchRef;
      /** "switched" when the closed branch was this caller's active branch and the thread went back to Main. */
      readonly thread?: "switched" | "no_thread" | "not_switched";
      readonly message: string;
    }
  | {
      readonly status: "proposed";
      readonly proposalId: string;
      readonly message: string;
    }
  | {
      readonly status: "refused";
      readonly message: string;
    };

/** The branch actions open to one caller, behind approval. */
export interface CallerBranchActions {
  /** Start a branch from the current session, then point this thread at it. */
  start(input: {
    readonly session: AgentSession;
    readonly name: string;
    readonly fromVersion?: number;
  }): Promise<AgentBranchResult>;
  /** Switch this thread onto an existing open branch (by id or name), or "main" to return to Main. */
  checkout(input: {
    readonly session: AgentSession;
    readonly target: string;
  }): Promise<AgentBranchResult>;
  /** Pull/rebase Main's latest changes into the current open branch, optionally supplying explicit conflict resolutions (`ours` = Main, `theirs` = branch). */
  rebaseFromMain?(input: {
    readonly session: AgentSession;
    readonly summary?: string;
    readonly resolutions?: readonly ScriptBranchRebaseResolution[];
  }): Promise<AgentBranchResult>;
  /**
   * Close a branch (by id, composite id or exact name): it keeps its history and becomes read-only.
   * Never a delete. Optional for custom hosts; the tool falls back to `closeBranchSession`.
   */
  close?(input: {
    readonly session: AgentSession;
    readonly target: string;
    readonly reason?: string;
  }): Promise<AgentBranchResult>;
  /** Propose this thread's branch to Main; people approve it. */
  proposeMerge(input: {
    readonly session: AgentSession;
    readonly userId: string;
    readonly summary?: string;
  }): Promise<AgentBranchResult>;
}

/** The branch actions for a caller on a project (resolved after the caller's own checks). */
export type BranchActions = (extra: Extra, projectId: string) => Promise<CallerBranchActions>;

export const NO_BRANCHES_MESSAGE =
  "Branches need a hosted MutinyBIM model server; this server edits Main only.";

/**
 * Validates `model_id` + optional `branch` without rewriting a composite
 * `<base>~<branchId>` `model_id` (preserving composite IDs for hosted apps that
 * route and gate approvals directly by composite `model_id`). Throws if both a
 * composite `model_id` and a conflicting `branch` argument are supplied.
 */
export function validateBranchModelArgs<T extends { readonly model_id: string; readonly branch?: string }>(
  args: T,
): T {
  const explicitBranch = args.branch !== undefined ? args.branch.trim() : undefined;
  const parsed = parseBranchModelId(args.model_id);
  if (!parsed) {
    if (explicitBranch !== undefined && explicitBranch !== args.branch) {
      return { ...args, branch: explicitBranch };
    }
    return args;
  }
  if (explicitBranch !== undefined && explicitBranch.length > 0) {
    if (explicitBranch !== parsed.branchId && explicitBranch !== args.model_id) {
      throw new Error(
        `Conflicting branch targets: model_id "${args.model_id}" already specifies branch "${parsed.branchId}", but branch="${args.branch}" was also passed. Pass the base model_id "${parsed.baseModelId}" with branch="${explicitBranch}", or omit branch.`,
      );
    }
  }
  if (args.branch !== undefined) {
    const rest = { ...args };
    delete (rest as { branch?: string }).branch;
    return rest;
  }
  return args;
}

/**
 * Normalizes `model_id` + optional `branch`: if an agent passes a composite
 * branch model ID like `"demo-site~624678f6c9ef"` directly as `model_id`,
 * gracefully splits it into `{ model_id: "demo-site", branch: "624678f6c9ef" }`
 * unless a conflicting `branch` argument was also supplied.
 */
export function normalizeBranchModelArgs<T extends { readonly model_id: string; readonly branch?: string }>(
  args: T,
): T {
  const validated = validateBranchModelArgs(args);
  const parsed = parseBranchModelId(validated.model_id);
  if (!parsed) return validated;
  return {
    ...validated,
    model_id: parsed.baseModelId,
    branch: parsed.branchId,
  };
}

export type ResolvedBranchTarget =
  | { readonly ok: true; readonly branchId: string | null; readonly branch: BranchRef | null }
  | { readonly ok: false; readonly message: string };

/**
 * Resolves a branch target (`"main"`, branch ID, composite `<base>~<id>`, or
 * case-insensitive branch name) against the model server's known branches.
 */
export function resolveBranchTarget(
  branches: readonly BranchRef[],
  rawTarget: string,
): ResolvedBranchTarget {
  const target = rawTarget.trim();
  if (target.length === 0) {
    return { ok: false, message: 'Branch target must not be empty. Pass a branch id, exact branch name, or "main".' };
  }
  if (target.toLowerCase() === "main") {
    return { ok: true, branchId: null, branch: null };
  }
  const byId = branches.find((b) => b.branchId === target);
  if (byId) return { ok: true, branchId: byId.branchId, branch: byId };

  const composite = parseBranchModelId(target);
  if (composite) {
    const byComposite = branches.find((b) => b.branchId === composite.branchId);
    if (byComposite) return { ok: true, branchId: byComposite.branchId, branch: byComposite };
  }

  const lower = target.toLowerCase();
  const byName = branches.filter((b) => b.name.toLowerCase() === lower);
  if (byName.length === 1) {
    return { ok: true, branchId: byName[0]!.branchId, branch: byName[0]! };
  }
  if (byName.length > 1) {
    const openMatches = byName.filter((b) => branchAcceptsEdits(b.state));
    if (openMatches.length === 1) {
      return { ok: true, branchId: openMatches[0]!.branchId, branch: openMatches[0]! };
    }
    const ids = byName.map((b) => `${b.name} (${b.branchId}, ${b.state})`).join(", ");
    return {
      ok: false,
      message: `Multiple branches match "${target}": ${ids}. Pass the branch id instead.`,
    };
  }

  const open = branches.filter((b) => branchAcceptsEdits(b.state));
  const openSummary =
    open.length > 0
      ? `Open branches: ${open.map((b) => `"${b.name}" (${b.branchId})`).join(", ")}.`
      : "No open hosted branches exist on this model yet.";
  return {
    ok: false,
    message: `No hosted branch "${target}" found. ${openSummary} Pass "main" to target Main.`,
  };
}

export const MAIN_CANNOT_CLOSE_MESSAGE =
  "Main can't be closed. Name the branch to close (its id or exact name); see branches.list(ctx).";

/**
 * Resolves `branches.close`'s target and refuses what can't be closed: Main, an unknown or
 * ambiguous branch, a composite id for another model, or a branch already merged or closed.
 * Whether the caller may close it is the model server's decision (`branch_close`).
 */
export function resolveCloseTarget(
  branches: readonly BranchRef[],
  rawTarget: string,
  baseModelId?: string,
): { readonly ok: true; readonly branch: BranchRef } | { readonly ok: false; readonly message: string } {
  const composite = parseBranchModelId(rawTarget.trim());
  if (composite && baseModelId !== undefined && composite.baseModelId !== baseModelId) {
    return { ok: false, message: `"${rawTarget.trim()}" is a branch of model ${composite.baseModelId}, not ${baseModelId}.` };
  }
  const resolved = resolveBranchTarget(branches, rawTarget);
  if (!resolved.ok) return resolved;
  if (!resolved.branch) return { ok: false, message: MAIN_CANNOT_CLOSE_MESSAGE };
  const branch = resolved.branch;
  // Never interpret a composite id as a name if access to the original target changed.
  if ((composite && branch.modelId !== rawTarget.trim()) || (baseModelId !== undefined && branch.baseModelId !== baseModelId)) {
    return { ok: false, message: "That branch isn't available on this model. Check branches.list(ctx) and preview again." };
  }
  if (!branchAcceptsEdits(branch.state)) {
    return { ok: false, message: `Branch "${branch.name}" (${branch.branchId}) is already ${branch.state}; only an open branch can be closed.` };
  }
  return { ok: true, branch };
}

/** Lists hosted branches from a connected session, or returns `[]` when branches are unavailable. */
export async function listSessionBranches(session: AgentSession): Promise<readonly BranchRef[]> {
  if (!session.branchesAvailable()) return [];
  const reply = await session.request({ type: "branch_list" });
  return reply.type === "branches" ? reply.branches : [];
}

/** Converts a kernel `BranchRef` to the script slice's branch metadata shape. */
export function toSliceBranchInfo(ref: BranchRef): SliceBranchInfo {
  return {
    id: ref.branchId,
    name: ref.name,
    state: ref.state,
    baseRevision: ref.baseRevision,
  };
}

/** Per-caller in-memory active branch map for standalone MCP servers. */
export interface ActiveBranchStore {
  get(callerKey: string, baseModelId: string): string | null;
  set(callerKey: string, baseModelId: string, branchId: string | null): void;
}

export function createActiveBranchStore(): ActiveBranchStore {
  const byCaller = new Map<string, Map<string, string>>();
  return {
    get(callerKey, baseModelId) {
      return byCaller.get(callerKey)?.get(baseModelId) ?? null;
    },
    set(callerKey, baseModelId, branchId) {
      let models = byCaller.get(callerKey);
      if (!models) {
        if (branchId === null) return;
        models = new Map();
        byCaller.set(callerKey, models);
      }
      if (branchId === null) {
        models.delete(baseModelId);
        if (models.size === 0) byCaller.delete(callerKey);
      } else {
        models.set(baseModelId, branchId);
      }
    },
  };
}

export function callerBranchKey(extra: unknown): string {
  const rec = extra && typeof extra === "object" ? (extra as { sessionId?: unknown; authInfo?: { clientId?: unknown } }) : null;
  const sessionId = typeof rec?.sessionId === "string" && rec.sessionId.length > 0 ? rec.sessionId : null;
  if (sessionId) return `session:${sessionId}`;
  const clientId = typeof rec?.authInfo?.clientId === "string" && rec.authInfo.clientId.length > 0 ? rec.authInfo.clientId : null;
  if (clientId) return `client:${clientId}`;
  return "default";
}

function baseModelIdOf(session: AgentSession): string {
  const modelId = session.model().modelId;
  return parseBranchModelId(modelId)?.baseModelId ?? modelId;
}

/** Pull/rebase Main's latest changes into the current open branch on `session`. */
export async function rebaseBranchSession(input: {
  readonly session: AgentSession;
  readonly summary?: string;
  readonly resolutions?: readonly ScriptBranchRebaseResolution[];
}): Promise<AgentBranchResult> {
  const { session, summary, resolutions } = input;
  if (!session.branchesAvailable()) {
    return { status: "refused", message: NO_BRANCHES_MESSAGE };
  }
  const current = session.branch();
  if (!current) {
    return {
      status: "refused",
      message: "Cannot rebase Main onto Main. Create or switch to an open hosted branch first.",
    };
  }
  if (!branchAcceptsEdits(current.state)) {
    return {
      status: "refused",
      message: `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be rebased.`,
    };
  }
  const reply = await session.request({
    type: "branch_rebase",
    ...(resolutions && resolutions.length > 0 ? { resolutions: [...resolutions] } : {}),
  });
  if (reply.type === "request_refused") {
    return { status: "refused", message: reply.reason };
  }
  if (reply.type !== "branch_rebase_result") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while rebasing branch "${current.name}".` };
  }
  const note = summary ? ` (${summary})` : "";
  if (reply.status === "conflict") {
    return {
      status: "conflict",
      branch: reply.branch,
      previousBaseRevision: reply.previousBaseRevision,
      baseRevision: reply.baseRevision,
      branchHead: reply.branchHead,
      mainHead: reply.mainHead,
      autoMergedIds: reply.autoMergedIds,
      conflicts: reply.conflicts,
      message: `${reply.message}${note}`,
    };
  }
  return {
    status: reply.status,
    branch: reply.branch,
    previousBaseRevision: reply.previousBaseRevision,
    baseRevision: reply.baseRevision,
    branchHead: reply.branchHead,
    mainHead: reply.mainHead,
    autoMergedIds: reply.autoMergedIds,
    message: `${reply.message}${note}`,
  };
}

/**
 * Close a branch through the model server (`branch_close`). The server checks the caller may edit
 * that branch and that it is still open; a closed branch keeps its history and refuses edits.
 */
export async function closeBranchSession(input: {
  readonly session: AgentSession;
  readonly target: string;
  readonly reason?: string;
}): Promise<AgentBranchResult> {
  const { session, target, reason } = input;
  if (!session.branchesAvailable()) {
    return { status: "refused", message: NO_BRANCHES_MESSAGE };
  }
  const resolved = resolveCloseTarget(await listSessionBranches(session), target, baseModelIdOf(session));
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  const reply = await session.request({ type: "branch_close", branchId: resolved.branch.branchId });
  if (reply.type === "request_refused") {
    return { status: "refused", message: reply.reason };
  }
  if (reply.type !== "branch_saved") {
    return { status: "refused", message: `Unexpected model server reply (${reply.type}) while closing branch "${resolved.branch.name}".` };
  }
  const note = reason ? ` (${reason})` : "";
  return {
    status: "closed",
    branch: reply.branch,
    message: `Closed branch "${reply.branch.name}" (${reply.branch.branchId})${note}. Its history is kept and it is now read-only; nothing was deleted.`,
  };
}

/**
 * Built-in standalone `BranchActions` that talks directly to the model server
 * over `AgentSession` (`branch_create`, `branch_list`, `branch_rebase`, `merge_preview`)
 * and optionally tracks the caller's active branch in an in-memory store.
 */
export function sessionBranchActions(store?: ActiveBranchStore): BranchActions {
  return async (extra) => {
    const key = callerBranchKey(extra);
    return {
      async start({ session, name, fromVersion }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        const reply = await session.request({
          type: "branch_create",
          name,
          ...(fromVersion !== undefined ? { fromRevision: fromVersion } : {}),
        });
        if (reply.type === "request_refused") {
          return { status: "refused", message: reply.reason };
        }
        if (reply.type !== "branch_saved") {
          return { status: "refused", message: `Unexpected model server reply (${reply.type}) while creating branch "${name}".` };
        }
        const baseId = baseModelIdOf(session);
        if (store) {
          store.set(key, baseId, reply.branch.branchId);
        }
        return {
          status: "started",
          branch: reply.branch,
          thread: store ? "switched" : "no_thread",
          message: `Created branch "${reply.branch.name}" (${reply.branch.branchId}) from Rev ${reply.branch.baseRevision}${store ? " and switched this session onto it" : ""}.`,
        };
      },

      async checkout({ session, target }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        const known = await listSessionBranches(session);
        const resolved = resolveBranchTarget(known, target);
        if (!resolved.ok) {
          return { status: "refused", message: resolved.message };
        }
        if (resolved.branch && !branchAcceptsEdits(resolved.branch.state)) {
          return {
            status: "refused",
            message: `Branch "${resolved.branch.name}" (${resolved.branch.branchId}) is ${resolved.branch.state} and cannot be checked out for edits.`,
          };
        }
        const baseId = baseModelIdOf(session);
        if (store) {
          store.set(key, baseId, resolved.branchId);
        }
        return {
          status: "checked_out",
          branch: resolved.branch,
          thread: store ? "switched" : "no_thread",
          message: resolved.branch
            ? `Switched active branch to "${resolved.branch.name}" (${resolved.branch.branchId}).`
            : "Switched active branch to Main.",
        };
      },

      async rebaseFromMain({ session, summary, resolutions }) {
        return rebaseBranchSession({
          session,
          ...(summary !== undefined ? { summary } : {}),
          ...(resolutions && resolutions.length > 0 ? { resolutions } : {}),
        });
      },

      async close({ session, target, reason }) {
        const result = await closeBranchSession({ session, target, ...(reason !== undefined ? { reason } : {}) });
        if (result.status !== "closed") return result;
        const baseId = baseModelIdOf(session);
        if (store && store.get(key, baseId) === result.branch.branchId) {
          // The closed branch refuses edits; this thread's next script runs on Main.
          store.set(key, baseId, null);
          return { ...result, thread: "switched", message: `${result.message} This session is back on Main.` };
        }
        return { ...result, thread: store ? "not_switched" : "no_thread" };
      },

      async proposeMerge({ session, summary }) {
        if (!session.branchesAvailable()) {
          return { status: "refused", message: NO_BRANCHES_MESSAGE };
        }
        const current = session.branch();
        if (!current) {
          return {
            status: "refused",
            message: "Cannot propose a merge from Main. Create or switch to a hosted branch first.",
          };
        }
        if (!branchAcceptsEdits(current.state)) {
          return {
            status: "refused",
            message: `Branch "${current.name}" (${current.branchId}) is ${current.state} and cannot be proposed for merge.`,
          };
        }
        if (session.mergeAvailable()) {
          const preview = await session.mergeRequest({ type: "merge_preview" });
          if (preview.type === "merge_refused") {
            return { status: "refused", message: preview.message };
          }
        }
        const proposalId = randomUUID();
        const note = summary ? ` (${summary})` : "";
        return {
          status: "proposed",
          proposalId,
          message: `Merge proposed for branch "${current.name}" (${current.branchId}) into Main${note}. A person must approve and apply the merge.`,
        };
      },
    };
  };
}

const BRANCH_ROUTED = Symbol.for("@permitzip/bim-mcp/branch-routed");

type BranchRoutableHost = {
  readonly withModel?: ModelAccess["withModel"];
  readonly withArea?: ModelAccess["withArea"];
  readonly edit?: ModelAccess["edit"];
};

type ProbeOpener = <T>(
  extra: unknown,
  args: { project_id: string; model_id: string; branch?: string },
  work: (session: AgentSession) => Promise<T>,
) => Promise<T>;

function isToolResultLike(value: unknown): value is ToolResult {
  return typeof value === "object" && value !== null && Array.isArray((value as ToolResult).content);
}

function toolResultErrorText(result: ToolResult): string {
  const first = result.content[0];
  return first && first.type === "text" && first.text.trim().length > 0
    ? first.text
    : "Failed to open model session while resolving branch target.";
}

function makeProbeOpener(host: BranchRoutableHost): ProbeOpener | null {
  if (host.withModel) {
    const open = host.withModel.bind(host);
    return (extra, args, work) => open(extra, args, work);
  }
  if (host.withArea) {
    const openArea = host.withArea.bind(host);
    return async <T>(
      extra: unknown,
      args: { project_id: string; model_id: string; branch?: string },
      work: (session: AgentSession) => Promise<T>,
    ): Promise<T> => {
      let ran = false;
      let outcome!: T;
      const res = await openArea(extra, args, async (session) => {
        ran = true;
        outcome = await work(session);
        return outcome;
      });
      if (ran) return outcome;
      if (isToolResultLike(res)) throw new Error(toolResultErrorText(res));
      return res;
    };
  }
  return null;
}

async function resolveRoutedModelArgs<T extends ModelArgs>(
  openProbe: ProbeOpener | null,
  extra: unknown,
  rawArgs: T,
  activeBranches?: ActiveBranchStore,
): Promise<T> {
  const validated = validateBranchModelArgs(rawArgs);
  if (parseBranchModelId(validated.model_id)) {
    return validated;
  }
  const baseModelId = validated.model_id;
  if (validated.branch !== undefined) {
    if (validated.branch.trim().toLowerCase() === "main") {
      return { ...validated, model_id: baseModelId, branch: "main" };
    }
    if (!openProbe) return validated;
    const targetBranch = validated.branch;
    const resolvedBranchId = await openProbe(
      extra,
      { project_id: validated.project_id, model_id: baseModelId, branch: "main" },
      async (probe) => {
        if (!probe.branchesAvailable()) {
          throw new Error(`This model server does not support hosted branches; cannot target branch "${targetBranch}".`);
        }
        const known = await listSessionBranches(probe);
        const resolved = resolveBranchTarget(known, targetBranch);
        if (!resolved.ok) throw new Error(resolved.message);
        return resolved.branchId;
      },
    );
    const next = {
      ...validated,
      model_id: resolvedBranchId ? branchModelId(baseModelId, resolvedBranchId) : baseModelId,
    };
    delete (next as { branch?: string }).branch;
    return next;
  }
  const activeBranchId = activeBranches?.get(callerBranchKey(extra), baseModelId) ?? null;
  if (activeBranchId) {
    return { ...validated, model_id: branchModelId(baseModelId, activeBranchId) };
  }
  return validated;
}

/**
 * Wraps a host's `withModel` / `withArea` / `edit` once so every MCP host
 * automatically supports `args.branch` (`"main"`, branch ID, composite
 * `<base>~<id>`, or exact branch name) without duplicating branch-target
 * lookup logic per host. Idempotent: wrapping an already-wrapped host is a
 * no-op.
 */
export function withBranchRouting<H extends BranchRoutableHost>(
  host: H,
  options: { readonly activeBranches?: ActiveBranchStore } = {},
): H {
  if (Reflect.get(host, BRANCH_ROUTED) === true) return host;
  const openProbe = makeProbeOpener(host);
  const { activeBranches } = options;
  const routed: H = {
    ...host,
    ...(host.withModel
      ? {
          withModel: async (extra, args, work) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            return host.withModel!(extra, targetArgs, work);
          },
        }
      : {}),
    ...(host.withArea
      ? {
          withArea: async (extra, args, work) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            return host.withArea!(extra, targetArgs, work);
          },
        }
      : {}),
    ...(host.edit
      ? {
          edit: async (tool, extra, args, editArgs, build, afterSave) => {
            const targetArgs = await resolveRoutedModelArgs(openProbe, extra, args, activeBranches);
            return host.edit!(tool, extra, targetArgs, editArgs, build, afterSave);
          },
        }
      : {}),
  };
  Object.defineProperty(routed, BRANCH_ROUTED, { value: true, enumerable: false });
  return routed;
}
