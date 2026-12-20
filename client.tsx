import React, { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { HostLaunchBridge, HostThemeBridge, HostyOverlay } from "@hosty-sdk/app/react";
import { appFetch } from "@hosty-sdk/app/browser-auth";
import { Check, ChevronDown, Gamepad2, Mic, MicOff, Pencil, Plus, Trash2, Volume2, X } from "lucide-react";
import { defaultProfileTitles, parseProfile, profileLimit, readProfiles, saveProfiles, withDefaultProfiles } from "./live.mjs";

type Profile = { title: string; platform: string; notes: string; spoilers: boolean };
type Phase = "idle" | "connecting" | "live" | "stopping";
type Speaker = "none" | "user" | "assistant";
type Notice = { tone: "info" | "error"; text: string } | null;
type Meter = { read(): number; stop(): void };
type Connection = {
  pc: RTCPeerConnection; events: RTCDataChannel; audio: AudioContext;
  media?: MediaStream; mic?: Meter; remote?: Meter; timer?: number;
};

const isDefault = (title: string) => defaultProfileTitles.includes(title.toLowerCase());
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

/** RMS loudness of a live stream, for the orb animation only. Nothing is recorded. */
function meter(context: AudioContext, stream: MediaStream): Meter {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.5;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  return {
    read() {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) { const x = (value - 128) / 128; sum += x * x; }
      return Math.sqrt(sum / samples.length);
    },
    stop() { source.disconnect(); },
  };
}

function App() {
  const [storage, setStorage] = useState("");
  const [configured, setConfigured] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>(() => withDefaultProfiles([]));
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [speaker, setSpeaker] = useState<Speaker>("none");
  const [notice, setNotice] = useState<Notice>(null);
  const [blockedAudio, setBlockedAudio] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [removed, setRemoved] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ index: number; draft: Profile; error: string; confirm?: boolean } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const orb = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const pressedBackdrop = useRef(false);
  const connection = useRef<Connection | null>(null);
  const profile: Profile | undefined = profiles[index] ?? profiles[0];

  function clean(message?: string, tone: "info" | "error" = "info") {
    const current = connection.current; connection.current = null;
    clearTimeout(current?.timer);
    current?.mic?.stop(); current?.remote?.stop();
    current?.media?.getTracks().forEach(track => track.stop());
    current?.events.close();
    current?.pc.close();
    void current?.audio.close().catch(() => {});
    if (audio.current) audio.current.srcObject = null;
    setBlockedAudio(false);
    if (message !== undefined) { setPhase("idle"); setNotice(message ? { tone, text: message } : null); }
  }

  useEffect(() => {
    let mounted = true;
    appFetch("/api/app").then(async r => {
      if (!r.ok) throw new Error("Не удалось загрузить настройки приложения. Обнови страницу.");
      const cfg = await r.json();
      if (!mounted) return;
      const key = "game-guide:profiles:v1:" + cfg.userId;
      // Storage can be blocked (for example third-party storage in an embedded frame); fall back to presets.
      const { profiles: saved, removed: deleted, selected, unavailable } = readProfiles(key);
      const available: Profile[] = withDefaultProfiles(saved, deleted);
      setRemoved(deleted);
      const found = available.findIndex(p => p.title === selected);
      setProfiles(available); setIndex(found < 0 ? 0 : found);
      if (unavailable) setNotice({ tone: "error", text: "Не удалось прочитать профили. Изменения будут действовать только до перезагрузки." });
      else setStorage(key);
      setConfigured(cfg.voiceReady === true); setLoaded(true);
    }).catch(() => { if (mounted) { setLoaded(true); setLoadFailed(true); } });
    return () => { mounted = false; clean(); };
  }, []);

  // Close the profile menu on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) { setConfirmDelete(null); return; }
    const away = (e: PointerEvent) => { if (!picker.current?.contains(e.target as Node)) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [menuOpen]);

  // Drive the orb from live loudness without re-rendering every frame.
  useEffect(() => {
    const node = orb.current;
    if (phase !== "live") { setSpeaker("none"); node?.style.setProperty("--level", "0"); return; }
    let frame = 0, mic = 0, ai = 0, shown: Speaker = "none", lastActive = 0;
    const tick = (now: number) => {
      const current = connection.current;
      const m = Math.min(1, (current?.mic?.read() ?? 0) * 7);
      const a = Math.min(1, (current?.remote?.read() ?? 0) * 7);
      mic += (m - mic) * (m > mic ? 0.5 : 0.12);
      ai += (a - ai) * (a > ai ? 0.5 : 0.12);
      const next: Speaker = ai > 0.1 ? "assistant" : mic > 0.12 ? "user" : "none";
      if (next !== "none") lastActive = now;
      if (next !== shown && (next !== "none" || now - lastActive > 500)) { shown = next; setSpeaker(next); }
      const level = shown === "assistant" ? ai : shown === "user" ? mic : Math.max(ai, mic) * 0.5;
      node?.style.setProperty("--level", level.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  function persist(next: Profile[], selected: number, deleted = removed) {
    setProfiles(next); setIndex(Math.max(0, selected)); setRemoved(deleted);
    const saved = storage && saveProfiles(storage, next, next[selected]?.title ?? "", deleted);
    setNotice(saved ? null : { tone: "error", text: "Изменения действуют только до перезагрузки. Браузер не дал сохранить профили." });
    return saved;
  }
  function choose(i: number) {
    setMenuOpen(false);
    setIndex(i);
    if (!storage) return;
    const saved = readProfiles(storage);
    if (saved.unavailable || !saveProfiles(storage, saved.profiles, profiles[i]?.title ?? "", saved.removed))
      setNotice({ tone: "error", text: "Браузер не дал сохранить выбор игры." });
  }
  function openEditor(i: number) {
    if (i < 0 && profiles.length >= profileLimit) { setNotice({ tone: "error", text: "Достигнут лимит профилей." }); return; }
    setMenuOpen(false);
    setEditing({ index: i, draft: i < 0 ? { ...blank } : { ...profiles[i] }, error: "" });
    requestAnimationFrame(() => { dialog.current?.showModal(); titleInput.current?.focus(); });
  }
  function closeEditor() { dialog.current?.close(); }
  function submitEditor(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      const value: Profile = parseProfile(editing.draft);
      const duplicate = profiles.findIndex(p => p.title.toLowerCase() === value.title.toLowerCase());
      if (duplicate >= 0 && duplicate !== editing.index) throw new Error("Профиль с таким названием уже есть.");
      const next = [...profiles];
      const target = editing.index < 0 ? next.length : editing.index;
      const previous = profiles[editing.index]?.title.toLowerCase();
      next[target] = value;
      // A renamed preset must not come back under its old name; re-adding a preset's title restores it.
      const deleted = removed.filter(title => title !== value.title.toLowerCase())
        .concat(previous && previous !== value.title.toLowerCase() && isDefault(previous) ? [previous] : []);
      persist(next, target, deleted);
      closeEditor();
    } catch (err) { setEditing({ ...editing, error: err instanceof Error ? err.message : "Профиль не сохранён." }); }
  }
  function deleteProfile(target: number) {
    const gone = profiles[target];
    if (!gone || phase !== "idle") return;
    const next = profiles.filter((_, i) => i !== target);
    const selected = target === index ? 0 : target < index ? index - 1 : index;
    const saved = persist(next, Math.min(selected, next.length - 1), isDefault(gone.title) ? [...new Set([...removed, gone.title.toLowerCase()])] : removed);
    setConfirmDelete(null);
    if (saved) setNotice({ tone: "info", text: "Профиль «" + gone.title + "» удалён." });
  }
  function removeFromEditor() {
    if (!editing || editing.index < 0) return;
    if (!editing.confirm) { setEditing({ ...editing, confirm: true }); return; }
    deleteProfile(editing.index);
    closeEditor();
  }

  async function start() {
    if (connection.current) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      return setNotice({ tone: "error", text: "Открой приложение по HTTPS или на localhost, чтобы дать доступ к микрофону." });
    setNotice(null);
    let attempt: Connection | undefined;
    try {
      const chosen = parseProfile(profile);
      const context = new AudioContext();
      void context.resume().catch(() => {});
      let opened: RTCPeerConnection | undefined;
      const { pc, events } = (() => {
        try { opened = new RTCPeerConnection(); return { pc: opened, events: opened.createDataChannel("oai-events") }; }
        catch (e) { opened?.close(); void context.close().catch(() => {}); throw e; }
      })();
      const current: Connection = { pc, events, audio: context };
      attempt = current;
      connection.current = current;
      setPhase("connecting");
      pc.ontrack = e => {
        if (connection.current !== current || !audio.current) return;
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        audio.current.srcObject = stream;
        current.remote?.stop();
        current.remote = meter(context, stream);
        void audio.current.play().catch(() => setBlockedAudio(true));
      };
      pc.onconnectionstatechange = () => {
        if (connection.current === current && ["failed", "closed"].includes(pc.connectionState)) clean("Голосовая связь прервалась.", "error");
      };
      events.onmessage = ({ data }) => {
        if (connection.current !== current) return;
        try {
          const event = JSON.parse(data);
          if (event.type === "session.started") { clearTimeout(current.timer); setPhase("live"); }
          if (event.type === "session.closed") clean("Разговор завершён.");
          if (event.type === "error") setNotice({ tone: "error", text: "В голосовом сеансе возникла ошибка." });
        } catch {}
      };
      events.onclose = () => { if (connection.current === current) clean("Голосовая связь завершилась."); };
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (connection.current !== current) { mic.getTracks().forEach(t => t.stop()); return; }
      current.media = mic;
      current.mic = meter(context, mic);
      mic.getAudioTracks().forEach(track => pc.addTrack(track, mic));
      current.timer = window.setTimeout(() => { if (connection.current === current) clean("Голосовое подключение не установилось вовремя.", "error"); }, 42000);
      await pc.setLocalDescription(await pc.createOffer());
      await waitIce(pc);
      if (connection.current !== current) return;
      const response = await appFetch("/api/live", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ profile: chosen, sdp: pc.localDescription?.sdp }) });
      const result = await response.json();
      if (connection.current !== current) return;
      if (!response.ok) throw new Error(result.message || "Не удалось подключиться.");
      await pc.setRemoteDescription({ type: "answer", sdp: result.sdp });
    } catch (e) {
      const text = e instanceof DOMException && e.name === "NotAllowedError" ? "Нет доступа к микрофону. Разреши его в браузере."
        : e instanceof Error ? e.message : "Не удалось подключиться.";
      if (attempt && connection.current === attempt) clean(text, "error");
      else if (!attempt) setNotice({ tone: "error", text });
    }
  }
  function stop() {
    const current = connection.current;
    if (!current || phase !== "live" || current.events.readyState !== "open") return clean("");
    current.media?.getTracks().forEach(t => t.stop());
    current.events.send(JSON.stringify({ type: "session.close" }));
    setPhase("stopping");
    current.timer = window.setTimeout(() => clean("Разговор завершён."), 12000);
  }

  const state = !loaded ? "loading" : loadFailed ? "unavailable" : phase === "idle" ? (!profile ? "empty" : configured ? "ready" : "disabled")
    : phase === "live" ? (speaker === "assistant" ? "speaking" : "listening") : phase;
  const caption = {
    loading: ["Загрузка…", ""],
    unavailable: ["Приложение недоступно", "Не удалось загрузить настройки. Обнови страницу."],
    empty: ["Добавь игру", "Создай профиль игры, и гид будет знать, о чём речь."],
    disabled: ["Голос не настроен", "Разреши Game Guide доступ к Live и включи Live для одного подключения OpenAI API в Codex Provider."],
    ready: ["Нажми, чтобы поговорить", "Расскажи, где застрял, — подскажу без спойлеров."],
    connecting: ["Подключаюсь…", "Нажми ещё раз, чтобы отменить."],
    listening: [speaker === "user" ? "Слушаю…" : "Говори, я слушаю", "Нажми, чтобы завершить разговор."],
    speaking: ["Гид отвечает", "Можно перебить — просто начни говорить."],
    stopping: ["Завершаю…", ""],
  }[state];
  // Profiles stay editable in memory even when browser storage is unavailable.
  const locked = !loaded || loadFailed || phase !== "idle";

  return <div className="app">
    <header className="topbar">
      <div className="profile-bar">
        <div className="picker" ref={picker}>
          <button type="button" className="picker-trigger" disabled={locked} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <Gamepad2 size={16} aria-hidden />
            <span className="picker-text"><span className={"picker-title" + (profile ? "" : " placeholder")}>{profile?.title ?? "Нет профилей"}</span>
              {profile?.platform ? <span className="picker-meta">{profile.platform}</span> : null}</span>
            <ChevronDown size={16} aria-hidden className="chevron" />
          </button>
          {menuOpen ? <div className="menu" role="menu" aria-label="Игровые профили">
            <div className="menu-label">Профили</div>
            <div className="menu-list">
              {profiles.map((p, i) => confirmDelete === i
                ? <div className="menu-row confirm" key={p.title} role="group" aria-label={"Удалить " + p.title}>
                  <span className="menu-confirm-text">Удалить «{p.title}»?</span>
                  <button type="button" className="button small danger-solid" autoFocus onClick={() => deleteProfile(i)}>Удалить</button>
                  <button type="button" className="button small" onClick={() => setConfirmDelete(null)}>Отмена</button>
                </div>
                : <div className="menu-row" key={p.title}>
                  <button type="button" role="menuitemradio" aria-checked={i === index} className="menu-item" onClick={() => choose(i)}>
                    <span className="menu-check">{i === index ? <Check size={15} aria-hidden /> : null}</span>
                    <span className="menu-text"><span>{p.title}</span>{p.platform ? <small>{p.platform}</small> : null}</span>
                    {p.spoilers ? <span className="badge">шаги</span> : null}
                  </button>
                  <button type="button" className="icon-button ghost" aria-label={"Изменить " + p.title} title="Изменить" onClick={() => openEditor(i)}><Pencil size={14} /></button>
                  <button type="button" className="icon-button ghost delete" aria-label={"Удалить " + p.title} title="Удалить" onClick={() => setConfirmDelete(i)}><Trash2 size={14} /></button>
                </div>)}
              {profiles.length === 0 ? <p className="menu-empty">Профилей пока нет.</p> : null}
            </div>
            <button type="button" className="menu-item menu-add" onClick={() => openEditor(-1)}><Plus size={15} aria-hidden /> Новый профиль</button>
          </div> : null}
        </div>
        <button type="button" className="icon-button outline" disabled={locked} aria-label="Добавить профиль" title="Добавить профиль" onClick={() => openEditor(-1)}><Plus size={18} /></button>
      </div>
    </header>

    <main className="stage">
      <button ref={orb} type="button" className="orb" data-state={state}
        disabled={state === "loading" || state === "unavailable" || state === "disabled" || state === "stopping"}
        aria-label={state === "empty" ? "Добавить профиль" : phase === "idle" ? "Начать разговор" : phase === "connecting" ? "Отменить подключение" : "Завершить разговор"}
        onClick={state === "empty" ? () => openEditor(-1) : phase === "idle" ? start : stop}>
        <span className="halo" aria-hidden /><span className="ring r1" aria-hidden /><span className="ring r2" aria-hidden /><span className="ring r3" aria-hidden />
        <span className="spinner" aria-hidden />
        <span className="core" aria-hidden>
          {state === "listening" || state === "speaking" || state === "stopping"
            ? <span className="bars">{[0.55, 0.85, 1, 0.85, 0.55].map((k, i) => <i key={i} style={{ "--k": k, "--d": i } as React.CSSProperties} />)}</span>
            : state === "empty" ? <Plus size={56} strokeWidth={1.75} />
            : state === "disabled" || state === "unavailable" ? <MicOff size={56} strokeWidth={1.75} /> : <Mic size={56} strokeWidth={1.75} />}
        </span>
      </button>
      <div className="caption" aria-live="polite">
        <h1>{caption[0]}</h1>
        {caption[1] ? <p>{caption[1]}</p> : null}
      </div>
      {blockedAudio ? <button type="button" className="button" onClick={() => { void audio.current?.play().then(() => setBlockedAudio(false)).catch(() => {}); }}><Volume2 size={16} aria-hidden /> Включить звук</button> : null}
      {notice ? <p className={"notice " + notice.tone} role="status">{notice.text}</p> : null}
      <audio ref={audio} autoPlay hidden />
    </main>

    <footer className="footnote">Звук передаётся в OpenAI только во время разговора. Приложение не записывает звук и не хранит стенограммы. Профили хранятся в этом браузере.</footer>

    <dialog ref={dialog} className="dialog" onClose={() => setEditing(null)}
      onPointerDown={e => { pressedBackdrop.current = e.target === dialog.current; }}
      onClick={e => { if (pressedBackdrop.current && e.target === dialog.current) closeEditor(); pressedBackdrop.current = false; }}>
      {editing ? <form onSubmit={submitEditor} noValidate>
        <div className="dialog-head">
          <h2>{editing.index < 0 ? "Новый профиль" : "Профиль игры"}</h2>
          <button type="button" className="icon-button ghost" aria-label="Закрыть" onClick={closeEditor}><X size={18} /></button>
        </div>
        <label className="field"><span>Игра или тема</span>
          <input ref={titleInput} value={editing.draft.title} maxLength={100} placeholder="Например, Elden Ring" onChange={e => setEditing({ ...editing, error: "", draft: { ...editing.draft, title: e.target.value } })} /></label>
        <label className="field"><span>Платформа или версия <em>необязательно</em></span>
          <input value={editing.draft.platform} maxLength={60} placeholder="PC, PS5, патч 1.12…" onChange={e => setEditing({ ...editing, draft: { ...editing.draft, platform: e.target.value } })} /></label>
        <label className="field"><span>Контекст для гида <em>необязательно</em></span>
          <textarea rows={4} value={editing.draft.notes} maxLength={500} placeholder="Где ты сейчас, что уже пройдено, какие моды стоят…" onChange={e => setEditing({ ...editing, draft: { ...editing.draft, notes: e.target.value } })} /></label>
        <label className="switch-row">
          <span><strong>Точные шаги по запросу</strong><small>Без этого гид даёт только маленькую подсказку и не раскрывает сюжет.</small></span>
          <input type="checkbox" role="switch" className="switch" checked={editing.draft.spoilers} onChange={e => setEditing({ ...editing, draft: { ...editing.draft, spoilers: e.target.checked } })} />
        </label>
        {editing.error ? <p className="notice error" role="alert">{editing.error}</p> : null}
        <div className="dialog-actions">
          {editing.index >= 0
            ? <button type="button" className={"button " + (editing.confirm ? "danger-solid" : "danger")} onClick={removeFromEditor}
              onBlur={() => editing.confirm && setEditing(current => current && { ...current, confirm: false })}>
              <Trash2 size={15} aria-hidden /> {editing.confirm ? "Точно удалить?" : "Удалить"}</button> : <span />}
          <span className="spacer" />
          <button type="button" className="button" onClick={closeEditor}>Отмена</button>
          <button type="submit" className="button primary">{editing.index < 0 ? "Добавить" : "Сохранить"}</button>
        </div>
      </form> : null}
    </dialog>
  </div>;
}

createRoot(document.getElementById("root")!).render(<>
  <HostLaunchBridge />
  <HostThemeBridge />
  <HostyOverlay navigation={{ renderer: "custom" }}><App /></HostyOverlay>
</>);
