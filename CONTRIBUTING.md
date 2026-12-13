# Contributing to ClaudeLens

Thanks for your interest in improving ClaudeLens! It's an Electron + React + TypeScript app that reads Claude Code's local data from `~/.claude/`. This guide covers everything you need to get a local environment running and land a change.

Participation in this project is covered by our [Code of Conduct](CODE_OF_CONDUCT.md).

## Prerequisites

- **Node 22 or later** (CI runs on Node 22 and 24)
- **npm**
- **[Claude Code](https://claude.ai/code)** installed and used at least once, so that `~/.claude/` exists with real data to render.
- **An OS to develop on** — macOS is the primary target (packaging produces a `.dmg`); Linux (AppImage) and Windows (NSIS) are supported as experimental and are built by CI on every release.

## Local development

```bash
npm ci
npm run dev      # Vite dev server + Electron in parallel
```

`npm run dev` runs Vite, the Electron TypeScript compiler in watch mode, and Electron itself once the dev server is ready.

## Useful scripts

| Script                   | Description                                                         |
| ------------------------ | ------------------------------------------------------------------- |
| `npm run dev`            | Vite dev server + Electron in parallel                              |
| `npm run build`          | Compile the Electron main process (tsc) + Vite build                |
| `npm run typecheck`      | Type-check the renderer, Electron, and tests without emitting files |
| `npm run lint`           | Run ESLint over the repo                                            |
| `npm run lint:fix`       | Run ESLint and auto-fix                                             |
| `npm run format`         | Format the repo with Prettier                                       |
| `npm run format:check`   | Check Prettier formatting without writing                           |
| `npm test`               | Run the Vitest suite once                                           |
| `npm run test:watch`     | Run Vitest in watch mode                                            |
| `npm run electron:build` | Package a distributable macOS `.dmg`                                |

## Project structure

- `electron/` — Electron main process, preload, and backend modules (`electron/modules/`)
- `src/` — React renderer (single-page UI)

See [`CLAUDE.md`](CLAUDE.md) for the detailed architecture: IPC namespaces, the file watcher, the IPC result shape, project identity hashing, and key conventions.

## Code style

- Run `npm run format:check` and `npm run lint` before opening a PR. CI rejects formatting differences and lint warnings.
- To format only the files you changed, run `npx prettier --write <files>`.
- Keep functions small and use meaningful names.
- Add comments only for non-obvious logic.

## Testing

- **Vitest** runs backend and renderer tests under `test/`. Use `npm test -- <file>` to run a specific test file.
- Add or update tests when you change a pure backend module or a renderer hook that manages stream or cache state. See the [testing guidance](CLAUDE.md#tests) for renderer setup and integration-test examples.
- For visual changes, also check the layout and styling with `npm run dev`.

## Reporting bugs and requesting features

- **Bugs** and **feature requests** go through the [issue templates](https://github.com/giulio333/ClaudeLens/issues/new/choose) — they ask for the ClaudeLens version, OS, and `claude --version`, which is what triage needs first.
- **Questions and rough ideas** belong in [Discussions](https://github.com/giulio333/ClaudeLens/discussions) rather than issues.
- **Security vulnerabilities** must never be filed publicly — see [SECURITY.md](SECURITY.md).

## Pull requests

Use the [PR checklist](.github/pull_request_template.md) to verify changes locally before opening a PR.

[CI](.github/workflows/ci.yml) runs formatting, type checking, linting, tests, and the build on pushes to `main` and on PRs. It also checks that the real `claude` CLI launches through `node-pty` on Linux, macOS, and Windows and that the Electron app packages on Linux. CI must pass before merging.

**Commit and PR conventions:**

- Commit messages in **English**, using conventional-commit prefixes (`feat`, `fix`, `chore`, `ci`, `perf`, `docs`).
- Reference the related issue number in the PR subject, e.g. `(#27)`.

Repo: <https://github.com/giulio333/ClaudeLens>
