import test from "node:test";
import assert from "node:assert/strict";
import { parseProfile, liveRequest, withDefaultProfiles, removedDefaults, readProfiles, saveProfiles } from "./live.mjs";
import { connectLive, voiceReady } from "./provider.mjs";
const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
test("profile is bounded; spoilers default off", () => {
  assert.throws(() => parseProfile({ title: " " }));
  assert.deepEqual(parseProfile({ title: " Game ", spoilers: "yes" }), { title: "Game", platform: "", notes: "", spoilers: false });
  assert.equal(parseProfile({ title: "a".repeat(200) }).title.length, 100);
});
test("session enables web search through Responses with one-hint default", () => {
  assert.throws(() => liveRequest("bad", { title: "Game" }));
  const r = liveRequest(sdp, { title: "Subnautica 2" });
  assert.equal(r.sdp, sdp);
  assert.match(r.instructions, /one next step/);
  assert.match(r.instructions, /Subnautica 2/);
  assert.match(r.searchInstructions, /web search/);
  assert.match(liveRequest(sdp, { title: "Game", spoilers: true }).instructions, /exact steps/);
});
const env = { HOSTY_APP_ID: "game", HOSTY_APP_SERVICE_TOKEN: "service", HOSTY_CORE_ORIGIN: "http://host.docker.internal:3001" };
const provider = { appId: "studio", installationId: "original", key: "default", implementationId: "billing",
  version: 1, kind: "live", capabilities: ["webrtc"], available: true, url: "http://localhost:5000/api/live/v1" };
test("only Core gets the service token and only Live receives game context", async () => {
  const payload = liveRequest(sdp, { title: "Game" });
  const result = await connectLive(payload, env, async (url, opts) => {
    assert.equal(opts.redirect, "error");
    if (url.port === "3001") {
      assert.equal(opts.headers.authorization, "Bearer service");
      const path = "/api/internal/apps/game/providers/live";
      if (opts.method === "GET") {
        assert.equal(url.pathname + url.search, path + "?named=true");
        return Response.json({ providers: [provider] });
      }
      assert.equal(url.pathname, path + "/token");
      assert.deepEqual(JSON.parse(opts.body), { providerAppId: "studio", key: "default", installationId: "original", implementationId: "billing" });
      return Response.json({ token: "scoped", provider });
    }
    assert.equal(url.href, "http://host.docker.internal:5000/api/live/v1/sessions");
    assert.equal(opts.headers.authorization, "Bearer scoped");
    assert.deepEqual(JSON.parse(opts.body), payload);
    return Response.json({ sdp, private: "ignored" }, { status: 201 });
  });
  assert.deepEqual(result, { status: 201, sdp });
});
test("no vendor fallback on missing permission, offline, ambiguous or switched connection", async () => {
  assert.equal(await voiceReady(env, async () => new Response(null, { status: 403 })), false);
  assert.equal(await voiceReady(env, async () => Response.json({ providers: [provider] })), true);
  for (const providers of [[], [{ ...provider, available: false }], [provider, { ...provider, implementationId: "other", available: false }], [provider]]) {
    let calls = 0;
    const result = await connectLive({}, env, async () => {
      if (++calls === 1) return Response.json({ providers });
      assert.equal(calls, 2);
      return Response.json({ token: "invalidated", provider: { ...provider, installationId: "reinstalled" } });
    });
    assert.equal(result.status, 503);
    assert.equal(calls, providers[0] === provider && providers.length === 1 ? 2 : 1);
  }
});

test("Starfield is a spoiler-safe preset and custom profiles remain unchanged", () => {
  const defaults = withDefaultProfiles([]);
  assert.deepEqual(defaults.map(p => p.title), ["Starfield", "Subnautica 2"]);
  assert.equal(defaults[0].spoilers, false);
  assert.match(liveRequest(sdp, defaults[0]).instructions, /Starfield/);
  const saved = [{ title: "Subnautica 2", notes: "My save" }];
  assert.deepEqual(withDefaultProfiles(saved).map(p => [p.title, p.notes]).slice(0, 1), [["Subnautica 2", "My save"]]);
  assert.equal(withDefaultProfiles(saved).filter(p => p.title === "Subnautica 2").length, 1);
  assert.equal(withDefaultProfiles(saved)[1].title, "Starfield");
});

test("deleted presets stay deleted while other presets still appear", () => {
  assert.deepEqual(withDefaultProfiles([], ["STARFIELD "]).map(p => p.title), ["Subnautica 2"]);
  assert.deepEqual(withDefaultProfiles([], ["starfield", "subnautica 2"]), []);
  assert.deepEqual(withDefaultProfiles([{ title: "Elden Ring" }], ["starfield"]).map(p => p.title), ["Elden Ring", "Subnautica 2"]);
  assert.deepEqual(removedDefaults(["Starfield", "starfield", "Elden Ring", 7, null]), ["starfield"]);
  assert.deepEqual(removedDefaults("starfield"), []);
});

test("duplicate saved titles keep only the first profile", () => {
  const saved = [{ title: "Elden Ring", notes: "first" }, { title: "elden ring", notes: "second" }];
  assert.deepEqual(withDefaultProfiles(saved).filter(p => p.title.toLowerCase() === "elden ring").map(p => p.notes), ["first"]);
});

test("legacy profiles migrate in one write and a quota error leaves the previous snapshot readable", () => {
  const values = new Map([["u", '[{"title":"Test"}]'], ["u:selected","Test"], ["u:removed",'["starfield"]']]);
  let writes = 0;
  const store = () => ({ getItem: key => values.get(key), setItem(key, value) { writes++; values.set(key, value); } });
  const old = readProfiles("u", store);
  assert.deepEqual(old, { profiles: [{ title: "Test" }], selected: "Test", removed: ["starfield"] });
  assert.equal(saveProfiles("u", old.profiles, "Test", old.removed, store), true);
  assert.equal(writes, 1);
  assert.equal(saveProfiles("u", [], "", [], () => ({ setItem() { throw Error("quota"); } })), false);
  assert.deepEqual(readProfiles("u", store), old);
  assert.equal(readProfiles("u2", () => { throw Error("blocked"); }).unavailable, true);
});

test("an unreadable or newer snapshot cannot be replaced with stale legacy profiles", () => {
  for (const raw of ["{", '{"version":3,"profiles":[]}']) {
    const saved = readProfiles("u", () => ({ getItem: key => key === "u:snapshot" ? raw : '[{"title":"old"}]' }));
    assert.equal(saved.unavailable, true);
    assert.deepEqual(saved.profiles, []);
  }
});
