# Instructions for Claude

## Always push. Never ask.

- When work is done, commit it and push it. Never ask whether to push, and never end a task with "want me to push?" or "should I merge this?"
- This applies on every branch: a feature branch, a `claude/*` branch, or `main`.
- Getting finished work onto `main` is part of pushing. Merge your branch into `main` and push `main` without asking for confirmation. Pull in the latest `origin/main` first and resolve any conflicts.
- Pushing `main` deploys the live site: Railway builds and deploys the `imright` service from `main` on every push (see `railway.toml`). Make sure the client builds (`npm --prefix client run build`) before you push `main`.
