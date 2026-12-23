// SPDX-License-Identifier: Apache-2.0
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";

describe("annual unmet setpoint hours", () => {
  it("reports unknown hours when the input has energy readings only", () => {
    const meterCsv = "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,730";
    const report = parseAnnualEnergyResults({ meterCsv }, 100);
    expect(report.unmetHeatingHours).toBeNull();
    expect(report.unmetCoolingHours).toBeNull();
    expect(report.warnings.join(" ")).toContain("unmet heating");
    expect(report.warnings.join(" ")).toContain("unmet cooling");
  });

  it("treats each mode independently and preserves explicitly reported zero hours", () => {
    const report = parseAnnualEnergyResults({ timeSetpointNotMetHeatingHours: "0" }, 100);
    expect(report.unmetHeatingHours).toBe(0);
    expect(report.unmetCoolingHours).toBeNull();
    expect(report.warnings.join(" ")).not.toContain("unmet heating");
    expect(report.warnings.join(" ")).toContain("unmet cooling");
  });

  it("fills gaps from the comfort table without replacing a known zero", () => {
    const tabularCsv = [
      "Comfort and Setpoint Not Met Summary",
      ",Metric,Facility [Hours]",
      ",Time Setpoint Not Met During Occupied Heating,12.5",
      ",Time Setpoint Not Met During Occupied Cooling,8.25",
    ].join("\n");
    const report = parseAnnualEnergyResults({ summaryJson: { unmetHeatingHours: 0, unmetCoolingHours: "" }, tabularCsv }, 100);
    expect(report.unmetHeatingHours).toBe(0);
    expect(report.unmetCoolingHours).toBe(8.3);
    expect(report.warnings.join(" ")).not.toContain("unmet");
  });

  it("keeps missing, damaged and negative hours unknown in JSON and CSV", () => {
    for (const value of ["", "N/A", "-1", "Infinity"]) {
      const tabularCsv = `Time Setpoint Not Met\n,Time Setpoint Not Met During Occupied Heating,${value}\n,Time Setpoint Not Met During Occupied Cooling,0`;
      const report = parseAnnualEnergyResults({ summaryJson: { unmetHeatingHours: value }, tabularCsv }, 100);
      expect(report.unmetHeatingHours).toBeNull();
      expect(report.unmetCoolingHours).toBe(0);
    }
  });
});
