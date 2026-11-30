---
title: 'Why and How I Built ai-review: A Cheap CI Guard Built for the Agent Loop'
description: 'How I turned my security-review skill into ai-review: a zero-dependency TypeScript CLI and GitHub bot built for cheap, agent-ready PR reviews.'
pubDate: 2026-11-28
updatedDate: 2026-11-30
tags: ['ai', 'code-review', 'typescript', 'cli', 'github-actions']
---

My [security-review-skill](https://github.com/dandrok/security-review-skill) worked well locally because it traced real exploit paths instead of crying wolf on every `eval()`. One obvious flaw stayed with it: a local skill only helps when you remember to invoke it.

After writing about [why I started ai-review at DevFest Warsaw 2026](/google-for-developers-tech-fest-2026/), I wanted that review discipline running automatically on every branch and pull request. It needed to cost fractions of a cent, read outside the diff when context thinned out, stay quiet when code was clean, and format findings so a coding agent could patch them in one pass.

That tool is [dandrok/ai-review](https://github.com/dandrok/ai-review) — one bundled TypeScript CLI with zero runtime dependencies.

## The Idea: Surround a Cheap Model with Deterministic Code

Most DIY AI reviewers dump a `git diff` into a prompt, let the model invent a verdict, and post directly to GitHub. Teams mute those bots fast — one comment anchored on a non-existent line or one noisy hallucination destroys trust.

`ai-review` puts deterministic TypeScript in charge of everything except judgement. **The model proposes candidate defects; plain code owns git parsing, context budgets, tool limits, line grounding, and the merge gate.**

```mermaid
flowchart TB
    subgraph NAIVE["Typical DIY Reviewer"]
        direction TB
        N1["Raw git diff"] --> N2["Blind parallel agents<br/>(4x cost + overlapping noise)"]
        N2 --> N3["Model picks merge verdict"]
        N3 --> N4["Ungrounded PR comments<br/>(wrong lines + prompt injection)"]
    end

    subgraph AIR["ai-review Architecture"]
        direction TB
        A1["1. Pre-commit Secrets Guard<br/>Catch keys &amp; .env files under 1s"] --> A2["2. Cached Flash Pass + Bounded Tools<br/>Module buckets + read_file / grep"]
        A2 --> A3["3. Code Filter &amp; Gate<br/>Anchor to diff lines, ignore model verdict"]
        A3 --> A4["4. Agent-Ready PR Review<br/>Flat inline notes + copyable fix brief"]
    end
```

That design guards two developer loops without extra ceremony:

- **Before code hits GitHub:** `--static-only` flags leaked API keys and `.env` files on `git commit` in under a second with zero API calls, while `--effort low` scans your branch on `git push`.
- **On every Pull Request:** CI drops findings outside real diff lines, posts flat inline comments, and packs every survivor into one copy-ready brief so Claude Code, Codex, or Antigravity can patch them together.

## How One Diff Flows Through the Pipeline

Every local run and CI job follows one path centered around `deepseek-flash`:

```mermaid
flowchart TB
    D["1. Parse git diff &amp; skip ignores<br/>(lockfiles, dist, docs)"] --> S["2. Zero-token secret &amp; .env scan<br/>(added lines only)"]
    S -->|--static-only| O1["Exit 0 or 1<br/>(free, offline)"]
    S -->|"Up to 6 files &amp; 20k chars"| SH1["3a. Keep single review bucket"]
    S -->|"Over 6 files or 20k chars"| SH2["3b. Shard into up to 5 module buckets<br/>(tests isolated at effort: low)"]
    SH1 --> C["4. Pack up to 60k context + untrusted tags<br/>(auto-add spec pack when docs exist)"]
    SH2 --> C
    C --> L["5. DeepSeek loop (32k cap)<br/>(up to 5 tool rounds + JSON repair)"]
    L -->|exhausted with 0 findings| INC["Mark incomplete → exit 2"]
    L -->|valid JSON| G["6. Ground to diff lines &amp; dedup<br/>(cap 8 · opt-in --verify-model)"]
    G --> GT["7. Count blockers in code → post review<br/>+ write .ai-review/last.json"]

    style O1 stroke-dasharray: 5 5
    style INC stroke-dasharray: 5 5
```

### Failing closed on git quirks and prompt injection

Two quiet safeguards keep edge cases from breaking the pipeline silently:

- **Predictable git parsing (`src/git.ts`):** When a developer sets `diff.mnemonicprefix`, git turns `a/` and `b/` into `c/` and `w/`, making naive parsers see zero changed files. `ai-review` disables mnemonic prefixes and quoted paths explicitly, then exits `2` on any unreadable header.
- **Zero trust for author input (`src/gate.ts`):** PR titles, descriptions, files, and diffs sit inside `<untrusted>` tags, and the model's `verdict` field is ignored. `REQUEST_CHANGES` vs `COMMENT` comes purely from counting grounded severities in TypeScript.

## Context Strategy: Prefix Caching Plus On-Demand Tools

Reviewing a bare diff misses null checks in callers and contract shifts across imports. Building embeddings or maintaining AST servers, though, drags setup weight into every repo and breaks the moment you switch languages.

`ai-review` stays language-agnostic by combining **strict prefix ordering** with **two bounded read-only tools**. Context packs up to `60,000` characters (~15k tokens) in stable-to-volatile order:

```mermaid
flowchart TB
    subgraph PREFIX["Cached Prefix · $0.003 / 1M (reused across runs)"]
        direction TB
        B1["1. Merged rule packs<br/>(spec pack added only when docs exist)"] --> B2["2. Repo rules (CLAUDE / AGENTS / CONTRIBUTING)"]
        B2 --> B3["3. Linked GitHub specs &amp; changed docs"]
        B3 --> B4["4. Repo map of exported symbols"]
    end

    subgraph VOLATILE["Dynamic Tail · $0.15 / 1M + Tool Loop"]
        direction TB
        B5["5. Modified src files<br/>(new files skipped; up to 14k chars)"] --> B6["6. Direct relative imported callees<br/>(up to 8k chars; 25% reserve)"]
        B6 --> B7["7. Caller &amp; constant hits<br/>(+/- 2 lines via git grep)"]
        B7 --> B8["8. Numbered diff (untrusted)<br/>+ max 5 read_file / grep rounds"]
    end

    style PREFIX stroke-width:2px
    style VOLATILE stroke-dasharray: 5 5
```

Why order context like that? DeepSeek charges 50× less for prefix cache hits (`$0.003/M` vs `$0.15/M`).[^1] Putting packs, specs, and the export map *ahead* of the changing diff keeps the stable prefix warm across pushes.

Three practical lessons shaped the dynamic tail:

- **Never pack new files twice (`src/context.ts`):** Brand-new files are already in full inside the numbered diff. Stuffing them into full-file context starved caller snippets on 24-file PRs; skipping `file.isNew` and ranking `src/` above `tests/` cured the budget crunch immediately.
- **Resolve direct callees and multi-line callers:** Pulling relative imports (`calleeReserve` up to `25%`) alongside `±2`-line `git grep` caller hits exposes contracts and constant drift without running a compiler.
- **Let `deepseek-flash` reach for missing hops (`read_file`, `grep`):** Static caps still miss two-hop bugs — like shortening a retry array in `config/retries.ts` that breaks an index read two modules away. Capping read-only tool calls at `5` rounds lets the model fetch exact lines on demand instead of guessing.

## Why I Killed the Thinking-Off Retry

Early on, when DeepSeek hit its output token cap, the CLI retried with thinking turned off (`effort: none`). That seemed pragmatic until a 24-file PR on `signal-tui` burned through the old `16k` output budget mid-reasoning. Dropping thinking returned JSON in `7.9s` — packed with **four false positives** while hiding the failure as a passed review.

I replaced that silent shortcut with three hard rules:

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

- **Raise the default cap from `16k` to `32k`:** Reasoning tokens share the output limit, so larger PRs need headroom before truncation starts.
- **Step down gradually, never silently to `none`:** Truncation degrades `max → high → low` with thinking active and stamps `degraded` telemetry onto the review.
- **Fail loud on empty truncation (`exit 2`):** An exhausted call with zero findings marks the run `incomplete` so a crashed review never looks clean.

## Measured Decisions: Sharding & Why Solo Flash Won

Instead of trusting gut feel, I wrote a 21-scenario isolated benchmark (`npm run bench`) spanning single-file bugs, 2-hop cross-file nulls, a 22-file refactor, prompt-injection over hardcoded secrets, threshold edge cases, and 6 clean traps.

```mermaid
flowchart TB
    DIFF["Incoming PR Diff"] --> SZ{"Up to 6 files &amp;<br/>20k diff chars?"}
    SZ -->|Yes| ONE["Single Flash Pass<br/>Full context + tools"]
    SZ -->|No| SHD["Shard into up to 5 Module Buckets<br/>Shared cached prefix · tests at low effort"]
    ONE --> GND["Ground &amp; Dedup Findings"]
    SHD --> GND
    GND --> VER{"--verify-model enabled?<br/>(default off)"}
    VER -->|"Off (default)"| OUT["Code Gate<br/>100% recall · 13.5s avg · ~$0.0017"]
    VER -->|"auto → deepseek-v4-pro"| PRO["Verify Cited Hunks Only<br/>100% recall · 33.2s avg · ~$0.0047"]
```

### Cohesive module buckets instead of 1-file isolation

Reviewing 25 files in one call dilutes attention, while isolating every file in its own call splits handlers from helpers and breaks prefix caching. Keeping small PRs (`<= 6` files and `<= 20k` chars) in one call and sharding bigger PRs into **up to 5 directory buckets** (isolating `tests` at `low` effort without tools) resolved scaling cleanly.

### Testing — and rejecting — a two-model verifier by default

I built an optional second-pass verifier (`src/verify.ts`, `--verify-model auto` → `deepseek-v4-pro` at `low` effort) that only triggers when candidate findings exist and checks cited hunks with tools. Across all **21 scenarios (42 live runs)**:

| Configuration | Bug Recall | Clean Traps | False Positives | Extra Noise | Total Cost (21 runs) | Avg Latency |
|---|---:|---:|---:|---:|---:|---:|
| **`deepseek-flash` (default)** | **100% (16/16)** | **83% (5/6)** | **1** | 7 | **$0.0355** | **13.5s** |
| `deepseek-flash` + `deepseek-v4-pro` (`low`) | 100% (16/16) | 83% (5/6) | 1 | 3 | $0.0985 | 33.2s |

The single clean-trap "failure" turned out to be a genuine boundary bug both models spotted (`trimmed.length <= 8` left `3` leading + `4` trailing characters unmasked on 9-to-11-char tokens) while both cleanly ignored a fake placeholder key inside JSDoc comments.

Adding `deepseek-v4-pro` delivered zero extra bug recall or clean-trap accuracy while multiplying cost by **2.8×** and latency by **2.5×** just to shave 4 minor suggestions. Solo `deepseek-flash` stays the default, with `--verify-model auto` left opt-in (`$0`, `0ms` when off) for strict blocking gates.

## Built to Drop Into Any Repo

- **One-command setup (`npx @dandrok/ai-review init`):** Writes `.ai-review.yml`, a GitHub Actions workflow, `.gitignore` secrets rules, plus `pre-commit` and `pre-push` hooks.
- **Zero runtime dependencies:** `esbuild` bundles everything into `dist/ai-review.mjs` (plus a `Dockerfile` for non-Node stacks), working across TypeScript, Go, Python, or Rust using only `git`.
- **Designed for the fix loop:** Every inline comment embeds an invisible `<!-- ai-review:v1 ... -->` payload, and the summary ends in one collapsible batch prompt formatted for coding agents.

| Architectural Constraint | Implementation Choice | Why It Matters |
| :--- | :--- | :--- |
| **Schema enforcement** | Plain-TS salvage validator (`src/schema.ts`) instead of `zod` | DeepSeek lacks `json_schema`; validating in TS feeds exact field errors back on retry with zero runtime deps. |
| **Config parsing** | Flat YAML parser (`src/config.ts`) supporting inline and block lists | Zero third-party parser risk; unsupported shapes throw loudly with file and line instead of dropping keys. |
| **Hook reliability** | Offline static scan on commit + low-effort branch scan on push | Developers run `--no-verify` the week a pre-commit hook waits on an API call. |

<details>
<summary><strong>Codebase footprint &amp; example PR comment</strong></summary>

- **Size:** 18 TypeScript modules in `src/` (`2,767` lines) + 4 markdown rule packs in `packs/` (`security.md`, `correctness.md`, `performance.md`, `spec.md`, `80` lines total).
- **Measured cost:** `$0.0005` on focused single-file diffs up to `$0.0152` on a 22-file sharded refactor (`$0.0017` and `13.5s` average across 21 scenarios).

```markdown
🔴 **Missing tenant scope on export** — `src/export.ts:5`
_critical · security · security+correctness+performance_

`where id = $1` has no `tenant_id` predicate, unlike `loadDoc` in `src/docs.ts`, so any authenticated user can export another tenant's document.

**Fix:** Add `and tenant_id = $2` and pass the session tenant.

<!-- ai-review:v1 {"v":1,"id":"security-2-export.ts:5","rule":"security","severity":"CRITICAL","file":"src/export.ts","line":5} -->
```

</details>

## What Actually Got Solved (and What Is Left)

Moving from a static prompt wrapper to tool-assisted `deepseek-flash` fixed the real trust killers we hit in production:

- **Fixed diff anchoring & SHA drift:** `detectGh()` now anchors comments to `pull_request.head.sha` instead of GitHub's synthetic merge commit, and ungrounded line numbers never reach GitHub.
- **Fixed blind spots on larger PRs:** New-file deduplication, resolved relative callees, cohesive module buckets, and bounded `read_file` / `grep` calls close 2-hop gaps without blowing token budgets.
- **Fixed silent truncation noise:** The `32k` cap and `max → high → low` step-down eliminated `effort: none` hallucinations and verified `100%` bug recall (`16/16`) across the benchmark suite.

Only workflow polish and memory features remain open in `docs/backlog.md`:

- **Push spam & accepted risk:** Updating one sticky summary across pushes (`libretto #63`) and adding an `.ai-review/accept.yml` allowlist so consciously accepted trade-offs stay quiet.
- **Offline hooks & hook paths:** Honoring custom `core.hooksPath`, failing closed on secrets offline without `npx`, scanning exact pushed refs in `pre-push`, and setting `init` to default `fail_on: never`.
- **Portable skill & `review --fix`:** Packaging `packs/*.md` as a standalone agent skill and teaching `review --fix` to apply `ai-review:v1` findings automatically.

## Final Thoughts

Better prompt prose wasn't the breakthrough. Measuring real PR failures, letting a cheap flash model inspect callers on demand, and enforcing lines, thinking fallbacks, and merge gates in plain TypeScript gave me flagship-level precision at half a cent a run.

You can browse the source or drop it into a repository at [github.com/dandrok/ai-review](https://github.com/dandrok/ai-review).

Have a nice day, keep coding, and never stop learning! 🚀

[^1]: Based on DeepSeek's off-peak rates coded in `src/llm.ts` (`$0.003/M` cache hit vs. `$0.15/M` cache miss on `deepseek-flash`). Treat the footer estimate as directional and verify current pricing on DeepSeek's docs.
