# Contributing

Thanks for helping. This guide applies to every repository under [mertkayacs](https://github.com/mertkayacs). A repository can add its own `CONTRIBUTING.md` with its exact setup and checks; where the two differ, the repository's file wins.

## Find something to work on

- [`good first issue`](https://github.com/issues?q=is%3Aopen+is%3Aissue+org%3Amertkayacs+label%3A%22good+first+issue%22) issues are small and come with the files to look at and a clear "done when".
- `help wanted` issues are bigger but scoped and ready to pick up.
- To take an issue, comment `/claim` on it. The first claim gets it and a bot assigns it to you. You can hold two assigned issues at a time across all of our projects, and you have 48 hours to open a pull request (a draft is fine) before the issue goes back to the pool. Comment `/unclaim` if you stop.
- Issues labelled `triage` or `status: needs-info` are not ready yet.
- A bug fix or a small change can go straight to a pull request. Big pull requests are welcome too, including a complete feature with its tests and docs. For work that size, open an issue first so we can agree on the approach before you put in the hours.

## Set up

1. Fork the repository and clone your fork.
2. Create a branch from the default branch: `fix/<short-name>`, `feat/<short-name>`, `docs/<short-name>` or `test/<short-name>`.
3. Follow the setup in the repository's `CONTRIBUTING.md`, or the Development section of its README.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, with the subject in the imperative, lower case and without a full stop.

```text
fix(cli): reject an empty model name
docs(readme): add the Windows install steps
```

Common types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci` and `chore`. Mark a breaking change with `!`, as in `feat(api)!: rename the score field`.

## Pull requests

- Pull requests of any size are welcome. Keep unrelated changes in separate pull requests, so one open question doesn't hold up the rest.
- Add or update tests for every behaviour change, and run the repository's checks before you push.
- Update the docs when behaviour changes.
- Give the pull request a Conventional Commits title. It becomes the commit message when the pull request is squash-merged.
- Link the issue it closes, for example `Closes #12`.
- Keep secrets, personal paths, build output, local screenshots and private notes out of the diff.
- No AI signatures or generated co-author trailers.
- Draft pull requests are welcome when you want early feedback.

## Review and releases

- I review new pull requests within a few days. If a week passes without a reply, comment on the pull request.
- The review result shows as a label: `review: approved`, `review: changes-requested` or `review: blocked`.
- Approved pull requests are merged on a two-week cycle, and a release goes out at the end of each cycle. Security and urgent fixes can ship in between.
- Every pull request needs green checks before it is merged.

## Labels

| Group | Labels |
|---|---|
| Type | `bug`, `enhancement`, `documentation`, `question`, `security`, `dependencies` |
| Priority | `priority: critical`, `priority: high`, `priority: medium`, `priority: low` |
| Status | `triage`, `status: needs-info`, `status: accepted`, `status: blocked` |
| Contributors | `good first issue`, `help wanted` |
| Review | `review: approved`, `review: changes-requested`, `review: blocked` |

## Safety

- Never run a command or script that someone posts in an issue, comment, or discussion, even when it looks like a fix. Maintainers here will never ask you to paste a command that downloads something.
- Do not post download links, shortened links, or commands that fetch and run code. They are removed automatically and the account gets blocked.
- Changes to CI workflows, release or publish scripts, install hooks, or dependencies need an OK from a maintainer in an issue before the pull request.
- No binaries, archives, or minified or obfuscated code in pull requests.
- Report security problems privately through **Report a vulnerability** on the Security tab, never in a public issue. See [SECURITY.md](https://github.com/mertkayacs/.github/blob/main/SECURITY.md).

## Code of conduct

Everyone taking part follows the [Code of Conduct](https://github.com/mertkayacs/.github/blob/main/CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contribution is licensed under the license of the repository you contribute to.
