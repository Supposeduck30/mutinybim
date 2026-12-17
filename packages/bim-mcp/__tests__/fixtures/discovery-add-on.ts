import { z } from "zod";
import { COMMAND_POINT, installModelSetupHost } from "@permitzip/bim-kernel";
import { contribute, definePack } from "@permitzip/bim-kernel/packs";
import { addOnPack } from "../../../bim-script-runner/__tests__/fixtures/opt-in-addon";

// Preload the stdio host's opt-in list without enabling the pack by default.
const type = "optintest_edit";
const pack = definePack(addOnPack.manifest, [
  ...addOnPack.contributions,
  contribute(COMMAND_POINT, [{
    type, schema: z.object({ type: z.literal(type), optintest_marker: z.string() }),
    execute() { throw new Error("Discovery must not run a command"); },
  }]),
]);
installModelSetupHost(() => [pack], { resolveSettingsPins: true });
