# 0079: Classify requirements by clause so only concrete skills are scored

Status: accepted

Revised by
[0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md): the
classification rules below still apply, but the explainer-selection, label
renaming, restoration, and score-cap clauses are replaced. Requirements are now
normalized into atomic concepts before assessment, the display label is derived
deterministically from the concept and never from the model, and strengths/gaps
are hard-capped at four/three with overflow counts. Strengths, gaps, score, and
verdict are derived directly from the validated assessment; there is no later
explanation call.

## Context

Requirement classification ran on the whole requirement string. That missed
Indonesian education wording such as "Minimal S1 ..." and treated generic traits
such as "fast learner" as skills. A combined requirement could also lose a
concrete tool: "can work independently and is comfortable using Teams" contains
an assessable skill, but a personality guard applied to the whole sentence would
remove the requirement and its skill.

Splitting first created the opposite failure. "Pendidikan minimal S1
Akuntansi/Perpajakan" is one education requirement, but a slash split exposed
"Perpajakan" as if it were a separate scored skill. Education and tenure text must
remain a single display-only note.

The card also depended on the explainer's own selection and ordering. A matched
ERP or tax requirement could disappear from "Yang sudah sesuai", an equivalent
label could be repeated, and a required gap omitted by the explainer could
disagree with a score cap that was still applied. The derived card lists need to
come from the validated assessments, not from model preference.

## Decision

- Keep the existing three kinds: `skill`, `experience`, and `other`.
- Check the **whole requirement** for education, degree, certification, or
  tenure wording before splitting it. A match makes the entire requirement an
  `experience` note and preserves the original text. This is decisive even when
  an adapter supplied another kind.
  - This keeps "Pendidikan minimal S1 Akuntansi/Perpajakan" together, so
    "Perpajakan" never becomes a scored skill.
  - Seniority remains clause-level: "Senior" alone does not turn a requirement
    that also names an assessable tool into a note.
- Split remaining requirements into clauses on commas, semicolons, ampersands,
  and the coordinating connectors `and`, `or`, `dan`, `atau`, and `serta`.
  `with` and `dengan` stay inside a tool phrase such as "APIs with TypeScript",
  and a slash inside an education phrase or a tax form is not a separator.
- Classify each clause deterministically:
  - personality, attitude, or generic trait wording becomes `other`
  - education, degree, tenure, seniority, or certification wording becomes
    `experience`
  - everything else is a candidate `skill`
- If at least one clause is a skill, the requirement is a `skill`. When every
  clause is a skill, the original text is preserved. When the requirement is
  mixed, the comparison text keeps only the skill-bearing clauses, so ignored
  personality wording cannot lower the score.
- If no clause is a skill, the requirement is `experience` when any clause is
  experience, otherwise `other`.
- Extend the trait markers with Indonesian generic wording such as `tegas`,
  `jujur`, `berintegritas`, `komunikatif`, `analitis`, `teliti`, `inisiatif`,
  and `bekerja mandiri`, plus English pressure/deadline wording such as
  `tight deadlines`, `deadline`, `under pressure`, and `stressful`. These are
  non-skill criteria, not learning gaps. A concrete skill in a separate clause
  still survives.
- Extend the education markers with Indonesian education levels and fields:
  `S1`-`S3`, `D3`-`D4`, `SMA`, `SMK`, `gelar`, `ijazah`, `pendidikan`,
  `jurusan`, `program studi`, `sarjana`, `teknik informatika`,
  `sistem informasi`, `ilmu komputer`, `computer science`, `setara`, and
  `equivalent`. Bare `S1`/`D3` only count when adjacent to an education marker
  or a study field, so skills such as AWS S3 and D3.js are not misread.
- Match Indonesian tenure wording such as `pengalaman minimal`, `pengalaman di`,
  and `pengalaman selama`, in addition to numeric years.
- Keep the word `master` tied to degree context (`master's degree`, `master of`,
  `master in`) so a domain phrase such as "master data" is not treated as a
  degree.
- An explicit `experience` classification overrides an adapter-supplied kind.
  Other supplied kinds still win when classification is ambiguous, preserving
  the post-comparison personality guard from
  [0074](0074-drop-non-skill-requirements-and-guard-personality-leaks.md).
- Only `skill` requirements reach assessment and scoring. `experience`
  requirements become display-only `experienceNotes`; `other` requirements are
  dropped from every section.
- Derive strengths and gaps deterministically from the verified assessments:
  - strengths are matched skills, with required matches before optional matches,
    hard-capped at four labels with a `strengthOverflow` count
  - gaps are required missing evidence, required partial evidence, then optional
    partial evidence, hard-capped at three labels with a `gapOverflow` count
  - equivalent labels are deduplicated with a case-, punctuation-, and
    whitespace-insensitive key, while distinct concrete skills stay
  - optional missing evidence is not a gap and never caps the score

### Clauses replaced by 0083

The bullets below described the older explainer-based card and score cap. They
are kept for history and no longer apply; [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md)
replaces them.

- Let the explainer rename a selected candidate only through a grounded label or
  an echoed `requirementId`. It cannot add, remove, replace, or reorder a
  selected fact. Every selected candidate omitted by the explainer is filled
  from the verified assessment, and the deterministic order wins over the
  explainer's order.
- Compare `requirementShownIn` by requirement id against the same deterministic
  selectors that build the final card lists, so a renamed label is not reported
  as dropped.
- Decide technical-skill membership from the classified requirement and
  personality wording, not from the comparison model's self-declared `kind`.
  The score cap and the visible gaps therefore use the same requirement set; a
  binding `cappedBy` value always has a displayed required gap behind it.
- Do not change comparison prompts, scoring weights, the score formula, the
  lowest-cap rule, or the display limits.

## Consequences

- Education and tenure requirements stay in `experienceNotes` and never create
  an assessment or weight. A slash-separated study field is part of the note,
  not a scored skill.
- Pure personality and generic traits are dropped with the existing `other`
  behavior; they do not appear in strengths, gaps, or notes.
- Mixed requirements keep their concrete skill. The comparison payload may use
  only the skill-bearing clauses, while the original text is not preserved for a
  requirement that was partly ignored.
- A matched required ERP or tax requirement cannot silently disappear from the
  card, and duplicate labels collapse to one concept without displacing ERP,
  Excel, SQL, or other distinct skills. A compound "Menguasai ERP dan PPh 21"
  becomes two atomic concepts, each with its own assessment and source ID.
- Required gaps stay ahead of optional partial gaps. When more than three gaps
  exist, the first three are shown and `gapOverflow` reports the rest, so the
  score and the visible gap list cannot contradict each other.
- Classification remains a deterministic heuristic. A clue that appears only in
  the job description, a synonym outside the word lists, or a combined
  education-plus-skill sentence can still be classified imperfectly.

## Notes

Revised by [0083](0083-assess-each-job-once-and-derive-score-lists-and-verdict.md),
which removes the explainer-selection and cap clauses while keeping the
classification behavior.

Extends [0068](0068-compare-only-classified-skill-requirements.md) and
[0074](0074-drop-non-skill-requirements-and-guard-personality-leaks.md). Related:
[0075](0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md),
[0076](0076-show-the-score-cap-reason-on-the-job-card.md), and product record
[0002](../product/0002-home-job-recommender.md).

Covered by `packages/agents/tests/recommend-jobs-parallel.test.mts`: education,
tenure, and trait requirements stay out of assessment and scoring; Indonesian
traits such as "Tegas", "Jujur", "Berintegritas tinggi", and "Komunikatif" are
dropped while concrete skills survive; "Able to work under tight deadlines" is
rejected instead of becoming a gap, while a concrete skill beside it stays
assessable; "Pendidikan minimal S1 Akuntansi/Perpajakan" stays an experience
note; compound ERP and tax requirements become separate assessable concepts;
"angka" and "skala prioritas" never reach assessment; duplicate labels
deduplicate while ERP and Excel remain; and required gaps stay ordered before
optional gaps with a hard three-gap display cap and overflow count. All tests are
offline and use stub models.

Known ambiguous cases:

- Generic-looking words can collide with domain terms. "Communication
  protocols" matches the personality word "communication" but is rescued by the
  concrete token "protocols". An unlisted leadership synonym with no concrete
  token is still treated as a non-skill clause.
- A bare "S1" or "D3" without a nearby education or study-field marker is kept
  as a skill clause.
- Education and certification are decisive for a clause even when it names a
  tool: "Bachelor degree in SQL" becomes an experience note rather than a scored
  skill. A connector-separated clause keeps its concrete skill, such as "team
  player with SQL" or "able to work under tight deadlines and proficient in
  Excel".
- A trait or availability clause that also names a concrete tool is rescued as a
  skill clause, and the whole clause text is preserved when every clause is a
  skill. This can leave non-skill wording in the requirement text; a seniority
  word such as "Senior Excel reporting" also adds the clause as an experience
  note while the tool remains assessable.
- Written-number tenure such as "two years of experience" is matched by the
  "years of experience" wording, but other written durations may not be.
- Generic nouns that also name a domain ("data", "process") can be rescued only
  in a multi-word domain phrase. A lone "Angka" or "Skala prioritas" is rejected
  rather than guessed into a skill.
- The display label is derived from the cleaned concept text. A model-supplied
  label that disagrees with the concept is ignored, so a paraphrase can never
  rename a displayed skill.
