// Server-only Live v1 client. Only the scoped invocation token reaches the provider.
function compatible(provider) {
  return provider?.kind === "live" && provider.version === 1 &&
    Array.isArray(provider.capabilities) && provider.capabilities.includes("webrtc") &&
    ["appId", "key", "installationId", "implementationId"].every(key =>
      typeof provider[key] === "string" && provider[key].trim());
}

async function core(env, send, selection) {
  const { HOSTY_APP_ID: app, HOSTY_APP_SERVICE_TOKEN: token, HOSTY_CORE_ORIGIN: origin } = env;
  if (!app || !token || !origin) return null;
  const path = "/api/internal/apps/" + encodeURIComponent(app) + "/providers/live";
  const response = await send(new URL(path + (selection ? "/token" : "?named=true"), origin), {
    method: selection ? "POST" : "GET",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: selection ? JSON.stringify(selection) : undefined,
    signal: AbortSignal.timeout(4000), redirect: "error"
  });
  return response.ok ? response.json() : null;
}

async function discover(env, send) {
  const directory = await core(env, send);
  const choices = directory?.providers?.filter(compatible);
  // Do not change billing accounts because one of several connections goes offline.
  return choices?.length === 1 && choices[0].available === true ? choices[0] : null;
}

export async function voiceReady(env = process.env, send = fetch) {
  try { return Boolean(await discover(env, send)); }
  catch { return false; }
}

export async function connectLive(payload, env = process.env, send = fetch) {
  const choice = await discover(env, send);
  if (!choice) return { status: 503 };
  const { appId, key, installationId, implementationId } = choice;
  const binding = await core(env, send, { providerAppId: appId, key, installationId, implementationId });
  const provider = binding?.provider;
  if (!compatible(provider) || provider.available !== true || provider.appId !== appId ||
      provider.key !== key || provider.installationId !== installationId ||
      provider.implementationId !== implementationId || !binding.token?.trim()) return { status: 503 };

  const url = new URL(provider.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    return { status: 503 };
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      new URL(env.HOSTY_CORE_ORIGIN).hostname === "host.docker.internal") url.hostname = "host.docker.internal";
  url.pathname = url.pathname.replace(/\/$/, "") + "/sessions";
  const response = await send(url, {
    method: "POST",
    headers: { authorization: "Bearer " + binding.token, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000), redirect: "error"
  });
  if (!response.ok) return { status: response.status };
  const { sdp } = await response.json();
  if (typeof sdp !== "string" || !/^v=0\r?\n/.test(sdp) || sdp.length > 56000) return { status: 502 };
  return { status: 201, sdp };
}
