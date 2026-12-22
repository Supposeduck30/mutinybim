// SPDX-License-Identifier: Apache-2.0
import { CREATE_CONTROL_POINTS, CREATE_SEQUENCE_STEPS, POINT_PURPOSE, starterPointsOf, starterSequenceOf, type ControlPointInput } from "@permitzip/bim-pack-mechanical";
import { parseCommand, type Command, type ModelState, type PartSection, type PartTypeDefinition } from "@permitzip/bim-kernel";

/**
 * Sequences of operation, one record per step, for two units that differ:
 * RTU-1 (gas heat) on BA-102 and BA-103, and RTU-81 (electric heat, hot gas
 * reheat, economizer and barometric relief) on BA-202 and BA-203. Each unit's
 * steps are the starter for the sections its type has, and every number in the
 * text is read from the unit or a control point. RTU-81 is made up, far outside
 * the campus and shown only on its own sheets.
 */
export const SEQUENCE_GROUP = "group-ba201-sequence";
export const SEQUENCE_UNIT = "ba201-rtu";
const FAN = "ba201-ef";
/** The building's schematics leave this equipment out. */
export const SEQUENCE_PART_IDS: readonly string[] = [SEQUENCE_UNIT, FAN];
export const SEQUENCE_SHEETS = { modes: "sheet-ba202", tests: "sheet-ba203" } as const;

const FT = 304.8;
const IN = 25.4;
const TYPES = { unit: "showcase.ba201.rooftop-unit", fan: "showcase.ba201.exhaust-fan" } as const;
const BAS = "mechanical.automation";

const section = (id: string, name: string, role: PartSection["role"], params?: PartSection["params"]) => ({ id, name, role, ...(params ? { params } : {}) });
const cfm = (name: string, label: string) => ({ name, label, kind: "number" as const, unit: "cfm" as const });
type Connector = PartTypeDefinition["connectors"][number];
const duct = (id: string, label: string, systemKind: string, x: number, flowDirection: "in" | "out"): Connector => ({
  id, label, domain: "duct", systemKind, position: [Math.round(x * IN), 0, 0], direction: [0, 0, -1], shape: "rect", width: 16 * IN, height: 12 * IN, flowDirection,
});

function definition(typeName: string, familyName: string, size: readonly [number, number, number], params: Readonly<Record<string, readonly [string, number]>>, sections: readonly Omit<PartSection, "order">[], connectors: PartTypeDefinition["connectors"]): PartTypeDefinition {
  const [l, w, h] = [size[0] * IN, size[1] * IN, size[2] * IN];
  return {
    familyName, typeName, category: "mechanical_equipment", connectors, instanceParams: [], tagFields: ["mark"],
    typeParams: Object.entries(params).map(([name, [label]]) => cfm(name, label)),
    typeValues: Object.fromEntries(Object.entries(params).map(([name, [, value]]) => [name, value])),
    geometry: [{ kind: "box", center: [0, 0, h / 2], size: [l, w, h] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [l, w], fill: "mask", pen: "medium" }],
    sections: sections.map((s, order) => ({ ...s, order })),
    source: { kind: "builtin", libraryVersion: "showcase" },
  };
}

const ROOFTOP_UNIT = definition("Electric heat, hot gas reheat", "Rooftop unit", [96, 60, 42], {
  supply_cfm: ["Supply airflow", 1600], outdoor_cfm: ["Outdoor airflow", 500], cooling_stage_1_airflow_cfm: ["Stage 1 airflow", 1100], cooling_stage_2_airflow_cfm: ["Stage 2 airflow", 1600],
}, [
  section("oa_hood", "Outdoor air hood", "intake"),
  section("oa_damper", "Outdoor air damper", "damper", { control: "modulating" }),
  section("ra_damper", "Return damper", "damper", { control: "modulating" }),
  section("relief", "Barometric relief", "relief"),
  section("co2", "Return CO2", "sensor", { sensor_kind: "co2" }),
  section("humidity", "Return humidity", "sensor", { sensor_kind: "humidity" }),
  section("return_smoke", "Return smoke detector", "sensor", { sensor_kind: "smoke" }),
  section("filter", "Filter", "filter", { merv: 13 }),
  section("cooling_coil", "DX cooling coil", "cooling_coil", { medium: "dx", stages: 2 }),
  section("reheat_coil", "Hot gas reheat", "reheat", { medium: "hot_gas" }),
  section("supply_fan", "Supply fan", "fan"),
  section("heating_section", "Electric heat", "heating_coil", { medium: "electric", stages: 2 }),
  section("supply_temp", "Supply air temperature", "sensor", { sensor_kind: "temperature" }),
  section("controller", "Unit controller", "controls"),
], [duct("return", "Return", "return_air", -24, "in"), duct("supply", "Supply", "supply_air", 24, "out")]);

/** RTU-81, its exhaust fan and the hidden group they are in. */
export function showcaseSequenceEquipment(): readonly Command[] {
  const place = (partId: string, typeId: string, x: number, mark: string): Command => ({ type: "place_part", partId, typeId, levelId: "L1", position: { x: 760_000 + x * FT, y: 250_000 }, offsetMm: Math.round(13 * FT), mark });
  return [
    {
      type: "save_part_types", label: "Rooftop unit and exhaust fan (BA-202 demo)",
      types: [
        { typeId: TYPES.unit, definition: ROOFTOP_UNIT },
        { typeId: TYPES.fan, definition: definition("Roof", "Exhaust fan", [24, 24, 24], { exhaust_cfm: ["Exhaust airflow", 300] }, [section("fan", "Fan", "fan")], [duct("inlet", "Exhaust", "exhaust_air", 0, "in")]) },
      ],
    },
    place(SEQUENCE_UNIT, TYPES.unit, 0, "RTU-81"),
    place(FAN, TYPES.fan, 20, "EF-81"),
    { type: "create_group", groupId: SEQUENCE_GROUP, name: "BA-202 Sequence of operation", description: "A rooftop unit with electric heat and its exhaust fan; shown only on BA-202 and BA-203.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...SEQUENCE_PART_IDS], groupId: SEQUENCE_GROUP },
  ];
}

type Purposed = Omit<ControlPointInput, "id"> & { readonly purpose: string };
interface Program {
  readonly unitId: string;
  readonly fanId: string;
  /** The control link the unit's points are wired on, when another panel controls it. */
  readonly linkId?: string;
  /** Points the unit's own sections don't give. */
  readonly field: readonly Purposed[];
  /** Setpoints by purpose: made up, like everything in this model. */
  readonly setpoints: Readonly<Record<string, string>>;
  readonly alarmLimits: Readonly<Record<string, string>>;
  /** Marks for starter points whose initials say little. */
  readonly tags?: Readonly<Record<string, string>>;
}

const SHARED = {
  "unit.occupied": "Mon to Fri, 7 am to 6 pm", "unit.unoccupied_heating_setpoint": "60", "unit.unoccupied_cooling_setpoint": "82", "unit.override_time": "30", "unit.start_lead_time": "30",
  "unit.changeover_delay": "60", "supply_fan.proof_delay": "10", "supply_fan.start_alarm_delay": "30", "supply_fan.stop_alarm_delay": "15", "heating.differential": "1", "cooling.differential": "1",
  "supply.high_limit": "110", "supply.low_limit": "45", "cooling.stage_2_delay": "120", "cooling.stage_2_differential": "2", "cooling.minimum_on": "60", "cooling.minimum_off": "180",
  "outdoor.airflow_band": "20", "economizer.compressor_delay": "120", "exhaust.alarm_delay": "30",
} as const;

const RTU_1: Program = {
  unitId: "rtu-1", fanId: "ef-1", linkId: "bas-02-unit",
  field: [
    { purpose: "unit.occupied", hostId: "rtu-1", name: "Occupied mode", tag: "OCC", type: "BV", range: "Unoccupied / occupied", access: "Read/write", trend: true },
    { purpose: "unit.cooling_setpoint", hostId: "rtu-1", name: "Occupied cooling setpoint", tag: "CSP", type: "AV", units: "°F", access: "Read/write", trend: true },
    { purpose: "unit.heating_setpoint", hostId: "rtu-1", name: "Occupied heating setpoint", tag: "HSP", type: "AV", units: "°F", access: "Read/write", trend: true },
    { purpose: "supply.temperature", hostId: "rtu-1", name: "Supply air temperature", tag: "SAT", type: "AI", units: "°F", trend: true },
    { purpose: "outdoor.temperature", hostId: "rtu-1", name: "Outdoor air temperature", tag: "OAT", type: "AI", units: "°F", trend: true },
    { purpose: "outdoor.airflow", hostId: "rtu-1", name: "Outdoor airflow", tag: "OA-CFM", type: "AI", units: "CFM", trend: true },
    { purpose: "space.temperature", hostId: "zts-1", servesId: "rtu-1", sectionId: "room", name: "Space temperature", tag: "ZT", type: "AI", units: "°F", trend: true },
    { purpose: "space.co2", hostId: "zts-1", servesId: "rtu-1", sectionId: "room", name: "Space CO2", tag: "ZCO2", type: "AI", units: "ppm", trend: true },
    { purpose: "space.humidity", hostId: "zts-1", servesId: "rtu-1", sectionId: "room", name: "Space humidity", tag: "ZRH", type: "AI", units: "% RH", trend: true },
  ],
  setpoints: { ...SHARED, "unit.heating_setpoint": "68", "unit.cooling_setpoint": "74", "space.co2_setpoint": "1,000", "space.co2_release": "900", "outdoor.co2_airflow": "700", "economizer.high_limit": "70" },
  alarmLimits: { "space.co2": "1,200 ppm for 2 min", "space.humidity": "60% RH for 10 min" },
};

const RTU_81: Program = {
  unitId: SEQUENCE_UNIT, fanId: FAN,
  field: [
    { purpose: "space.temperature", hostId: SEQUENCE_UNIT, name: "Space temperature", tag: "ZT", type: "AI", units: "°F", trend: true, furnished: "Field" },
    { purpose: "outdoor.temperature", hostId: SEQUENCE_UNIT, sectionId: "oa_hood", name: "Outdoor air temperature", tag: "OAT", type: "AI", units: "°F", trend: true, furnished: "Factory" },
  ],
  setpoints: {
    ...SHARED, "unit.heating_setpoint": "70", "unit.cooling_setpoint": "75", "heating.fan_off_delay": "90", "space.co2_setpoint": "1,100", "space.co2_release": "950", "outdoor.co2_airflow": "650",
    "space.humidity_setpoint": "60", "space.humidity_release": "55", "economizer.high_limit": "65",
  },
  alarmLimits: { "co2.value": "1,300 ppm for 10 min", "humidity.value": "65% RH for 30 min" },
  tags: { "co2.value": "CO2", "return_smoke.alarm": "SMK" },
};

const checked = (command: object): Command => {
  const parsed = parseCommand(command);
  if (!parsed.success) throw new Error(`Showcase sequence: ${parsed.error.issues[0]?.message ?? "the command can't be read"}`);
  return parsed.data;
};

function pointCommands(p: Program, points: readonly Purposed[]): readonly Command[] {
  if (points.length === 0) return [];
  const made = points.map(({ purpose, ...point }) => ({
    purpose, point: { ...point, onSchematic: false, ...(p.linkId && point.hostId === p.unitId ? { linkId: p.linkId } : {}), id: `seq-${p.unitId}-${purpose}` },
  }));
  return [
    checked({ type: CREATE_CONTROL_POINTS, points: made.map((m) => m.point) }),
    ...made.map((m): Command => ({ type: "set_element_values", elementIds: [m.point.id], values: { [POINT_PURPOSE]: m.purpose } })),
  ];
}

/** The unit's points: a starter from its sections, the field devices, and the exhaust fan its proof starts. */
function devicePoints(model: ModelState, p: Program): readonly Command[] {
  const unit = model.elements[p.unitId];
  const fan = model.elements[p.fanId];
  if (unit?.kind !== "part" || fan?.kind !== "part") throw new Error(`Showcase sequence: place ${p.unitId} and ${p.fanId} first`);
  const own = new Set(p.field.map((f) => f.purpose));
  const starter = starterPointsOf(model.elements, unit).flatMap(({ key, ...point }): Purposed[] => (own.has(key) ? [] : [{ ...point, hostId: unit.id, purpose: key }]));
  const type = model.elements[fan.typeId];
  const fanSection = type?.kind === "part_type" ? type.definition.sections?.find((s) => s.role === "fan")?.id : undefined;
  const on = { hostId: p.fanId, servesId: p.unitId, ...(fanSection ? { sectionId: fanSection } : {}), trend: true, furnished: "Field" as const };
  return pointCommands(p, [
    ...[...starter, ...p.field].map((x): Purposed => ({
      ...x, ...(p.tags?.[x.purpose] ? { tag: p.tags[x.purpose] } : {}), ...(p.setpoints[x.purpose] ? { setpoint: p.setpoints[x.purpose] } : {}), ...(p.alarmLimits[x.purpose] ? { alarm: true, alarmLimits: p.alarmLimits[x.purpose] } : {}),
    })),
    { ...on, purpose: "exhaust.start", name: "Exhaust fan start/stop", tag: "EF-C", type: "BO", range: "Off / on", interlockIds: [`seq-${p.unitId}-supply_fan.proof`] },
    { ...on, purpose: "exhaust.proof", name: "Exhaust fan proof", tag: "EF-P", type: "BI", range: "Off / running", alarm: true },
  ]);
}

/** The setpoints and times the starter steps read. */
function settingPoints(model: ModelState, p: Program): readonly Command[] {
  const plan = starterSequenceOf(model.elements, p.unitId);
  return pointCommands(p, (plan?.settings ?? []).map(({ name_in_text: _name, ...s }): Purposed => ({ ...s, hostId: p.unitId, access: "Read/write", group: "settings", ...(p.setpoints[s.purpose] ? { setpoint: p.setpoints[s.purpose] } : {}) })));
}

function steps(model: ModelState, unitId: string): readonly Command[] {
  const plan = starterSequenceOf(model.elements, unitId);
  if (!plan) throw new Error(`Showcase sequence: ${unitId} has no sections`);
  return [checked({
    type: CREATE_SEQUENCE_STEPS,
    steps: plan.steps.map((s) => ({
      id: `seq-${unitId}-step-${s.key}`, unitId, starter: s.key, title: s.title, text: s.text, group: s.group, order: s.order, sectionIds: [...s.sectionIds],
      refs: Object.fromEntries(s.uses.flatMap((n) => (plan.refs[n] ? [[n, plan.refs[n]]] : []))),
    })),
  })];
}

const sheets = (): readonly Command[] =>
  ([["modes", "BA-202", "RTU-81 SEQUENCE OF OPERATION", "mechanical.rtu_modes"], ["tests", "BA-203", "RTU-81 ALARMS & COMMISSIONING", "mechanical.rtu_tests"]] as const).flatMap(([key, number, name, kind], i): Command[] => [
    { type: "create_view", viewId: `view-ba201-${key}`, name: `${number} ${name}`, viewType: "detail", props: { discipline: BAS, diagram: { kind, hints: { roots: [SEQUENCE_UNIT] } } } },
    { type: "create_sheet", sheetId: SEQUENCE_SHEETS[key], number, name, discipline: BAS, group: "Building Automation", sortOrder: 415 + i },
    { type: "place_viewport", viewportId: `vp-ba201-${key}`, viewId: `view-ba201-${key}`, sheetId: SEQUENCE_SHEETS[key], center: { x: 407, y: 305 }, title: "none" },
  ]);

/** Each stage reads the model the one before it left. Run last, on the finished campus. */
export const SEQUENCE_STAGES: readonly ((model: ModelState) => readonly Command[])[] = [
  showcaseSequenceEquipment,
  ...[RTU_1, RTU_81].flatMap((p) => [(m: ModelState) => devicePoints(m, p), (m: ModelState) => settingPoints(m, p), (m: ModelState) => steps(m, p.unitId)]),
  sheets,
];
