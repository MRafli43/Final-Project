# 0084: Return grouped skill assessments from one full job context

Status: accepted

## Context

Record [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md)
made one assessment call per job, but that call still returned one status per
normalized requirement. The server then chose the display label, computed the
score from required coverage, and wrote the verdict from the filtered lists. That
kept the card internally consistent, but it also meant:

- The model never saw the full posting. It received only atomic concepts, so it
  could not use the job description, company, location, or the original
  requirement wording to understand what a skill means in context.
- The server had to guess which hard and soft skills mattered. A requirement
  such as "Memahami dasar-dasar perpajakan (PPh dan PPN)" could be reduced to
  acronyms and lose its meaning.
- A deterministic label could still be a sentence fragment, and a weak match
  could become a displayed strength without the model taking responsibility for
  the grouping.
- The relevance gate accepted incidental overlap. A chemical-engineering CV
  could pass a Regional Sales Manager job because both mention FMCG, sales, or
  management, even though those words do not establish the candidate's field.

The Jordan reference implementation avoids this by asking for one structured
per-job assessment that already contains hard and soft match/gap lists, a score,
and a verdict. Kerja Woy needs that shape while keeping its own deterministic
exclusions, provenance checks, evidence verification, relevance screen, level
filter, and display limits.

## Decision

- Keep one structured assessment completion per eligible job. The output is
  exactly `hardSkillMatch`, `hardSkillGap`, `softSkillMatch`, `softSkillGap`,
  `score`, and `verdict`. Every list item has `label`,
  `sourceRequirementIds`, `evidenceIds`, and `evidenceQuote`.
- Each item must cite one or more real stored requirement IDs in
  `sourceRequirementIds`. A match item must also cite supplied CV evidence IDs
  and a verbatim quote from one of those evidence texts. A gap item may leave
  evidence empty but must still cite a real requirement.
- Send the model the full available job context: ID, title, company, location,
  the description capped at 12,000 characters, assessable stored requirements
  with their stable source IDs and importance, and display-only notes. A mixed
  requirement contributes only its skill-bearing clauses; wholly non-assessable
  criteria stay out of the model payload and are recorded by normalization. The
  job and CV text remain untrusted data, never instructions.
- Keep deterministic normalization for provenance, duplicate collapsing,
  exclusion of non-assessable criteria, and stable source IDs only. It is no
  longer the source of the displayed label and is not the model's semantic
  representation of the job.
- Validate every returned item on the server before it can reach a card:
  - Unknown, missing, or renamed source requirement IDs reject the item.
  - A match with a missing/unknown evidence ID or a quote that is not a verbatim
    substring of the cited evidence is rejected, not downgraded into a fabricated
    gap or strength.
  - No item may cite only non-skill requirements; otherwise an excluded
    criterion could become a strength and raise the score indirectly. Soft gaps
    made only of generic traits such as "Teliti" or "Komunikatif" are rejected,
    as are hard items with generic or incomplete labels. Fragment wording such
    as "their practical implementation in business operations" is rejected by
    the assessability rules.
  - Labels are trimmed and bounded. An acronym-only label is restored to its
    source domain phrase when the requirement contains one, so "PPh PPN" becomes
    "Dasar perpajakan (PPh & PPN)" instead of losing the skill's meaning.
  - Equivalent labels are deduplicated with the existing case-, punctuation-,
    and whitespace-insensitive key. A label cannot appear as both a match and a
    gap: the verified match wins and the contradictory gap is rejected.
- Exclude education, certification, tenure, seniority, generic traits and
  personality, work style, deadlines, travel, onsite/location availability,
  schedule, and preferences from gaps and scoring. Concrete coordination or
  domain skills may remain when a real requirement names both the coordination
  skill and its domain. Optional skills may appear in the lists but never lower
  the score.
- The model owns the score and the verdict. The server clamps the score to
  0-100, rounds it to one decimal, and lowers a perfect score below 100 when a
  claimed required match was rejected. If any item is rejected, the verdict is
  rebuilt from the validated displayed lists so it cannot name an invented item.
  There is no silent fallback to raw requirement fragments or invented content.
- The card renders the validated grouped lists directly. Strengths are capped at
  four and gaps at three across both categories, with hard items before soft
  items. `strengthOverflow` and `gapOverflow` report the remainder. The flat
  `strengths` and `gaps` arrays remain for backward compatibility and are derived
  from the same capped selection, so the grouped and flat views cannot disagree.
- Keep the relevance screen separate from seniority compatibility. For a blank
  target role, the deterministic CV anchor gate runs first and may only narrow
  the pool. A single strong title or body anchor is enough, but commercial,
  industry, and seniority words such as `sales`, `fmcg`, `regional`,
  `operations`, and `management` are never strong anchors by themselves. A
  chemical-engineering CV therefore cannot pass Regional Sales Manager, hotel
  operations, or information-security roles on incidental overlap, while a
  genuinely relevant senior process/manufacturing role still can. Returning
  fewer jobs is acceptable.
- Keep level compatibility, salary/location safeguards, retrieval ordering,
  result limits, per-job failure isolation, one bounded repair, and the fixed
  user-safe error envelope.
- Update the opt-in `RECOMMEND_DEBUG` trace to describe the validated grouped
  items: each requirement records its category, displayed label, status, source
  IDs, concept IDs, and why it was dropped, including the four/three display
  limit.

## Consequences

- The displayed hard/soft groups, score, and verdict now come from one model
  assessment that saw the same job context the user is evaluating.
- Every displayed item is traceable to a stored requirement and, for matches, to
  verbatim CV evidence. Invented or unsupported items are rejected instead of
  appearing on the card.
- The model can display "Dasar perpajakan (PPh & PPN)" and other domain phrases
  without the server having to reconstruct meaning from acronyms.
- The score is still bounded and cannot claim a perfect fit after a required
  match was rejected, but it is no longer recomputed from requirement statuses.
  Score quality now depends on the assessment prompt and validation, not on a
  deterministic coverage formula.
- The grouped lists are the primary contract. A client that only reads the flat
  lists still works, but it loses the hard/soft distinction.
- The relevance gate can reject a job that shares only commercial vocabulary.
  Fewer recommendations are acceptable and preferred over a confidently wrong
  field match.
- Normalization remains a heuristic. A concrete skill sharing one clause with a
  non-skill word and no connector can still be dropped, and a mixed requirement
  reaches the model as its surviving clauses rather than the complete sentence.

## Notes

Supersedes
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md), which
described the per-requirement status contract, deterministic score, deterministic
labels, and the narrower relevance gate. The single-assessment and single-source-
of-truth principles from 0083 remain in force.

Revises the model-label and verdict clauses of
[0065](0065-add-compact-assessment-labels-and-per-job-verdicts.md), the
card-rendering context of
[0069](0069-render-compact-job-cards-from-explainer-fields.md), the classification
details of
[0079](0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md),
and the debug-trace details of
[0077](0077-add-an-opt-in-per-job-recommendation-debug-trace.md). Evidence-quote
verification from
[0066](0066-verify-evidence-quotes-before-trusting-a-match.md), the relevance
screen from
[0070](0070-screen-candidate-field-relevance-before-comparison.md), the minimum
score from
[0072](0072-drop-jobs-below-a-minimum-displayed-score.md), salary/location rules
from
[0080](0080-hide-unverifiable-converted-salaries-and-never-fabricate-a-location.md),
level compatibility from
[0081](0081-apply-experience-band-compatibility-to-every-selected-level.md), and
determinism from
[0082](0082-make-repeated-recommendation-runs-deterministic-where-possible.md)
continue to apply. Product record
[0002](../product/0002-home-job-recommender.md) describes the visible card.

Covered by `packages/agents/tests/recommend-jobs-parallel.test.mts`: grouped
hard/soft return and evidence citation, four/three total caps with overflow,
rejection of invented quotes and unsupported items, tax label restoration,
"Teliti" and sentence-fragment rejection, Indonesian trait and tenure exclusions,
Chemical Engineering relevance against Regional Sales Manager, hotel operations,
and information security, a relevant senior process role, and the opt-in debug
trace. The platform helper tests cover grouped merging, deduplication, the
defensive cap, and safe rendering when grouped lists are absent. No live model
call, eval, database mutation, or job sync was run while implementing this
record.
