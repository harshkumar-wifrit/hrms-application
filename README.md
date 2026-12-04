# HRMS

Multi-tenant HRMS SaaS — biometric attendance, Core HR, leave & reports, sold module by module.

See [`context/project-overview.md`](context/project-overview.md) for the full product spec, [`context/coding-standards.md`](context/coding-standards.md) for conventions, and [`CLAUDE.md`](CLAUDE.md) for AI-assistant guidance.

## Structure

```
apps/web/      Next.js (App Router) — presentation only
apps/api/      Express — all business logic
packages/shared/  Types, Zod schemas and enums shared by both apps (src/ split by domain, index.ts is a barrel)
```

## Getting started

```bash
cp .env.example .env   # fill in the values
npm install
npm run dev             # web on :3000, api on :4000
```

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Runs `apps/web` and `apps/api` together |
| `npm run build` | Builds `packages/shared`, then both apps |
| `npm run test` | Runs tests in every workspace that has them |
| `npm run lint` | Lints every workspace that has a lint script |
