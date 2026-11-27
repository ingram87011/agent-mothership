# Agent Mothership — Lab Map

**Verified 2026-11-27.** Remote agent terminal plus reverse-engineering lab.
Read `AGENTS.md` for posture, then `CONTEXT.md` → **NEXT SESSION JOB** and
`SESSION_MEMORY.md` → **Active handoff** for current work. Older notes in this
repo contain claims that were once true and are now stale. Verify with
`python3 tools/doctor.py`, `node tools/runner/runner.mjs status`, and
`opencode mcp list` before trusting them.

## Live stack

| Piece | Status | Path / command |
|---|---|---|
| REA MCP engine | **connected**, patched v6.8.0 | `upgrade-6.8/scripts/rea.mjs mcp`, pinned in `~/.config/opencode/opencode.json` |
| Legacy REA fork | v6.0.0, local commit only | `reverse-engineer-anything/` (`46f8c3cbf`) |
| Ledger | 4 artifacts / 529 findings / 0 analyzed | `node tools/runner/runner.mjs status` |
| Toolchain | complete, 0 optional gaps | `python3 tools/doctor.py` |
| dsh driving surface | installed, **not running** | `infrastructure/dsh/rea-mcp.yml` still pins 6.0.0 |
| Headroom proxy | **not running**, CLI absent | `scripts/session-start.sh` if needed |
| Web terminal | Express + WebSocket + node-pty | `npm run web-terminal` |
| Superpowers skills | active | Use the `skill` tool |

Hard blockers on this image: ptrace denied, no `/dev/kvm`, no docker daemon, no
`cap_net_admin`. Static analysis is the mode. Ghidra 12.1.4 + JDK 21 live at
`/opt/`. Never trust `rea doctor` alone for provider status on Debian 12 — ask
the running server.

## Layout

| Path | What it is |
|---|---|
| `AGENTS.md` | Operating posture and current-state snapshot |
| `CONTEXT.md` | Environment, REA status, MCP lifecycle, next job |
| `SESSION_MEMORY.md` | Long-running session log and handoff |
| `GAMEPLAN.md` | REA × dsh plan, marked with what is actually done |
| `REA_CREDENTIAL_CAPTURE.md` | Fork code map, switch, verification ledger |
| `upgrade-6.8/` | **Live engine** — v6.8.0 worktree with the credential-capture patch |
| `reverse-engineer-anything/` | Legacy v6.0.0 fork; `upgrade-6.8` is a worktree of this repo |
| `.agents/skills/` | REA skill; hash pinned in `skills-lock.json` |
| `tools/runner/` | Content-addressed discovery/triage ledger (`ledger/ledger.db`) |
| `patches/rea-credential-capture-6.8/` | Durable two-commit patch set for stock REA 6.8.0 |
| `tools/` | REA oracle helpers, recon/IDOR tooling, doctor, secret scan |
| `findings/` | Run reports, origin-IP research, binary-diff notes |
| `bounties/` | Methodology + README; no submission stash on this box |
| `web-terminal/` | Browser terminal server and static UI |
| `infrastructure/` | dsh overlay, plugins, home-server tunnel setup |
| `home-server/` | 24/7 setup scripts, Dockerfile, tunnel unit |
| `scripts/` | Bootstrap / memory restore / session-start helpers |
| `gemini/`, `gemini-cli`, `gemini-chat` | Historical Gemini↔Claude proxy experiments; not running |
| `godmode/`, `headfull/`, `headless/` | Container/PTY terminal experiments |
| `spartacus/`, `suit/`, `resume/`, `scratch/`, `data/`, `contracts/` | Reference material and scratch space |

## Commands that matter

```sh
python3 tools/doctor.py                          # toolchain + REA env + hard blockers
opencode mcp list                                # expect: ✓ rea  connected
node tools/runner/runner.mjs status              # ledger state
node tools/runner/runner.mjs queue --limit 10    # next triaged artifacts
node tools/runner/runner.mjs report --out report.md
npm run web-terminal                             # browser PTY on :2000
npm run check:fast --prefix upgrade-6.8          # engine typecheck + lint
```

REA CLI flags are kebab-case; MCP tool arguments are snake_case. The MCP child
is launched from outside the workspace — nothing in this repo registers it.
If `rea_*` tools vanish, see `CONTEXT.md` → **MCP lifecycle** before assuming
the engine is broken.

## Research state

- **S1** (`turbo`) and **S2** (`jscpd`) smoke tests ran 2026-11-10; report at
  `findings/s1-s2-run-2026-11-10.md`. S2's function-level pseudocode step is
  still open.
- **S3** (the full discovery → triage → route → ledger → report loop) has not
  run. Scope is still an open decision in `GAMEPLAN.md` §9.
- The credential fork's proof is in `REA_CREDENTIAL_CAPTURE.md` §4a/§4b. The
  live switch is `REA_CAPTURE_CREDENTIALS=1`; set it to `0` for upstream
  redaction. Capture is for *evidence about headers*, not for pasting live
  tokens into reports.

## Git

`origin` is `github.com/ingram87011/agent-mothership`. The engine fork's own
`origin` is a third-party GitHub account, so the engine worktree stays local and
its work is preserved as patches in `patches/rea-credential-capture-6.8/`.
Secrets (`.env*`, `.submission/`, `tmp/`, logs) are gitignored.
