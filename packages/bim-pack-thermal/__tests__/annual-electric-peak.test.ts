// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual facility peak electric demand", () => {
  it("does not turn monthly electricity or gas into a measured peak", () => {
    const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
    for (const gas of [0, 6570]) {
      const meterCsv = [
        "Date/Time,Electricity:Facility [kWh](Monthly),NaturalGas:Facility [kWh](Monthly)",
        ...months.map((month) => `${month},730,${gas}`),
      ].join("\n");
      const report = parseAnnualEnergyResults({ meterCsv }, 100);
      expect(report.endUses.electricityTotalKwh).toBe(8760);
      expect(report.totalSiteKwh).toBe((730 + gas) * 12);
      expect(report.peakDemandKw).toBeNull();
      expect(report.warnings.join(" ")).toContain("peak electric demand");
    }
    expect(parseAnnualEnergyResults({ totalSiteKwh: 10000 }, 100).peakDemandKw).toBeNull();
  });

  it("preserves an explicit zero, including when a monthly table also reports demand", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,10";
    const summaryJson = { peakDemandKw: 0, totalSiteKwh: 5000 };
    expect(parseAnnualEnergyResults({ summaryJson, tabularCsv }, 100).peakDemandKw).toBe(0);
    expect(parseAnnualEnergyResults({ peakElectricDemandKw: 42.5 }, 100).peakDemandKw).toBe(42.5);
  });

  it("takes the highest electric power across months, converting W and excluding other fuels and energy", () => {
    const tabularCsv = [
      "Energy Meters",
      ",Month,Electricity Peak Demand [W],Natural Gas Peak Demand [kW],Electricity Peak [kWh],Fans:Electricity Peak Demand [kW]",
      ",January,12500,95,600,80",
      ",February,16000,85,800,30",
      ",March,7000,200,500,14",
    ].join("\n");
    expect(parseAnnualEnergyResults({ tabularCsv }, 100).peakDemandKw).toBe(16);
    const power = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,18.75";
    expect(parseAnnualEnergyResults({ tabularCsv: power }, 100).peakDemandKw).toBe(18.75);
    const gas = "Monthly Natural Gas\n,Month,Peak Demand [kW]\n,January,99";
    expect(parseAnnualEnergyResults({ tabularCsv: gas }, 100).peakDemandKw).toBeNull();
  });

  it("skips damaged peak values and accepts a valid tabular zero", () => {
    const tabularCsv = "Monthly Electricity\n,Month,Peak Demand [kW]\n,January,invalid\n,February,0";
    for (const peakDemandKw of ["", -1, "invalid", Number.POSITIVE_INFINITY]) {
      expect(parseAnnualEnergyResults({ peakDemandKw }, 100).peakDemandKw).toBeNull();
      expect(parseAnnualEnergyResults({ summaryJson: { peakDemandKw }, tabularCsv }, 100).peakDemandKw).toBe(0);
    }
  });
});
