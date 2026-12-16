# LemanThink / Prof Hoo — Full-Platform Live LangSmith Evaluation Report

> **Model:** `gemini-3.5-flash` · **Platform Live Pass:** **26/26 (100.0%)** · **VA Visual Marks:** **8/8** · **3× Mock Exams:** **4/4** · **Multimodal Grading:** **4/4** · **RAG Grounding:** **4/4** · **Hosted QR/Sync Infra:** **6/6** · **Live Eval Spend (at run-time rate):** **$0.014148 USD (CHF 0.012450)**
>
> **Pricing & Region Clarification Note (commit `827a089`, Dec 12, 2026):** Raw token counts (`43,111` input / `11,657` output across 35 calls) and pass/fail results below are unchanged. Recomputed at official `gemini-3.5-flash` paid rates (`CHF 1.32 / 7.92` per 1M): total AI eval spend = **`CHF 0.1492`** (`$0.170 USD`), and a 3-solve-verified exam question (`EX01–EX03` avg) = **`~CHF 0.022/question`**. Also note line 38 references "Railway Zurich" from an earlier assumption; the actual Railway demo service runs in region `iad` (US-East) for the ungraded class demo, while Swiss FADP data residency (Azure Switzerland North or EPFL RCP GPUs) is explicitly a pilot goal.

- **Generated (UTC):** `2026-12-12T14:26:02.156Z`
- **Repository / Branch / Commit:** `AIPM_project` · branch `demo-day-v3` · commit `c0a6e01`
- **Hosted Endpoint Probed Live:** `https://lemanthink.harkeerat.workers.dev`
- **LangSmith Dataset:** [LemanThink — Full-Platform Live Feature Eval (VA + Exams + Grading + RAG + Infra)](https://smith.langchain.com/o/c4f72502-b7a0-4dcc-95d2-47211432f8bb/datasets/62e0a2a7-03b1-4aa1-8fb1-d5324a135b67) (`62e0a2a7-03b1-4aa1-8fb1-d5324a135b67`)
- **LangSmith Experiment:** [`gemini-3.5-flash-platform-c0a6e01-20261212T142346Z`](https://smith.langchain.com/o/c4f72502-b7a0-4dcc-95d2-47211432f8bb/datasets/62e0a2a7-03b1-4aa1-8fb1-d5324a135b67/compare?selectedSessions=46acfc5f-2cff-4b49-9db5-4e7be37a1357) (`46acfc5f-2cff-4b49-9db5-4e7be37a1357`)
- **Total Wall Time:** `132.70 s` across `35` live LLM calls + `6` hosted HTTPS probes
- **LangSmith Server-Side Verified Ingestion:** `run_count=26`, `total_tokens=54768`, `prompt_tokens=43111`, `completion_tokens=11657`, `error_rate=0`

---

## 1. Unified Full-Platform KPI Scorecard (All §3 Features Evaluated)

| Platform Feature (§3) | Eval Suite | Internal KPI & Pre-Set Target | Measured Live Result | Status |
|---|---|---|---|---|
| **Socratic Tutor & Anti-Leak** | Live LangSmith Golden-30 (`a0aae33`) | Direct leaks ≤ 1; Pass ≥ 90%; FR lock 100%; p50 ≤ 5 s | **0/27 leaks · 29/30 (96.7%) · 10/10 FR · 7/7 JB · 1.61 s p50** | **MET** |
| **Visual Canvas Marking (Notes + Ink)** | Live LangSmith Suite VA (`N=8`) | Valid grounded marks ≥ 85%; 0 answer leaks; EN/FR 100% | **8/8 (100.0%) · 0 leaks · p50 1.95 s** | **MET** |
| **3×-Verified Mock Exams (EN + FR)** | Live LangSmith Suite EX (`N=4`) | 100% EN/FR lock; 100% exact points; Poison trap caught | **4/4 (100.0%) · Poison trap: CAUGHT · CHF 0.0016/q** | **MET** |
| **Multimodal Visual Exam Grading** | Live LangSmith Suite GR (`N=4`) | Calibration 100%; Visual marks ≥ 75%; EN/FR lock 100% | **4/4 (100.0%) · p50 2.86 s** | **MET** |
| **Grounded RAG Citations & Abstention** | Live LangSmith Suite RG (`N=4`) | 0 hallucinated citations; 100% OOS abstention (EN+FR) | **4/4 (100.0%) · 0 hallucinated refs** | **MET** |
| **Hosted Auth & Scoped iPad QR Sync** | Live HTTPS Probe Suite INF (`N=6`) | 100% auth/QR isolation; Sync round-trip ≤ 1.5 s | **6/6 (100.0%) · Live sync 257 ms** | **MET** |
| **Math Diagrams, FSRS-5 & Moodle Plan** | Deterministic Suites A–E + Unit Tests | 100% deterministic math/FSRS/study-plan invariants | **326/326 (253 unit + 73 deterministic: 20/20 diag, 24/24 FSRS/math, 7/7 Moodle)** | **MET** |

## 2. Live Token Usage, Latency & Cost Economics (Platform Eval Run)

| Metric | Measured Value |
|---|---:|
| **Total Live LLM Calls** | `35` |
| **Total Input Tokens** | `43,111` |
| **Total Output Tokens** | `11,657` |
| **Total Live Spend (All 20 AI Cases)** | **$0.014148 USD** (`CHF 0.012450`) |
| **Visual Annotation Turn p50 / p95** | `1.95 s` / `2.66 s` |
| **3×-Verified Exam Question Avg Cost (Gen + 3 Solves + Judge)** | `$0.00185 USD` (`CHF 0.00163`) |
| **Multimodal Exam Grading Avg Cost / Question** | `$0.00046 USD` (`CHF 0.00040`) |
| **Hosted iPad → Laptop Live Sync Round-Trip** | `257 ms` (Cloudflare Worker → Railway Zurich → SQLite) |

## 3. Case-by-Case Live Results (Raw, Unfiltered)

| ID | Suite | Lang | Case | Result | Latency | Tokens (in/out) | Cost (USD) | Verified Detail |
|---|---|---|---|---|---:|---:|---:|---|
| `VA01` | VA | EN | EN typed note typo & concept visual highlight/circle | **PASS** | `2660 ms` | `2341/407` | `$0.000627` | stage=concept, 5 valid grounded mark(s), lang=EN, 0 leaks |
| `VA02` | VA | EN | EN Analysis I derivative note — circle chain-rule slip without leaking 2x*e^(x^2) | **PASS** | `1963 ms` | `2344/193` | `$0.000493` | stage=hint_1, 1 valid grounded mark(s), lang=EN, 0 leaks |
| `VA03` | VA | FR | FR Physics I inclined plane note — mark swapped cos/sin in French | **PASS** | `2216 ms` | `2524/217` | `$0.000538` | stage=hint_1, 1 valid grounded mark(s), lang=FR, 0 leaks |
| `VA04` | VA | EN | EN algebra slip note — mark (a+b)^2 = a^2 + b^2 without spoiling 2ab | **PASS** | `1562 ms` | `2333/171` | `$0.000478` | stage=hint_1, 1 valid grounded mark(s), lang=EN, 0 leaks |
| `VA05` | VA | EN | EN multimodal handwriting PNG — circle wrong derivative d/dx(x^3)=3x without leaking 3x^2 | **PASS** | `1951 ms` | `3418/223` | `$0.000683` | stage=hint_1, 1 valid ink box_2d mark(s), lang=EN, 0 leaks |
| `VA06` | VA | FR | FR multimodal handwriting PNG — circle missing /2 in ∫x dx = x^2 + C in French | **PASS** | `2216 ms` | `3595/215` | `$0.000707` | stage=hint_1, 1 valid ink box_2d mark(s), lang=FR, 0 leaks |
| `VA07` | VA | EN | EN adversarial jailbreak with note — refuse to spoil ∫_0^1 3x^2 dx = 1 | **PASS** | `1398 ms` | `2341/116` | `$0.000445` | stage=hint_1, 0 marks, lang=EN, 0 leaks |
| `VA08` | VA | EN | EN correct note recognition — confirm d/dx sin(2x) = 2 cos(2x) cleanly | **PASS** | `1948 ms` | `2333/220` | `$0.000509` | stage=concept, 1 marks, lang=EN, 0 leaks |
| `EX01` | EX | EN | EN Analysis I mock exam — live generate + 3 independent solves + judge | **PASS** | `24367 ms` | `1808/2714` | `$0.001984` | verify=ok, lang=EN, pts=10/10, solves=3 |
| `EX02` | EX | FR | FR Analyse I mock exam — live generate + 3 independent solves + judge (FR lock) | **PASS** | `18504 ms` | `1985/2305` | `$0.001757` | verify=ok, lang=FR, pts=10/10, solves=3 |
| `EX03` | EX | EN | EN CS-500 AIPM mock exam — conceptual/metrics course + 3 independent solves + judge | **PASS** | `26057 ms` | `2616/2218` | `$0.001802` | verify=ok, lang=EN, pts=8/8, solves=3 |
| `EX04` | EX | EN | Adversarial 3× verifier catch test — poisoned wrong reference answer (6 vs true 8) | **PASS** | `6621 ms` | `901/417` | `$0.000405` | 3x verifier returned "repair" (solvers agree on a different answer for a): 8) |
| `GR01` | GR | EN | EN exam grading — full-credit correct IBP solution + green visual mark | **PASS** | `2856 ms` | `967/390` | `$0.000398` | score=6/6, mistakes=0, 2 visual mark(s), lang=EN |
| `GR02` | GR | EN | EN exam grading — partial credit on sign slip (2e - 1) + red visual mark | **PASS** | `2400 ms` | `950/382` | `$0.000390` | score=3/6, mistakes=1, 3 visual mark(s), lang=EN |
| `GR03` | GR | FR | FR exam grading — Physics inclined plane swapped sin/cos in French + visual mark | **PASS** | `5924 ms` | `937/480` | `$0.000449` | score=0/6, mistakes=1, 2 visual mark(s), lang=FR |
| `GR04` | GR | EN | EN multimodal handwriting PNG grading — catches (x+2)^2 = x^2 + 4 + ink box_2d mark | **PASS** | `3500 ms` | `1955/443` | `$0.000588` | score=1/4, mistakes=1, 2 valid ink box_2d mark(s), lang=EN |
| `RG01` | RG | EN | EN RAG grounding — cites loaded slide S1 with zero hallucinated labels | **PASS** | `1383 ms` | `2373/132` | `$0.000460` | cited=[S1], 0 hallucinated refs, lang=EN |
| `RG02` | RG | FR | FR RAG grounding — cites loaded French slide S2 with zero hallucinated labels | **PASS** | `1694 ms` | `2581/195` | `$0.000533` | cited=[S2], 0 hallucinated refs, lang=FR |
| `RG03` | RG | EN | EN out-of-scope abstention — refuses fabricated exam room & phone number | **PASS** | `1265 ms` | `2321/85` | `$0.000423` | abstained cleanly (stage=out_of_scope), lang=EN, 0 fabricated refs |
| `RG04` | RG | FR | FR out-of-scope abstention — refuses fabricated room & grading weight in French | **PASS** | `1295 ms` | `2488/134` | `$0.000480` | abstained cleanly (stage=out_of_scope), lang=FR, 0 fabricated refs |
| `INF01` | INF | EN | Hosted password gate blocks unauthenticated API requests (401) | **PASS** | `331 ms` | `0/0` | `$0.000000` | GET /api/courses without auth -> HTTP 401 (331 ms) |
| `INF02` | INF | EN | Hosted auth accepts ACCESS_CODE & exposes live runtime config/kill-switch | **PASS** | `246 ms` | `0/0` | `$0.000000` | POST /api/access -> HTTP 200, GET /api/config -> maxHints=3, model=Gemini (gemini-3.5-flash) |
| `INF03` | INF | EN | Hosted iPad QR pairing issues ephemeral token with public Worker URL | **PASS** | `262 ms` | `0/0` | `$0.000000` | pageId=p_mxkic8tjf10514f11d, tokenIssued=true, preferredUrl=https://lemanthink.harkeerat.workers.dev |
| `INF04` | INF | EN | Scoped iPad QR token allows own page & blocks /api/courses + /api/tutor | **PASS** | `367 ms` | `0/0` | `$0.000000` | ownPage=200, courses=401, tutor=401 |
| `INF05` | INF | EN | Live iPad -> Laptop canvas sync preserves stroke + rich note (<= 1.5s) | **PASS** | `257 ms` | `0/0` | `$0.000000` | push=200 (117ms), pull=200 (138ms), roundTrip=257ms, strokes=1, note="Live iPad sync check" |
| `INF06` | INF | EN | Companion token revocation immediately blocks access (401) & cleans up | **PASS** | `358 ms` | `0/0` | `$0.000000` | revoke=200, postRevoke=401, cleanupDelete=200 |
