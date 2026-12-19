# Chrome Workspaces

A Chrome side-panel extension and a local Node helper that pair each Chrome window or tab group with a `claude` terminal. macOS only.

Read before changing things:

- [docs/architecture.md](docs/architecture.md): how the pieces fit, and the non-obvious behaviour.
- [docs/development.md](docs/development.md): commands, workflow, conventions.
- [docs/releasing.md](docs/releasing.md): cutting a release.

Essentials: work on a branch, never commit on `main`; run `npm run format`, `npm run check`, `npm run typecheck`, `npm run test:coverage` and `npm run build:extension` before committing; message shapes live in `shared/protocol/protocol.ts`; a module's test sits beside it; keep docs/features.md and docs/configuration.md in sync (the README stays high level); use placeholder names (`acme/app`, `PROJ-123`) in tests; every pull request description has **What and why** and **Screenshots**, visual proof of any visible change at side-panel width in light and dark, uploaded into the description on GitHub, never committed (see docs/development.md).
