import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppIdentityBridge } from "@hosty-sdk/app/react";
import { appFetch } from "@hosty-sdk/app/browser-auth";
import { parseProfile, profileLimit, withDefaultProfiles } from "./live.mjs";

type Profile = { title: string; platform: string; notes: string; spoilers: boolean };
const presets: Profile[] = withDefaultProfiles([]); const example = presets[0];
const blank: Profile = { title: "", platform: "", notes: "", spoilers: false };
const waitIce = (pc: RTCPeerConnection) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { pc.removeEventListener("icegatheringstatechange", check); reject(new Error("Не удалось подготовить WebRTC.")); }, 10000);
  function check() {
    if (pc.iceGatheringState !== "complete") return;
    clearTimeout(timer);
    pc.removeEventListener("icegatheringstatechange", check);
    resolve();
  }
  pc.addEventListener("icegatheringstatechange", check);
  check();
});

function App() {
  const [storage, setStorage] = useState("");
  const [configured, setConfigured] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>(presets);
  const [index, setIndex] = useState(0);
  const [profile, setProfile] = useState(example);
  const [status, setStatus] = useState("Подключаемся к Hosty…");
  const [phase, setPhase] = useState("idle");
  const audio = useRef<HTMLAudioElement>(null);
  const connection = useRef<{ pc: RTCPeerConnection; media?: MediaStream; events: RTCDataChannel; timer?: number } | null>(null);
  function clean(message?: string) {
    const current = connection.current; connection.current = null;
    clearTimeout(current?.timer);
    current?.media?.getTracks().forEach(track => track.stop());
    current?.events.close();
    current?.pc.close();
    if (audio.current) audio.current.srcObject = null;
    if (message) { setPhase("idle"); setStatus(message); }
  }
  useEffect(() => {
    let mounted = true;
    appFetch("/api/app").then(async r => {
      if (!r.ok) throw new Error("Войди через Hosty, затем открой приложение заново.");
      const cfg = await r.json();
      if (!mounted) return;
      const key = "game-guide:profiles:v1:" + cfg.userId;
      let saved: unknown;
      try { saved = JSON.parse(localStorage.getItem(key) || "[]"); } catch {}
      const available = withDefaultProfiles(saved);
      setProfiles(available); setProfile(available[0]);
      setStorage(key); setConfigured(cfg.voiceReady === true);
      setStatus(cfg.voiceReady ? "Готов к разговору." : "Голос не настроен: на сервере нужен ключ OpenAI API с доступом к GPT-Live.");
    }).catch(e => { if (mounted) setStatus(e.message); });
    return () => { mounted = false; clean(); };
  }, []);
  function save() {
    try {
      const current = parseProfile(profile);
      const next = [...profiles];
      if (index < 0 && next.length >= profileLimit) throw new Error("Достигнут лимит профилей.");
      next[index < 0 ? next.length : index] = current;
      localStorage.setItem(storage, JSON.stringify(next));
      if (index < 0) setIndex(next.length - 1);
      setProfiles(next); setProfile(current); setStatus("Профиль сохранён в этом браузере.");
    } catch (e) { setStatus(e instanceof Error ? e.message : "Профиль не сохранён."); }
  }
  async function start() {
    if (connection.current) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      return setStatus("Открой приложение отдельно по HTTPS или на localhost для доступа к микрофону.");
    let attempt: typeof connection.current | undefined;
    try {
      const chosen = parseProfile(profile);
      const pc = new RTCPeerConnection();
      const events = pc.createDataChannel("oai-events");
      const current: NonNullable<typeof connection.current> = { pc, events };
      attempt = current;
      connection.current = current;
      setPhase("connecting"); setStatus("Запрашиваю микрофон…");
      pc.ontrack = e => {
        if (connection.current !== current || !audio.current) return;
        audio.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void audio.current.play().catch(() => setStatus("Нажми Play на аудиоплеере, чтобы услышать ответ."));
      };
      pc.onconnectionstatechange = () => {
        if (connection.current === current && ["failed", "closed"].includes(pc.connectionState)) clean("Голосовая связь прервалась.");
      };
      events.onmessage = ({ data }) => {
        if (connection.current !== current) return;
        try {
          const event = JSON.parse(data);
          if (event.type === "session.started") { clearTimeout(current.timer); setPhase("live"); setStatus("Слушаю. Спроси про квест или опиши, где застрял."); }
          if (event.type === "session.closed") clean("Разговор завершён.");
          if (event.type === "error") setStatus("В голосовом сеансе возникла ошибка.");
        } catch {}
      };
      events.onclose = () => { if (connection.current === current) clean("Голосовая связь завершилась."); };
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (connection.current !== current) { mic.getTracks().forEach(t => t.stop()); return; }
      current.media = mic;
      mic.getAudioTracks().forEach(track => pc.addTrack(track, mic));
      current.timer = window.setTimeout(() => { if (connection.current === current) clean("Голосовое подключение не установилось вовремя."); }, 42000);
      setStatus("Подключаю голос…");
      await pc.setLocalDescription(await pc.createOffer());
      await waitIce(pc);
      if (connection.current !== current) return;
      const response = await appFetch("/api/live", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ profile: chosen, sdp: pc.localDescription?.sdp }) });
      const result = await response.json();
      if (connection.current !== current) return;
      if (!response.ok) throw new Error(result.message || "Не удалось подключиться.");
      await pc.setRemoteDescription({ type: "answer", sdp: result.sdp });
    } catch (e) { if (attempt && connection.current === attempt) clean(e instanceof Error ? e.message : "Не удалось подключиться."); else if (!attempt) setStatus(e instanceof Error ? e.message : "Не удалось подключиться."); }
  }
  function stop() {
    const current = connection.current;
    if (!current || phase !== "live" || current.events.readyState !== "open") return clean("Разговор завершён.");
    current.media?.getTracks().forEach(t => t.stop());
    current.events.send(JSON.stringify({ type: "session.close" }));
    setPhase("stopping"); setStatus("Завершаю разговор…");
    current.timer = window.setTimeout(() => clean("Разговор завершён."), 12000);
  }
  return <main><p className="eyebrow">HOSTY / GAME GUIDE</p><h1>Подсказка голосом</h1>
    <p>Выбери игру, начни разговор и расскажи, где застрял.</p>
    <fieldset disabled={!storage || phase !== "idle"}>
      <label>Профиль <select value={index} onChange={e => { const i = Number(e.target.value); setIndex(i); setProfile(i < 0 ? blank : profiles[i]); }}>
        {profiles.map((p, i) => <option key={i} value={i}>{p.title}</option>)}<option value={-1}>+ Новый профиль</option>
      </select></label>
      <label>Игра или тема <input value={profile.title} maxLength={100} onChange={e => setProfile({ ...profile, title: e.target.value })} /></label>
      <label>Платформа или версия (необязательно) <input value={profile.platform} maxLength={60} onChange={e => setProfile({ ...profile, platform: e.target.value })} /></label>
      <label>Контекст (необязательно) <textarea value={profile.notes} maxLength={500} onChange={e => setProfile({ ...profile, notes: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={profile.spoilers} onChange={e => setProfile({ ...profile, spoilers: e.target.checked })} /> Давать точные шаги по запросу</label>
      <button type="button" onClick={save}>Сохранить профиль</button>
    </fieldset>
    <div className="voice"><button className="primary" type="button" disabled={phase === "idle" ? !configured : phase === "stopping"} onClick={phase === "idle" ? start : stop}>
      {phase === "idle" ? "Начать разговор" : phase === "connecting" ? "Отменить" : "Завершить"}
    </button><audio ref={audio} autoPlay controls hidden={phase === "idle"} /></div>
    <p role="status">{status}</p>
    <small>При разговоре браузер передаёт звук в OpenAI. Приложение не записывает звук и не сохраняет стенограмму. Профили хранятся в этом браузере.</small>
  </main>;
}
createRoot(document.getElementById("root")!).render(<AppIdentityBridge><App /></AppIdentityBridge>);
