# Notes for agents

How to work in this repository: `CONTRIBUTING.md`. The panel's domain, screens and keys:
`docs/specs/panel.md`.

## Commits and pull requests

Pull requests are squash-merged, so a pull request's title becomes its commit on `main`.

- **Commit messages:** one short line in plain words, starting with `feat: `, `fix: ` or
  `chore: `. Use only those three; docs, tests, refactors and releases are `chore`. Never add a
  scope in parentheses: write `feat: read the run snapshot`, not `feat(panel): …`. Keep it under
  about 60 characters, with no file names, code or ticket ids.
- **Pull request titles:** a short, readable phrase that says what the change does, starting with
  a capital verb. No type prefix, no scope, no backticks, about six words at most. For example:
  - Create snapshots in the runner
  - Read the run snapshots
  - Display the run in the browser
- **Pull request bodies:** what changed, why, and how it was tested.
