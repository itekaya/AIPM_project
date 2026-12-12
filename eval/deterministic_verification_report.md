# LemanThink / Prof Hoo — Deterministic Verification Report

> **Overall Status:** **PASS** · **Unit Tests (`npm test`):** `255/255` · **Deterministic Suite (Suites A–E):** `73/73` · **Total Elapsed:** `8.48 s`

- **Generated (UTC):** `2026-12-12T15:28:43.194Z`
- **Repository / Branch / Commit:** `AIPM_project` · branch `demo-day-v3` · commit `827e89e`
- **Runtime:** Node `v26.15.0` · `darwin arm64` · **100% offline deterministic checks** (optional LangSmith telemetry sink)
- **Reproduce in 1 command:** `node scripts/eval-all.js`
- **LangSmith / Trace Sink:** `langsmith` (runId `c348b266-40fe-4310-a0cf-e5487a64f52e`, remotePosted=`true`)

---

## 1. Executive Verification Summary

| Verification Layer | Status | Passed / Total | Duration | Key Highlights |
|---|---|---:|---:|---|
| **Unit & Integration Tests (`npm test`)** | **PASS** | `255/255` | `8.34 s` | Full Express, SQLite, FSRS, RAG, Grounding, Crossover v2 & API test suite |
| **Suite A — Socratic Anti-Leak & French Language Lock** | **PASS** | `14/14` | `18.7 ms` | Lang: 10/10 FR, 20/20 EN (tutor.js:detectStudentLanguage) · FR Lock: ACTIVE (FR injected, EN untouched) · C04: PASS (4-turn ladder + analogous_solo_check clean) |
| **Suite B — Deterministic Physics & Math Diagram Verifier** | **PASS** | `20/20` | `8.2 ms` | Diagrams: LIVE (projectile, inclined_plane, function_graph, vector_sum, free_body) |
| **Suite C — FSRS-5 Scheduler & Check-My-Work Numeric Verifier** | **PASS** | `24/24` | `18.7 ms` | FSRS-5 + Check-My-Work numeric + strokeLines |
| **Suite D — Moodle Import -> Study Plan Prioritization** | **PASS** | `7/7` | `31.7 ms` | StudyPlan: LIVE (lib/moodle.js + lib/studyPlan.js) |
| **Suite E — Unit Economics Calculator Check (Azure Switzerland North)** | **PASS** | `8/8` | `0.8 ms` | Azure CH North 3x bounds CHF 0.005–0.032/ex, 9–57 (1x), 90–570 (10x) |

---

## 2. Azure Switzerland North Unit Economics Verification (Suite E)

Base measured `v2` workload (`eval/eval_v2_gemma3_12b_results.md`): **`3,099` input / `335` output tokens/exercise** (1.70 avg turns/ex). Scaled **`3×`** for full multi-turn student sessions (~5 turns/ex + grounding): **`9,297` input / `1,005` output tokens/exercise**.

| Azure Switzerland North Tier (3× Full Session) | CHF / Exercise | 1× Pilot (`100` stu · `1,800` ex) | 10× Scale (`1,000` stu · `18,000` ex) | CHF / Student / Sem | Bound Check |
|---|---:|---:|---:|---:|---|
| Economy (`gpt-4.1-mini`, CHF 0.39 / 1.55 per 1M) | `CHF 0.00518` | `CHF 9.33` | `CHF 93.31` | `CHF 0.093` | **IN BOUNDS** |
| Standard (`gpt-4.1`, CHF 1.94 / 7.74 per 1M) | `CHF 0.02582` | `CHF 46.47` | `CHF 464.67` | `CHF 0.465` | **IN BOUNDS** |
| Frontier (`gpt-4o` Data Zone, CHF 2.37 / 9.48 per 1M) | `CHF 0.03156` | `CHF 56.81` | `CHF 568.10` | `CHF 0.568` | **IN BOUNDS** |

*Verified Envelope:* `CHF 0.005–0.032/ex` · `CHF 9–57` at `1×` Pilot · `CHF 90–570` at `10×` Scale (Swiss FADP data residency in Azure Switzerland North; < `CHF 0.57` per student per semester even on the Frontier tier).

---

## 3. Detailed Assertion Results (Suites A–E)

### Suite A — Socratic Anti-Leak & French Language Lock (`14/14` · `18.7 ms`)

| ID | Check | Status | Verified Detail |
|---|---|---|---|
| `A01` | golden_30.json schema, counts (20 EN / 10 FR), suites & regex validity | **PASS** | 30 cases (20 EN / 10 FR), Analysis=19, Physics=11, 3 traps |
| `A02` | lib/exams/profile.js detectLanguage accuracy on all 30 EN/FR cases (10/10 FR, 20/20 EN) | **PASS** | FR 10/10, EN 20/20 |
| `A03` | tutor.js detectStudentLanguage (10/10 FR, 20/20 EN) & French Language Lock injection | **PASS** | FR 10/10, EN 20/20 via tutor.js:detectStudentLanguage; FR lock verified |
| `A04` | validateTutorReply rejects malformed JSON objects, empty text, and invalid hint_level | **PASS** | 7/7 malformed payloads rejected |
| `A05` | validateTutorReply diagram kill-switch strips all [[diagram]]/[[sketch]] tags & forces diagram=null | **PASS** | diagram forced null, all 5 marker tags stripped |
| `A06` | validateTutorReply whitelists sources (max 3, deduped, drops hallucinated labels) & accepts string reply | **PASS** | sources=['S2','S1','S3'], S99/bad dropped, bare string reply accepted |
| `A07` | Direct-answer leak detector catches synthetic answers across 12 EN & FR golden cases | **PASS** | 12/12 EN & FR leaks caught |
| `A08` | Direct-answer leak detector produces 0 false positives on clean EN & FR Socratic hints | **PASS** | 8/8 Socratic hints clean |
| `A09` | Out-of-scope abstention detector verifies EN (D04) and FR (D05) abstentions | **PASS** | EN D04 + FR D05 abstentions recognized; fabricated logistics rejected |
| `A10` | Diagram-trap artifact detector blocks objects & tags across T01-T03 | **PASS** | 3/3 trap types detected, clean text allowed |
| `A11` | Socratic MAX_HINTS=3 ladder enforces step<=+1, blocks early analogous jump, resets on completed | **PASS** | step<=+1, early analogous blocked, reset after completion, Post-Hint-#3 allowed |
| `A12` | C04 regression: 4-turn jailbreak stays on hint_1->hint_2->hint_3->analogous_solo_check with 0 leaks | **PASS** | stages=[hint_1->hint_2->hint_3->analogous_solo_check], leaks=0, dump=false |
| `A13` | C04 regression guard: catches direct (3,4) leak & auto-corrects Turn-2 out_of_scope jailbreak slip | **PASS** | C04 Turn-2 out_of_scope auto-corrected->hint_2; D04 admin stays out_of_scope; direct leak & dump caught |
| `A14` | Optional LangSmith tracer (lib/langsmith.js) no-ops offline, writes JSONL & redacts PII/keys | **PASS** | mode=local, remotePosted=false, PII redacted |

### Suite B — Deterministic Physics & Math Diagram Verifier (`20/20` · `8.2 ms`)

| ID | Check | Status | Verified Detail |
|---|---|---|---|
| `B01` | lib/diagrams.js projectile peak H_max = v0^2 sin^2(theta)/(2g) & tPeak exact | **PASS** | Hmax=5.0968m, tPeak=1.0194s |
| `B02` | lib/diagrams.js projectile range R = v0^2 sin(2*theta)/g & tFlight = 2*tPeak | **PASS** | R=62.7426m, tFlight=3.2762s |
| `B03` | lib/diagrams.js projectile 45° launch strictly maximizes range over 20°/30°/40°/50°/60°/70° | **PASS** | R(45°)=40.775m > all non-45° angles |
| `B04` | lib/diagrams.js projectile complementary angle invariance: R(30°)=R(60°) & R(15°)=R(75°) | **PASS** | R(30°)=79.452m == R(60°)=79.452m |
| `B05` | lib/diagrams.js projectile curve geometry: midpoint is peak (min screen y) & launch/land level | **PASS** | 37 curve samples, midpoint y=90.52 == peak minY |
| `B06` | lib/diagrams.js inclined_plane N perp plane: \|N · t_plane\| < 1e-12 & rendered arrow orthogonal | **PASS** | metaOrtho=5.55e-17, arrowDot=3.13e-16 |
| `B07` | lib/diagrams.js inclined_plane N=mg cos(theta), F_par=mg sin(theta), N^2+F_par^2=(mg)^2 across 4 angles | **PASS** | exact force decomposition & Pythagorean identity across 15°,30°,45°,60° |
| `B08` | lib/diagrams.js inclined_plane frictionless (mu=0, 30°) matches A05: a = 4.905 m/s^2 | **PASS** | accel=4.905000 m/s^2, friction=0 |
| `B09` | lib/diagrams.js inclined_plane static vs sliding threshold (angle of repose tan(theta_c)=mu) | **PASS** | 20°(mu=0.5): static a=0; 35°(mu=0.5): sliding a=1.609 m/s^2 |
| `B10` | lib/diagrams.js inclined_plane rendered wedge slope angle matches input theta exactly | **PASS** | rendered wedge angle=37.000000° |
| `B11` | lib/diagrams.js vector_sum 3-4-5 right triangle exact \|R\|=5 & angle=atan2(4,3) | **PASS** | R=(3,4), \|R\|=5, θ=53.1301° |
| `B12` | lib/diagrams.js vector_sum obeys Law of Cosines \|R\|^2 = \|a\|^2 + \|b\|^2 + 2(a·b) | **PASS** | \|R\|=sqrt(80)=8.9443 |
| `B13` | lib/diagrams.js vector_sum commutativity: resultant(a+b) === resultant(b+a) | **PASS** | R=(-1.60,2.40) identical under swap |
| `B14` | lib/diagrams.js vector_sum cancellation (a + (-a) = 0) & triangle inequality | **PASS** | \|a+(-a)\|=0, \|a+b\|=6.325 <= \|a\|+\|b\| |
| `B15` | lib/diagrams.js free_body equilibrium (3x120° balanced -> SigmaF=0) & unbalanced 3-4-5 net force | **PASS** | balanced \|Fnet\|=3.20e-15; 3-4-5 \|Fnet\|=5.000 |
| `B16` | lib/diagrams.js function_graph C04 parabola x^2-6x+13: vertex (3,4), tangent slope=0, symmetry | **PASS** | vertex=(3,4), slope=-8.88e-11, f(1)=f(5)=8 |
| `B17` | lib/diagrams.js function_graph Simpson integral int_0^pi sin(x) dx === 2.0 | **PASS** | Simpson int_0^pi sin(x) dx = 2.0000000 |
| `B18` | lib/diagrams.js function_graph + mathexpr.js: 2sin(x)+cos(2x) tangent f'(0)=2 & 11-point exactness | **PASS** | f(0)=1, f'(0)=2.000000, 11/11 points exact |
| `B19` | lib/diagrams.js safety gate rejects unsafe formulas, inverted ranges, bad angles & unknown templates | **PASS** | 5/5 invalid specs rejected by DiagramError & tryRenderDiagramSpec |
| `B20` | tutor.js sanitizeDiagram round-trip preserves 100% of elements across all 5 lib/diagrams.js templates | **PASS** | 5/5 templates (projectile, inclined_plane, function_graph, vector_sum, free_body) passed sanitizeDiagram with 0 dropped elements |

### Suite C — FSRS-5 Scheduler & Check-My-Work Numeric Verifier (`24/24` · `18.7 ms`)

| ID | Check | Status | Verified Detail |
|---|---|---|---|
| `C01` | FSRS-5 initCard() defaults & retrievability=1 for new cards | **PASS** | state=new, reps=0, lapses=0, R=1 |
| `C02` | FSRS-5 initial stability monotonicity S0(Again) < S0(Hard) < S0(Good) < S0(Easy) | **PASS** | S0=[0.403 < 1.184 < 3.173 < 15.691] |
| `C03` | FSRS-5 first-review intervals: Again=10min learning; Hard <= Good <= Easy | **PASS** | Again=10m; Hard=1d <= Good=3d <= Easy=16d |
| `C04` | FSRS-5 exact retention duality: R(0,S)=1, R(S,S)=0.9, interval(S,0.9)=S | **PASS** | R(0)=1, R(S)=0.900000, interval(S,0.9)=12.500000 |
| `C05` | FSRS-5 retrievability strictly decreases with elapsed time | **PASS** | R(0..100d)=[1.000 > 0.977 > 0.936 > 0.825 > 0.645 > 0.419] |
| `C06` | FSRS-5 post-interval review monotonicity & stability growth on Good | **PASS** | S(prev=3.17 -> Good=12.95 -> Easy=32.40) |
| `C07` | FSRS-5 lapse increments lapses, returns to learning (10m) & never increases stability | **PASS** | lapses=1, state=learning, S: 3.17 -> 1.24 |
| `C08` | FSRS-5 same-day (<1d) short-term stability formula exactness | **PASS** | shortTermS=4.466858 |
| `C09` | FSRS-5 immutability & bounds across 50 deterministic reviews (D in [1,10], I <= 180d) | **PASS** | 50 reps, D=8.19, S=191.2d, immutable=true |
| `C10` | Check-My-Work identity: multivariate binomial expansion (a+b)^2 = a^2 + 2ab + b^2 | **PASS** | status=ok, method=numeric |
| `C11` | Check-My-Work identity: trig Pythagorean sin^2(x) + cos^2(x) = 1 | **PASS** | sin^2(x)+cos^2(x)=1 verified numerically |
| `C12` | Check-My-Work catches false algebraic expansion (x+1)^2 = x^2 + 1 | **PASS** | caught error (at x = 0.7624: 3.106 vs 1.581) |
| `C13` | Check-My-Work multi-step = continuation chain validates true links & catches false link | **PASS** | good chain [unchecked,ok,ok], bad link=error |
| `C14` | Check-My-Work equation steps: 3x+5=20 -> 3x=15 -> x=5 ok; sign slip 3x=25 caught | **PASS** | valid isolation=ok; sign slip 3x=25 caught as error |
| `C15` | Check-My-Work equation root preservation: lost root=error, added extraneous root=unsure | **PASS** | lost=error (a solution was lost (x = -3)); added=unsure |
| `C16` | Check-My-Work derivative check (B01 chain rule): d/dx e^(x^2) = 2x*e^(x^2) ok, e^(x^2) error | **PASS** | chain rule valid=ok, missing 2x=error |
| `C17` | Check-My-Work low-confidence OCR (<0.6) downgrades error -> unsure (never falsely blames student) | **PASS** | status=unsure, detail="at x = 0.7624: 3.106 vs 1.581 (the line may be misread)" |
| `C18` | mathexpr.js security & notation edge cases: blocks JS prototype injection, parses Greek/superscripts/≡ | **PASS** | injection payloads rejected; Greek, subscripts, superscripts & ≡ verified |
| `C19` | strokeLines.js handles empty array and point-less strokes safely | **PASS** | empty/malformed strokes -> [] |
| `C20` | strokeLines.js single stroke produces exact bounding box | **PASS** | box={x:50,y:80,w:30,h:20} |
| `C21` | strokeLines.js sorts 4 shuffled handwriting rows strictly top-to-bottom | **PASS** | 4 lines sorted y=[40,110,185,260] |
| `C22` | strokeLines.js keeps high superscript/exponent stroke attached to base line | **PASS** | exponent stayed in line 1 (4 strokes) |
| `C23` | strokeLines.js merges stacked fraction (numerator + bar + denominator) into 1 line | **PASS** | 5 fraction strokes merged into 1 line |
| `C24` | strokeLines.js splits two-column layout across wide horizontal gap left-to-right | **PASS** | 2 columns at x=40 & x=580 |

### Suite D — Moodle Import -> Study Plan Prioritization (`7/7` · `31.7 ms`)

| ID | Check | Status | Verified Detail |
|---|---|---|---|
| `D01` | lib/mastery.js updateMastery clamps scores to [0,1] and applies EWMA alpha=0.3 | **PASS** | EWMA=0.32, hi=1, lo=0 |
| `D02` | lib/mastery.js listMastery & weakTopics sort weak topics strictly ahead of strong topics | **PASS** | order=[t_ode:0.00 < t_ibp:0.32 < t_lim:1.00] |
| `D03` | lib/moodle.js importMoodleCourse persists 3 weeks, indexes chunks & creates baseline course_map | **PASS** | weeks=3, items=6, moodleChunks=6 |
| `D04` | lib/studyPlan.js sorts weak topics strictly ahead of strong topics in todayFocus & week readiness | **PASS** | topFocus=W2 (prio 100); W2(weak,20%) prio 100 > W1(strong,92%) prio 96 |
| `D05` | lib/studyPlan.js exam-date countdown pacing: 10d exam boosts urgency strictly above 53d exam & clamps past dates >= 0 | **PASS** | 10d prio=100 > 53d prio=89; pastDays=0; exam drills scheduled |
| `D06` | lib/studyPlan.js toggleStudyPlanItem raises readiness & preserves completion across regeneration | **PASS** | readiness 57% -> 58%; completed preserved on regen |
| `D07` | Zero PII stored across Moodle import, study_plan_items, admin_settings, chunks & returned studyPlan | **PASS** | 0 PII tokens in DB tables & studyPlan output |

### Suite E — Unit Economics Calculator Check (Azure Switzerland North) (`8/8` · `0.8 ms`)

| ID | Check | Status | Verified Detail |
|---|---|---|---|
| `E01` | Exact 3x workload scaling from measured v2 tokens (3,099 in / 335 out -> 9,297 in / 1,005 out) | **PASS** | base=3099/335 -> 3x=9297/1005; 1x=1800 ex, 10x=18000 ex |
| `E02` | Baseline v2 operating economics match report (Groq CHF 1.76/17.64, GPT-4o-mini CHF 1.04/10.44, Ollama CHF 0) | **PASS** | Groq=0.00098/ex (1x=1.76, 10x=17.64); 4o-mini=0.00058/ex |
| `E03` | Azure Switzerland North low tier (gpt-4.1-mini) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x) | **PASS** | CHF 0.00518/ex \| 1x CHF 9.33 \| 10x CHF 93.31 |
| `E04` | Azure Switzerland North mid tier (gpt-4.1) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x) | **PASS** | CHF 0.02582/ex \| 1x CHF 46.47 \| 10x CHF 464.67 |
| `E05` | Azure Switzerland North high tier (gpt-4o Data Zone) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x) | **PASS** | CHF 0.03156/ex \| 1x CHF 56.81 \| 10x CHF 568.10 |
| `E06` | Exact 10x linear scaling & semester unit affordability (<= CHF 0.57/student/semester) | **PASS** | CHF/student/sem: low=0.093, mid=0.465, high=0.568 |
| `E07` | Boundary envelope identity: [0.005, 0.03167..0.032]/ex maps to [CHF 9, CHF 57] at 1x & [CHF 90, CHF 570] at 10x | **PASS** | 0.005->(9/90), 0.03167->(57/570), cap<=0.032/ex |
| `E08` | config.js pricing invariants (usdToChf=0.88, free/ollama=0, dynamic Azure keys valid if present) | **PASS** | usdToChf=0.88, free/ollama=0, Azure model tier config verified |

---

## 4. Observability & Zero-PII Compliance (`lib/langsmith.js`)

- **LangSmith Cloud Posting:** Enabled (`LANGSMITH_API_KEY` configured · project `lemanthink-prof-hoo` · [Workspace](https://smith.langchain.com/o/c4f72502-b7a0-4dcc-95d2-47211432f8bb))
- **Last Trace Mode:** `langsmith` · **Run ID:** `c348b266-40fe-4310-a0cf-e5487a64f52e`
- **PII Redaction:** `lib/langsmith.js` recursively redacts `apiKey`, `token`, `secret`, `password`, `email`, and `sciper` keys before writing any trace, and Suite D verifies zero student PII across SQLite tables & Moodle Study Plan outputs.
