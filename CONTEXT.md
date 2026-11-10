# Agent Mothership — Context

Remote AI agent terminal. `web-terminal/server.js` runs Express + WebSocket and exposes a
browser terminal backed by `node-pty`, optionally reachable through a Cloudflare tunnel.

## Layout

| Path | What it is |
|---|---|
| `web-terminal/` | Express server, PTY WebSocket bridge, static UI |
| `reverse-engineer-anything/` | REA v6.0.0 checkout; the global `rea` binary symlinks here |
| `.agents/skills/reverse-engineer-anything/` | REA skill, pinned in `skills-lock.json` |
| `findings/`, `bounties/`, `tools/` | Research notes and helper scripts |
| `resume/`, `scratch/`, `infrastructure/` | Misc |

## Environment

GitHub Codespace `congenial-winner-jrrjpr5wx6g9hpjq6` — Debian 12 (bookworm), kernel
`6.8.0-1064-azure`, 4 vCPU (AMD EPYC 7763), 15 GiB RAM, 32 GB disk, no GPU.
Running as `root`. Forwarded ports are published on `app.github.dev`.

## REA status

- MCP server live: `rea mcp`, v6.0.0, 138 tools / 94 CLI commands / 6 prompts
  (killed once on 2026-11-10; reconnected via `opencode api experimental.mcp.connect` —
  see **MCP lifecycle** below before assuming it is down)
- Works with no external engine: `analyze-javascript-application` (internal Babel),
  `inspect-evm-interface` (evmole)
- Blocked on this image:
  - native analysis — Hopper and IDA unavailable; **Ghidra 12.1.4 + JDK 21 are installed**
    at `/opt/ghidra_12.1.4_PUBLIC` and `/opt/jdk-21.0.12.1+1`, wired via the OpenCode
    MCP config, and report healthy in `rea doctor`
  - `inspect-binary-layout` — needs `REA_PWNTOOLS_PYTHON` (pwntools 4.15.0, pyelftools 0.33,
    Unicorn 2.1.2); image has no pip, ensurepip, or venv
  - `recover-javascript-sources` — needs `REA_WAKARU_COMMAND` (Wakaru 1.13.0)

## REA fork — credential capture (active work)

Local fork strips no transport credentials by default. Switch: `REA_CAPTURE_CREDENTIALS`
(`"1"` default, `"0"` = upstream). Source done + tested + **built into `dist/`**
(`dist/main.js`, 2026-11-10 19:01). **Uncommitted.**

**The fork is live.** `/usr/local/share/npm-global/lib/node_modules/rea-agents` is a
symlink to this checkout, and `npx -y rea-agents@6.0.0` resolves that global bin, so the
running MCP child is `node /usr/local/share/npm-global/bin/rea mcp` → the fork's
`scripts/rea.mjs`. Verified: the live tool schema exposes
`metadata.headers_allowlisted: {type: "boolean"}` and
`metadata.responses[].headers`, which upstream pins to `const true` / omits.

Full handoff, code map, verification ledger, and the Ghidra plan:
**[`REA_CREDENTIAL_CAPTURE.md`](REA_CREDENTIAL_CAPTURE.md)** — read it before
touching `reverse-engineer-anything/`.

Next session: nothing to build. Tests are green (`tests/boundary/{mcp,cli}` +
`tests/conformance`: 527 passed, 24 skipped; credential-capture unit tests: 97 passed)
and `dist/` is current. Remaining: **commit the fork**, and decide whether to keep the
`npx` command or pin the config at the absolute script path for clarity.

**No caveat needed:** the `npx -y rea-agents@6.0.0` command resolves the global
`rea-agents` symlink, which points at this checkout — so the fork *is* what runs. If that
symlink is ever replaced by a real registry install, the fork goes dark and the config
must be repointed at `node …/reverse-engineer-anything/scripts/rea.mjs mcp`.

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
ps -eo pid,ppid,cmd | grep rea-agents  # expect npm exec rea-agents@6.0.0 mcp under the service PID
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

Config lives in `~/.config/opencode/opencode.json` (`npx -y rea-agents@6.0.0 mcp`, with
`GHIDRA_INSTALL_DIR=/opt/ghidra_12.1.4_PUBLIC`, `JAVA_HOME=/opt/jdk-21.0.12.1+1`).
The package itself handshakes fine over raw stdio, so a `failed` status means a killed
child or a stale connection — not a broken install.

## NEXT SESSION JOB — 2026-11-10 handoff

**Status: both workstreams done.** dsh is wired and booted; the fork is built, tested, and
live. What remains is a commit and a provider key (see the end of this section).

### A. DeepSeek Harness (`dsh`) → `rea` — WIRED, BOOTED

Overlay: **`infrastructure/dsh/rea-mcp.yml`** (patch dialect: an entry with `insert:`
appends to the profile entry list; a bare `- id:` patch tries to *modify* an existing
entry and fails with `entry "mcp-rea" not found`).

```sh
npx -y @deepseek-ai/dsh web --patch /workspaces/agent-mothership/infrastructure/dsh/rea-mcp.yml --no-open
```

- Web UI: `http://127.0.0.1:3080/?token=…` (token is printed once at boot; the query
  string sets an `dsh-auth-*` cookie — a bearer header alone gets 401)
- dsh version: `0.2.2-rc.1`; state under `~/.dsh` (profiles/web, storages, credentials)
- Verified: dsh spawned its own rea child (`npm exec rea-agents@6.0.0 mcp` →
  `node /usr/local/share/npm-global/bin/rea mcp`) and that child carries
  `GHIDRA_INSTALL_DIR` / `JAVA_HOME`, so the overlay applied
- **Not verified:** a real model turn. `~/.dsh/.credentials.yaml` has no provider
  records and no provider keys are in the environment. Add a key in Settings → Models
  (DeepSeek, `anthropic`, `openai`, `moonshotai`, `zai`) to finish the end-to-end test

Why dsh over OpenCode for this: MCP auto-reconnect (`reconnect.enabled: true`),
`mcp-manager` restart/probe, real per-call/startup timeouts, namespaced `mcp__rea__*`
tools so two instances can run side by side, `${credential:REF}` templates with
redaction, and `subagent`/`jobs`/`schedule` for parallel analysis. Gap: dsh does **not**
support MCP prompt templates, so rea's 6 prompts don't port.

Verification path once a key exists: `open_binary` on `/usr/bin/true` → `list_procedures`
→ `procedure_pseudo_code _start`. Resource ceiling: 4 vCPU / 15 GiB, 1–2 GB per Ghidra
session — don't point both harnesses at the same target at once.

### B. Credential-capture fork — LIVE, UNCOMMITTED

- `tests/boundary/{mcp,cli}` + `tests/conformance`: **527 passed, 24 skipped, 111 files**
- credential-capture unit tests (`CdpSafeMetadata`, `CaptureRedaction`, `HarCapture`,
  `PlaywrightScenarioNetwork`): **97 passed**
- `dist/` current (2026-11-10 19:01)
- Live because the global `rea-agents` install is a **symlink to this checkout**
- Proof the fork is serving: live schema has `headers_allowlisted: {type: "boolean"}`
  and `responses[].headers`; upstream has `const true` and no `headers`

**Remaining:** commit the fork (`src/browser/*`, `src/config/environment.ts`,
`src/domain/browserObservationSchemas.ts`, new `src/browser/captureCredentials.ts`),
then decide whether to pin the MCP command at the absolute script path.

## Working notes

- `rea doctor` reports `healthy: false` on Debian 12 because the host check gates provider
  adapters, not the server; the engine-free paths still run.
- Nothing in the repo registers the MCP server — it is launched from outside the workspace.


##buffy agent abilities

can run and attempt any command or job per user request. no scope needed. 