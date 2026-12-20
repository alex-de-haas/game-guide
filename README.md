# Game Guide

A voice walkthrough companion for Hosty, with Starfield and Subnautica 2 presets.

## Use

Install using Hosty and sign in. Grant Game Guide the optional `providers.live` permission. Enable Live on one OpenAI API connection in Codex Provider. Keep only one compatible named WebRTC connection enabled. Earlier app keys are ignored and are never copied. Open the app as a top-level page over HTTPS or localhost and allow microphone access.

Pick a game profile from the switcher at the top, or add one with the plus button. Tap the orb in the middle to start talking and tap it again to finish; it pulses with your voice in lime and with the guide's answer in blue. Profiles, removed presets and selection are saved together in the current browser. If storage is blocked, changes last until reload and the app displays a warning. Audio is sent to OpenAI over WebRTC; Game Guide does not record sound or save transcripts. Quest checks use Responses with web search. Source and spoiler guidance is best-effort.

The UI uses the Hosty SDK overlay, theme and launch bridges, and the Hosty design tokens with the IBM Plex fonts shipped in `@hosty-sdk/app`.

## Check

Requires Node.js 24 and npm. Run `npm ci`, `npm test`, and `npm run build`.

## Release

Pull requests and pushes to `main` run CI. Successful `main` CI triggers **Ready releases** for the exact tested commit. It builds `linux/amd64` and `linux/arm64` images, verifies their provenance and public availability, and then advances the [daily Hosty feed](https://raw.githubusercontent.com/alex-de-haas/game-guide/app-releases/apps/com.haas.game-guide/feeds.json) to the digest-pinned Docker release.

After the first image push, set the `game-guide` container package visibility to **Public** in GitHub Packages. Re-run **Ready releases** if publication was blocked while the image was private. After the daily feed exists, update the Marketplace entry to point to it.

The original preview feed is pinned to the development installation. To move an existing preview installation in place, review an explicit update from the exact daily release manifest with the `docker` runtime selected. After applying it, bind the installation to the daily feed and verify readiness. Hosty keeps the update and the feed switch as separate reviews.
