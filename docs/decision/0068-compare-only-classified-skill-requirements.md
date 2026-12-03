# 0068: Compare only classified skill requirements

Status: accepted

Further revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md):
requirements are normalized into atomic skill concepts before assessment, the
weighted score formula below is replaced by required-skill coverage, and the
model-supplied label and score are removed. The skill-only classification,
experience notes, rejection, and quote-verification decisions still apply.

Revised by [0071](0071-let-the-comparison-model-decide-the-displayed-score.md):
the weighted formula below now produces the retained `computedScore`, while the
comparison model decides the displayed `score`. The skill-only classification,
experience notes, rejection, and quote-verification decisions still apply.

Also revised by
[0074](0074-drop-non-skill-requirements-and-guard-personality-leaks.md):
`experience` is now the only source of `experienceNotes`, and a post-comparison
guard reclassifies skill-labelled personality wording as `other` so it cannot be
scored or displayed. The remaining classification, rejection, and scoring rules
still apply.

## Context

The comparison treated every stored requirement as comparable, so years of
experience, degrees, and personality wording could affect the evidence-fit score.
That made a job with a strong technical profile look weak because it lacked a
degree, and it let personal attributes act like technical skills. Requirements are
already extracted and stored without a category, and adding one to the database
would require a migration across extraction, storage, and ingestion.

## Decision

- Classify each requirement at comparison time, after the adapter returns it.
  An adapter-supplied `kind` is honored; otherwise a deterministic classifier
  assigns one:
  - `other` first for personality, attitude, teamwork, communication,
    self-motivation, eagerness to learn, attention to detail, and equivalent
    Indonesian wording.
  - `experience` next for year counts, seniority, education, degrees,
    certifications, and tenure.
  - `skill` otherwise, including tools, technologies, languages, frameworks,
    databases, and spoken/written languages.
- Do not change extraction or add a database column. Stored requirements remain
  unchanged; classification is cheap, testable, and always applied at the point
  where comparison happens. A future persisted category can override it through
  the optional `kind` field.
- Keep only `skill` requirements on the job passed to comparison. The comparison
  prompt, coverage validation, and explainer therefore only see comparable
  requirements.
- Put `experience` requirement text in a new `experienceNotes: string[]` job
  field. It is display-only and never compared or scored.
- Drop `other` requirements from comparison and from the job payload entirely.
- Reject a job with no classified skill requirements and report it in
  `rejectedJobs` with the fixed reason `no comparable skill requirements`.
- Keep the weighted formula and weights unchanged: required 2, optional 1, match
  1, partial 0.5, missing evidence 0. Because the job now carries only skill
  requirements, the denominator naturally includes only skills.
- Keep evidence-quote verification and downgrade behavior unchanged.
- Remove `otherUnmet` from the skills explainer. Strengths come from `match`
  assessments; gaps come from required `partial` or `missing_evidence`
  assessments; the verdict stays one or two casual Bahasa Indonesia sentences
  using "kamu". The one-call-per-result-set and deterministic fallback behavior
  from record 0067 remain.

## Consequences

- Experience, education, certification, and personality requirements can no
  longer raise or lower the score. Jobs whose only requirements are non-skills
  are rejected instead of being scored as zero.
- `experienceNotes` keeps non-scored qualifications visible to a client without
  making them look like evidence-fit criteria.
- Classification is heuristic. A requirement that mentions years and a
  technology is classified `experience`, so that technology is not scored; this
  matches the rule that years of experience are display-only.
- A misclassified requirement can be corrected by supplying `kind` from the
  adapter. No classification is stored, so a classifier change applies on the
  next run without a backfill.
- Existing clients see fewer `requirements` per job and no `otherUnmet` field.
  They gain `experienceNotes` and skill-only assessments.
- The response shape change is visible to API consumers but does not change the
  route's request or status behavior.

## Notes

Related records: 0018 and 0041 (pipeline and parallel comparison), 0034 (bounded
comparison output), 0065 (assessment labels and verdicts), 0066 (verified
evidence quotes), and 0067 (single skills-only explanation call). No live model
call or eval was run while implementing this record.
