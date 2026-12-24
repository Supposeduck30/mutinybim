/** @jest-environment node */
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { modelFileText, parseModelFile } from "../src/model-file";

it("a model file keeps newer settings and add-on pin fields through three saves", () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    packs: [
      { id: "acme", version: "1.2.0", digest: `sha256:${"a".repeat(64)}`, tier: "data", catalogue: "https://packages.example.com" },
      { id: "odd", version: "2.0.0", digest: "blake3:abcdef0123456789", tier: "isolate" },
    ],
    futureSetting: { keep: true },
  };
  const stored = { modelId: "m", revision: 0, elements: {}, connections: [], settings };
  let text = JSON.stringify(stored);
  for (let i = 0; i < 3; i++) {
    text = modelFileText(parseModelFile(text, "m.model.json"));
    expect(JSON.parse(text)).toEqual(stored);
  }
});
