# Project Setup — Monorepo Scaffold

## Overview

Create the empty monorepo both apps will live in: a Next.js web app, an Express API, and a shared types package. No product features yet — this spec ends when both dev servers run and the build passes.

**Depends on:** nothing (first spec)

## Requirements

### Workspace root

- npm workspaces with `apps/*` and `packages/*`
- Root scripts: `dev` (both apps together), `build`, `test`, `lint`
- `.gitignore`, `.env.example`, `README.md`
- TypeScript strict mode everywhere

### `apps/web` — Next.js

- `npx create-next-app@latest` — App Router, TypeScript, `src/` directory, Tailwind
- Pin versions after scaffold: Next `16.3.6`, React `19.3.0`, Tailwind `4.3.3`
- Delete boilerplate: default page content, starter CSS, demo assets, `public/*.svg`
- Route group folders created empty: `src/app/(auth)/`, `src/app/(dashboard)/`, `src/app/admin/`
- Placeholder home page that renders the app name

### `apps/api` — Express

- Express 5 + TypeScript, `tsx watch` for dev
- `src/index.ts` with: `helmet`, `cors` (credentials enabled, origin from env allowlist), `express.json()`, `cookie-parser`
- Folders created empty: `src/middleware/`, `src/modules/`, `src/iclock/`
- `GET /health` → `{ status: "ok" }`

### `packages/shared`

- Plain TypeScript package exporting shared types
- Seed it with the enums both sides need: `Role`, `ModuleCode`
- Both apps import from it successfully

## Notes

### Versions

Scaffold with `@latest`, then **pin exact versions** in each `package.json`. See `project-overview.md` §5.

### Tailwind v4

There is no `tailwind.config.js` in v4. Theme config is CSS-first in `globals.css`. Leave it mostly empty here — spec 03 fills in the tokens.

### Environment

`.env.example` should list the variables we already know we need:

```
DATABASE_URL=
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
COOKIE_DOMAIN=
WEB_ORIGIN=http://localhost:3000
API_PORT=4000
```

Do **not** commit a real `.env`.

### Out of scope

Database, auth, UI components, deployment config. Those are specs 02, 03 and 04.

## Testing

1. `npm install` at the root succeeds with no peer-dependency errors
2. `npm run dev` starts both apps — web on `:3000`, api on `:4000`
3. Open `http://localhost:3000` — placeholder page renders, no console errors
4. `curl http://localhost:4000/health` returns `{"status":"ok"}`
5. Import a type from `packages/shared` in both apps — TypeScript resolves it
6. `npm run build` passes for both apps
7. `npm run lint` passes
