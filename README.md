# Game Guide

A voice walkthrough companion for Hosty, with Starfield and Subnautica 2 presets.

## Use

Install using Hosty and sign in. For voice, add a project key with GPT-Live access to the OpenAI API key setting, then restart Game Guide. Never commit the key. Open the app as a top-level page over HTTPS or localhost and allow microphone access.

Profiles are saved in the current browser. Audio is sent to OpenAI over WebRTC; Game Guide does not record sound or save transcripts. Quest checks use Responses with web search. Source and spoiler guidance is best-effort.

## Check

Requires Node.js 24 and npm. Run `npm ci` and `npm test`.
