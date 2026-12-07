import { createServer, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { createHostySessionResponse } from "@hosty-sdk/app/session/server";
import { createHostyUiResponse } from "@hosty-sdk/app/ui/server";
import { chromeBootstrapScript, launchModeBootstrapScript } from "@hosty-sdk/app";
import { themeBootstrapScript } from "@hosty-sdk/app/theme";
import { readAppCredential, resolveAppSession, getAppRecoveryParams, exchangeLaunchCode } from "./auth.js";

import { connectLive, liveRequest } from "./live.mjs";

const lastRequests = new Map<string, number>();
const production = process.env.NODE_ENV === "production";
// Before-paint chrome, launch-mode and theme bootstraps from the SDK, so the first paint already
// follows the shell's theme and navigation policy.
const bootstrap = [chromeBootstrapScript(), launchModeBootstrapScript, themeBootstrapScript]
  .map(script => "<script>" + script.replace(/<\/script/gi, "<\\/script") + "</script>").join("");
// Fixed static files only: the app icon and the IBM Plex fonts shipped with the SDK (also used by its chrome).
const sdkAssets = new URL("./assets/", import.meta.resolve("@hosty-sdk/app"));
const assets = new Map<string, [URL, string]>([
  ["/assets/icon.svg", [new URL("./assets/icon.svg", import.meta.url), "image/svg+xml"]],
  ["/styles.css", [new URL("./styles.css", import.meta.url), "text/css; charset=utf-8"]],
  ...["plex-sans-latin", "plex-sans-latin-ext", "plex-sans-cyrillic", "jetbrains-mono-latin", "jetbrains-mono-latin-ext", "jetbrains-mono-cyrillic"]
    .map(name => ["/assets/" + name + ".woff2", [new URL(name + ".woff2", sdkAssets), "font/woff2"]] as [string, [URL, string]]),
]);
async function body(request: IncomingMessage, maxBytes = 65536) {
  let text = "";
  for await (const chunk of request) {
    text += chunk.toString();
    if (Buffer.byteLength(text) > maxBytes) throw new Error("Request too large.");
  }
  return JSON.parse(text || "{}");
}
createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://" + request.headers.host);
  const send = (status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  };
  try {
    if (request.method === "GET" && url.pathname === "/healthz") return send(200, { status: "ok" });
    const asset = request.method === "GET" ? assets.get(url.pathname) : undefined;
    if (asset) {
      response.writeHead(200, { "content-type": asset[1], "cache-control": asset[1] === "font/woff2" ? "public, max-age=86400" : "no-cache" });
      response.end(await readFile(asset[0])); return;
    }
    if (request.method === "GET" && ["/", "/client.js"].includes(url.pathname)) {
      response.setHeader("cache-control", "no-store");
      if (url.pathname === "/") {
        response.setHeader("content-type", "text/html; charset=utf-8");
        const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
        response.end(html.replace("<!--hosty-bootstrap-->", () => bootstrap)); return;
      }
      const client = production
        ? await readFile(new URL("./dist/client.js", import.meta.url))
        : (await build({ entryPoints: ["client.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"development"' } })).outputFiles[0].contents;
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.end(client); return;
    }
    if (request.method === "POST") {
      const origin = request.headers.origin;
      if (!origin || new URL(origin).host !== request.headers.host) return send(403, { message: "Same-origin request required." });
    }
    if (request.method === "POST" && url.pathname === "/api/auth/app-code") {
      const input = await body(request);
      const result = await exchangeLaunchCode(input.code, input.codeVerifier, request.headers["x-forwarded-proto"] === "https");
      if (!result.ok) return send(result.status, result);
      response.setHeader("set-cookie", result.setCookie);
      return send(200, { accessToken: result.accessToken, expiresInSeconds: result.expiresInSeconds, activeUntil: result.activeUntil });
    }
    const token = readAppCredential(request);
    const session = await resolveAppSession(token);
    if (request.method === "GET" && url.pathname === "/api/auth/identity")
      return send(200, { ...session, ...(session.status === "active" ? session.identity : {}), recovery: await getAppRecoveryParams() });
    if (request.method === "GET" && url.pathname === "/api/hosty/session") {
      const result = await createHostySessionResponse(session, await getAppRecoveryParams());
      return send(result.status, await result.json());
    }
    if (url.pathname.startsWith("/api/hosty/ui/")) {
      const result = await createHostyUiResponse(new Request(url, { method: request.method, headers: Object.fromEntries(Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
        body: request.method === "POST" ? JSON.stringify(await body(request, url.pathname.includes("/feedback") ? 12 * 1024 * 1024 : 65536)) : undefined }),
        { session, token });
      const bytes = Buffer.from(await result.arrayBuffer());
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(bytes); return;
    }
    if (session.status !== "active") return send(session.status === "forbidden" ? 403 : session.status === "unavailable" || session.status === "misconfigured" ? 503 : 401, { status: session.status });
    if (request.method === "POST" && url.pathname === "/api/live") {
      const key = process.env.OPENAI_API_KEY?.trim();
      if (!key) return send(503, { message: "На сервере нужен ключ OpenAI API." });
      let payload;
      try {
        const input = await body(request);
        payload = liveRequest(input.sdp, input.profile);
      } catch {
        return send(400, { message: "Проверь профиль и повтори подключение." });
      }
      const user = session.identity.userId;
      const now = Date.now();
      for (const [id, at] of lastRequests) if (now - at > 8000) lastRequests.delete(id);
      if (lastRequests.has(user)) return send(429, { message: "Подожди несколько секунд перед повтором." });
      lastRequests.set(user, now);
      try {
        const result = await connectLive(payload, key);
        if (result.status === 201) return send(201, { sdp: result.sdp });
        if (result.status === 401 || result.status === 403) return send(502, { message: "Проверь доступ проекта OpenAI к GPT-Live." });
        if (result.status === 429) return send(429, { message: "OpenAI ограничил запросы. Проверь лимиты проекта." });
        return send(502, { message: "OpenAI не открыл голосовую сессию." });
      } catch { return send(502, { message: "Не удалось связаться с OpenAI." }); }
    }
    if (request.method === "GET" && url.pathname === "/api/app") {
      const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
      return send(200, { name: manifest.name, description: manifest.description, userId: session.identity.userId, voiceReady: Boolean(process.env.OPENAI_API_KEY?.trim()) });
    }
    send(404, { message: "Not found." });
  } catch { send(503, { message: "Application is unavailable. Check its logs and retry." }); }
}).listen(3000, "0.0.0.0");
