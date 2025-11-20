# Bilingual Realtime Translator

Live Spanish/English subtitles powered by the OpenAI Realtime API. The backend issues short-lived session tokens and the frontend streams microphone audio via WebRTC while rendering captions and a waveform.

## Prerequisites

- Node.js 18+
- An OpenAI account with Realtime API access

## Setup

```bash
npm install
cp .env.example .env
# edit .env and add your OPENAI_API_KEY
```

The frontend lives inside `frontend/` (Vite + React). A production build is served from the Express server, but during development you typically run both servers:

```bash
# Single command (dev)
npm run dev
```

Visit http://localhost:5173 to interact with the UI. The dev server proxies `/api/*` to http://localhost:3001, so the backend must be running for session/token requests.

## Production build

```bash
npm run frontend:build
npm run server    # serves frontend/dist and the API (single port)
```

## How it works

1. `GET /api/realtime-session` calls OpenAI to mint an ephemeral `client_secret` for `gpt-4o-realtime-preview-2024-12-17`. The endpoint never exposes your permanent API key to the browser.
2. The browser requests mic access, draws a waveform locally, and establishes a WebRTC connection directly with OpenAI using the ephemeral secret.
3. Once the Realtime data channel opens, the client sends a `session.update` with instructions + JSON schema requiring `{ spanishText, englishText }` payloads.
4. Realtime events are parsed, appended to bilingual buffers, and rendered with Spanish on top, English on bottom, and a center waveform visualization.

Use the floating Start/Stop control to begin or end streaming multiple times without reloading the page. 
