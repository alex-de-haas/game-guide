import test from "node:test";
import assert from "node:assert/strict";
import { parseProfile, liveRequest, connectLive, withDefaultProfiles, removedDefaults, readProfiles, saveProfiles } from "./live.mjs";
const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
test("profile is bounded; spoilers default off", () => {
  assert.throws(() => parseProfile({ title: " " }));
  assert.deepEqual(parseProfile({ title: " Game ", spoilers: "yes" }), { title: "Game", platform: "", notes: "", spoilers: false });
  assert.equal(parseProfile({ title: "a".repeat(200) }).title.length, 100);
});
test("session enables web search through Responses with one-hint default", () => {
  assert.throws(() => liveRequest("bad", { title: "Game" }));
  const r = liveRequest(sdp, { title: "Subnautica 2" });
  assert.equal(r.session.model, "gpt-live-1.1");
  assert.match(r.session.instructions, /one next step/);
  assert.match(r.session.instructions, /Subnautica 2/);
  assert.deepEqual(r.session.delegation.responses.tools, [{ type: "web_search" }]);
  assert.match(liveRequest(sdp, { title: "Game", spoilers: true }).session.instructions, /exact steps/);
});
test("backend sends key only to OpenAI and returns only SDP", async () => {
  const result = await connectLive(liveRequest(sdp, { title: "Game" }), "mock-key", async (url, opts) => {
    assert.equal(url, "https://api.openai.com/v1/live/sessions");
    assert.equal(opts.headers.authorization, "Bearer mock-key");
    return Response.json({ transport: { sdp }, session: { id: "ignored" } }, { status: 201 });
  });
  assert.deepEqual(result, { status: 201, sdp });
  const denied = await connectLive({}, "mock-key", async () => new Response("private", { status: 403 }));
  assert.deepEqual(denied, { status: 403 });
});

test("Starfield is a spoiler-safe preset and custom profiles remain unchanged", () => {
  const defaults = withDefaultProfiles([]);
  assert.deepEqual(defaults.map(p => p.title), ["Starfield", "Subnautica 2"]);
  assert.equal(defaults[0].spoilers, false);
  assert.match(liveRequest(sdp, defaults[0]).session.instructions, /Starfield/);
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
