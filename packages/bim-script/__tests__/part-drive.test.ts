/** @jest-environment node */
import { PARTS_BEHAVIORS_FEATURE, PARTS_INTERACTIONS_FEATURE, partTypeIssues, partTypeProtocolFeatures } from "@permitzip/bim-kernel";
import { PartBuildError, parts } from "../src/kit-parts";
import { units } from "../src";

const { mm } = units;

function lift() {
  const b = parts.part("Lift table", { type: "1500 raised", category: "generic" });
  b.instanceParam("raise", { label: "Height raised", kind: "length", min: 0, max: 1500, default: 0 });
  b.box({ length: mm(800), width: mm(1600), height: mm(500) }, { base: mm(130), id: "base" });
  b.box({ length: mm(800), width: mm(1600), height: mm(80) }, { base: mm(650), id: "deck" });
  return b.mechanism({
    bodies: [{ id: "deck", name: "Deck", features: ["deck"] }],
    joints: [{ kind: "prismatic", id: "lift", name: "Lift", parent: "ground", child: "deck", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "raise" } }],
    closures: [],
  });
}

const how = { name: "Lift table", seat: { y: units.ft(-2), z: mm(900) }, topSpeed: units.ft(5), acceleration: mm(1200), turnDegPerSec: 60 };

describe("PartBuilder.drive", () => {
  it("stores a part to drive in millimetres, whatever units the script used", () => {
    const def = lift().drive({ ...how, turnsInPlace: true, controls: [{ name: "Deck", param: "raise", perSecond: units.ft(1), keys: ["U", "J"] }] }).build();
    expect(def.behaviors).toEqual([{
      kind: "drive", name: "Lift table", seat: { x: 0, y: -609.6, z: 900 }, topSpeedMmPerSec: 1524, accelerationMmPerSec2: 1200, turnDegPerSec: 60, turnsInPlace: true,
      controls: [{ name: "Deck", param: "raise", perSecond: 304.8, keys: ["U", "J"] }],
    }]);
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_BEHAVIORS_FEATURE);
    expect(partTypeProtocolFeatures(def)).not.toContain(PARTS_INTERACTIONS_FEATURE);
    expect(lift().build()).not.toHaveProperty("behaviors");
  });

  it("refuses a speed set by a parameter, and a control the part doesn't have", () => {
    expect(() => lift().drive({ ...how, topSpeed: { param: "raise" } })).toThrow(PartBuildError);
    expect(() => lift().drive({ ...how, controls: [{ name: "Boom", param: "boom", perSecond: 1 }] }).build()).toThrow(/Boom moves boom/);
  });

  it("keeps what an add-on's behaviour says beside its own, one of each kind", () => {
    const def = lift().drive(how).behavior({ kind: "acme.radio", station: "A" }).behavior({ kind: "acme.radio", station: "B" }).drive({ ...how, name: "Table" }).build();
    expect(def.behaviors).toEqual([expect.objectContaining({ kind: "drive", name: "Table" }), { kind: "acme.radio", station: "B" }]);
    expect(partTypeIssues(def)).toEqual([]);
  });
});
