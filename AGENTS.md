# Repository rules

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
