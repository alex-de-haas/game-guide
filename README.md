# Game Guide

A voice walkthrough companion for Hosty, with Starfield and Subnautica 2 presets.

## Use

Install using Hosty and sign in. For voice, add a project key with GPT-Live access to the OpenAI API key setting, then restart Game Guide. Never commit the key. Open the app as a top-level page over HTTPS or localhost and allow microphone access.

Pick a game profile from the switcher at the top, or add one with the plus button. Tap the orb in the middle to start talking and tap it again to finish; it pulses with your voice in lime and with the guide's answer in blue. Profiles are saved in the current browser. Audio is sent to OpenAI over WebRTC; Game Guide does not record sound or save transcripts. Quest checks use Responses with web search. Source and spoiler guidance is best-effort.

The UI uses the Hosty SDK overlay, theme and launch bridges, and the Hosty design tokens with the IBM Plex fonts shipped in `@hosty-sdk/app`.

## Check

Requires Node.js 24 and npm. Run `npm ci` and `npm test`.
