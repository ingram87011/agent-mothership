# REA 6.8.0 credential-capture patch set

Durable copy of the two local commits that turn stock `rea-agents@6.8.0` into the
engine currently serving OpenCode. The engine checkout itself is a **shallow,
detached** git worktree at `upgrade-6.8/` whose `origin` is a third-party GitHub
account; these patches are the portable artifact.

| Field | Value |
|---|---|
| Base | `160d821ac9a0310afcb8d1fc427862dd6508add5` (`chore(main): release rea-agents 6.8.0`) |
| Tip | `c1617aa35e8bf4a66e210e194420c322559cc7c8` (`fix(browser): thread capture credentials through the 6.8.0 capture path`) |
| Commits | `0b625a2fb` (retain by default), `c1617aa35` (thread switch through capture path) |
| Switch | `REA_CAPTURE_CREDENTIALS=1` (default), `0` = upstream redaction |

## Apply to a stock 6.8.0 checkout

```sh
git -C /path/to/rea checkout 160d821ac
git -C /path/to/rea apply patches/rea-credential-capture-6.8/0001-*.patch
git -C /path/to/rea apply patches/rea-credential-capture-6.8/0002-*.patch
npm run build
```

Order matters: `0002` depends on `0001`.

## Verification performed 2026-11-27

Both patches were applied in order to a clean stock-6.8.0 worktree and compared
against the live tip with `git diff --exit-code c1617aa35 -- .`. The result was
empty — including the new untracked file `src/browser/captureCredentials.ts` via
`git add -N`. That worktree was removed afterward.

Live engine also passes:

```sh
npm run check:fast --prefix upgrade-6.8   # typecheck + lint, 2/2
```

Behavioral proof (HAR with a bearer token + session cookie retained with the
switch `1`, redacted with `0`) is recorded in `REA_CREDENTIAL_CAPTURE.md` §4a/§4b.

## Regenerate

```sh
git -C upgrade-6.8 format-patch --no-signature -o patches/rea-credential-capture-6.8 \
  160d821ac..c1617aa35
```

Do not push the engine worktree to its configured `origin` without an explicit
operator decision — see `CONTEXT.md` → **NEXT SESSION JOB** §B.
