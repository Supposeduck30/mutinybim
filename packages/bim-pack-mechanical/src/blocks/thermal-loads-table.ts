// SPDX-License-Identifier: Apache-2.0

import { convert, measureIn, type Kind, type Measure } from "@permitzip/bim-units";
import {
  asElementId,
  asRevision,
  bagMeasure,
  DEFAULT_SETTINGS,
  elementsOfKind,
  extractModelAnalyticalBoundaries,
  leafSpaceIndex,
  loadAnchorOf,
  SITE_ID,
  siteBarometricPressurePa,
  siteElevationMm,
  siteOf,
  spaceLabel,
  spacesOfZone,
  zonesServedBy,
  type AirTableScope,
  type BimElement,
  type BlockTableDef,
  type ElementId,
  type LoadPointElement,
  tableUnits,
  type BlockTableModel,
  type ModelState,
  type PartInstance,
  type QuantityBag,
  type RenderedBlock,
  type SiteDesignCondition,
  type SpaceAnalyticalBoundaries,
  type Zone,
} from "@permitzip/bim-kernel";
import {
  coilProcess,
  enthalpyBtuPerLbFromSI,
  mixAir,
  psychrometricState,
  type PsychrometricState,
} from "../calc/psychrometrics/engine";
import {
  evaluateMultiZoneSystemFromModel,
  scheduledUnitAirflows,
  type MultiZoneVentilationResult,
} from "../calc/ventilation/multi-zone";
import { isCalculatedRoomLoad, outOfDateAirflowMessage, savedAirflowBasis, savedAirflowIsOutOfDate, type SavedAirflowBasis } from "@permitzip/bim-pack-thermal";
import { THERMAL_LOAD_CHANNELS } from "../loads/thermal-channels";

/**
 * Live HVAC thermal load & psychrometric coil sheet block tables (permitzip/mutinybim#307).
 *
 * Both renderers return a deterministic `RenderedBlock` (pipe-delimited rows,
 * summary, status checks, footnotes, `unresolved`, and `dependsOn`) so the
 * kernel's hash, freeze-at-issue, "changed since", and `expandStructuredTableBlocks`
 * bordered sheet table rendering work unchanged.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type ThermalTableScope = AirTableScope;

export const HVAC_LOADS_TABLE_KIND = "mech.thermal_loads_table";
export const HVAC_LOADS_TABLE_TITLE = "HVAC HEATING & COOLING LOADS SCHEDULE";
export const HVAC_LOADS_TABLE_MAX_ROWS = 60;

export const PSYCHROMETRIC_COIL_TABLE_KIND = "mech.psychrometric_coil_table";
export const PSYCHROMETRIC_COIL_TABLE_TITLE = "PSYCHROMETRIC DESIGN CONDITIONS & COIL SCHEDULE";

const COLLATOR = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
const THERMAL_ZONE_PURPOSES: ReadonlySet<Zone["purpose"]> = new Set(["thermal", "ventilation"]);

/** Standard indoor design conditions for cooling coil calculations (75 °F DB / 50% RH). */
const INDOOR_COOLING_DB_F = 75;
const INDOOR_COOLING_RH = 0.5;
/** Standard DX cooling coil leaving-air condition (55 °F DB / 95% RH). */
const LEAVING_COIL_DB_F = 55;
const LEAVING_COIL_RH = 0.95;
/** Fallback outdoor RH when a winter design condition omits moisture. */
const DEFAULT_REFERENCE_RH = 0.5;

const COOLING_SENSIBLE_KEYS = ["hvac.cooling_sensible", THERMAL_LOAD_CHANNELS.coolingSensible.name] as const;
const COOLING_LATENT_KEYS = ["hvac.cooling_latent", THERMAL_LOAD_CHANNELS.coolingLatent.name] as const;
const COOLING_TOTAL_KEYS = ["hvac.cooling_total", THERMAL_LOAD_CHANNELS.coolingTotal.name] as const;
const HEATING_TOTAL_KEYS = ["hvac.heating_total", THERMAL_LOAD_CHANNELS.heatingTotal.name] as const;
const SUPPLY_AIRFLOW_KEYS = ["hvac.supply_airflow", "supply_airflow"] as const;

const fmtInt = (v: number): string => Math.round(v).toLocaleString("en-US");
const fmtFixed = (v: number, digits: number): string =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtIntOrDash = (v: number | null): string => (v === null ? "—" : fmtInt(v));
const fmtFixedOrDash = (v: number | null, digits: number): string => (v === null ? "—" : fmtFixed(v, digits));

function asFullModel(model: Pick<ModelState, "elements">): ModelState {
  if ("modelId" in model && "revision" in model && "connections" in model && "settings" in model) {
    return model as ModelState;
  }
  return {
    modelId: "",
    revision: asRevision(0),
    connections: [],
    settings: DEFAULT_SETTINGS,
    elements: model.elements,
  };
}

function firstBagMeasure(bag: QuantityBag | undefined, names: readonly string[], kind: Kind): Measure | null {
  for (const name of names) {
    const m = bagMeasure(bag, name, kind);
    if (m !== null) return m;
  }
  return null;
}

interface SpaceThermalLoads {
  readonly coolingSensibleBtuh: number | null;
  readonly coolingLatentBtuh: number | null;
  readonly coolingTotalBtuh: number | null;
  readonly heatingTotalBtuh: number | null;
  readonly supplyCfm: number | null;
  /** The airflow could count the outdoor air's load. It may be shown, marked, but nothing may be checked with it. */
  readonly supplyOutOfDate: boolean;
  readonly duplicateCalculation: boolean;
  /** How each saved airflow was sized, for the records that say. */
  readonly airflowBases: readonly SavedAirflowBasis[];
  readonly loadPointIds: readonly ElementId[];
}

function readSpaceThermalLoads(
  allLoads: readonly LoadPointElement[],
  spaceId: ElementId,
): SpaceThermalLoads {
  let sensSum = 0;
  let hasSens = false;
  let latSum = 0;
  let hasLat = false;
  let totSum = 0;
  let hasTot = false;
  let heatSum = 0;
  let hasHeat = false;
  let cfmSum = 0;
  let hasCfm = false;
  let supplyOutOfDate = false;
  const airflowBases: SavedAirflowBasis[] = [];
  const loadPointIds: ElementId[] = [];
  let roomCalculations = 0;

  for (const lp of allLoads) {
    if (lp.anchor?.kind !== "space" || lp.anchor.id !== spaceId) continue;

    const sens = firstBagMeasure(lp.values, COOLING_SENSIBLE_KEYS, "thermal_power");
    const lat = firstBagMeasure(lp.values, COOLING_LATENT_KEYS, "thermal_power");
    const tot = firstBagMeasure(lp.values, COOLING_TOTAL_KEYS, "thermal_power");
    const heat = firstBagMeasure(lp.values, HEATING_TOTAL_KEYS, "thermal_power");
    const cfmMeasure = firstBagMeasure(lp.values, SUPPLY_AIRFLOW_KEYS, "flow_air");
    // The generic cfm field can also be exhaust, return or outside air.
    const thermal = !!(sens || lat || tot || heat);
    const calculated = isCalculatedRoomLoad(lp);
    const cfmVal =
      cfmMeasure !== null
        ? measureIn(cfmMeasure, "cfm")
        : (thermal || calculated) && typeof lp.values.cfm === "number" && Number.isFinite(lp.values.cfm) && lp.values.cfm >= 0
          ? lp.values.cfm
          : null;

    if (!thermal && cfmVal === null && !calculated) continue;
    if (calculated) roomCalculations++;

    loadPointIds.push(lp.id);
    if (sens !== null) {
      sensSum += measureIn(sens, "Btu/h");
      hasSens = true;
    }
    if (lat !== null) {
      latSum += measureIn(lat, "Btu/h");
      hasLat = true;
    }
    if (tot !== null) {
      totSum += measureIn(tot, "Btu/h");
      hasTot = true;
    }
    if (heat !== null) {
      heatSum += measureIn(heat, "Btu/h");
      hasHeat = true;
    }
    if (cfmVal !== null) {
      cfmSum += cfmVal;
      hasCfm = true;
      if (savedAirflowIsOutOfDate(lp)) supplyOutOfDate = true;
      const basis = savedAirflowBasis(lp);
      if (basis) airflowBases.push(basis);
    }
  }

  if (roomCalculations > 1) {
    return {
      coolingSensibleBtuh: null, coolingLatentBtuh: null, coolingTotalBtuh: null, heatingTotalBtuh: null,
      supplyCfm: null, supplyOutOfDate: false, duplicateCalculation: true, airflowBases: [], loadPointIds,
    };
  }
  const coolingSensibleBtuh = hasSens ? sensSum : null;
  const coolingLatentBtuh = hasLat ? latSum : null;
  const coolingTotalBtuh = hasTot
    ? totSum
    : hasSens || hasLat
      ? sensSum + latSum
      : null;

  return {
    coolingSensibleBtuh,
    coolingLatentBtuh,
    coolingTotalBtuh,
    heatingTotalBtuh: hasHeat ? heatSum : null,
    supplyCfm: hasCfm ? cfmSum : null,
    duplicateCalculation: false,
    supplyOutOfDate,
    airflowBases,
    loadPointIds,
  };
}

/** Read the same totals, aliases and component fallback as the schedule. Group
 * once so neither a plan nor the 3D overlay scans every load for each room. */
export function spaceDensityLoads(
  elements: ModelState["elements"],
  kind: "heating" | "cooling",
): ReadonlyMap<ElementId, { readonly btuh: number; readonly calculatedPeak: boolean }> {
  const byRoom = new Map<ElementId, LoadPointElement[]>();
  for (const lp of elementsOfKind(elements, "load_point")) {
    const anchor = loadAnchorOf(lp);
    if (anchor.kind !== "space") continue;
    const group = byRoom.get(anchor.id);
    if (group) group.push(lp);
    else byRoom.set(anchor.id, [lp]);
  }
  const result = new Map<ElementId, { btuh: number; calculatedPeak: boolean }>();
  for (const [id, points] of byRoom) {
    const loads = readSpaceThermalLoads(points, id);
    const btuh = kind === "heating" ? loads.heatingTotalBtuh : loads.coolingTotalBtuh;
    if (btuh === null || !Number.isFinite(btuh) || btuh <= 0) continue;
    // Only claim a combined peak for design-day writebacks with a saved basis.
    // A manual load, an unknown solver or a component alone cannot establish it.
    const totalKeys = kind === "heating" ? HEATING_TOTAL_KEYS : COOLING_TOTAL_KEYS;
    const calculatedPeak = points.every((lp) => {
      const total = firstBagMeasure(lp.values, totalKeys, "thermal_power");
      if (total) return savedAirflowBasis(lp) !== null;
      return kind === "heating" || !(firstBagMeasure(lp.values, COOLING_SENSIBLE_KEYS, "thermal_power") ||
        firstBagMeasure(lp.values, COOLING_LATENT_KEYS, "thermal_power"));
    });
    result.set(id, { btuh, calculatedPeak });
  }
  return result;
}

export function loadDensityBasisNote(calculatedPeaks: boolean): string {
  return calculatedPeaks ? "Room + outdoor air. Verify delivery and treatment" : "Saved loads. Verify whether outdoor air is included";
}

function scopedSpaceBoundaries(
  fullModel: ModelState,
  scope: ThermalTableScope,
): { readonly spaces: readonly SpaceAnalyticalBoundaries[]; readonly scopeZone: Zone | null } {
  const extracted = extractModelAnalyticalBoundaries(fullModel);
  let filtered: readonly SpaceAnalyticalBoundaries[];
  let scopeZone: Zone | null = null;

  switch (scope.kind) {
    case "model":
      filtered = extracted.spaces;
      break;
    case "level":
      filtered = extracted.spaces.filter((s) => s.levelId === scope.levelId);
      break;
    case "zone": {
      const z = fullModel.elements[scope.zoneId];
      scopeZone = z?.kind === "zone" ? z : null;
      // A zone naming a room split into sub-rooms covers its sub-rooms (the rows the boundaries list).
      const leavesOf = leafSpaceIndex(fullModel.elements);
      const memberIds = new Set<ElementId>(scopeZone ? spacesOfZone(fullModel.elements, scopeZone.id).flatMap((s) => leavesOf(s.id)) : []);
      filtered = extracted.spaces.filter((s) => memberIds.has(s.spaceId));
      break;
    }
  }

  const sorted = [...filtered].sort(
    (a, b) =>
      COLLATOR.compare(a.spaceNumber, b.spaceNumber) ||
      COLLATOR.compare(a.spaceName, b.spaceName) ||
      (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0),
  );
  return { spaces: sorted, scopeZone };
}

function spaceDisplayLabel(elements: Elements, b: SpaceAnalyticalBoundaries): string {
  const el = elements[b.spaceId];
  if (el?.kind === "space") return spaceLabel(el);
  return b.spaceNumber ? `${b.spaceNumber} ${b.spaceName}`.trim() : b.spaceName || b.spaceId;
}

function formatSiteLine(model: BlockTableModel): string {
  const site = siteOf(model);
  const label = site.location?.label ?? "Unassigned site (sea-level default)";
  const cz = site.climate?.climateZone ? `Climate Zone ${site.climate.climateZone}` : "Climate Zone —";
  const station = site.climate?.stationId ? ` (${site.climate.stationId})` : "";
  const elevFt = convert(siteElevationMm(site) / 1000, "m", "ft");
  const baroPa = siteBarometricPressurePa(site);
  const baroKpa = convert(baroPa, "Pa", "kPa");
  const baroPsi = convert(baroPa, "Pa", "psi");
  const baroInHg = convert(baroPa, "Pa", "inHg");
  const elev = tableUnits(model)("ft", "length", 0);
  return `Site: ${label} · ${cz}${station} · Elev. ${elev.text(elevFt)} ${elev.symbol} · ISA Barometric Pressure ${fmtFixed(baroKpa, 2)} kPa${elev.same ? ` (${fmtFixed(baroPsi, 2)} psia / ${fmtFixed(baroInHg, 2)} in.Hg)` : ""}`;
}

/** The mark a sheet puts beside an airflow that must be calculated again. */
const OUT_OF_DATE_MARK = " *";

/** "20 °F" or "15 to 20 °F": the supply air differences the listed airflows assume, in the sheet's units. */
function deltaRange(model: BlockTableModel, kelvins: readonly number[]): string {
  const { unit, same, symbol } = tableUnits(model)("delta_degF", "temperature_delta", 0, 1);
  const shown = kelvins.map((k) => Math.round(convert(k, "K", unit) * 10) / 10);
  const low = Math.min(...shown);
  const high = Math.max(...shown);
  return `${low === high ? low : `${low} to ${high}`} ${same ? "°F" : symbol}`;
}

const HVAC_LOADS_HEADER = [
  "Space",
  "Floor Area (ft²)",
  "Ext Wall / WWR",
  "Cooling Sens (Btu/h)",
  "Cooling Lat (Btu/h)",
  "Cooling Total (Btu/h)",
  "Tons",
  "Heating (Btu/h)",
  "Supply (CFM)",
  "ft²/Ton",
].join(" | ");

/** The metric schedule: SI loads in kW, airflow in L/s, and cooling density in W/m² in place of ft²/ton. */
function metricHvacLoadsHeader(area: string, load: string, air: string): string {
  return ["Space", `Floor Area (${area})`, "Ext Wall / WWR", `Cooling Sens (${load})`, `Cooling Lat (${load})`, `Cooling Total (${load})`, `Heating (${load})`, `Supply (${air})`, "W/m²"].join(" | ");
}

/** Cooling per floor area, W/m², from Btu/h and ft²: `—` with no load or no floor. */
function coolingDensityText(coolingBtuh: number | null, floorFt2: number): string {
  const floorM2 = convert(floorFt2, "ft2", "m2");
  return coolingBtuh === null || floorM2 <= 1e-6 ? "—" : fmtInt(convert(coolingBtuh, "Btu/h", "W") / floorM2);
}

/**
 * Renders the live space-by-space HVAC Heating & Cooling Loads schedule block
 * combining 3D analytical boundaries (`extractModelAnalyticalBoundaries`) and
 * per-space calculated HVAC `load_point` records.
 */
export function renderHvacLoadsTable(
  model: BlockTableModel,
  scope: ThermalTableScope = { kind: "model" },
): RenderedBlock {
  const fullModel = asFullModel(model);
  const elements = fullModel.elements;
  const { spaces } = scopedSpaceBoundaries(fullModel, scope);
  const deps = new Set<ElementId>();

  if (elements[SITE_ID]?.kind === "site") deps.add(asElementId(SITE_ID));
  if (scope.kind === "level") deps.add(scope.levelId);
  if (scope.kind === "zone") deps.add(scope.zoneId);

  if (spaces.length === 0) {
    const empty =
      scope.kind === "zone"
        ? "This zone has no footprinted spaces yet. Add spaces to it before evaluating HVAC loads."
        : "No footprinted spaces yet. Draw or generate spaces and assign thermal load points to populate HVAC loads.";
    return { text: [empty, formatSiteLine(model)].join("\n"), unresolved: ["hvac_loads"], dependsOn: [...deps].sort() };
  }

  const allLoads = elementsOfKind(elements, "load_point");
  const unitOf = tableUnits(model);
  const area = unitOf("ft2", "area", 0);
  const load = unitOf("Btu/h", "thermal_power", 0, 2);
  const air = unitOf("cfm", "flow_air", 0);
  const vol = unitOf("ft3", "volume", 0);
  const metric = !area.same;
  const lines: string[] = [metric ? metricHvacLoadsHeader(area.symbol, load.symbol, air.symbol) : HVAC_LOADS_HEADER];
  const wallCell = (wallFt2: number, pct: number): string =>
    wallFt2 > 0.5 ? `${area.text(wallFt2)} ${area.symbol} / ${fmtFixed(pct, 0)}%` : `0 ${area.symbol} / —`;

  let totalFloorFt2 = 0;
  let coolingFloorFt2 = 0;
  let cooledRooms = 0;
  let duplicateRooms = 0;
  let totalVolumeFt3 = 0;
  let totalExtWallFt2 = 0;
  let totalWindowFt2 = 0;
  let totalSensBtuh = 0;
  let totalLatBtuh = 0;
  let totalCoolBtuh = 0;
  let totalHeatBtuh = 0;
  let totalSupplyCfm = 0;
  let anySens = false;
  let anyLat = false;
  let anyCool = false;
  let anyHeat = false;
  let suppliedRooms = 0;
  let supplyOutOfDate = 0;
  const airflowBases: SavedAirflowBasis[] = [];
  let watertightCount = 0;
  const nonConvexSpaces: string[] = [];

  const shown = spaces.slice(0, HVAC_LOADS_TABLE_MAX_ROWS);

  for (const b of spaces) {
    deps.add(b.spaceId);
    for (const s of b.surfaces) {
      if (s.sourceElementId) deps.add(s.sourceElementId);
      for (const sub of s.subSurfaces) deps.add(sub.elementId);
    }

    const loads = readSpaceThermalLoads(allLoads, b.spaceId);
    for (const lpId of loads.loadPointIds) deps.add(lpId);
    if (loads.duplicateCalculation) duplicateRooms++;

    const floorFt2 = convert(b.floorAreaM2, "m2", "ft2");
    const volumeFt3 = convert(b.volumeM3, "m3", "ft3");
    const extWallFt2 = convert(b.exteriorWallGrossAreaM2, "m2", "ft2");
    const windowFt2 = convert(b.windowAreaM2, "m2", "ft2");
    const wwrPct = b.wwr * 100;

    totalFloorFt2 += floorFt2;
    totalVolumeFt3 += volumeFt3;
    totalExtWallFt2 += extWallFt2;
    totalWindowFt2 += windowFt2;
    if (b.watertight) watertightCount += 1;

    const label = spaceDisplayLabel(elements, b);
    if (!b.isConvex) {
      nonConvexSpaces.push(`${b.spaceId} ${label}`);
    }

    if (loads.coolingSensibleBtuh !== null) {
      totalSensBtuh += loads.coolingSensibleBtuh;
      anySens = true;
    }
    if (loads.coolingLatentBtuh !== null) {
      totalLatBtuh += loads.coolingLatentBtuh;
      anyLat = true;
    }
    if (loads.coolingTotalBtuh !== null) {
      totalCoolBtuh += loads.coolingTotalBtuh;
      coolingFloorFt2 += floorFt2;
      cooledRooms++;
      anyCool = true;
    }
    if (loads.heatingTotalBtuh !== null) {
      totalHeatBtuh += loads.heatingTotalBtuh;
      anyHeat = true;
    }
    if (loads.supplyCfm !== null) {
      totalSupplyCfm += loads.supplyCfm;
      suppliedRooms += 1;
      if (loads.supplyOutOfDate) supplyOutOfDate += 1;
      airflowBases.push(...loads.airflowBases);
    }

    if (shown.includes(b)) {
      const tons = loads.coolingTotalBtuh !== null ? convert(loads.coolingTotalBtuh, "Btu/h", "ton_r") : null;
      const ft2PerTon = tons !== null && tons > 1e-6 ? floorFt2 / tons : null;
      const badge = b.isConvex ? "" : " [NC]";

      lines.push(
        [
          `${label}${badge}`,
          area.text(floorFt2),
          wallCell(extWallFt2, wwrPct),
          load.text(loads.coolingSensibleBtuh),
          load.text(loads.coolingLatentBtuh),
          load.text(loads.coolingTotalBtuh),
          ...(metric ? [] : [fmtFixedOrDash(tons, 2)]),
          load.text(loads.heatingTotalBtuh),
          `${air.text(loads.supplyCfm)}${loads.supplyOutOfDate ? OUT_OF_DATE_MARK : ""}`,
          metric ? coolingDensityText(loads.coolingTotalBtuh, floorFt2) : fmtIntOrDash(ft2PerTon),
        ].join(" | "),
      );
    }
  }

  const totalWwrPct = totalExtWallFt2 > 1e-6 ? (totalWindowFt2 / totalExtWallFt2) * 100 : 0;
  const totalTons = anyCool ? convert(totalCoolBtuh, "Btu/h", "ton_r") : null;
  const totalFt2PerTon = totalTons !== null && totalTons > 1e-6 ? coolingFloorFt2 / totalTons : null;

  lines.push(
    [
      "TOTAL / SUMMARY",
      area.text(totalFloorFt2),
      wallCell(totalExtWallFt2, totalWwrPct),
      load.text(anySens ? totalSensBtuh : null),
      load.text(anyLat ? totalLatBtuh : null),
      load.text(anyCool ? totalCoolBtuh : null),
      ...(metric ? [] : [fmtFixedOrDash(totalTons, 2)]),
      load.text(anyHeat ? totalHeatBtuh : null),
      `${air.text(suppliedRooms > 0 ? totalSupplyCfm : null)}${supplyOutOfDate > 0 ? OUT_OF_DATE_MARK : ""}`,
      metric ? coolingDensityText(anyCool ? totalCoolBtuh : null, coolingFloorFt2) : fmtIntOrDash(totalFt2PerTon),
    ].join(" | "),
  );

  if (duplicateRooms) lines.push(`CAN'T CHECK: reconcile duplicate room load records. Omitted rooms: ${duplicateRooms}.`);
  if (cooledRooms > 0 && cooledRooms < spaces.length) {
    lines.push(`Cooling totals and intensity cover ${cooledRooms} of ${spaces.length} rooms with saved loads (${area.text(coolingFloorFt2)} ${area.symbol}).`);
  }
  if (spaces.length > shown.length) {
    lines.push(`… and ${spaces.length - shown.length} more spaces omitted from sheet summary.`);
  }

  if (anyCool || anyHeat || suppliedRooms > 0) {
    const parts: string[] = [];
    if (anyCool && totalTons !== null) parts.push(metric ? `Cooling ${load.text(totalCoolBtuh)} ${load.symbol}` : `Cooling ${fmtInt(totalCoolBtuh)} Btu/h (${fmtFixed(totalTons, 2)} tons)`);
    if (anyHeat) parts.push(`Heating ${load.text(totalHeatBtuh)} ${load.symbol}`);
    if (suppliedRooms > 0) parts.push(`Supply ${air.text(totalSupplyCfm)} ${air.symbol}${supplyOutOfDate > 0 ? OUT_OF_DATE_MARK : ""}`);
    parts.push(`Volume ${vol.text(totalVolumeFt3)} ${vol.symbol}`);
    lines.push(`Result: ${parts.join(" · ")}`);
  } else {
    lines.push("Result: No thermal load_point calculations recorded on spaces in this scope yet.");
  }

  if (supplyOutOfDate > 0) {
    lines.push(`CAN'T CHECK: * ${outOfDateAirflowMessage(supplyOutOfDate, suppliedRooms)}`);
  }
  if (airflowBases.length > 0) {
    const cooling = deltaRange(model, airflowBases.map((b) => b.coolingSupplyDeltaTC));
    const heating = deltaRange(model, airflowBases.map((b) => b.heatingSupplyDeltaTC));
    lines.push(
      `Calculated supply airflow: from room loads with a minimum ventilation flow. Assumes supply air ${cooling} below the room in cooling and ${heating} above it in heating. Verify outdoor air delivery and treatment.`,
    );
  }
  lines.push(formatSiteLine(model));
  if (nonConvexSpaces.length > 0) {
    lines.push(
      `Non-convex space alert [NC]: ${nonConvexSpaces.join(", ")} — review radiant/solar zone split prior to energy simulation.`,
    );
  }
  lines.push(
    `Reference: 3D analytical space boundaries (watertight ${watertightCount}/${spaces.length}) and space calc load_points.`,
  );

  return {
    text: lines.join("\n"),
    unresolved: anyCool || anyHeat || suppliedRooms > 0 ? (supplyOutOfDate > 0 || duplicateRooms > 0 ? ["hvac_loads.supply_airflow"] : []) : ["hvac_loads"],
    dependsOn: [...deps].sort(),
  };
}

// ------------------------------------------------------------------ Psychrometric & Coil Table

/** A model can contain several systems. Match the loaded leaf rooms to one whole unit. */
function selectPrimaryHvacUnit(elements: Elements, loaded: ReadonlyMap<ElementId, SpaceThermalLoads>, deps: Set<ElementId>): PartInstance | null {
  const leaves = leafSpaceIndex(elements);
  const served = new Map<ElementId, Set<ElementId>>();
  for (const zone of elementsOfKind(elements, "zone")) {
    if (!zone.servedBy || !THERMAL_ZONE_PURPOSES.has(zone.purpose)) continue;
    deps.add(zone.id);
    const rooms = served.get(zone.servedBy) ?? new Set<ElementId>();
    for (const space of spacesOfZone(elements, zone.id)) {
      for (const id of leaves(space.id)) rooms.add(id);
    }
    served.set(zone.servedBy, rooms);
  }
  // A second unit serving even one of these rooms makes the assignment ambiguous.
  const matches = [...served].filter(([, rooms]) => [...rooms].some((id) => loaded.has(id)));
  const match = matches[0];
  if (matches.length !== 1 || !match) return null;
  const [unitId, rooms] = match;
  if (rooms.size !== loaded.size || ![...rooms].every((id) => loaded.has(id))) return null;
  const unit = elements[unitId];
  return unit?.kind === "part" ? unit : null;
}

function stateFromDesignCondition(
  dc: SiteDesignCondition,
  barometricPressurePa: number,
): { readonly state: PsychrometricState; readonly assumedRh: boolean } {
  if (dc.wetBulbC !== undefined) {
    return {
      state: psychrometricState({ dryBulbC: dc.dryBulbC, wetBulbC: dc.wetBulbC, barometricPressurePa }),
      assumedRh: false,
    };
  }
  if (dc.enthalpyKJPerKg !== undefined) {
    return {
      state: psychrometricState({
        dryBulbC: dc.dryBulbC,
        enthalpyKJPerKg: dc.enthalpyKJPerKg,
        barometricPressurePa,
      }),
      assumedRh: false,
    };
  }
  if (dc.dewPointC !== undefined) {
    return {
      state: psychrometricState({ dryBulbC: dc.dryBulbC, dewPointC: dc.dewPointC, barometricPressurePa }),
      assumedRh: false,
    };
  }
  if (dc.relativeHumidity !== undefined) {
    return {
      state: psychrometricState({
        dryBulbC: dc.dryBulbC,
        relativeHumidity: dc.relativeHumidity,
        barometricPressurePa,
      }),
      assumedRh: false,
    };
  }
  return {
    state: psychrometricState({
      dryBulbC: dc.dryBulbC,
      relativeHumidity: DEFAULT_REFERENCE_RH,
      barometricPressurePa,
    }),
    assumedRh: true,
  };
}

function formatPsychStateRow(metric: boolean, pointLabel: string, basisLabel: string, state: PsychrometricState): string {
  // SI moist-air enthalpy uses the 0 °C datum. Converting Btu/lb directly
  // would carry over the IP 0 °F datum and overstate every absolute value.
  if (metric) {
    return [
      pointLabel,
      basisLabel,
      fmtFixed(state.dryBulbC, 1),
      fmtFixed(state.wetBulbC, 1),
      fmtFixed(state.dewPointC, 1),
      fmtFixed(convert(state.humidityRatioKgPerKg, "kg/kg", "g/kg"), 2),
      fmtFixed(state.enthalpyKJPerKg, 1),
    ].join(" | ");
  }
  const dbF = convert(state.dryBulbC, "degC", "degF");
  const wbF = convert(state.wetBulbC, "degC", "degF");
  const dpF = convert(state.dewPointC, "degC", "degF");
  const wGrLb = convert(state.humidityRatioKgPerKg, "kg/kg", "gr/lb");
  const hBtuLb = enthalpyBtuPerLbFromSI(state.dryBulbC, state.humidityRatioKgPerKg);
  return [
    pointLabel,
    basisLabel,
    fmtFixed(dbF, 1),
    fmtFixed(wbF, 1),
    fmtFixed(dpF, 1),
    fmtFixed(wGrLb, 1),
    fmtFixed(hBtuLb, 1),
  ].join(" | ");
}

/**
 * Each zone's Vpz at the room-sum scenario. Missing or overlapping zones
 * invalidate that scenario. A fallback to terminal or unit flow would mix
 * different operating points in the same intake calculation.
 */
function buildZoneAirflowsFromSpaceLoads(
  elements: Elements,
  unitId: ElementId,
  loads: ReadonlyMap<ElementId, SpaceThermalLoads>,
): Record<string, number> | null {
  const out: Record<string, number> = {};
  const counted = new Set<ElementId>();
  const leaves = leafSpaceIndex(elements);
  for (const z of zonesServedBy(elements, unitId)) {
    const ids = new Set(spacesOfZone(elements, z.id).flatMap((space) => leaves(space.id)));
    let zoneCfm = 0;
    for (const id of ids) {
      const room = loads.get(id);
      if (counted.has(id) || !room || room.supplyOutOfDate || room.supplyCfm === null || room.supplyCfm <= 0) return null;
      counted.add(id);
      zoneCfm += room.supplyCfm;
    }
    if (zoneCfm <= 0) return null;
    out[z.id] = zoneCfm;
  }
  return counted.size === loads.size ? out : null;
}

const PSYCH_STATE_HEADER = [
  "State Point",
  "Basis / Condition",
  "DB (°F)",
  "WB (°F)",
  "DP (°F)",
  "W (gr/lb)",
  "h (Btu/lb)",
].join(" | ");

/**
 * Renders the live Psychrometric Design Conditions, Cooling Coil, and ASHRAE 62.1
 * Multi-Zone Ventilation schedule block at the model's ISA site barometric pressure.
 */
export function renderPsychrometricCoilTable(
  model: BlockTableModel,
  scope: ThermalTableScope = { kind: "model" },
): RenderedBlock {
  const fullModel = asFullModel(model);
  const elements = fullModel.elements;
  const site = siteOf(model);
  const baroPa = siteBarometricPressurePa(site);
  const designConditions = site.designConditions ?? [];

  const deps = new Set<ElementId>();
  const unresolved: string[] = [];

  if (elements[SITE_ID]?.kind === "site") deps.add(asElementId(SITE_ID));
  if (scope.kind === "level") deps.add(scope.levelId);
  if (scope.kind === "zone") deps.add(scope.zoneId);

  const summerDbCond =
    designConditions.find((c) => c.basis === "cooling_dry_bulb") ??
    designConditions.find((c) => c.season === "summer" && c.wetBulbC !== undefined) ??
    designConditions.find((c) => c.season === "summer") ??
    null;

  const doasEnthCond =
    designConditions.find((c) => c.basis === "peak_enthalpy" || c.basis === "peak_dew_point") ??
    designConditions.find((c) => c.id !== summerDbCond?.id && c.season === "summer" && c.enthalpyKJPerKg !== undefined) ??
    null;

  const winterCond =
    designConditions.find((c) => c.basis === "heating_dry_bulb") ??
    designConditions.find((c) => c.season === "winter") ??
    null;

  if (!summerDbCond) {
    unresolved.push("site.designConditions");
    return {
      text: [
        "No summer design-day condition set on Site yet. Run set_site_location with designConditions to evaluate psychrometric states and cooling coil loads.",
        formatSiteLine(model),
      ].join("\n"),
      unresolved,
      dependsOn: [...deps].sort(),
    };
  }

  const oaSummer = stateFromDesignCondition(summerDbCond, baroPa);
  const oaDoas = doasEnthCond ? stateFromDesignCondition(doasEnthCond, baroPa) : null;
  const oaWinter = winterCond ? stateFromDesignCondition(winterCond, baroPa) : null;

  const raState = psychrometricState({
    dryBulbC: convert(INDOOR_COOLING_DB_F, "degF", "degC"),
    relativeHumidity: INDOOR_COOLING_RH,
    barometricPressurePa: baroPa,
  });
  const laState = psychrometricState({
    dryBulbC: convert(LEAVING_COIL_DB_F, "degF", "degC"),
    relativeHumidity: LEAVING_COIL_RH,
    barometricPressurePa: baroPa,
  });

  // Collect space peak thermal loads in scope
  const { spaces } = scopedSpaceBoundaries(fullModel, scope);
  const allLoads = elementsOfKind(elements, "load_point");
  const loaded = new Map<ElementId, SpaceThermalLoads>();
  let spaceSupplyCfm = 0;
  let suppliedRooms = 0;
  let supplyOutOfDate = 0;

  for (const b of spaces) {
    deps.add(b.spaceId);
    const l = readSpaceThermalLoads(allLoads, b.spaceId);
    for (const lpId of l.loadPointIds) deps.add(lpId);
    if (l.loadPointIds.length) loaded.set(b.spaceId, l);
    if (l.supplyCfm !== null && l.supplyCfm > 0) {
      spaceSupplyCfm += l.supplyCfm;
      suppliedRooms += 1;
      if (l.supplyOutOfDate) supplyOutOfDate += 1;
    }
  }

  // Primary HVAC equipment + ASHRAE 62.1 Multi-Zone evaluation
  const unit = selectPrimaryHvacUnit(elements, loaded, deps);
  const incomplete = suppliedRooms !== loaded.size;
  const roomAirflowsKnown = !!unit && !incomplete && supplyOutOfDate === 0;
  const unitMark = unit?.mark || unit?.id || "RTU";
  const scheduled = unit ? scheduledUnitAirflows(elements, unit) : null;
  const supply = scheduled?.supplyCfm ?? null;
  const outdoor = scheduled?.outdoorCfm ?? null;
  const minimum = scheduled?.minimumOutdoorCfm ?? null;

  let multiZone: MultiZoneVentilationResult | null = null;
  if (unit) {
    deps.add(unit.id);
    deps.add(unit.typeId);
    const served = zonesServedBy(elements, unit.id);
    for (const z of served) {
      deps.add(z.id);
      for (const sp of spacesOfZone(elements, z.id)) deps.add(sp.id);
    }
    if (served.length > 0 && roomAirflowsKnown) {
      const zoneAirflows = buildZoneAirflowsFromSpaceLoads(elements, unit.id, loaded);
      if (zoneAirflows) {
        multiZone = evaluateMultiZoneSystemFromModel(elements, unit.id, {
          standard: "ashrae_62_1",
          method: "appendix_a",
          zoneAirflows,
        });
      }
    }
  }

  // A sum of room peaks can illustrate a mixing process, never establish the
  // coincident load on the equipment. Do not invent, substitute or clip OA.
  const aboveScheduled = roomAirflowsKnown && supply !== null && supply > 0 && spaceSupplyCfm > supply + 1e-6;
  const scenario = roomAirflowsKnown && supply !== null && supply > 0 &&
    outdoor !== null && outdoor >= 0 && outdoor <= supply && outdoor <= spaceSupplyCfm &&
    (minimum === null || (minimum >= 0 && outdoor >= minimum))
    ? { supply: spaceSupplyCfm, outdoor }
    : null;

  const unitOf = tableUnits(model);
  const power = unitOf("Btu/h", "thermal_power", 0, 2);
  const air = unitOf("cfm", "flow_air", 0);
  const condensate = unitOf("lb/h", "mass_flow", 1);
  const metric = !power.same;
  const flow = (cfm: number): string => `${air.text(cfm)} ${air.symbol}`;
  const temperature = (state: PsychrometricState, degF: number): string =>
    metric ? `${fmtFixed(state.dryBulbC, 1)}°C` : `${degF}°F`;
  const lines = [metric
    ? "State Point | Basis / Condition | DB (°C) | WB (°C) | DP (°C) | W (g/kg) | h (kJ/kg)"
    : PSYCH_STATE_HEADER];
  const stateRow = (label: string, basis: string, state: PsychrometricState): void => {
    lines.push(formatPsychStateRow(metric, label, basis, state));
  };
  const outdoorBasis = (condition: SiteDesignCondition, assumedRh: boolean): string =>
    assumedRh ? `${condition.label} (${DEFAULT_REFERENCE_RH * 100}% RH assumed)` : condition.label;
  stateRow("OA — Summer DB (RTU)", outdoorBasis(summerDbCond, oaSummer.assumedRh), oaSummer.state);
  if (oaDoas && doasEnthCond) {
    const basis = doasEnthCond.basis === "peak_enthalpy" ? "Peak Enthalpy" : "Alternate";
    stateRow(`OA — ${basis} (DOAS)`, outdoorBasis(doasEnthCond, oaDoas.assumedRh), oaDoas.state);
  }
  if (oaWinter && winterCond) stateRow("OA — Winter Heating", outdoorBasis(winterCond, oaWinter.assumedRh), oaWinter.state);
  stateRow("RA — Indoor Return", `${temperature(raState, INDOOR_COOLING_DB_F)} / ${INDOOR_COOLING_RH * 100}% RH assumed`, raState);
  const mixed = scenario && mixAir([
    { state: oaSummer.state, airflowM3PerS: convert(scenario.outdoor, "cfm", "m3/s") },
    { state: raState, airflowM3PerS: convert(scenario.supply - scenario.outdoor, "cfm", "m3/s") },
  ]);
  if (scenario && mixed) {
    const oaPct = scenario.outdoor / scenario.supply * 100;
    stateRow("MA — Mixed Air", `${fmtFixed(oaPct, 0)}% OA (${flow(scenario.outdoor)}) / ${fmtFixed(100 - oaPct, 0)}% RA`, mixed.state);
  }
  stateRow("LA — Leaving Coil", `${temperature(laState, LEAVING_COIL_DB_F)} / ${Math.round(LEAVING_COIL_RH * 100)}% RH assumed`, laState);

  lines.push("Section: HYPOTHETICAL COIL • RETURN + RAW OUTDOOR AIR • NO RECOVERY");
  lines.push("Scenario | Value | Unit | Assumptions");
  if (unit) {
    lines.push(`${unitMark} Room sum / Scheduled | ${air.text(roomAirflowsKnown ? spaceSupplyCfm : null)} / ${air.text(supply !== null && supply > 0 ? supply : null)} | ${air.symbol} | Room peaks may occur at different hours`);
  }
  if (scenario && mixed) {
    const coil = coilProcess(mixed.state, laState, convert(scenario.supply, "cfm", "m3/s"));
    // Positive loads remove heat. Do not turn humidification or heating into
    // an apparent cooling load by taking the absolute value.
    const coilSensBtuh = -convert(coil.sensibleWatts, "W", "Btu/h");
    const coilLatBtuh = -convert(coil.latentWatts, "W", "Btu/h");
    const coilTotBtuh = -convert(coil.totalWatts, "W", "Btu/h");
    const coilTons = convert(coilTotBtuh, "Btu/h", "ton_r");
    const condensateLbHr = convert(coil.condensateKgPerS, "kg/s", "lb/h");
    lines.push(
      `Coil Sensible Load | ${power.text(coilSensBtuh)} | ${power.symbol} | MA→LA @ ${flow(scenario.supply)} (SHR ${fmtFixed(coil.sensibleHeatRatio, 2)})`,
      `Coil Latent Load | ${power.text(coilLatBtuh)} | ${power.symbol} | Condensate ${condensate.text(condensateLbHr)} ${condensate.symbol}`,
    );
    const coilBasis = metric
      ? `${fmtFixed(coil.dryAirMassFlowKgPerS, 3)} kg/s × ${fmtFixed(coil.entering.enthalpyKJPerKg - coil.leaving.enthalpyKJPerKg, 2)} kJ/kg`
      : `${fmtFixed(coilTons, 2)} tons (1.08→${fmtFixed(coil.sensibleFactorIp, 2)}, 4.5→${fmtFixed(coil.totalFactorIp, 2)})`;
    lines.push(`Coil Total Load | ${power.text(coilTotBtuh)} | ${power.symbol} | ${coilBasis}`);

    if (oaDoas && scenario.outdoor > 0) {
      const doas = coilProcess(oaDoas.state, laState, convert(scenario.outdoor, "cfm", "m3/s"));
      lines.push(
        `DOAS alternate | ${power.text(-convert(doas.totalWatts, "W", "Btu/h"))} | ${power.symbol} | ${flow(scenario.outdoor)} OA only • Do not add to coil`,
      );
    }
  } else {
    lines.push(`Coil Total Load | — | ${power.symbol} | ${roomAirflowsKnown ? "Verify scheduled supply and outdoor air" : "Needs current room airflows"}`);
  }

  if (multiZone && multiZone.ev !== null && multiZone.votCfm !== null) {
    const critLabel = multiZone.criticalZoneName ?? "Single zone";
    lines.push(
      `ASHRAE 62.1 Multi-Zone Ev | ${fmtFixed(multiZone.ev, 3)} | — | Critical: ${critLabel} (Xs = ${multiZone.xs !== null ? fmtFixed(multiZone.xs, 3) : "—"})`,
      `Vot / Scheduled OA | ${air.text(multiZone.votCfm)} / ${air.text(scenario?.outdoor ?? null)} | ${air.symbol} | Vou = ${flow(multiZone.vouCfm)}, Vps = ${flow(multiZone.vpsCfm)}`,
    );
  } else if (roomAirflowsKnown) {
    unresolved.push("multi_zone_ventilation");
    lines.push("ASHRAE 62.1 Multi-Zone Ev | — | — | Verify zone airflows and outdoor air rates");
  }
  lines.push("Reference: Positive loads remove heat. Verify coincident airflows and product data before sizing. No capacity or compliance verdict.");
  if (!scenario || aboveScheduled) {
    unresolved.push("hvac_loads.supply_airflow");
    if (!unit) {
      lines.push("CAN'T CHECK: match the loaded rooms to all rooms served by one unit.");
    } else if (incomplete) {
      lines.push("CAN'T CHECK: each served room needs one current supply airflow. Check missing or duplicate load records.");
    } else if (supplyOutOfDate > 0) {
      lines.push(`CAN'T CHECK: the coil load or intake. ${outOfDateAirflowMessage(supplyOutOfDate, suppliedRooms)}`);
    } else if (!scenario) {
      lines.push("CAN'T CHECK: enter scheduled supply and outdoor air. Verify outdoor air against its minimum and both supply flows.");
    } else {
      lines.push(`CAN'T CHECK: room airflow exceeds ${unitMark} scheduled supply. Verify coincident airflow before using the intake comparison.`);
    }
  }
  lines.push(formatSiteLine(model));
  if (metric) lines.push("Reference: Moist-air enthalpy in kJ/kg of dry air, ASHRAE SI datum at 0 °C.");
  lines.push(
    "Reference: ASHRAE Fundamentals Ch. 1 (Hyland–Wexler) moist-air psychrometrics at ISA site pressure; ASHRAE 62.1-2019 Normative Appendix A multi-zone Ev.",
  );

  return {
    text: lines.join("\n"),
    unresolved,
    dependsOn: [...deps].sort(),
  };
}

// ------------------------------------------------------------------ BlockTableDef exports

export const hvacLoadsTableDef: BlockTableDef = {
  kind: HVAC_LOADS_TABLE_KIND,
  title: HVAC_LOADS_TABLE_TITLE,
  editableSchedule: {
    matchNames: ["Space Thermal Loads Schedule"],
    label: "Space Thermal Loads Schedule",
  },
  render(model, table) {
    const scope: ThermalTableScope = "scope" in table ? table.scope : { kind: "model" };
    return renderHvacLoadsTable(model, scope);
  },
};

export const psychrometricCoilTableDef: BlockTableDef = {
  kind: PSYCHROMETRIC_COIL_TABLE_KIND,
  title: PSYCHROMETRIC_COIL_TABLE_TITLE,
  render(model, table) {
    const scope: ThermalTableScope = "scope" in table ? table.scope : { kind: "model" };
    return renderPsychrometricCoilTable(model, scope);
  },
};

export const THERMAL_BLOCK_TABLES: readonly BlockTableDef[] = [
  hvacLoadsTableDef,
  psychrometricCoilTableDef,
];
