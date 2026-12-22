// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// Proposed DDC registry. The six wired points also have editable terminal numbers.
// A BACnet object instance and a physical channel are independent assignments.
export const RTU_POINTS = [
  { tag: "SF-CMD", io: "BO", name: "Supply fan request", unit: "Off/On", check: "Compare with SF-STS" },
  { tag: "SF-STS", io: "BI", name: "Independent fan proof", unit: "Off/On", check: "Prove air movement independently of the fan request and output" },
  { tag: "SAT", io: "AI", name: "Supply air temperature", unit: "°F", check: "Verify supply location" },
  { tag: "ZT", io: "AI", name: "Zone temperature", unit: "°F", check: "Confirm control space" },
  { tag: "ZCO2", io: "AI", name: "Zone CO2", unit: "ppm", check: "Verify calibration" },
  { tag: "OA-CMD", io: "AO", name: "Outdoor damper request", unit: "%", check: "Verify scaling and travel" },
] as const;
export type RtuTag = typeof RTU_POINTS[number]["tag"];
const objectTypes = {
  AI: "analog-input", AO: "analog-output", BI: "binary-input", BO: "binary-output",
  AV: "analog-value", BV: "binary-value", MSV: "multi-state-value",
};
type ObjectCode = keyof typeof objectTypes;
type Definition = {
  tag: string; name: string; unit: string; check: string; io: ObjectCode; instance: number;
  channel?: string; priority?: number;
};
const wired: Record<RtuTag, number> = { "SF-CMD": 1, "SF-STS": 1, SAT: 1, ZT: 2, ZCO2: 3, "OA-CMD": 1 };
const registry: Definition[] = [
  ...RTU_POINTS.map(p => ({ ...p, instance: wired[p.tag] })),
  { tag: "OAT", io: "AI", instance: 4, channel: "AI11", name: "Outdoor air temperature", unit: "°F", check: "Shield from sun and discharge air" },
  { tag: "OA-CFM", io: "AI", instance: 5, channel: "AI12", name: "Outdoor airflow", unit: "CFM", check: "Compare station with balanced airflow" },
  { tag: "RELIEF-CFM", io: "AI", instance: 7, channel: "AI14", name: "Measured relief air", unit: "CFM", check: "Verify separate relief station at minimum, boost and full outdoor air" },
  { tag: "EA-CFM", io: "AI", instance: 8, channel: "AI15", name: "Measured exhaust air", unit: "CFM", check: "Compare independent exhaust station with balance report" },
  { tag: "EF-STS", io: "BI", instance: 7, channel: "BI16", name: "Exhaust fan proof", unit: "Off/On", check: "Verify airflow switch independently of EF-CMD" },
  { tag: "EF-CMD", io: "BO", instance: 6, channel: "BO15", name: "Exhaust fan enable", unit: "Off/On", check: "Verify exhaust interlock and EF-STS" },
  { tag: "RELIEF-SP", io: "AV", instance: 4, name: "Relief reference", unit: "CFM", check: "Compare measured relief with neutral balance target" },
  { tag: "ZRH", io: "AI", instance: 6, channel: "AI13", name: "Zone humidity", unit: "% RH", check: "Calibrate against reference in control room" },
  { tag: "SAFETY", io: "BI", instance: 3, channel: "BI12", name: "Safety chain trip", unit: "Normal/Trip", check: "Monitor only. Preserve hardwired shutdown" },
  { tag: "OVR", io: "BI", instance: 4, channel: "BI13", name: "Occupancy override", unit: "Idle/Push", check: "Momentary local request" },
  { tag: "FILTER", io: "BI", instance: 5, channel: "BI14", name: "Dirty filter switch", unit: "Clean/Dirty", check: "Confirm pressure switch setting" },
  { tag: "COMM-FAIL", io: "BI", instance: 6, channel: "BI15", name: "Communications fault", unit: "Normal/Fault", check: "Check watchdog relay and local fallback" },
  { tag: "HTG-CMD", io: "BO", instance: 2, channel: "BO11", name: "Gas heat request", unit: "Off/On", check: "Verify unit permissives and cooling lockout" },
  { tag: "DX1-CMD", io: "BO", instance: 3, channel: "BO12", name: "DX request 1", unit: "Off/On", check: "Verify proof and restart delay" },
  { tag: "DX2-CMD", io: "BO", instance: 4, channel: "BO13", name: "DX request 2", unit: "Off/On", check: "Verify OEM staging with DX1" },
  { tag: "DH-CMD", io: "BO", instance: 5, channel: "BO14", name: "Dehumidification request", unit: "Off/On", check: "Confirm OEM response and reheat limits" },
  { tag: "OCC", io: "BV", instance: 1, priority: 16, name: "Scheduled occupancy", unit: "Off/On", check: "Release to local schedule on loss of supervision" },
  { tag: "ACK", io: "BV", instance: 2, name: "Alarm acknowledgement", unit: "Idle/Ack", check: "Local action only" },
  { tag: "RESET", io: "BV", instance: 3, name: "Lockout reset", unit: "Idle/Reset", check: "Local action after trip clears" },
  { tag: "OA-SP", io: "AV", instance: 1, name: "Outdoor airflow target", unit: "CFM", check: "Compare target to OA-CFM" },
  { tag: "HTG-SP", io: "AV", instance: 2, name: "Active heating setpoint", unit: "°F", check: "Verify setback and warm-up" },
  { tag: "CLG-SP", io: "AV", instance: 3, name: "Active cooling setpoint", unit: "°F", check: "Verify setup and cool-down" },
  { tag: "MODE", io: "MSV", instance: 1, name: "Operating mode", unit: "State", check: "1 Off, 2 Setback, 3 Warm-up, 4 Cool-down, 5 Occupied, 6 Override, 7 Lockout" },
];

// ANSI/ASHRAE 135 §12.1.1. 4194303 is reserved. Instances repeat across object types.
const instance = z.number().int().min(0).max(4194302);
const instances = z.partialRecord(z.enum(registry.map(p => p.tag)), instance);
export const deviceSchema = z.object({ deviceId: instance, instances }).strict();
export const mappingEdit = deviceSchema.partial();
type Device = z.output<typeof deviceSchema>;
export function deviceProblem(device?: Device) {
  if (!device) return null;
  const used = new Set<string>();
  for (const p of registry) {
    const key = p.io + (device.instances[p.tag] ?? p.instance);
    if (used.has(key)) return "BACnet object " + key + " is already assigned. Choose another instance for " + p.tag + ".";
    used.add(key);
  }
  return null;
}

export function terminalNumbers() {
  return new Set(registry.flatMap(p => p.channel ? [p.channel] : []));
}

/** Quote every cell and protect exported text from spreadsheet formula evaluation. */
export function csvRows(rows: string[][]) {
  return rows.map(row => row.map(s => '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"').join(",")).join("\r\n") + "\r\n";
}

export function rtuMap(equipment: string, controller: string, network: string, device: Device | undefined,
  wiredPoints: readonly { tag: string; channel: string; mapped: boolean }[],
  trends: readonly { tag: string; method: string; intervalSec: number; retentionDays: number }[], humidity: boolean, exhaust: boolean) {
  const deviceId = device?.deviceId ?? null;
  const points = registry.map(p => {
    const field = wiredPoints.find(w => w.tag === p.tag);
    const channel = field?.channel ?? p.channel ?? "Virtual";
    const needsExhaust = ["EA-CFM", "EF-STS", "EF-CMD", "RELIEF-SP"].includes(p.tag);
    // Only occupancy has a supervisory write path. All unit outputs are requests
    // for the packaged controller, never overrides of factory actuators.
    const owner = p.priority ? "BAS schedule" : p.tag === "EF-CMD" ? "DDC enable"
      : p.io === "AO" || p.io === "BO" ? "DDC request" : p.io === "AI" || p.io === "BI" ? "Field input" : "DDC local";
    const mapped = (!needsExhaust || exhaust) && !!network && deviceId !== null && (field?.mapped ?? (p.tag !== "ZRH" && p.tag !== "DH-CMD" || humidity));
    return {
      tag: p.tag, name: p.name, objectType: objectTypes[p.io], instance: device?.instances[p.tag] ?? p.instance,
      property: "Present_Value", access: p.priority ? "Schedule" : "Read only", priority: p.priority ?? null,
      channel, owner, unit: p.unit, description: p.check, mapped,
    };
  });
  const csv = csvRows([
    ["Equipment", "Controller", "Network", "Device ID", "Object name", "Tag", "Function", "Object type", "Instance", "Property",
      "BAS access", "Priority", "Terminal", "Units or states", "Field check", "Trend", "Interval (s)", "Retention (days)", "Status", "Signal owner"],
    ...points.map(p => {
      const trend = trends.find(t => t.tag === p.tag);
      return [equipment, controller, network, String(deviceId ?? ""), equipment + "-" + p.tag, p.tag, p.name, p.objectType,
        String(p.instance), p.property, p.access, String(p.priority ?? ""), p.channel, p.unit, p.description, trend?.method ?? "",
        String(trend?.intervalSec ?? ""), String(trend?.retentionDays ?? ""), p.mapped ? "Proposed" : "Open", p.owner];
    }),
  ]);
  return { deviceId, points, csv };
}
