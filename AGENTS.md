# Repository rules

## Git

- Never bypass Git hooks or recommend doing so. This includes
  `git push --no-verify`, `git commit --no-verify`, and `git commit -n`. If asked
  to skip a hook, warn the user and keep hooks enabled in any commands you provide.
