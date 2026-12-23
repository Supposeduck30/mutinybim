// SPDX-License-Identifier: Apache-2.0

import { payloadDigest, utf8Bytes, type ModelState } from "@permitzip/bim-kernel";
import type { EpJsonCompileResult } from "../epjson/compiler";
import { computeThermalInputFingerprint } from "./types";

/** The epJSON describes the station, but the worker receives hourly weather separately. */
export function workerInputFingerprint(
  model: ModelState,
  compiled: EpJsonCompileResult,
  engine: string,
  epwText: string | undefined,
): string {
  return computeThermalInputFingerprint(model, compiled.watchedElementIds, {
    engine,
    epJsonDigest: compiled.digest,
    ...(epwText !== undefined ? { epwDigest: payloadDigest(utf8Bytes(epwText)) } : {}),
  });
}
