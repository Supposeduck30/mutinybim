// SPDX-License-Identifier: Apache-2.0

import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility meters with more than one reporting frequency", () => {
  it("reads monthly electricity and gas independently of column order and units", () => {
    const headers = [
      "Electricity:Facility [J](Hourly)",
      "Electricity:Facility [kWh](Monthly)",
      "NaturalGas:Facility [kWh](Daily)",
      "NaturalGas:Facility [J](Monthly)",
    ];
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0]]) {
      const row = (label: string, values: string[]) => [label, ...order.map((i) => values[i])].join(",");
      const meterCsv = [
        row("Date/Time", headers),
        row("07/21 24:00:00", ["999", "888", "777", "666"]),
        row("January", ["", "10", "", "10800000"]),
      ].join("\n");
      const report = parseAnnualEnergyResults({ meterCsv }, 100);
      expect(report.monthlyKwh[0]).toBe(13);
      expect(report.monthlyKwh[6]).toBe(0);
      expect(report.endUses.electricityTotalKwh).toBe(10);
      expect(report.endUses.fuelTotalKwh).toBe(3);
    }
  });

  it("keeps daily district readings out of the monthly totals", () => {
    const meterCsv = [
      "Date/Time,DistrictCooling:Facility [kWh](Daily),DistrictCooling:Facility [kWh](Monthly),DistrictHeatingWater:Facility [kWh](Monthly)",
      "01/31,5,30,12",
    ].join("\n");
    expect(parseAnnualEnergyResults({ meterCsv }, 100).monthlyKwh[0]).toBe(42);
  });

  it("still sums daily values when there is no monthly column", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Daily)\n01/01,5\n01/02,7";
    expect(parseAnnualEnergyResults({ meterCsv }, 100).monthlyKwh[0]).toBe(12);
  });

  it("still accepts a facility meter without a frequency label", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh]\nFebruary,25";
    expect(parseAnnualEnergyResults(meterCsv, 100).monthlyKwh[1]).toBe(25);
  });
});
