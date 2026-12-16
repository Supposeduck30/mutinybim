import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { activeServiceRegistry, type ServiceRegistry } from "../services/registry";

/**
 * A service whose runs may branch off, end on the side of, or continue from
 * the open end of runs of other services: a relief line leaving the line it
 * relieves. A takeoff is the branching service's fitting, hosted on the other
 * service's run. One way
 * only: the trunk's service need not name the branching one. Add-ons
 * contribute rows to `SERVICE_BRANCH_POINT` without changing a frozen
 * `ServiceRow`. With no row, a branch stays on its trunk's own system.
 */
export interface ServiceBranchDef {
  /** Unique contribution id (e.g. `"pack.service_id"`). */
  readonly id: string;
  /** The service whose runs may take off the others. */
  readonly serviceId: string;
  /** The services whose runs it may branch off, end on or continue from. */
  readonly branchesFrom: readonly string[];
}

export const SERVICE_BRANCH_POINT = defineExtensionPoint<ServiceBranchDef>({
  id: "kernel.service_branch",
  version: 1,
  label: "Services that branch off other services",
  idOf: (r) => r.id,
});

/** Whether a run of `branchKind` may branch off (or end on the side of) a run of `trunkKind`: the same kind, or one a `SERVICE_BRANCH_POINT` row allows on the same connector. */
export function serviceBranchesFrom(branchKind: string, trunkKind: string, registry: ServiceRegistry = activeServiceRegistry()): boolean {
  if (branchKind === trunkKind) return true;
  const branch = registry.byId.get(branchKind);
  const trunk = registry.byId.get(trunkKind);
  if (!branch || !trunk || branch.connector !== trunk.connector) return false;
  for (const row of activePackSet().items(SERVICE_BRANCH_POINT)) {
    if (row.serviceId === branchKind && row.branchesFrom.includes(trunkKind)) return true;
  }
  return false;
}
