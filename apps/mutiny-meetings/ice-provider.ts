import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { httpsOrigin } from "./security.ts";

const maxTTL = 7200;
const timeoutMs = 2000;
const iceUrl = z
  .string()
  .max(512)
  .regex(/^(stun|stuns|turn|turns):[^\s@]+$/);
const server = z.object({
  urls: z.union([iceUrl, z.array(iceUrl).min(1).max(8)]),
  username: z.string().max(256).optional(),
  credential: z.string().max(1024).optional(),
});
const servers = z.array(server).max(8);
const cloudflareServer = server.refine(({ urls, username, credential }) =>
  [urls].flat().every((url) => /^stuns?:/.test(url) || Boolean(username && credential)),
);
const cloudflareAnswer = z.object({
  iceServers: z.union([z.array(cloudflareServer).min(1).max(8), cloudflareServer]),
});
type IceProvider = (expires: number) => Promise<RTCIceServer[]>;

function configuredServers(json: string): RTCIceServer[] {
  try {
    return servers.parse(JSON.parse(json));
  } catch {
    throw new Error("MEETINGS_ICE_SERVERS must be a JSON list of STUN or TURN server settings.");
  }
}

function stunOnly(list: RTCIceServer[]): RTCIceServer[] {
  return list.flatMap(({ urls }) => {
    const stun = [urls].flat().filter((url) => /^stuns?:/.test(url));
    return stun.length ? [{ urls: stun }] : [];
  });
}

async function readAnswer(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 64 * 1024) return;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const answer = cloudflareAnswer.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (answer.success) return [answer.data.iceServers].flat();
}

export function iceProvider(env: NodeJS.ProcessEnv, send = fetch): IceProvider {
  const configured = configuredServers(env.MEETINGS_ICE_SERVERS ?? "[]");
  const stun = stunOnly(configured);
  const hasStatic = configured.some((s) => s.username !== undefined || s.credential !== undefined);
  if (env.MEETINGS_ORIGIN && hasStatic)
    console.warn("Ignoring static ICE credentials in public mode. Configure short-lived TURN access.");

  const key = env.MEETINGS_CF_TURN_KEY_ID;
  const token = env.MEETINGS_CF_TURN_API_TOKEN;
  const origin = env.MEETINGS_CF_TURN_API_ORIGIN;
  const secret = env.MEETINGS_TURN_SHARED_SECRET;
  const urls = env.MEETINGS_TURN_URLS;
  if (key || token || origin || env.MEETINGS_CF_TURN_TTL_SECONDS) {
    if (secret || urls) throw new Error("Choose one TURN provider.");
    if (!key || !/^[\w-]+$/.test(key) || !token?.trim() || !origin || origin === env.MEETINGS_ORIGIN)
      throw new Error("Set a separate MEETINGS_CF_TURN_API_ORIGIN, TURN key ID and API token.");
    httpsOrigin(origin, "MEETINGS_CF_TURN_API_ORIGIN");
    const ttl = Number(env.MEETINGS_CF_TURN_TTL_SECONDS ?? maxTTL);
    if (!Number.isSafeInteger(ttl) || ttl < 1)
      throw new Error("MEETINGS_CF_TURN_TTL_SECONDS must be a positive integer.");
    const endpoint = origin + "/v1/turn/keys/" + key + "/credentials/generate-ice-servers";
    return async (expires) => {
      // Reserve the full request deadline for the provider to start its TTL.
      const remaining = Math.floor((expires - Date.now() - timeoutMs) / 1000);
      if (remaining < 1) return stun;
      try {
        const response = await send(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: Math.min(remaining, ttl, maxTTL) }),
        });
        const list = await readAnswer(response);
        if (
          list &&
          !list.some(({ urls, username, credential }) =>
            [urls, username, credential].flat().some((value) => value?.includes(token)),
          )
        )
          return list;
      } catch {
        // Provider errors can contain authorization headers. Never forward or log them.
      }
      return stun;
    };
  }
  if (secret || urls) {
    const parsed = z
      .array(iceUrl)
      .max(8)
      .safeParse(urls?.split(",").map((url) => url.trim()));
    if (!secret?.trim() || !parsed.success || !parsed.data.some((url) => /^turns?:/.test(url)))
      throw new Error("Set MEETINGS_TURN_SHARED_SECRET and MEETINGS_TURN_URLS with a TURN relay.");
    const relay = parsed.data.filter((url) => /^turns?:/.test(url));
    const discovery = stunOnly([{ urls: parsed.data }]);
    return async (expires) => {
      const now = Date.now();
      const expiry = Math.floor(Math.min(expires, now + maxTTL * 1000) / 1000);
      if (expiry <= now / 1000) return discovery;
      const username = expiry + ":" + randomUUID();
      // coturn's use-auth-secret wire format requires HMAC-SHA1.
      const credential = createHmac("sha1", secret).update(username).digest("base64");
      return [...discovery, { urls: relay, username, credential }];
    };
  }
  const fallback = env.MEETINGS_ORIGIN && hasStatic ? stun : configured;
  return async () => fallback;
}
