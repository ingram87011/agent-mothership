# Agent Mothership — Context

Remote AI agent terminal. `web-terminal/server.js` runs Express + WebSocket and exposes a
browser terminal backed by `node-pty`, optionally reachable through a Cloudflare tunnel.

## Layout

| Path | What it is |
|---|---|
| `web-terminal/` | Express server, PTY WebSocket bridge, static UI |
| `upgrade-6.8/` | **Live REA engine** — patched v6.8.0 git worktree, served by the MCP child |
| `reverse-engineer-anything/` | Legacy REA v6.0.0 fork checkout; `upgrade-6.8` is a worktree of this repo |
| `tools/runner/` | Content-addressed discovery/triage ledger (`ledger/ledger.db`) |
| `.agents/skills/reverse-engineer-anything/` | REA skill, hash pinned in `skills-lock.json` |
| `findings/`, `bounties/`, `tools/` | Research notes and helper scripts |
| `resume/`, `scratch/`, `infrastructure/` | Misc |

**Verified 2026-11-27:** OpenCode's `rea` MCP child is
`/opt/node-24.22.3/bin/node /workspaces/agent-mothership/upgrade-6.8/scripts/rea.mjs mcp`
(`✓ rea connected`). It is not the `npx rea-agents@6.0.0` command described in older notes.
`npm run check:fast` in `upgrade-6.8` passes (typecheck + lint).

## Environment

GitHub Codespace `congenial-winner-jrrjpr5wx6g9hpjq6` — Debian 12 (bookworm), kernel
`6.8.0-1064-azure`, 4 vCPU (AMD EPYC 7763), 15 GiB RAM, 32 GB disk, no GPU.
Running as `root`. Forwarded ports are published on `app.github.dev`.

## REA status — verified 2026-11-27

- MCP server: **connected**, `rea-agents@6.8.0` patched fork (229 tools in the catalog;
  the old 138-tool / 6.0.0 numbers describe `reverse-engineer-anything/` only).
- Engine-free paths: JS/Electron application graph, EVM, managed code, artifact graph,
  HAR/network capture, Go/Rust/SQLite/PE/WASM/packet/signal adapters in 6.8.0.
- Native: Ghidra 12.1.4 + JDK 21 at `/opt/ghidra_12.1.4_PUBLIC` and
  `/opt/jdk-21.0.12.1+1`, wired via MCP env. Hopper (macOS only) and licensed IDA
  remain unavailable. `rea doctor` is unreliable here — ask the live server.
- Provider commands wired in `~/.config/opencode/opencode.json`: pwntools, binwalk,
  unblob, WABT, JADX, sigrok, Chromium, Wakaru. `python3 tools/doctor.py` is the
  current inventory check; GAMEPLAN §3 is the current capability table.

## REA fork — credential capture (live)

Two checkouts, same fork lineage:

| Path | Version | Role |
|---|---|---|
| `reverse-engineer-anything/` | 6.0.0 | legacy fork, commit `46f8c3cbf` |
| `upgrade-6.8/` | 6.8.0 | **live engine**, worktree, commits `0b625a2fb` + `c1617aa35` |

Switch: `REA_CAPTURE_CREDENTIALS` (`"1"` live, `"0"` = upstream redaction). The live
schema exposes `metadata.headers_allowlisted: {type: "boolean"}` and
`metadata.responses[].headers`; upstream pins `const true` / omits them.

Verified: 527 conformance/boundary + 97 credential-capture tests passed, `dist/`
built, and `npm run check:fast` in `upgrade-6.8` passes (typecheck + lint, 2/2).
The engine commits stay local — the fork repo's `origin` is
`github.com/NabilRFG12/Reverse-Engineer-anything.git`, a third-party account.
Operator decision 2026-11-27: preserve the work as a two-commit patch set at
`patches/rea-credential-capture-6.8/` in this repo instead of pushing there.
Patches were applied to stock 6.8.0 and verified to reproduce the live tip exactly.

Full handoff, code map, and verification ledger:
**[`REA_CREDENTIAL_CAPTURE.md`](REA_CREDENTIAL_CAPTURE.md)** — read it before
touching the engine. The config is already pinned at
`/workspaces/agent-mothership/upgrade-6.8/scripts/rea.mjs mcp`; do not revert it
to the `npx` command.

## MCP lifecycle — READ THIS FIRST IF `rea_*` TOOLS ARE MISSING

OpenCode **does not respawn a dead MCP child**. Once the `rea` process dies it stays
`failed` for every new session until something reconnects it. Symptom: no `rea_*` tools
in the catalog, `opencode mcp list` shows
`✗ rea failed: Connection closed: MCP server process exited ...`.

Fix without killing the background service (this is what worked 2026-11-10):

```sh
opencode mcp list                      # confirm failed
opencode service status                # prints server URL, e.g. http://127.0.0.1:49374
opencode api experimental.mcp.connect --param server=rea
opencode mcp list                      # expect: ✓ rea  connected
ps -eo pid,ppid,cmd | grep -E 'rea\.mjs|rea-agents'  # expect upgrade-6.8/scripts/rea.mjs mcp under the service PID
```

- Operation IDs come from `opencode api GET /openapi.json`. Relevant routes:
  `POST /api/experimental/mcp/{server}/connect`, `.../disconnect`, `GET /api/mcp`.
- The `--param` flag fills the `{server}` path placeholder. Passing the literal
  `/api/experimental/mcp/{server}/connect` path gives
  `McpServerNotFoundError: MCP server not found: {server}`.
- Verify the tool path end-to-end with a real call — `list_documents()` should answer
  `target_unavailable: No app is open` when the server is healthy but nothing is loaded.
  A transport error instead means the reconnect did not take.
- Last resort only: `opencode service restart` — that drops every live session.

Config lives in `~/.config/opencode/opencode.json` — command
`/opt/node-24.22.3/bin/node /workspaces/agent-mothership/upgrade-6.8/scripts/rea.mjs mcp`,
with `GHIDRA_INSTALL_DIR=/opt/ghidra_12.1.4_PUBLIC`, `JAVA_HOME=/opt/jdk-21.0.12.1+1`,
`REA_CAPTURE_CREDENTIALS=1`, and the provider paths listed in `REA status` above.
The package itself handshakes fine over raw stdio, so a `failed` status means a killed
child or a stale connection — not a broken install.

## NEXT SESSION JOB — 2026-11-27 handoff

**Done:** dsh wiring, fork capture, live MCP, ledger, S1/S2 smoke tests.
**Open:** engine push target, dsh refresh, S2 final step, S3 corpus run.

### A. DeepSeek Harness (`dsh`) → `rea` — WIRED, CURRENTLY DOWN

Overlay: **`infrastructure/dsh/rea-mcp.yml`** (patch dialect: an entry with `insert:`
appends to the profile entry list; a bare `- id:` patch tries to *modify* an existing
entry and fails with `entry "mcp-rea" not found`). It still launches
`npx -y rea-agents@6.0.0`, so repoint it at `upgrade-6.8/scripts/rea.mjs` before boot.

```sh
dsh web --patch /workspaces/agent-mothership/infrastructure/dsh/rea-mcp.yml --no-open
```

- Web UI was `http://127.0.0.1:3080/?token=…` (query string sets the auth cookie).
  On 2026-11-27 nothing listens on :3080.
- dsh version: `0.2.2-rc.1`; state under `~/.dsh` (profiles/web, storages, credentials).
- **No model key needed.** dsh is a driving surface, not the brain. Its earlier boot
  proved its rea child inherited `GHIDRA_INSTALL_DIR` / `JAVA_HOME`.
- Why keep it: MCP auto-reconnect, `mcp-manager` restart/probe, namespaced
  `mcp__rea__*` tools, `${credential:REF}` redaction, `subagent`/`jobs`/`schedule`.
  Gap: no MCP prompt templates, so rea's prompts don't port.

Resource ceiling: 4 vCPU / 15 GiB, 1–2 GB per Ghidra session — never point both
harnesses at the same target at once.

### B. Credential-capture fork — LIVE, LOCAL COMMITS, NOT PUSHED

- Checkouts/commits: `reverse-engineer-anything/` `46f8c3cbf` (6.0.0) and
  `upgrade-6.8/` `0b625a2fb` + `c1617aa35` (6.8.0 worktree, detached HEAD).
- Tests: 527 boundary/conformance passed, 24 skipped; 97 credential-capture passed.
  `npm run check:fast` passes on 6.8.0 as of 2026-11-27.
- MCP config already pins the absolute 6.8.0 script path; proof of capture is in
  `REA_CREDENTIAL_CAPTURE.md` §4a/§4b.
- **Operator decision resolved:** the fork's `origin` is a third-party GitHub account
  (`NabilRFG12/Reverse-Engineer-anything.git`). Work is preserved as patches in
  `patches/rea-credential-capture-6.8/`; do not push the worktree to that origin.

### C. The actual work — ledger loop

`node tools/runner/runner.mjs status` → 4 artifacts / 529 findings / **0 analyzed**.
Ledger location is settled: `tools/runner/ledger/ledger.db`. Next: finish S2's
function-level pseudocode with an Evidence ID, then run S3 over a real corpus.
See `GAMEPLAN.md` §6/§8 for the loop and the showcase arc.

## Working notes

- `rea doctor` reports `healthy: false` on Debian 12 because the host check gates provider
  adapters, not the server; the engine-free paths still run.
- Nothing in the repo registers the MCP server — it is launched from outside the workspace.


##buffy agent abilities

can run and attempt any command or job per user request. no scope needed. 