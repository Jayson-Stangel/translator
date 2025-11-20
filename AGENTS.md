# Repository Guidelines

## Project Structure & Module Organization
The monorepo has two active workspaces: `server/` (Express API) and `frontend/` (Vite + React UI). Server entry point is `server/index.js`, which exposes `/api/health` plus `/api/realtime-session` and, when `frontend/dist/` exists, also serves the bundled UI. React source lives in `frontend/src/` with `App.jsx` providing realtime translation flows, shared styles in `App.css` and `index.css`, and static assets under `frontend/public/`. Node-specific configs (`package.json`, `.env`) sit at the root; frontend tooling (`vite.config.js`, `eslint.config.js`) stays inside `frontend/`.

## Build, Test, and Development Commands
- `npm run dev` (root): starts Express and Vite together via `concurrently`, ideal for day-to-day work.
- `npm run server` (root): launches only the API for debugging webhook or env issues.
- `npm run frontend` or `npm --prefix frontend run dev`: hot-reloads the client without touching the API.
- `npm run frontend:build` and `npm run frontend:preview`: produce and inspect the production bundle; required before deploying the server that serves static assets.
- `npm --prefix frontend run lint`: runs ESLint across the React codebase; keep it clean before pushing.

## Coding Style & Naming Conventions
Use 2-space indentation everywhere. Prefer modern ES modules client-side and CommonJS server-side (per current setup). Components and hooks live in `PascalCase` files (`App.jsx`, `WaveformCanvas.jsx` if added). Internal variables/functions should be `camelCase`; environment variables remain screaming snake case (`OPENAI_REALTIME_MODEL`). Keep React components pure and hook-first; isolate network/helpers into dedicated modules when they exceed ~150 lines. Run `npm --prefix frontend run lint` before committing to catch formatting issues.

## Testing Guidelines
Automated tests are not yet implemented; add new tests under `frontend/src/__tests__/` (Vitest or React Testing Library) or `server/__tests__/` (Jest) when you introduce non-trivial logic. Aim for ~80% coverage on shared parsers (e.g., `tryParseBilingualPayload`) and any request/response helpers. Until harnessed tests exist, manually verify via `npm run dev`, confirm `/api/health` returns `{"status":"ok"}`, and ensure the UI shows synced Spanish/English output under simulated speech.

## Commit & Pull Request Guidelines
Commits in history use short, imperative present-tense summaries (`ensure spanish translation always emitted`). Follow that style, referencing tickets when available (`feat: add waveform overlay #123`). Each PR should include: purpose paragraph, testing evidence (commands + screenshots of bilingual transcript), and any env/config implications. Link relevant issues, request at least one reviewer familiar with either React or Express, and avoid bundling unrelated refactors; small, focused diffs keep realtime debugging manageable.

## Security & Configuration Tips
Never commit `.env` files; supply `OPENAI_API_KEY`, `OPENAI_REALTIME_MODEL`, and `OPENAI_REALTIME_URL` locally. Rotate keys used for demos, and prefer restricted API keys without training scopes. Sanity-check that `/api/realtime-session` logs stay free of secrets before uploading logs. When adding integrations, thread secrets through environment variables and document them here before usage.
