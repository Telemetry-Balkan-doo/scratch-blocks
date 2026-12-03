# Scratch Blocks repository rules

## Source layout

- Scratch Blocks is a Blockly-based JavaScript library for the visual editor.
  Edit shared workspace and editor behavior in `core/`, common blocks in
  `blocks_common/`, and layout-specific blocks in `blocks_horizontal/` or
  `blocks_vertical/`. Check both layouts when changing shared behavior.
- Keep this project's Closure compiler and Webpack 4 build. `build.py` uses
  Python 3 and Java 17 to compile Closure sources before Webpack bundles the
  library. Make changes in source files and regenerate bundles through the
  build when needed.
- Keep message identifiers and placeholders intact. The localization tooling
  lives in `i18n/` and uses the messages under `msg/`.

## Development and checks

- In the ORB development workspace, use its pinned Node.js and pnpm versions
  and shared `pnpm-lock.yaml`. The workspace root owns dependency resolution
  and provides `pnpm build:blocks` for building this package.
- `pnpm run test:lint` runs ESLint only. The JSUnit tests are under
  `tests/jsunit/`. Run tests and builds only with explicit permission for
  the current task.

## Humanizer

- Read `.agents/skills/humanizer/SKILL.md` before editing documentation,
  comments or user-facing text. Preserve message keys, placeholders,
  technical terms and commands.

## Graphify

- Keep this repository's graph in `graphify-out/graph.json`. For questions about
  the code, run `graphify query "<question>"` from the repository root before
  searching source files. The workspace routes queries to this graph separately.
- After changing code, run `pnpm run graphify:update` to refresh the AST graph
  and apply canonical JSON formatting. Use `pnpm run graphify:check` to verify
  formatting and `pnpm run graphify:format` to fix it.
- If shared graph files conflict during a two-parent merge, resolve and stage
  source conflicts first, then run `pnpm run graphify:resolve`. Review the
  result before staging the graph files.
- The pre-commit hook checks staged Graphify JSON. Keep caches, manifests, and
  generated reports local.

## Git

- Before preparing commit or push commands, check the current branch or push
  destination. If a commit would land on `dev` or `main`, or a push targets
  either branch, warn the user and suggest a task branch and a pull request.
- After installing dependencies, run `pnpm run prepare` from the repository
  root to enable the hooks in `.husky`.
- Never bypass Git hooks or recommend doing so. This includes
  `git push --no-verify`, `git commit --no-verify`, and `git commit -n`. If asked
  to skip a hook, warn the user and keep hooks enabled in any commands you provide.
