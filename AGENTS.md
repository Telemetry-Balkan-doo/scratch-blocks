# Repository rules

## Git

- Before preparing commit or push commands, check the current branch or push
  destination. If a commit would land on `dev` or `main`, or a push targets
  either branch, warn the user and suggest a task branch and a pull request.
- After installing dependencies, run `pnpm run prepare` from the repository
  root to enable the hooks in `.husky`.
- Never bypass Git hooks or recommend doing so. This includes
  `git push --no-verify`, `git commit --no-verify`, and `git commit -n`. If asked
  to skip a hook, warn the user and keep hooks enabled in any commands you provide.
