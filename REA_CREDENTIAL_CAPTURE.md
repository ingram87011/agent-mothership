# REA Fork — Credential Capture + Ghidra Handoff

**Status (2026-11-13): LIVE on the 6.8.0 checkout at `../upgrade-6.8`.** The `rea` MCP
server in `~/.config/opencode/opencode.json` now runs
`/workspaces/agent-mothership/upgrade-6.8/scripts/rea.mjs` with
`REA_CAPTURE_CREDENTIALS=1`. Proven end-to-end through MCP `tools/call
inspect_web_network_capture` on a HAR holding a bearer token + session cookie:
switch `1` returns all three values verbatim, switch `0` returns `null` for each.

**Two older installs are now irrelevant:** the 6.0.0 checkout at
`reverse-engineer-anything` (superseded) and the stock 6.9.0 npm package at
`/opt/node-24.22.3/lib/node_modules/rea-agents` (published `dist/` only, no source,
so it cannot carry the patch). Serving 6.8.0 is a deliberate downgrade from 6.9.0.
**Last session:** 2026-11-13
**Next session priority:** port the patch to 6.9.0+ when its source is available
again, so the credential fork stops trailing upstream (§4).

Read this before touching `upgrade-6.8/`. It records exactly what is
done, what is verified, what is not, and where the bodies are buried.

---

## 1. What this fork is

Upstream REA (`rea-agents` 6.0.0) deliberately strips transport credentials from
every browser capture path. Its own `AGENTS.md` mandates that policy. This fork
overrides it behind one environment switch so captures retain credentials.

The user's requirement: *"i want to see everything. all credentials, everything."*

**Switch:** `REA_CAPTURE_CREDENTIALS`

| Value | Behavior |
|---|---|
| `"1"` (default) | Credential header/cookie values are retained verbatim |
| `"0"` | Restores upstream redaction exactly |

Validated in `environmentSchema` (`src/config/environment.ts`), read at each
boundary through `src/browser/captureCredentials.ts`:

```ts
export const captureCredentialsFromEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
): boolean => environment.REA_CAPTURE_CREDENTIALS !== "0";
```

Deliberately **not** added to `AppConfig`. Each browser boundary already receives
an environment, so a config field would be dead weight and another thing to thread.

### Credential surfaces affected

`authorization`, `proxy-authorization`, `cookie`, `set-cookie`.

---

## 2. Code map — what changed

20 files modified, 1 new file, +239 / −22. All uncommitted in the working tree.

| File | Change |
|---|---|
| `src/browser/captureCredentials.ts` | **NEW.** Shared env resolver |
| `src/config/environment.ts` | `REA_CAPTURE_CREDENTIALS: z.enum(["0","1"]).default("1")` |
| `src/browser/BrowserScenarioSecrets.ts` | Exposes `readonly captureCredentials` |
| `src/browser/network/PlaywrightNetworkContent.ts` | Credential headers retained unless switch off |
| `src/browser/history/CaptureRedaction.ts` | `harCredential()` gated; ctor takes `captureCredentials = true` |
| `src/browser/history/HarCapture.ts` | `decodeHarCapture(text, sensitiveValues, captureCredentials = true)`; `projectHar` threads it |
| `src/browser/history/HarCaptureProcess.ts` | Child request schema gains `capture_credentials: z.boolean()` |
| `src/browser/history/HistoricalCaptureDecoder.ts` | Sends `capture_credentials` in the request JSON |
| `src/browser/CdpSafeMetadata.ts` | `safeResponseMetadata(..., captureCredentials)` emits raw response headers |
| `src/browser/CdpCaptureEventState.ts` | `readonly captureCredentials` on state interface |
| `src/browser/CdpCaptureEvents.ts` | Ctor takes `captureCredentials = true` |
| `src/browser/CdpCaptureEventHandlers.ts` | Passes the flag to `safeResponseMetadata` |
| `src/browser/CdpPageCapture.ts` | `CaptureContext.captureCredentials`; conditional limitation text; `headers_allowlisted: !captureCredentials` |
| `src/browser/CdpBrowserProvider.ts` | Ctor takes environment; stores flag; passes into `capturePage` |
| `src/composition/browserObservation.ts` | `createBrowserObservationProvider(environment = process.env)` |
| `src/domain/browserObservationSchemas.ts` | New `responses[].headers` array (default `[]`); `headers_allowlisted` widened `z.literal(true)` → `z.boolean()` |

### Tests added / updated

| File | Coverage |
|---|---|
| `src/browser/CdpSafeMetadata.test.ts` | New case: raw headers retained with capture on; existing cases now pass `false` |
| `src/browser/history/CaptureRedaction.test.ts` | Both switch states for header + cookie pointers |
| `src/browser/history/HarCapture.test.ts` | Retains auth header / request cookie / response cookie values; existing redaction test pinned to `false` |
| `src/browser/network/PlaywrightScenarioNetwork.test.ts` | Retains `Set-Cookie` by default; strips when `REA_CAPTURE_CREDENTIALS=0` |
| `tests/boundary/browser/cdpBrowserProvider.sensitive_data.test.ts` | Existing redaction test pinned to `REA_CAPTURE_CREDENTIALS: "0"`; new test asserts `set-cookie` + `x-model-context` survive with capture on and `headers_allowlisted === false` |

---

## 3. Verification ledger — what actually ran

| Command | Result |
|---|---|
| `npx tsc --noEmit` | **clean**, no output |
| `npx vitest run src/browser src/config.test.ts src/composition src/domain src/application src/server` | **202 files, 2239 tests passed** |
| `npx vitest run tests/boundary/browser/` | **36 files, 263 passed, 1 skipped** |
| `npx vitest run src/browser/history/CaptureRedaction.test.ts src/browser/history/HarCapture.test.ts src/browser/network/PlaywrightScenarioNetwork.test.ts src/browser/CdpSafeMetadata.test.ts` | 97 passed |
| `npx vitest run tests/boundary/browser/{cdpBrowserProvider.sensitive_data,historicalCaptureDecoder,cdpJsonShapeComparison}.test.ts src/domain/webBundleAnalyzer.test.ts` | 62 passed, 1 skipped |

### Previously unrun — now closed

- `tests/boundary/mcp/`
- `tests/boundary/cli/`
- `tests/conformance/`

**Update 2026-11-10 19:00:** this suite was first run against the stale `dist/` and
produced 2 failures — `mcpDoctor.test.ts` (spawns `dist/main.js`) and
`toolSchemaValidity.test.ts` (compares live catalog against source). Both were
stale-build artifacts, not defects.

**After `npm run build:cached`, full re-run is clean:**

```
Test Files  111 passed | 7 skipped (118)
Tests       527 passed | 24 skipped (551)
Duration    257.43s
```

**Gap closed.** The only outstanding checks are static: `npm run lint`,
`npm run format`, `npm run check:fast`, `npm run knip`.

---

## 4. Remaining steps, in order

```bash
cd /workspaces/agent-mothership/upgrade-6.8

# 1. Static checks  ← STILL TODO
npm run check:fast
npm run format
```

**Done 2026-11-13:** the 6.8.0 port was finished and committed as `c1617aa35`
(`CdpBrowserProvider` now forwards the resolved switch into `capturePage`,
`safeResponseMetadata` defaults fail-closed, two tests re-pinned to the new
defaults). `npx tsc --noEmit` clean, credential suites 244/244 green,
`npm run build:cached` FULL TURBO (dist already matched source), and the live MCP
server was repointed (§4a).

### 4a. How the live server is wired now

The config entry replaced the `/opt` 6.9.0 path:

```json
"command": ["/opt/node-24.22.3/bin/node",
            "/workspaces/agent-mothership/upgrade-6.8/scripts/rea.mjs", "mcp"],
"environment": { ..., "REA_CAPTURE_CREDENTIALS": "1" }
```

Backup of the previous config: `~/.config/opencode/opencode.json.bak.20261113-170140`.
OpenCode hot-reloads the config and respawns the child by itself —
`opencode mcp list` shows `✓ rea connected`, and `pgrep -f "rea.mjs mcp"` shows it
serving the `upgrade-6.8` path. `opencode api experimental.mcp.connect` is **not**
needed and in fact 404s (`McpServerNotFoundError`) — the earlier note about it in
`AGENTS.md` does not apply to this OpenCode build.

### 4b. Reproducing the proof

```bash
node /tmp/rea-capture-proof.mjs --switch 1   # RETAINED x3
node /tmp/rea-capture-proof.mjs --switch 0   # absent x3
```

It spawns exactly the config's command, does `initialize` → `tools/call
inspect_web_network_capture` on `/tmp/capture-proof.har` (bearer token + session
cookie), and greps the reply for the literal secret values.

**Done 2026-11-10 19:01:** `npm run build:cached` succeeded. `dist/` is current:
`dist/browser/captureCredentials.js` exists and `dist/main.js` is stamped `19:01:55`.

**Done 2026-11-10 19:04:** the live MCP server tree was stopped
(pids 1543 → 1575 → 1576). It was `npm exec rea-agents@6.0.0 mcp`, and
`/usr/local/share/npm-global/lib/node_modules/rea-agents` is a **symlink to this
checkout** — so the running server always serves our `dist/main.js`.

**BLOCKED — needs a human:** OpenCode did **not** respawn the server. The MCP client
(pid 1389, `opencode serve`) holds a dead connection, and the `rea` tool catalog was
dropped from this session. **Restart OpenCode** (or reconnect the MCP server) to spawn
the new binary. Until then, rea tools are unavailable in the running session.

### How the server is launched

`~/.config/opencode/opencode.json`:

```json
"rea": {
  "type": "local",
  "command": ["npx", "-y", "rea-agents@6.0.0", "mcp"],
  "environment": {
    "GHIDRA_INSTALL_DIR": "/opt/ghidra_12.1.4_PUBLIC",
    "JAVA_HOME": "/opt/jdk-21.0.12.1+1"
  }
}
```

Those two paths are real and populated (see §7). The server inherits them.

---

## 5. Known gaps and gotchas

- **Passive CDP captures response headers only.** `Network.responseReceived`
  carries no request headers. Request-side credentials come only from the
  Playwright scenario path and HAR decode. Fixing this needs
  `Network.requestWillBeSent` plumbing.
- **Explicit `sensitive_values` still redacts, even with capture on.** Kept
  deliberately — caller-declared intent wins. This is a real hole in "see
  everything": if a caller marks a token sensitive, it disappears.
- **Bodies, WebSocket payloads, and storage values are still not captured** on the
  passive path. Separate change.
- **`headers_allowlisted` is now semantically inverted** when capture is on: it is
  `false`, meaning "headers were reduced to an allowlist." Anything reading it as
  a safety assertion needs to know.
- **`values_redacted: z.literal(true)`** in the storage schema was left alone on
  purpose. It describes hashed storage fingerprints, not header credentials.
- REA's own `AGENTS.md` says to redact transport credentials. This fork
  intentionally violates that. Note it in any upstream PR or keep it local.
- Nothing is committed. `git status` shows 20 modified + 1 untracked.

### Rollback

```bash
git -C /workspaces/agent-mothership/reverse-engineer-anything checkout -- .
rm src/browser/captureCredentials.ts
```

Or keep the code and set `REA_CAPTURE_CREDENTIALS=0` at runtime.

**Backup:** the full working-tree diff (20 modified + 1 new file) is saved at
`/workspaces/agent-mothership/tmp/rea-credential-capture.patch`. Apply with
`git apply` from inside the REA checkout if the working tree is lost.

---

## 6. Does this make the tool better?

On one axis, yes: credentials are no longer stripped from captures you were
already authorized to take. That is the difference between "a `Set-Cookie` header
existed" and "here is the session token."

It is **not** yet the tool described as the goal. It is still observation-only:
no request-header capture on the passive path, no bodies, no interception, no
mutation proxy.

---

## 7. Ghidra — already installed and healthy

**Correction to the earlier report: Ghidra is NOT missing.** It was never on `PATH`,
and the env vars live only in the OpenCode MCP config, not in an interactive shell.
Both were already installed:

| Component | Path | Verified |
|---|---|---|
| Ghidra | `/opt/ghidra_12.1.4_PUBLIC` | `application.version=12.1.4`, `application.java.min=21`, `support/analyzeHeadless` present + executable |
| JDK | `/opt/jdk-21.0.12.1+1` | `openjdk version "21.0.12.1"` Temurin, 64-bit, full JDK |

These match REA's pins exactly — `SUPPORTED_GHIDRA_VERSION = "12.1.4"` and
`SUPPORTED_GHIDRA_JAVA_MAJOR = 21` in `src/ghidra/GhidraInstallationPolicy.ts`.
No download needed.

### `rea doctor` result (with both env vars set)

```
ghidra                     healthy   /opt/ghidra_12.1.4_PUBLIC
ghidra-platform            healthy   linux
ghidra-architecture        healthy   x64
ghidra-installation        healthy   .../Ghidra/application.properties
ghidra-version             healthy   12.1.4
ghidra-headless            healthy   .../support/analyzeHeadless
ghidra-native_decompiler   healthy   not required on this platform
ghidra-java                healthy   21.0.12.1; 64-bit; JDK; accepted
```

Overall `healthy: false` comes from three unrelated checks:

| Check | Classification | Meaning |
|---|---|---|
| `host` | `unsupported_host` | Debian 12 is not in REA's supported host list (Ubuntu 24.04+, Fedora 41+, Arch, macOS, Windows P0) |
| `hopper` | `missing_analysis_engine` | Hopper is macOS-only; irrelevant here |
| `ida-registration` | `missing_analysis_engine` | `REA_IDA_MCP_CONFIG` unset; not needed if Ghidra works |

**The open question is whether `unsupported_host` gates actual Ghidra execution on
Debian 12.** `CONTEXT.md` claims the host check gates provider adapters, not the
server. That is a claim, not a verification. Test it.

### Next session — real verification, not a mock

**Done 2026-11-10 — Ghidra executes on this host.** The `unsupported_host` check does
not block the provider. Real commands, real output:

```bash
export GHIDRA_INSTALL_DIR=/opt/ghidra_12.1.4_PUBLIC
export JAVA_HOME=/opt/jdk-21.0.12.1+1

# Overview: 33 segments, 36s wall clock
node scripts/rea.mjs analyze /usr/bin/true --provider ghidra --format json

# Decompilation of the ELF entry point (readelf: 0x23d0, Ghidra base 0x100000)
node scripts/rea.mjs decompile /usr/bin/true 0x1023d0 --provider ghidra --format json
```

Output from the decompile:

```c
void processEntry entry(undefined8 param_1,undefined8 param_2)
{
  undefined1 auStack_8 [8];
  __libc_start_main(FUN_00102310,param_2,&stack0x00000008,0,0,param_1,auStack_8);
  do { } while( true );
}
```

Provider identity `ghidra` 12.1.4, `authority: shipped-artifact`,
`confidence: observed`, `import_mode: ephemeral-source-immutable`. Annotate
operations edit session DB metadata only; executable bytes are never written.

**Note:** `/usr/bin/true` is stripped, so named selectors fail. Use an address
(`0x1023d0`) or a binary that still has its symbol table. That is ELF reality, not
a Ghidra defect.

### What remains to explore

What should Ghidra do that REA's adapter doesn't? Options, increasing effort:

- **Use as-is.** Inventory, function analysis, annotation edits in an ephemeral DB.
  Free — it's installed.
- **Patch the adapter.** Add capabilities inside `src/ghidra/` (39 files: transport,
  wire protocol, launcher, request queue, response router, diagnostics). We own the fork.
- **Patch Ghidra itself.** Apache-2.0, so allowed. Only worth it for decompiler
  behavior the bridge can't reach.
- **Add a Python/scripting provider.** REA has no `src/python/`. A Ghidra post-script
  lane or pwntools provider is new architecture. Still blocked on: no pip, no
  ensurepip, no venv on this image.

### Related engine seams, for context

| Env var | Engine | Status on this box |
|---|---|---|
| `GHIDRA_INSTALL_DIR` + `JAVA_HOME` | Ghidra 12.1.4 + JDK 21 | **installed and healthy** (`/opt/…`) |
| `REA_IDA_MCP_CONFIG` | IDA | missing |
| `REA_WAKARU_COMMAND` | Wakaru 1.16.0 (npm) | missing, installable |
| `REA_PWNTOOLS_PYTHON` | pwntools / pyelftools / Unicorn | missing, no pip |
| `REA_BINWALK_COMMAND` / `REA_UNBLOB_COMMAND` | firmware carving | missing |
| — | Hopper | macOS only, unavailable |

Also absent and worth noting: `tshark`, `nmap`, `sqlmap`, `ffuf`, `mitmproxy`.

---

## 8. One-line summary for future-you

The fork is **live**: the `rea` MCP server runs the 6.8.0 checkout at
`upgrade-6.8` with `REA_CAPTURE_CREDENTIALS=1`, proved by MCP HAR inspect retaining
a bearer token and cookies (and redacting them with `=0`). The stock 6.9.0 package at
`/opt/.../rea-agents` is dist-only, so it can never carry the patch — port it when
source is available. Ghidra 12.1.4 + JDK 21 remain installed and healthy.
