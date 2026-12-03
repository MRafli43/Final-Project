# 0067: Add one skills-only explanation call per recommendation result set

Status: superseeded

Superseded by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
separate skills explainer is removed and the card lists are derived from one
validated per-job assessment.

Revised by [0068](0068-compare-only-classified-skill-requirements.md): `otherUnmet`
is removed and only skill requirements reach comparison. The remaining decisions
still apply.

Revised by [0071](0071-let-the-comparison-model-decide-the-displayed-score.md):
the explainer receives the model-decided display `score`, not the weighted
computed score, and it still may not alter either number. The weighted formula
remains available as `computedScore`.

Revised by
[0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md):
the result set now uses a second call to generate the verdict from the filtered
strengths, gaps, and experience notes, and optional partial skills remain in the
gap list. The skills-only and best-effort rules still apply.

## Context

Each comparison already returns per-requirement assessments and a short verdict.
Clients still need a compact, skills-only view: which technical skills are
confirmed and which required skills are blocking. Non-skill requirements are
excluded before comparison (see 0068), so this explainer only sees skills.
Deriving that view from raw assessments puts presentation logic in every client
and risks treating personality wording as a technical skill. The score must
remain deterministic, so the explanation must be able to fail without affecting
the result or the request.

## Decision

- Add an `explain-skills` pipeline step after scoring and ranking. Make exactly
  one structured completion for the whole result set, never one per job, and skip
  the call entirely when there are no jobs.
- Send only compact facts per job: `jobId`, title, company, computed score, and
  each assessment's `requirementText`, `importance`, `status`, and
  `shortEvidence`. `shortEvidence` is the already-validated evidence quote capped
  at 200 characters. The CV text and full job descriptions are never sent.
- Require one response entry per job, matched by `jobId`, with:
  - `strengths`: up to 4 `{ skill }` items taken only from `match` assessments.
  - `gaps`: up to 3 `{ skill, action }` items taken only from required
    `partial` or `missing_evidence` assessments, most blocking first.
  - `verdict`: one or two casual Bahasa Indonesia sentences using "kamu" that
    explain the supplied score.
- State in the prompt that skills must name a tool, technology, programming
  language, platform, or technical method present in the requirement text, and
  that personality, attitude, teamwork, communication, self-motivation,
  eagerness to learn, and attention to detail are excluded from strengths and
  gaps.
- Re-validate each returned skill against the validated assessments in code. A
  skill must literally appear in its requirement text, and its assessment must
  satisfy the status/importance rule and be a technical skill, not personality
  wording. Ineligible items are dropped rather than trusted.
- On an omitted job, schema failure, or any explainer error, build strengths and
  gaps deterministically from the validated assessments, reuse the comparison
  verdict, and set `explanationFallback: true`. Accepted explainer output sets it
  to `false`. The explainer never fails the request.
- Pass the new fields through the pipeline unchanged alongside the existing job
  fields. Do not change the score, weights, ranking, statuses, evidence, or
  comparison verdict.
- Raise the route timeout from 55s to 75s and the pipeline deadline from 60s to
  80s. The extra sequential model call needs room; the route still aborts before
  the pipeline backstop.

## Consequences

- A request now makes at most three comparison calls plus one explanation call.
  The explanation is a single call regardless of how many jobs are returned.
- Clients get a stable skills-only view without their own filtering logic, while
  scores remain entirely code-computed and cannot be altered by the explainer.
- Explainer quality can vary, but failure is invisible except for
  `explanationFallback: true`; the deterministic fallback still produces useful
  strengths and gaps.
- A valid but paraphrased skill label can be dropped when it does not appear in
  the requirement text. This is intentional: the requirement text is the source
  of truth for what may be claimed.
- Non-skill qualifications are no longer part of this explainer. Experience
  remains visible as display-only `experienceNotes` from record 0068.
- Raising the timeout delays the client's timeout response but does not change
  retry behavior or make the endpoint unbounded.

## Notes

Superseded by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md),
which removes the explainer and derives the card from the validated assessment.

Related records: 0018 and 0041 (pipeline and parallel comparison), 0034 (bounded
comparison output), 0060 (API route timeout), 0065 (short labels, kinds, and
verdicts), 0066 (verified evidence quotes), and 0068 (skill-only requirement
comparison, which also removes `otherUnmet` from this explainer). No live model
call or eval was run while implementing this record.
