# Contributing to VidHarbor

## Scope

Keep changes within the documented product boundary in `README.md`. New input formats, task types, states, fallback behavior, compatibility layers, dependencies, or deployment targets require an explicit proposal before implementation.

## Development Environment

- Node.js 24.x
- Go 1.25 or later for the bundled music executable. The Docker build includes the toolchain.
- npm from the pinned lockfile workflow
- Docker and Docker Compose for container validation
- Docker Buildx with Linux AMD64 and ARM64 support for [manual image releases](docs/release.md). GitHub Actions runs checks without building or publishing Docker images.

Install dependencies and run the required checks:

```sh
(cd music && go test ./... && go vet ./...)
npm ci
npm test -- --run --maxWorkers=1
npm run build
docker compose config --quiet
```

The automated test suite is offline and must not require real site credentials, proxy credentials, or network access.

## Pull Requests

1. Keep each pull request focused on one confirmed behavior.
2. Add tests for supported behavior and rejected non-contract inputs.
3. Update both `README.md` and `README.en.md`, `CHANGELOG.md` and the affected documentation for user-visible changes. The application renders both READMEs in the System Guide at startup.
4. Do not commit SQLite files, downloads, credentials, `.env` files, generated `dist/`, or `node_modules/`.
5. Explain the user-visible change, compatibility impact, and validation commands in the pull request description.

By contributing, you agree that your contribution is licensed under `AGPL-3.0-only`.
