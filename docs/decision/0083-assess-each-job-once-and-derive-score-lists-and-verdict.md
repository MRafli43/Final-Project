# 0083: Assess each job once and derive the score, lists, and verdict

Status: superseeded

## Context

The recommendation result was assembled by several independent model calls: a
per-job comparison returned requirement assessments plus a holistic `modelScore`
and a verdict, a later `explain-skills` call chose the displayed strengths and
gaps, and a further call generated the verdict from those filtered lists. A
deterministic cap then lowered the model score from required-skill gaps.

Each call could choose a different fact set for the same job. A required match
could vanish from "Yang sudah sesuai", a required gap omitted by the explainer
could disagree with a binding score cap, and the displayed score could not be
recomputed from the assessments a user could see. Optional partials could also
disappear from both sections. The unit tests had to defend the card against the
explainer rather than assert one source of truth.

`jordanmaulana/cariinkerja.id` avoids this class of bug by asking for one
structured assessment per job and computing everything else from it. Kerja Woy
needs the same single-source-of-truth shape while keeping its own deterministic
classification, evidence validation, relevance screen, level filtering, salary
handling, and result limits.

## Decision

- Normalize stored requirements deterministically before assessment. Split
  compound text into atomic skill concepts, merge duplicate or synonymous
  concepts, and keep provenance back to the stored requirement IDs. A source
  requirement that yields one concept keeps its ID; a requirement that yields
  several concepts uses `<id>#<n>`. Reject lone generic nouns, connector
  fragments, and action-verb fragments such as "Angka", "Skala prioritas",
  "dan", or "Menguasai".
- Treat education, certification, tenure, seniority, personality, work style,
  work conditions, schedule, availability, travel, and relocation as
  non-scored criteria. Education, certification, tenure, and seniority may stay
  as display-only experience notes; the rest are dropped with a recorded
  exclusion reason. A concrete tool inside another clause is still rescued.
- Derive the display label from the normalized concept text, never from the
  model. The model's optional `shortLabel` is ignored. Equivalent labels collapse
  with a case-, punctuation-, and whitespace-insensitive key, so similar label
  wording cannot consume two slots.
- Keep the relevance pre-screen and the eligible-candidate filtering. After the
  screen, make exactly one structured assessment completion per eligible job.
- The assessment output contains only `assessments`: one item per supplied skill
  concept, matched by a stable `requirementId`. Each item has `status` (`match`,
  `partial`, `missing_evidence`), `evidenceIds`, `evidenceQuote`, `explanation`,
  and `suggestedLearning`. The model returns no score, no verdict, no strengths
  or gaps, and no display label.
- Send the model only the target role, level, job identity, normalized concepts
  (`id`, `text`, `importance`), display-only job notes, and CV evidence with
  stable IDs. The full job description never reaches assessment.
- Validate the output deterministically before it can affect a card:
  - The strict schema must parse and there must be exactly one assessment per
    supplied requirement, with no duplicate, missing, unknown, or extra IDs.
  - `match` and `partial` require at least one known evidence ID and a quote
    that is a verbatim substring of one of the cited evidence texts.
  - A missing or unknown evidence reference, or a quote not found in the cited
    text, downgrades the item to `missing_evidence` with a recorded reason. The
    pipeline never invents a replacement quote or status.
  - A `missing_evidence` item has its citations normalized to empty, so a gap
    never carries evidence it did not use.
- Derive the score from required-skill coverage only: `match` 1, `partial` 0.5,
  `missing_evidence` 0, divided by the number of required skill concepts. A job
  with no required skills scores all assessable skills. Optional skills never
  lower the score. There is no independent cap or model score.
- Derive the card lists from the same validated assessments:
  - Strengths are matched skills, required matches before optional matches,
    deduplicated, and hard-capped at four.
  - Gaps are every partial skill plus required missing skills, required first and
    missing before partial, deduplicated, and hard-capped at three. When a job has
    no required skills, missing skills count as gaps so the job is not shown with
    an unexplained low score. Optional missing evidence is not a gap.
  - The response carries `strengthOverflow` and `gapOverflow` so the card can say
    that more skills exist without naming more than the hard limits. The platform
    card defensively re-applies the same four/three limits.
  - Distinct concrete skills remain distinct after normalization and label
    deduplication.
- Generate the verdict deterministically in casual Bahasa Indonesia from the
  final displayed strengths and gaps. It can only name skills the card shows, so
  a capped-out skill never appears in the verdict.
- Remove `modelScore`, `modelScoreRaw`, `scoreFallback`, `computedScore`,
  `weightedPoints`, `totalWeights`, `cappedBy`, and `explanationFallback`, along
  with the `explain-skills`, separate verdict, and independent score-cap stages.
  Keep `minimumScore = 25`; a job with no matched required skills therefore
  scores 0 and is dropped.
- Treat a malformed job as isolated: allow one bounded repair attempt, then skip
  that job with a structured rejected reason while other valid jobs are returned.
  If every eligible job fails, raise the existing fixed invalid-output error.
  Never fall back to invented strengths, gaps, or notes.
- For a blank target role, run a deterministic CV-to-role anchor gate before the
  model relevance screen. A shared seniority word or one cross-domain office tool
  such as Excel cannot admit an unrelated job; a domain anchor or at least two
  cross-domain anchors is required. Returning fewer jobs is acceptable. The model
  screen remains a second filter, but a failed screen may keep only candidates
  that already passed the deterministic gate; it may never widen the pool.
- Keep the opt-in `RECOMMEND_DEBUG` trace, but describe the final validated
  assessment and card selection. Each entry records the stored requirement IDs,
  the normalized concept IDs, the exclusion reason for a non-skill criterion, the
  downgrade reason, and why a comparable skill was dropped (including the four/
  three display limit). This lets every displayed skill trace back to a stored
  source requirement.
- Update the extraction prompt to emit atomic qualifications, keep alternative
  or tool-purpose phrases together, and omit generic personality, work-condition,
  schedule, availability, and preference lines. Do not re-extract or mutate the
  stored job database as part of this change; a future refresh is documented as
  follow-up work.
- Preserve relevance screening, level compatibility, retrieval ordering, salary
  and location rules, result limits, and the fixed user-safe error envelope.

## Consequences

- The displayed score, strengths, gaps, and verdict now come from one validated
  assessment, so they cannot disagree with each other.
- The score is reproducible from the validated concepts. Every point below 100 is
  explained by at least one required gap the card shows, with the overflow count
  revealing any additional required gaps beyond the three-item limit.
- A request makes one relevance call plus one assessment call per eligible job,
  with at most one repair per job. A malformed job no longer fails its siblings.
- Optional skills are learning opportunities, not score penalties. A job with no
  required skills still gets a meaningful score from all assessable skills.
- The model can no longer repair a weak assessment by inventing a score, a
  verdict, or a display label. Generic nouns, work conditions, and fragments
  never become scored skills, and a paraphrased label cannot replace the
  deterministic one.
- Clients no longer receive the old score diagnostics. They read `score`,
  `strengths`, `gaps`, `strengthOverflow`, `gapOverflow`, `verdict`,
  `experienceNotes`, and the optional validated `assessments`; `minimumScore` and
  the no-confident-match behavior are unchanged.
- Classification remains a deterministic heuristic. A concrete skill sharing one
  clause with a non-skill word and no connector can still be dropped, written
  tenure numbers are not parsed, and optional tenure requirements still
  participate in level compatibility.

## Notes

Superseeded by
[0084](0084-return-grouped-skill-assessments-from-one-job-context.md), which
keeps the single-assessment principle but has the model return grouped hard/soft
lists, the score, and the verdict from the full job context.

Supersedes
[0067](0067-add-one-skills-only-explanation-call-per-result-set.md) (separate
skills explainer),
[0071](0071-let-the-comparison-model-decide-the-displayed-score.md)
(model-decided score), [0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md)
(score cap and separate verdict call), and
[0076](0076-show-the-score-cap-reason-on-the-job-card.md) (cap reason line).

Revises the card-rendering context of
[0069](0069-render-compact-job-cards-from-explainer-fields.md): the card still
reads `strengths` and `gaps` from the response and never from raw assessments,
but those fields are now derived from the validated assessment instead of an
explainer. Also revises the debug-trace details of
[0077](0077-add-an-opt-in-per-job-recommendation-debug-trace.md), the
model-supplied label and verdict clauses of
[0065](0065-add-compact-assessment-labels-and-per-job-verdicts.md), and the
classification and explainer-selection clauses of
[0079](0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md).
[0074](0074-drop-non-skill-requirements-and-guard-personality-leaks.md) remains
the basis for dropping non-skill requirements, now applied during normalization
before assessment.

Stored jobs keep whatever requirement text the previous extraction produced.
The normalization layer cleans that text at read time, so no database mutation is
required for this decision. A future stored-job refresh should re-extract pending
rows with the atomic extraction prompt, then re-ingest their vectors; that refresh
is not part of this change.

Related:
[0066](0066-verify-evidence-quotes-before-trusting-a-match.md) (quote
verification), [0068](0068-compare-only-classified-skill-requirements.md)
(skill-only assessment), [0070](0070-screen-candidate-field-relevance-before-comparison.md)
(relevance screen), [0072](0072-drop-jobs-below-a-minimum-displayed-score.md)
(threshold), [0080](0080-hide-unverifiable-converted-salaries-and-never-fabricate-a-location.md)
(salary and location), [0081](0081-apply-experience-band-compatibility-to-every-selected-level.md)
(level compatibility), and [0082](0082-make-repeated-recommendation-runs-deterministic-where-possible.md)
(determinism). Product record
[0002](../product/0002-home-job-recommender.md) describes the visible card.

Covered by `packages/agents/tests/recommend-jobs-parallel.test.mts`: required
coverage and partial credit, threshold boundaries, deterministic verdicts,
required/optional ordering and deduplication, ID and quote validation, one
bounded repair, per-job malformed isolation, the all-invalid controlled error,
the opt-in debug trace, accounting and tax skills surviving compound
requirements, "angka" and "skala prioritas" being excluded, availability, travel,
self-learning, and work-priority wording staying out of the assessment, the
four-strength/three-gap caps with overflow counts, chemical-CV relevance against
senior hotel and security roles, relevant senior role eligibility, and
fragmented source text being rejected rather than turned into invented skills.
Clause splitting also requires a word boundary before a connector, so "for
client visits" no longer splits on the "or" inside "for". The platform helper
tests cover the defensive card cap. Existing level, salary, location, retrieval,
and API tests remain green. No live model call or eval was run while implementing
this record.
