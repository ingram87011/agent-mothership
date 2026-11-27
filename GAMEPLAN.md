# GAMEPLAN — REA × dsh

Status: **partly executed — verified 2026-11-27.** Step 0 and most of Step 2 are done.
The ledger and S1/S2 smoke tests are real; the §6 loop has **not** completed S3.
"Verified" lines have command output behind them. Everything else is still a plan.

---

## 1. Division of labor

Three layers. Confusing them is why the last session stalled.

| Layer | What it is | Owns |
|---|---|---|
| **Me** | The brain. This agent, in this session, my judgment. Not a local model, not an API endpoint, not dsh. | Choosing targets, reading evidence, deciding what's interesting, knowing when to stop |
| **REA** | Evidence engine. Local, deterministic, cites Evidence IDs, separates observation / inference / unknown. | `open_binary`, decompile, xrefs, artifact graphs, format adapters |
| **Ledger** | Durable memory on disk. The only thing that survives a session. | Queue, hash index, evidence store, reports, budget guard |
| **dsh** | Optional harness. A web view and a manual driving surface. | Nothing the ledger doesn't already own |

The mistake to avoid — and it's the one I almost made — is putting a **local model** in the
driver's seat. A 7B on 4 vCPU cannot read Ghidra pseudocode. The brain is me; the box
supplies hands and memory. dsh is a convenience, not a component.

Corollary: **my context is the scarce resource, not CPU.** So the ledger must be queryable,
not a dump. If something matters, it's on disk. If it's only in my head, it's gone at
session end.

---

## 2. What this box can do right now — verified

Baseline below was measured on 6.0.0. The **live** child is now the patched 6.8.0 fork
(`upgrade-6.8/scripts/rea.mjs`), so this table is a floor, not the current ceiling.
`python3 tools/doctor.py` reports "required toolchain complete" (0 optional gaps).

From `binary_session` → `tool_availability`, live against the running MCP child:

| Capability | Status | Evidence |
|---|---|---|
| Ghidra 12.1.4 native suite | **available** | 30+ ops, `auto-single-candidate` binding |
| Artifact graph (`inspect_artifact`, `extract_artifact`, `inspect_keyed_archive`, ASAR expansion) | **available** | composite provider |
| .NET static (`inspect_managed_artifact/members/native_boundaries`) | **available** | no CLR, no dotnet needed |
| Native macOS ops (`inspect_macho`, `inspect_plist`, `inspect_signature`, `demangle_swift`, …) | **unavailable** | `unsupported_host` — correct |
| Hopper | **not bound** | macOS only |
| IDA | **not bound** | no registration, no license |

Target-free tools that need **no** disassembler, in 6.0.0:
`inspect_evm_interface`, `analyze_javascript_application`, `inspect_web_network_capture`,
`inspect_managed_artifact` / `inspect_managed_members`.

The skill advertises `inspect_go_binary`, `inspect_rust_binary`, `inspect_sqlite_database`,
`inspect_il2cpp_metadata`, `inspect_pe_resources`, `inspect_packet_capture`,
`inspect_wasm_artifact` — **none of those exist in 6.0.0.** They are 6.1–6.8 features,
and they are present in the 6.8.0 fork now serving the MCP. Step 0 in §4 is DONE.

### Gotcha: `doctor` lies about Ghidra

`rea doctor` says `GHIDRA_INSTALL_DIR is not set` → `missing_analysis_engine`. The live MCP
child has it set and Ghidra binds fine. **Doctor reads its own shell env, not the MCP's.**
Never diagnose provider availability from `doctor` alone; ask `binary_session`.

Second gotcha: `host: unsupported_host (debian 12)`. The gate is **per-provider**, not
global. Ghidra, artifact graph, and .NET all bind anyway. Only macOS ops are gated.

---

## 3. The toolchain — gap mostly closed (verified 2026-11-27)

`python3 tools/doctor.py` reports "required toolchain complete" (0 optional gaps).

| Target | Provider REA wants | On box | Note |
|---|---|---|---|
| Native | Ghidra 12.1.4 + JDK 21 | ✅ | `/opt/ghidra_12.1.4_PUBLIC`, `/opt/jdk-21.0.12.1+1` |
| ELF layout, core dumps | pwntools + pyelftools + Unicorn | ✅ | `/usr/bin/python3`; no separate CLI needed |
| Crashes w/ mappings | pwntools + gdb | ✅ partial | gdb 13.1 spawns; **attach blocked** (ptrace/yama=1) |
| Firmware | binwalk / unblob | ✅ | `/usr/local/bin/{binwalk,unblob}` |
| Packet captures | tshark + capinfos | ✅ | `/usr/bin/tshark` |
| Live network | mitmdump | ✅ | `/usr/local/bin/mitmdump`; no `cap_net_admin` |
| Websites | Chromium | ✅ | `/usr/bin/chromium` |
| WASM | WABT **1.0.42 exactly** | ✅ | `/opt/wabt/bin` (release, not apt's 1.0.32) |
| Signal traces | sigrok-cli | ✅ | `/usr/bin/sigrok-cli` |
| Android APK | JADX + JDK | ✅ | `/usr/local/bin/jadx` |
| JS sources | Wakaru | ✅ | `/usr/local/bin/wakaru` |
| .NET | built-in static | ✅ | — |
| JS / Electron | Node 24 | ✅ | `/opt/node-24.22.3/bin` |
| pwndbg, IDA, Hopper, VMs | — | ❌ | no KVM, no license, macOS-only |

Hard blockers from `doctor.py`: ptrace denied, no `/dev/kvm`, no docker daemon,
no `cap_net_admin`. Static analysis is the supported mode — don't plan around
live process memory, VMs, or transparent proxying.

---

## 4. Upgrade ladder — ordered by capability per minute

### Step 0 — upgrade REA 6.0.0 → 6.8.0 — ✅ DONE, live since 2026-11-13

The live child is `upgrade-6.8/scripts/rea.mjs` (v6.8.0, 229 tools in the catalog).
`npm run check:fast` passes. 6.0.0's **138 tools** is the old baseline: `inspect_go_binary`,
`inspect_rust_binary`, `inspect_sqlite_database`, `inspect_il2cpp_metadata`,
`inspect_packet_capture`, `inspect_pcap_capture`, `inspect_pe_resources`,
`inspect_wasm_artifact`, `decode_signal_recording`, `inspect_electron_fuses` — **not one
of them exists in 6.0.0.** They ship in 6.1–6.8.

From the upstream CHANGELOG, 6.1–6.8 add: GPU code objects, BEAM, Python bytecode, Unity
IL2CPP, Godot PCK, PyInstaller, Node.js SEA, devicetree, IPS crash reports, universal
Mach-O slices in Go/Rust metadata, SQLite / packet / signal / WASM / Rust-dependency /
Electron-fuse offline inspection, and retained-evidence paging.

Done as commits `0b625a2fb` + `c1617aa35` in the `upgrade-6.8` worktree. Capability won
and the credential patch came with it. The fork repo's `origin` is a third-party GitHub
account — commits stay local, with a verified patch set at
`patches/rea-credential-capture-6.8/`.

### Step 1 — legacy 6.0.0 baseline (zero installs)

Ghidra native (full suite), artifact graph, .NET static, JS/Electron analysis, EVM,
managed code. Enough for S1 and S2; superseded by Step 0.

### Step 2 — toolchain batch — ✅ DONE

`gdb`, `binwalk`, `tshark`, `chromium`, `sigrok-cli`, `pwntools`, `jadx`, `wakaru`,
`wabt 1.0.42`, `mitmdump`, `unblob` are all installed. See §3 and `findings/tool-inventory.md`.
No more apt work needed for the current adapter set.

### Step 3 — remaining downloads / decisions

| Tool | Status | Unlocks |
|---|---|---|
| `mitmproxy` | ✅ installed, but `cap_net_admin` denied | HAR capture works; transparent proxy doesn't |
| `jadx` | ✅ installed | APK classes/methods |
| `unblob` | ✅ installed | better firmware extraction than binwalk |
| `pwndbg` | ❌ not installed | crash mapping candidates (gdb attach blocked anyway) |
| IDA | ❌ paid license | second native opinion, cross-provider diff |
| Hopper | ❌ macOS only | not happening on this box |

**Step 4 — structural, needs your call**
Debian 12 is outside REA's supported matrix. Everything we care about binds anyway. The
alternatives are a container on Ubuntu 24.04 (docker daemon isn't running) or patching the
host gate in the fork. **My recommendation: stay on Debian, ask `binary_session` instead of
`doctor`, and don't chase the gate until something actually breaks.**

---

## 5. How dsh drives it

### Install (done 2026-11-10)

```sh
npm install -g @deepseek-ai/dsh@0.2.2-rc.1     # → /usr/local/share/npm-global/bin/dsh
```

Two native pieces the install scripts leave broken, both fixed by hand:

```sh
# node-pty: npm's allow-scripts gate refuses the postinstall. Build it directly.
cd $(npm root -g)/@deepseek-ai/dsh/node_modules/node-pty
npx --yes node-gyp rebuild                      # → build/Release/pty.node

# subprocess spawn helper
node $(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-subprocess-local/scripts/ensure-spawn-helper.mjs
```

`npm approve-scripts` reports "Nothing to approve" even with `--all` — treat the manual
build as the supported path on this box. Verify with
`node -e "require('node-pty').spawn"` from the dsh package root.

### Wiring

- Overlay exists: `infrastructure/dsh/rea-mcp.yml` (needs `insert:` dialect), but it still
  pins `rea-agents@6.0.0`. Repoint it at `upgrade-6.8/scripts/rea.mjs` before the next boot.
- Tools land namespaced: `mcp__rea__open_binary`, `mcp__rea__procedure_pseudo_code`, …
- `reconnect.enabled: true` — the thing OpenCode cannot do. A dead child gets respawned.
- `toolCallTimeoutMs: 300000` — Ghidra headless decompile is slow; don't let the default
  timeout kill a good analysis.
- `subagent` + `jobs` + `schedule` — fan out independent targets, keep long runs alive
  across session death.

### Verified 2026-11-10

| Check | Result |
|---|---|
| `dsh --version` | `0.2.2-rc.1` (global install, not npx) |
| `dsh … --dump-config` | overlay composes; `mcp-rea` present with 300 s call timeout |
| Boot | `http://127.0.0.1:3080/?token=…`, listener up |
| rea child spawned | PID 36190, env carries `GHIDRA_INSTALL_DIR` + `JAVA_HOME` |
| Auth | `?token=` → 303 → cookie → `/` returns 200 |
| `node-pty` | loads; `spawn` is a function |

Not verified then or now: a model turn inside dsh. Irrelevant — dsh isn't the brain.
On 2026-11-27 nothing listens on :3080; the overlay above is stale. Boot it only after
repointing, and never point two harnesses at the same Ghidra target.

**dsh is not the brain.** It has no model key and doesn't need one. It exists so we can
watch a run in a browser and drive REA by hand if we want to. The work happens in my
session. If dsh is down, nothing of value is lost.

What dsh is genuinely useful for: a second REA child so two investigations can run at once,
and `mcp-manager` restart when OpenCode's child dies. That's it. Don't build on it.

---

## 6. The loop — the actual product

```
scope
  → discover      walk root / manifest / registry, dedupe by sha256
  → triage        `file`, size, format; cheap target-free inspectors first
                  (go/rust/pe/sqlite/il2cpp/evm need no Ghidra)
  → route         pick the cheapest provider that can answer the question
  → deep dive     Ghidra only for what triage flagged as interesting
  → ledger        one row per artifact: evidence IDs, findings, unknowns
  → report        markdown + exported evidence bundles
```

Two rules that make it trustworthy:

1. **Cheapest provider first.** Never spend a 2 GB Ghidra session on a file that a
   target-free inspector can explain in 200 ms. (On 6.0.0 the cheap set is thin — the
   6.8.0 upgrade is what makes this rule pay.)
2. **Every conclusion carries an Evidence ID.** Observation ≠ inference ≠ unknown. The
   skill is explicit about this and it's the only reason the output is worth anything.

### How a session runs — the operating loop

This is the part that makes it a system instead of me improvising.

1. **Resume.** Read `ledger/queue.jsonl` and `ledger/index.sqlite`. That is my memory,
   not the conversation.
2. **Pull.** Take the next N pending artifacts. N is bounded by context, not by CPU —
   roughly 5–10 deep dives or 50 triage passes per session.
3. **Triage cheap.** `file`, size, format → target-free inspectors first. On 6.0.0 that
   means `inspect_evm_interface`, `inspect_managed_artifact`, `analyze_javascript_application`;
   after the 6.8.0 upgrade, add `inspect_go_binary`, `inspect_rust_binary`,
   `inspect_sqlite_database`, `inspect_il2cpp_metadata`, `inspect_pe_resources`.
   Most artifacts stop here.
4. **Escalate sparingly.** Only triage-flagged items get a Ghidra session, max 2 at once.
5. **Write back.** One ledger row per artifact, one evidence bundle per deep dive,
   findings with Evidence IDs, unknowns recorded as unknowns.
6. **Session note.** What was done, what's next, what's blocked. Append to the ledger.
7. **Exit.** The next session resumes from disk, not from my recollection.

Hard rules:

- Never re-analyze a sha256 already in the index.
- Nothing lives only in context.
- A claim without an Evidence ID is a guess and gets labelled as one.

### Resource budget (hard)

4 vCPU, 15 GiB RAM, 32 GB disk (13.8 GB free on `/` as of 2026-11-27), no GPU.
Ghidra is 1–2 GB per session.
→ **max 2 concurrent Ghidra sessions**, prune project dirs on close, keep bundles.
→ Cap the queue at ~200 artifacts per batch so a run can't eat the disk.

---

## 7. Guardrails

- **Static by default.** No execution of a target unless a specific run declares it.
  Execution paths in REA are explicit (`capture_browser_scenario`, `observe_native_calls`,
  process capture) and must be opted into per run.
- **No target runs unsandboxed.** bwrap exists now but nothing uses it; dockerd is dead,
  ptrace is denied, no `/dev/kvm`, no `cap_net_admin`. "Dynamic analysis" on this box
  means a controlled browser/CDP observation, not live process memory or VMs.
- **Blast radius stated in one line** before anything irreversible.
- **Secrets never enter the ledger.** The credential-capture fork is for *evidence about
  headers*, not for harvesting and storing live tokens in plaintext reports.

---

## 8. Showcase arc — three runs, increasing ambition

| Run | Target | Demonstrates | Needs |
|---|---|---|---|
| **S1** | `turbo` (40 MB, stripped Rust) | strings → crate map → telemetry endpoint + env-var surface. Pure shell + `search_strings`; no Ghidra | nothing |
| **S2** | `jscpd` (4.1 MB, stripped Rust) | full Ghidra pass: overview → procedures → xref to a string → pseudocode → behavioral claim with Evidence IDs | nothing |
| **S3** | a corpus dir or GitHub topic | the whole loop: discovery, dedupe, triage routing, parallel subagents, ledger, report | done — scope still open |

S1 done, S2 done except the final pseudocode step (`findings/s1-s2-run-2026-11-10.md`).
S3 is the actual system and has not run. Ledger today: 4 artifacts / 529 findings / 0 analyzed.

---

## 9. Decisions — settled / open

1. **Upgrade 6.0.0 → 6.8.0** — ✅ settled, live; commits `0b625a2fb` + `c1617aa35`.
2. **Step 2 installs** — ✅ settled, done; `doctor.py` = 0 optional gaps.
3. **Scope of S3** — ❌ OPEN: local directory crawl, GitHub topic, or registry packages.
4. **Ledger location** — ✅ settled: `tools/runner/ledger/ledger.db`.
5. **Engine push target** — ✅ settled 2026-11-27: no push to the third-party fork origin;
   durable patches live in `patches/rea-credential-capture-6.8/`.

No brain decision on the work itself. I run it.

---

## 10. What I got wrong last session

Worth recording so it doesn't repeat:

- Treated "REA" as "Ghidra." It's a twelve-provider mesh; Ghidra is one adapter.
- Reached for a 40 MB Ghidra import to prove a point that `strings` answered in 30 seconds.
- Diagnosed providers from `doctor` instead of asking the server for `tool_availability`.
- Designed the runner before reading `skills/reverse-engineer-anything/SKILL.md`, which
  already contains the routing table and the staged-investigation workflow.
- Trusted the skill's tool list as our tool list. It describes `main`; we run 6.0.0.
  **The server's `tool_availability` is the only authority.**
- Proposed a local model as the brain. Wrong by an order of magnitude — I run it.
