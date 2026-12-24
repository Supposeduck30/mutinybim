import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { iceProvider } from "../ice-provider.ts";

const api = "https://192.0.2.10";
const token = randomUUID();
const cloud = {
  MEETINGS_CF_TURN_API_ORIGIN: api,
  MEETINGS_CF_TURN_KEY_ID: randomUUID(),
  MEETINGS_CF_TURN_API_TOKEN: token,
};
const stun = "stun:192.0.2.1:3478";
const turn = "turn:192.0.2.2:3478?transport=udp";
const tls = "turns:192.0.2.3:5349";
const temporary = { urls: [turn, tls], username: randomUUID(), credential: randomUUID() };

test("Cloudflare POST uses a bounded TTL, strips unknown fields and refuses redirects", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const send: typeof fetch = async (url, init) => {
    calls.push([String(url), init]);
    return Response.json({ iceServers: [{ ...temporary, extra: token }], debug: token });
  };
  const now = Date.now();
  const mint = iceProvider(cloud, send);
  assert.equal(calls.length, 0);
  assert.deepEqual(await mint(now + 10_000_000), [temporary]);
  assert.deepEqual(await mint(now + 40_000), [temporary]);
  await iceProvider({ ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "55" }, send)(now + 90_000);
  await iceProvider({ ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "9999" }, send)(now + 10_000_000);
  assert.deepEqual(await mint(now + 500), []);
  assert.equal(calls.length, 4);
  const [url, init] = calls[0];
  assert.equal(
    url,
    api + "/v1/turn/keys/" + cloud.MEETINGS_CF_TURN_KEY_ID + "/credentials/generate-ice-servers",
  );
  assert.equal(init?.method, "POST");
  assert.equal(init?.redirect, "error");
  assert.ok(init?.signal);
  assert.ok(new Headers(init.headers).get("authorization") === "Bearer " + token);
  const ttls = calls.map(([, request]) => JSON.parse(String(request?.body)).ttl);
  assert.equal(ttls[0], 7200);
  assert.ok(ttls[1] > 0 && ttls[1] <= 38);
  assert.deepEqual(ttls.slice(2), [55, 7200]);
});

test("Cloudflare failures and reflected tokens disclose only credential-free STUN", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  const settings = {
    ...cloud,
    MEETINGS_ICE_SERVERS: JSON.stringify([{ urls: [stun, turn], credential: token }]),
  };
  const failures: Array<typeof fetch> = [
    async () => {
      throw new Error(token);
    },
    async () => new Response(token, { status: 401 }),
    async () => new Response(token),
    async () => Response.json({ iceServers: [{ urls: api }] }),
    async () => Response.json({ iceServers: [{ urls: turn }] }),
    async () => Response.json({ iceServers: [{ ...temporary, username: "echo-" + token }] }),
    async () => Response.json({ iceServers: [temporary], padding: "x".repeat(65536) }),
  ];
  for (const send of failures) {
    const answer = await iceProvider(settings, send)(Date.now() + 60_000);
    assert.deepEqual(answer, [{ urls: [stun] }]);
  }
  for (const spy of [warn, log, error]) assert.equal(spy.mock.callCount(), 0);
});

test("a stalled Cloudflare request is aborted and the meeting can still start", async () => {
  let aborted = false;
  const mint = iceProvider(cloud, async (_, init) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => {
      aborted = true;
    });
    await sleep(5000, undefined, { signal: signal ?? undefined });
    return Response.json({ iceServers: [temporary] });
  });
  assert.deepEqual(await mint(Date.now() + 60_000), []);
  assert.equal(aborted, true);
});

test("coturn signs a unique expiry per join without a network request or shared secret", async () => {
  const secret = randomUUID();
  const mint = iceProvider(
    {
      MEETINGS_TURN_SHARED_SECRET: secret,
      MEETINGS_TURN_URLS: [stun, turn, tls].join(", "),
    },
    async () => assert.fail("unexpected fetch"),
  );
  const expires = Date.now() + 37_000;
  const answer = await mint(expires);
  assert.deepEqual(answer[0], { urls: [stun] });
  assert.deepEqual(answer[1].urls, [turn, tls]);
  const { username, credential } = answer[1];
  assert.ok(username);
  assert.match(username, /^\d+:[\da-f-]{36}$/);
  assert.equal(Number(username.split(":")[0]), Math.floor(expires / 1000));
  assert.equal(credential, createHmac("sha1", secret).update(username).digest("base64"));
  assert.ok(!JSON.stringify(answer).includes(secret));
  assert.notEqual((await mint(expires))[1].username, username);
  const long = await mint(Date.now() + 10_000_000);
  assert.ok(Number(long[1].username?.split(":")[0]) <= Date.now() / 1000 + 7200);
  assert.deepEqual(await mint(Date.now()), [answer[0]]);
});

test("configuration fails closed without reflecting secrets and public static credentials are dropped", async (t) => {
  for (const invalid of [
    { ...cloud, MEETINGS_CF_TURN_KEY_ID: "../" },
    { ...cloud, MEETINGS_CF_TURN_API_ORIGIN: api + "/" + token },
    { ...cloud, MEETINGS_CF_TURN_API_ORIGIN: "http://127.0.0.1" },
    { ...cloud, MEETINGS_CF_TURN_TTL_SECONDS: "0" },
    { ...cloud, MEETINGS_TURN_SHARED_SECRET: token },
    { MEETINGS_TURN_SHARED_SECRET: token },
    { MEETINGS_CF_TURN_API_TOKEN: token },
    { MEETINGS_ICE_SERVERS: token },
  ])
    assert.throws(
      () => iceProvider(invalid),
      (e: Error) => !e.message.includes(token),
    );
  const settings = { MEETINGS_ICE_SERVERS: JSON.stringify([{ urls: stun }, temporary]) };
  assert.deepEqual(await iceProvider(settings)(Date.now() + 60_000), [{ urls: stun }, temporary]);
  const warn = t.mock.method(console, "warn", () => {});
  const mint = iceProvider({ ...settings, MEETINGS_ORIGIN: api });
  assert.deepEqual(await mint(Date.now() + 60_000), [{ urls: [stun] }]);
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(!JSON.stringify(warn.mock.calls).includes(temporary.credential));
});
