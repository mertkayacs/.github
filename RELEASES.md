# Release schedule

Releases run on a two-week cycle through the shared [release train](.github/workflows/release-train.yml).

1. release-please keeps a release pull request open from Conventional Commits and updates `CHANGELOG.md`.
2. On the repository's day, at 07:00 UTC (10:00 Europe/Istanbul), the train runs CI on that pull request.
3. If every required check passes, the train merges it, tags `vX.Y.Z`, creates the GitHub release and starts the publish workflow.
4. If nothing is releasable, or a check fails, nothing is merged.

Week **a** starts on Monday 2026-12-14. Weeks alternate a, b, a, b.

| Repository | Week | Day | Publishes to |
|---|---|---|---|
| [EschatiaLabs/Deixis](https://github.com/EschatiaLabs/Deixis) | a | Tuesday | GitHub Releases |
| [reevesagents](https://github.com/mertkayacs/reevesagents) | a | Tuesday | npm (`reevesagents`, `reevesagents-win`), MCP Registry, Homebrew tap |
| [xdfdet](https://github.com/mertkayacs/xdfdet) | a | Wednesday | GitHub Releases |
| [ultramod](https://github.com/mertkayacs/ultramod) | a | Wednesday | npm (`ultramod`) |
| [postkitty](https://github.com/mertkayacs/postkitty) | a | Thursday | GitHub Releases |
| [jevalt](https://github.com/mertkayacs/jevalt) | a | Thursday | GitHub Releases, PyPI once enabled |
| [tholos](https://github.com/mertkayacs/tholos) | b | Tuesday | GitHub Releases, GHCR image, PyPI once enabled |
| [jevoss](https://github.com/mertkayacs/jevoss) | b | Tuesday | GitHub Releases, PyPI once enabled |
| [gmail-cleaner-ai](https://github.com/mertkayacs/gmail-cleaner-ai) | b | Wednesday | GitHub Releases |
| [reevesagents-skill](https://github.com/mertkayacs/reevesagents-skill) | b | Wednesday | GitHub Releases |
| [MyArchRice](https://github.com/mertkayacs/MyArchRice) | b | Thursday | GitHub Releases |

The Homebrew tap follows npm on its own schedule. This repository is tagged by hand.

## Run it by hand

Actions, **release-please**, Run workflow:

- `dry-run` previews the next release and dry-runs the publish workflow.
- `train` merges and publishes now if the release pull request is green.
- `update` only refreshes the release pull request.
