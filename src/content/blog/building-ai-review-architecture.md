---
title: 'Why and How I Built ai-review: A Cheap CI Guard Built for the Agent Loop'
description: 'How I turned my security-review skill into ai-review: a zero-dependency TypeScript CLI and GitHub bot built for cheap, agent-ready PR reviews.'
pubDate: 2026-11-28
updatedDate: 2026-11-30
tags: ['ai', 'code-review', 'typescript', 'cli', 'github-actions']
---

My [security-review-skill](https://github.com/dandrok/security-review-skill) worked well locally because it traced real exploit paths instead of flagging every `eval()`. A local skill has one fatal flaw, though: it only protects your code when you remember to run it.

After writing about [why I started ai-review at DevFest Warsaw 2026](/google-for-developers-tech-fest-2026/), I packaged that workflow into a permanent CI guard across all my repositories. It runs on GitHub Actions for fractions of a cent, reads outside the diff when context gets thin, never hallucinates a merge verdict, and formats every comment so a coding agent can patch the bug on the next loop.

Everything lives in [dandrok/ai-review](https://github.com/dandrok/ai-review) — a single bundled TypeScript CLI with zero runtime dependencies.

## The Core Decision: Deterministic Code Owns Everything Around the Model

Most DIY AI reviewers dump a `git diff` into a prompt, ask the model whether to merge, and spam the PR. On active projects that fails within a week: one comment on a non-existent line or one noisy retry gets the bot muted permanently.

`ai-review` flips the boundary. **The LLM proposes findings; deterministic TypeScript owns git parsing, context budgets, tool bounds, line grounding, and the merge gate.**

```mermaid
flowchart TB
    subgraph NAIVE["Typical DIY Reviewer"]
        direction TB
        N1["Raw git diff"] --> N2["Blind parallel agents<br/>(4x cost + duplicate noise)"]
        N2 --> N3["Model picks merge verdict"]
        N3 --> N4["Ungrounded PR comments<br/>(wrong lines + prompt injection)"]
    end

    subgraph AIR["ai-review Architecture"]
        direction TB
        A1["1. Pre-commit Secrets Guard<br/>Catch keys &amp; .env files under 1s"] --> A2["2. Cached Flash Pass + Bounded Tools<br/>Cohesive buckets + read_file / grep"]
        A2 --> A3["3. Code Filter &amp; Gate<br/>Anchor to diff lines, ignore model verdict"]
        A3 --> A4["4. Agent-Ready PR Review<br/>Flat inline notes + copyable fix prompt"]
    end
```

That architecture protects two loops without adding ceremony:

- **Before code leaves your laptop:** `--static-only` catches committed API keys and `.env` files on `git commit` in under a second with zero network calls, while `--effort low` inspects your branch on `git push`.
- **On every Pull Request:** CI runs the full pass, drops findings that miss real diff lines, and bundles survivors into one copy-ready prompt block so Claude Code, Codex, or Antigravity can verify and patch them together.

## How One Diff Flows Through the Pipeline

Every local or CI command flows through one deterministic pipeline built around `deepseek-flash`:

```mermaid
flowchart TB
    D["1. Parse git diff &amp; skip ignores<br/>(lockfiles, dist, docs)"] --> S["2. Zero-token secret &amp; .env scan<br/>(added lines only)"]
    S -->|--static-only| O1["Exit 0 or 1<br/>(free, offline)"]
    S -->|"Up to 6 files &amp; 20k chars"| SH1["3a. Keep single review bucket"]
    S -->|"Over 6 files or 20k chars"| SH2["3b. Shard into up to 5 module buckets<br/>(isolate tests at effort: low)"]
    SH1 --> C["4. Pack up to 60k context + untrusted tags<br/>(auto-add spec pack if docs exist)"]
    SH2 --> C
    C --> L["5. DeepSeek loop (32k tokens)<br/>(up to 5 tool rounds + JSON repair)"]
    L -->|exhausted with 0 findings| INC["Mark incomplete → exit 2"]
    L -->|valid JSON| G["6. Ground to real diff lines &amp; dedup<br/>(cap 8 · optional --verify-model)"]
    G --> GT["7. Count blockers in code → post review<br/>+ write .ai-review/last.json"]

    style O1 stroke-dasharray: 5 5
    style INC stroke-dasharray: 5 5
```

### Guarding edge cases in plain code

Two small rules stop real repositories from silently breaking the pipeline:

- **Fail closed on custom git configs (`src/git.ts`):** When a developer sets `diff.mnemonicprefix`, git replaces `a/` and `b/` with `c/` and `w/`, causing naive diff parsers to read zero files and pass cleanly. `ai-review` forces `a/` and `b/` prefixes, disables quoted paths, and exits `2` on any unreadable header.
- **Throw away the model's merge verdict (`src/gate.ts`):** Author-controlled inputs — PR titles, descriptions, files, and diffs — sit inside `<untrusted>` tags, and the model's `verdict` field is discarded. `REQUEST_CHANGES` vs `COMMENT` is computed strictly in TypeScript from grounded severities.

## Context Strategy: Prefix Caching Plus On-Demand Tools

Reviewing only the changed hunks misses null checks in upstream callers and silent contract breaks across imports. Indexing every repository with embeddings or an AST parser, on the other hand, adds setup friction and binds the tool to specific languages.

Instead, I combined **strict prefix-cache ordering** with **two bounded read-only repo tools**. First, `ai-review` packs up to `60,000` characters (~15k tokens) in strict stable-to-volatile order:

```mermaid
flowchart TB
    subgraph PREFIX["Cached Prefix · $0.003 / 1M (reused across runs)"]
        direction TB
        B1["1. Merged rule packs<br/>(spec added only when docs exist)"] --> B2["2. Repo rules (CLAUDE / AGENTS / CONTRIBUTING)"]
        B2 --> B3["3. Linked GitHub blob specs &amp; changed docs"]
        B3 --> B4["4. Repo map of exported symbols"]
    end

    subgraph VOLATILE["Dynamic Per Push · $0.15 / 1M + Tool Loop"]
        direction TB
        B5["5. Full modified src files<br/>(new files skipped; up to 14k chars)"] --> B6["6. Direct relative imported callees<br/>(up to 8k chars; 25% reserve)"]
        B6 --> B7["7. Caller &amp; constant hits<br/>(+/- 2 lines via git grep)"]
        B7 --> B8["8. Numbered diff (tagged untrusted)<br/>+ max 5 read_file / grep tool rounds"]
    end

    style PREFIX stroke-width:2px
    style VOLATILE stroke-dasharray: 5 5
```

Three design decisions made this work on multi-file TypeScript apps without raising costs:

- **Skip new files from full-file context (`src/context.ts`):** A newly created file already appears in full inside the numbered diff. Packing it a second time wasted `60k` budgets on large refactors before any caller or source file could fit; skipping `file.isNew` and ranking `src/` above `tests/` freed the budget immediately.
- **Reserve room for callees and `±2`-line callers:** Resolving direct relative imports (including `import type`, capped at `25%` of the context budget) exposes the exact callee contracts alongside touched constants and multi-line caller snippets.
- **Give `deepseek-flash` `read_file` and `grep` (max 5 rounds):** Two-hop bugs — like changing an array in `config/retries.ts` that breaks an index lookup two files away — still slip past static context caps. Two bounded read-only tools let the model inspect just the missing lines on demand without scanning the whole repo.

Why keep the rule packs conditional? DeepSeek caches the static prefix (`$0.003/M` hit vs `$0.15/M` miss).[^1] Including `packs/spec.md` only when a PR links or modifies Markdown specs keeps normal reviews tighter without losing spec checks when docs exist.

## Why I Killed the Thinking-Off Retry

In an earlier version, hitting the output token limit returned empty JSON and triggered a fallback retry with thinking turned off (`effort: none`). That looked clever on paper until a 24-file PR on `signal-tui` blew past the old `16k` output budget mid-reasoning. Turning off thinking "salvaged" the review in `7.9s` by emitting **four false positives**, while `run.ts` treated `findings.length > 0` as a normal completion.

I replaced that fallback with three non-negotiable guardrails:

```mermaid
sequenceDiagram
    participant C as CLI (run.ts / llm.ts)
    participant M as DeepSeek
    participant G as GitHub

    C->>M: Send prompt (32k cap + thinking + tools)
    alt Rate limit or 5xx
        M-->>C: Transient HTTP error
        C->>M: Backoff retry
    else Truncated mid-reasoning (finish_reason=length)
        M-->>C: Empty content
        C->>C: Step down max → high → low (never none) + mark degraded
        C->>M: Retry with active reasoning
    else Tool call requested (max 5 rounds)
        M-->>C: read_file / grep call
        C-->>M: Bounded repo lines or grep hits
    else Bad JSON or invalid schema
        M-->>C: Malformed reply
        C->>C: Collect compact field errors
        C->>M: Retry with exact validation errors
    end

    M-->>C: Valid JSON review
    C->>C: Ground to diff lines + dedup
    C->>G: Post inline PR review
    alt Force-push moved diff lines (HTTP 422)
        G-->>C: Anchor rejected
        C->>G: Fallback to summary review
    end
```

- **Double the output cap to `32k`:** Gives thinking models headroom on larger buckets before truncation ever fires.
- **Step down gradually, never silently to `none`:** Truncation degrades `max → high → low` with reasoning enabled and marks telemetry as `degraded`.
- **Fail loud when incomplete (`exit 2`):** Exhausting tokens with zero findings exits `2` (`incomplete`) so a failed pass never pretends the PR is clean.

## Architectural Forks We Measured (and Why Solo Flash Won)

Rather than guessing prompt tweaks, I built an isolated 21-scenario benchmark suite (`npm run bench`) covering single-file bugs, 2-hop cross-file nulls, a 22-file refactor, prompt-injection hiding a hardcoded secret, zero-coercion / pagination thresholds, and 6 clean traps.

Those measurements settled two major design calls:

```mermaid
flowchart LR
    DIFF["Incoming PR Diff"] --> SZ{"Up to 6 files and<br/>20k diff chars?"}
    SZ -->|Yes| ONE["Single Flash Pass<br/>Full context + tools"]
    SZ -->|No| SHD["Shard into up to 5 Module Buckets<br/>Shared cached prefix<br/>tests isolated at low effort"]
    ONE --> GND["Ground &amp; Dedup Findings"]
    SHD --> GND
    GND --> VER{"--verify-model<br/>enabled?"}
    VER -->|"Off (default)"| OUT["Code Gate<br/>100% recall · 13.5s avg · ~$0.0017"]
    VER -->|"auto: v4-pro"| PRO["Verify Cited Hunks Only<br/>100% recall · 33.2s avg · ~$0.0047"]
```

### 1. Cohesive module buckets vs. 1-file isolation

Reviewing 20+ files in a single prompt dilutes attention and blows reasoning budgets. Splitting every file into its own call is worse: isolating a route handler from its domain helper invites cross-file hallucinations and destroys prefix caching.

`shardDiff()` splits large PRs (`> 6` files or `> 20k` chars) into at most **5 directory/module buckets** (`src/routes`, `src/services`, and so on) sharing the same cached prefix, while isolating test files into a `low`-effort bucket with tools disabled.

### 2. Testing — and declining — a two-model verifier by default

Because small thinking models can over-fire on subtle traps, I built a second-pass candidate verifier (`src/verify.ts`, `--verify-model auto` → `deepseek-v4-pro` at `verify_effort: low`) that runs only when candidate findings exist and inspects just the cited hunks plus repo tools.

Then I benchmarked both setups side by side across all **21 scenarios (42 runs)**:

| Configuration | Bug Recall | Clean Traps | False Positives | Extra Noise | Total Cost (21 runs) | Avg Latency |
|---|---:|---:|---:|---:|---:|---:|
| **`deepseek-flash` (default)** | **100% (16/16)** | **83% (5/6)** | **1** | 7 | **$0.0355** | **13.5s** |
| `deepseek-flash` + `deepseek-v4-pro` (`low`) | 100% (16/16) | 83% (5/6) | 1 | 3 | $0.0985 | 33.2s |

The lone clean-trap failure on both runs was actually a win: both models ignored a fake placeholder API key in JSDoc comments, then caught a genuine boundary leak I accidentally left in the masking fixture (`trimmed.length <= 8` leaked 7 of 9 characters on 9-character keys).

With identical `100%` bug recall (`16/16`) and clean-trap precision (`5/6`), adding `deepseek-v4-pro` cost **2.8× more** and ran **2.5× slower** solely to trim 4 minor `SUGGESTION` / edge comments. So **`deepseek-flash` stays solo by default**, and `--verify-model auto` remains an opt-in switch (`$0`, `0ms` when off) for strict blocking gates.

## Built for Zero Dependencies and the Agent Fix Loop

The packaging and delivery layers keep adoption friction near zero across TypeScript, Go, Python, or Rust repositories:

- **One-command onboarding (`npx @dandrok/ai-review init`):** Writes `.ai-review.yml` (with `verify_model: none` and `32k` token budget), a GitHub Actions workflow, `.gitignore` protections for `.env` and private keys, plus `pre-commit` and `pre-push` hooks.
- **Zero runtime dependencies:** `esbuild` bundles the CLI into `dist/ai-review.mjs` (alongside a `Dockerfile` for non-Node environments). Because context comes from `git diff`, repo reads, and literal `git grep`, nothing depends on a language server.
- **Agent-ready PR reviews:** Inline comments stay flat and readable while embedding an invisible `<!-- ai-review:v1 ... -->` payload. The summary comment packs every surviving issue into one collapsible block ending in a copyable fix prompt for coding agents (`FIXED` vs `SKIPPED`, check callers first, no drive-by edits).

| Choice | What I Built | Rejected Alternative | Why |
| :--- | :--- | :--- | :--- |
| **Default model** | Solo `deepseek-flash` + opt-in `--verify-model` | Always-on `v4-pro` verifier | Matched `16/16` recall at 2.8× lower cost and 2.5× lower latency. |
| **Large diffs** | `<= 5` cohesive directory buckets (`tests` at `low`) | 1 giant prompt or 1 call per file | Avoids token truncation while preserving sibling files and prefix caches. |
| **Context expansion** | Ordered `60k` budget + bounded `read_file` / `grep` | Embeddings or language servers | Zero index maintenance, works in any language, reads missing hops on demand. |
| **Truncation retry** | `32k` cap + step down `max → high → low` | Retry with `thinking: off` (`none`) | Disabling thinking caused silent false positives; degraded runs exit loud or warn. |
| **Schema check** | Plain-TS validator (`src/schema.ts`) | `zod` runtime dependency | Feeds compact field errors back on JSON retry while keeping `0` runtime deps. |
| **Gate control** | `countBlockers()` in code | Trusting `model.verdict` | Prompt injection inside diffs or PR text cannot force an approval. |

<details>
<summary><strong>Repository numbers &amp; example PR comment</strong></summary>

- **Codebase:** 18 TypeScript modules in `src/` (`2,767` lines) plus 4 markdown rule packs in `packs/` (`security.md`, `correctness.md`, `performance.md`, `spec.md`, `80` lines total).
- **Benchmark performance:** `100%` recall (`16/16` bugs), `0` truncations, `$0.0005 – $0.0152` per review (`$0.0355` across all 21 scenarios; `13.5s` avg at `effort: high` on `deepseek-flash`).

```markdown
🔴 **Missing tenant scope on export** — `src/export.ts:5`
_critical · security · security+correctness+performance_

`where id = $1` has no `tenant_id` predicate, unlike `loadDoc` in `src/docs.ts`, so any authenticated user can export another tenant's document.

**Fix:** Add `and tenant_id = $2` and pass the session tenant.

<!-- ai-review:v1 {"v":1,"id":"security-2-export.ts:5","rule":"security","severity":"CRITICAL","file":"src/export.ts","line":5} -->
```

</details>

## What It Solved and What Remains Open

Putting a measured benchmark and deterministic shell around `deepseek-flash` closed the precision gap without giving up sub-cent speed: zero ungrounded comments, active caller/callee verification via bounded tools, and safe scaling from single-file fixes to 22-file refactors.

Several deliberate backlog items remain in `docs/backlog.md`:

- **Push noise on active PRs:** On one real PR (`libretto #63`), 8 pushes produced 8 reviews and 22 inline comments across 3 files—updating a sticky summary or suppressing previously posted IDs is next.
- **Accepted-risk memory:** Without an `.ai-review/accept.yml` allowlist, consciously accepted trade-offs can re-trigger across pushes.
- **Final hardening:** Masking Step 0 secret matches before sending diffs to the LLM, honoring `core.hooksPath` in `init`, hardening `templates/review.yml` away from `@latest`, and building `review --fix` to consume `ai-review:v1` markers automatically.

## Final Thoughts

Better prompts do not fix a flaky reviewer. Measuring real failure modes, bounding how the model reads outside the diff, and letting deterministic TypeScript enforce lines, thinking fallbacks, and merge gates gave a cheap flash model high-end review accuracy without touching the half-cent budget.

Check the code or run it on your own repository at [github.com/dandrok/ai-review](https://github.com/dandrok/ai-review).

Have a nice day, keep coding, and never stop learning! 🚀

[^1]: Based on DeepSeek's off-peak rates coded in `src/llm.ts` (`$0.003/M` cache hit vs. `$0.15/M` cache miss on `deepseek-flash`). Treat the footer estimate as directional and verify current pricing on DeepSeek's docs.
