# rea-runner

Durable discovery and triage ledger for REA investigations. Zero dependencies —
Node 24's built-in `node:sqlite`.

The agent is the brain. This is the memory and the queue: it survives the
session, so the next run resumes from evidence instead of recollection.

## Why

- **Content-addressed.** Identity is `sha256`, so the same bytes at ten paths is
  one artifact with ten locations. "Never analyze the same binary twice" is a
  primary key, not a promise.
- **Cheap first.** Magic-byte classification and string triage run before any
  disassembler is touched. The queue is sorted by evidence weight, not by file
  order.
- **Resumable.** Re-discovery skips hashing when path, size, and mtime are
  unchanged. Triage marks artifacts `triaged` and never re-runs them.
- **Secrets stay redacted.** A detected key is stored as
  `AKIA…[redacted len=20 sha256:…]`. The ledger proves the finding without
  becoming a credential dump.

## Commands

```sh
node tools/runner/runner.mjs discover <root...> [--exclude pat] [--follow] [--max-mb N]
node tools/runner/runner.mjs triage   [--limit N] [--sha sha] [--max-mb N] [--dry-run]
node tools/runner/runner.mjs status
node tools/runner/runner.mjs queue    [--limit N]
node tools/runner/runner.mjs top      [--limit N] [--category c]
node tools/runner/runner.mjs show     <sha-prefix|path>
node tools/runner/runner.mjs report   [--out report.md] [--limit N]
node tools/runner/runner.mjs reset    <sha>
```

## Storage

Default ledger: `tools/runner/ledger/ledger.db` (WAL). Override with
`REA_LEDGER_DIR`.

Tables:

| Table | Key | Holds |
|---|---|---|
| `artifacts` | `sha256` | format, arch, kind, status, priority, evidence id |
| `locations` | `path` | path → sha, size, mtime |
| `findings` | `(sha256, category, value)` | weighted observations, confidence |
| `runs` | `id` | command history and stats |

## Status flow

```
pending → triaged → analyzed
             ↘ error (attempts++, last_error set)
```

`triage` bumps priority by `min(total_weight / 10, 60)`, so evidence-rich
artifacts float to the top of the deep-analysis queue.

## Rule weights

| Weight | Category |
|---:|---|
| 95 | private_key, aws_access_key |
| 90 | github_token, slack_token, stripe_key, openai_key |
| 85 | google_api_key |
| 80 | jwt |
| 60 | onion |
| 55 | telemetry_endpoint |
| 40 | url, eth_address |
| 35 | build_path |
| 30 | debug_symbol, env_var |
| 25 | domain, source_file, language_runtime |
| 20 | ipv4, registry_key, user_agent, crate_name, go_module |
| 15 | email, crypto_algorithm |
| 10 | file_path |
| 5 | uuid |

Weights are a triage heuristic, not a severity score. They exist to order the
queue.
