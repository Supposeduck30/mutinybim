// SPDX-License-Identifier: Apache-2.0

import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, organizationOf, withZoneSpaceIds, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, coolingDayGainFraction, evaluateAnalyticalDesignDaySpaces, gainScheduleData, roomGainSchedules, type RoomGainSchedule } from "@permitzip/bim-pack-thermal";

const JULY = { month: 7, day: 21 };
const room = (over: Partial<RoomGainSchedule["schedule"]> = {}): RoomGainSchedule => ({
  key: "office",
  schedule: { id: "office", name: "Office", valueType: "fraction", rules: [{ dayTypes: ["summer_design_day"], periods: [{ untilHour: 7, untilMinute: 30, value: 0 }, { untilHour: 18, value: 1 }, { untilHour: 24, value: 0.25 }] }], ...over },
});

describe("people, lights and equipment on a cooling design day", () => {
  const model = createShowcaseDemoModel();
  type Objects = Record<string, Record<string, Record<string, unknown>>>;

  it("follow the unit that serves the room, in the load calculation and in the export with real units", () => {
    const gains = roomGainSchedules(model);
    expect(gains.bySpace.get(asElementId("sp-104"))?.key).toBe("occ_showcase_office");
    // RTU-81 states no schedule, so its room stays at full all day.
    expect(gains.bySpace.has(asElementId("sp-218"))).toBe(false);
    expect(gains.watchedElementIds).toEqual(expect.arrayContaining(["rtu-1", "zone-thermal-rtu1", "showcase:rtu-design-6t@1"]));
    const [loads, units] = (["ideal_loads", "auto"] as const).map((hvacMode) => {
      const compiled = compileModelToEpJson(model, { hvacMode });
      expect(compiled.watchedElementIds).toEqual(expect.arrayContaining([...gains.watchedElementIds]));
      const doc = compiled.epJson as unknown as Objects;
      const used = [...Object.entries(doc.People!), ...Object.entries(doc.Lights!), ...Object.entries(doc.ElectricEquipment!)].map(([id, o]) => [id, o.number_of_people_schedule_name ?? o.schedule_name]);
      return { used, schedules: Object.entries(doc["Schedule:Compact"]!).filter(([id]) => id.startsWith("InternalGains")) };
    });
    expect(loads).toEqual(units);
    const names = new Map(loads!.used as [string, string][]);
    expect(names.get("People_Zone_104_sp-104")).toBe("InternalGains_occ_showcase_office");
    expect(names.get("People_Zone_218_sp-218")).toBe("InternalGains_DesignDay");
  });

  it("write the unit's hours for the cooling day, none for the heating day and full for the rest", () => {
    expect(gainScheduleData(room()).map((d) => d.field)).toEqual([
      "Through: 12/31", "For: WinterDesignDay", "Until: 24:00", 0,
      "For: SummerDesignDay", "Until: 07:30", 0, "Until: 18:00", 1, "Until: 24:00", 0.25,
      "For: AllOtherDays", "Until: 24:00", 1,
    ]);
    const seasons = gainScheduleData(room({ rules: [
      { throughMonth: 5, throughDay: 31, dayTypes: ["all_days"], periods: [{ untilHour: 24, value: 0.5 }] },
      { dayTypes: ["all_days"], periods: [{ untilHour: 24, value: 1 }] },
    ] })).map((d) => d.field);
    expect(seasons.filter((f) => String(f).startsWith("Through"))).toEqual(["Through: 05/31", "Through: 12/31"]);
    expect(seasons[6]).toBe(0.5);
    expect(gainScheduleData().map((d) => d.field)).not.toContain("For: SummerDesignDay");
  });

  it("stay at full when nothing says otherwise", () => {
    expect(coolingDayGainFraction(undefined, 3, JULY)).toBe(1);
    expect(coolingDayGainFraction(room({ rules: [{ dayTypes: ["winter_design_day"], periods: [{ untilHour: 24, value: 0 }] }] }), 3, JULY)).toBe(1);
    expect([3, 12, 20].map((h) => coolingDayGainFraction(room(), h, JULY))).toEqual([0, 1, 0.25]);
  });

  it("stay at full in a room whose two units keep different hours", () => {
    const zone = model.elements[asElementId("zone-thermal-ba201")]!;
    if (zone.kind !== "zone") throw new Error("expected a zone");
    const shared: ModelState = { ...model, elements: { ...model.elements, [zone.id]: withZoneSpaceIds(zone, [asElementId("sp-104")]) } } as ModelState;
    expect(roomGainSchedules(shared).bySpace.has(asElementId("sp-104"))).toBe(false);
  });

  it("change the built-in calculation by the same rule", () => {
    const { id, entry } = organizationOf(model).operatingScheduleByKey.get("occ_showcase_office")!;
    const el = model.elements[id]!;
    const closed = JSON.parse(JSON.stringify(el).replaceAll(JSON.stringify(entry.schedule.rules), JSON.stringify([{ dayTypes: ["all_days"], periods: [{ untilHour: 24, value: 0 }] }]))) as typeof el;
    expect(closed).not.toEqual(el);
    const at = (m: ModelState, space: string): number => evaluateAnalyticalDesignDaySpaces({ model: m }).spaces.find((s) => s.spaceId === space)!.coolingTotalW;
    const off = { ...model, elements: { ...model.elements, [id]: closed } } as ModelState;
    expect(at(off, "sp-104")).toBeLessThan(at(model, "sp-104"));
    expect(at(off, "sp-218")).toBe(at(model, "sp-218"));
  });
});
