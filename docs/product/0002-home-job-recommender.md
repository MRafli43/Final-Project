# 0002: Home page recommends jobs from an uploaded CV

## Product decision

The platform home page becomes a job recommender for a candidate with no saved
account. The visitor optionally enters a target position and selects a level
(blank, junior, mid, or senior), then uploads a PDF CV and submits the form with
the button labelled "Carikan saya kerja". The file hint states "Maks 5 MB, PDF
berbasis teks (bukan hasil scan)". The submit button stays disabled while a
request is running, and the page shows distinct loading, error, and empty-result
states.

The browser pre-checks that the file is a PDF and no larger than 5 MB before
uploading. A 413 response shows "File terlalu besar. Maksimal 5 MB." A 422
response shows a fixed explanation that the PDF must contain readable text rather
than scanned images, followed by the server's message when one is present. A 504
response tells the visitor that the request took too long and to try again. Other
failures show one fixed, safe message instead of raw JSON or server details.

Each recommended job shows its title, then one metadata line with the company,
the source, the location, and the salary when the response supplies those
fields. Location is shown only when it was actually stored; a missing or blank
location is omitted and never replaced with a guessed city. Salary is appended
only when a currency is explicitly stored and the amounts look source-entered,
formatted as "Rp 8.000.000 – Rp 12.000.000 / bulan"; without a currency, or with
the sub-cent fractional precision of an actor-side conversion, the salary is
omitted entirely. The client never converts a foreign amount or infers a
currency. A "Lihat lowongan asli" link follows when the job has an
HTTP(S) URL; it opens in a new tab with `rel="noopener noreferrer"`. The job-fit
score is a horizontal filled bar plus a one-decimal label such as "88.0% cocok",
with the caption "estimasi berbasis bukti, bukan jaminan"; the bar is visually
clamped to 0-100. The score is required-skill coverage: each required skill
counts 1 when matched, 0.5 when only partially evidenced, and 0 when missing,
divided by the number of required skills. Optional skills never lower the score.
When a job has no required skills, every assessable skill counts. There is no
separate model score or cap. The job's verdict appears once directly below the
score; it is generated from the displayed strengths and gaps, so it can name only
skills the card shows.
"Yang sudah sesuai" lists at most four skill labels from the response's
`strengths`; when it is empty the card shows "Belum ada skill yang cocok
terlihat di CV-mu." If more than four matched skills exist, the card appends
"+N skill lain juga sesuai." "Perlu dipelajari" lists at most three `gaps`
skills in bold, followed by "Pelajari {skill} atau tambahkan pengalaman {skill}
di CV kamu.", and the section is hidden when there are no gaps. If more than
three gaps exist, the card appends "+N skill lain perlu dipelajari." An optional
skill with partial evidence appears in `gaps` instead of
being dropped. A "Syarat lain di lowongan ini" toggle appears only when
`experienceNotes` is present and reveals those notes; it is collapsed by
default. The card does not render assessments, statuses, evidence, explanations,
or raw requirement text. The response notice appears once above the results
list, not inside a card or the "Syarat lain" expander. Its text is "Skor ini
perkiraan berdasarkan bukti di CV-mu, bukan jaminan lolos. Data lowongan berasal
dari sumber yang tersimpan dan bisa sudah tidak aktif atau berubah." When the
upload exceeds the server's text cap, one notice explains that only the first
part of the CV was used. When no job survives scoring, the page shows "Belum ada
lowongan yang cukup cocok dengan CV-mu. Coba lengkapi skill atau ubah posisi
yang dicari." instead of the generic empty state.

## Notes

- The page calls `POST /api/cv-recommend` with `multipart/form-data` and lets the
  browser set the boundary. It sends `cv` plus `targetRole` and `level` only when
  they are not blank.
- The browser never extracts, stores, or displays CV text. The API returns only
  recommendations, `truncated`, and `cvChars`; the page does not render `cvChars`.
- The page renders the tool result directly and never recalculates the score. The
  two summary sections read `strengths` and `gaps` from the response; the
  expandable line shows only `experienceNotes`.
- The displayed `score` is deterministic required-skill coverage derived from the
  validated assessment. It is not a model judgment, and there is no separate
  weighted or fallback score. When a job has no required skills, all assessable
  skills count; optional skills never lower the score.
- Jobs with a final `score` below 25 are not rendered. They are counted in the
  rejected-jobs line and reported with the reason `score below threshold`. When
  every scored job falls below the threshold, the response has an empty `jobs`
  array and `noConfidentMatch: true`, and the page shows the dedicated
  no-confident-match message instead of the generic empty state.
- The metadata line appends salary only when `salaryMin` or `salaryMax` and
  `salaryCurrency` are present and the amounts look source-entered. IDR renders
  as "Rp"; other currencies render their code. No currency is ever inferred or
  converted. A value with more than two decimal places is treated as an
  unverified actor-side conversion, so the whole salary block is omitted. A
  missing or blank `location` is omitted instead of fabricated.
- A `match` or `partial` is only trusted when its `evidenceQuote` appears in the
  supplied profile text. Unsupported quotes are downgraded to `missing_evidence`
  before scoring, so an invented match lowers the score instead of raising it.
- Before assessment, stored requirements are normalized into atomic skill
  concepts. A compound "Menguasai ERP dan PPh 21" becomes separate ERP and
  "PPh 21" concepts, while a logical alternative such as "Java or C#" stays one
  item. Duplicate or synonymous concepts merge, and each displayed skill keeps
  provenance back to the stored requirement IDs.
- Only normalized skill concepts are assessed and scored. Experience
  requirements are the sole source of display-only `experienceNotes`.
  Requirements classified as "other", including personality, attitude, work
  conditions, availability, and preferences, are dropped entirely: never
  assessed, scored, shown as strengths or gaps, added to experience notes, or
  returned in the payload as a skill. A job with no assessable skill concepts is
  skipped and reported through the rejected-jobs count.
- Requirement classification works clause by clause, but a whole requirement
  that clearly names education, certification, or tenure stays one experience
  note before any clause split. Education and degree wording, including
  "Pendidikan minimal S1 Akuntansi/Perpajakan" and "Computer Science or
  equivalent education", and work-tenure wording such as "Pengalaman minimal
  4-5 tahun..." become experience notes and never affect the score. Generic
  traits such as "strong analytical abilities", "fast learner", "team player",
  "Tegas", "Jujur", "Berintegritas tinggi", and "Komunikatif" are dropped rather
  than scored. So are generic nouns and fragments such as "Angka", "Skala
  prioritas", "dan", and "dll". Pressure and deadline wording such as "able to
  work under tight deadlines" is also a non-skill criterion and never appears in
  "Perlu dipelajari". In a combined requirement, a concrete skill still
  survives: "can work independently and is comfortable using Teams" keeps Teams,
  and "Menguasai e-Faktur dan komunikatif" keeps e-Faktur as an assessable skill.
- Strengths and gaps are derived directly from the one validated assessment.
  Strengths put required matches before optional matches and are hard-capped at
  four; `strengthOverflow` reports any valid matches left out. Gaps put required
  missing skills, then required partial skills, then optional partials, and are
  hard-capped at three; `gapOverflow` reports the rest. Equivalent labels are
  deduplicated while distinct concrete skills remain. The card re-applies the
  same caps defensively. Every point below 100 therefore has at least one
  required gap behind it that the card shows.
- The display label comes from the normalized concept, never from the model. A
  model-supplied label cannot rename, merge, split, or add a skill.
- Before assessment, one relevance screen drops jobs that are clearly in a
  different field from the target role or evidenced skills. When the target role
  is blank, a deterministic CV anchor gate runs first: a shared seniority word or
  one cross-domain office tool such as Excel cannot admit an unrelated job. A
  chemical-engineering CV therefore does not receive a hotel Director of
  Operations or an Information Security Manager role merely because both are
  senior. Returning fewer jobs is acceptable. Dropped jobs are reported through
  the same count. The model screen is a second filter; if it fails, only
  candidates that already passed the deterministic gate continue, and the result
  sets `relevanceFilterFallback`. A failed screen never widens the pool.
- The selected level is forwarded to the recommendation pipeline and applied to
  all three levels before the relevance screen and comparison. Explicit years of
  experience are the primary signal: Junior is 0-2 years, Mid is more than 2 up
  to 5, and Senior is more than 5. A range covers every band it spans. A clear
  title word (intern, junior, mid-level, senior, manager, director, and similar)
  is a secondary signal only when no years requirement exists. Ambiguous title
  terms such as staff, supervisor, associate, officer, and analyst provide no
  signal. If a clear title and explicit years disagree, the posting is rejected
  for the selected level rather than guessed. A blank level applies no level
  filter. Excluded postings are counted in the rejected-jobs line.
- Retrieval asks the adapter for up to 15 candidates. After the relevance
  screen, at most 5 are compared, and at most 3 are returned. If fewer than 3
  qualify, fewer are shown; empty slots are never filled with weak matches.
- The response carries `strengths`, `gaps`, and `verdict` derived from the same
  validated per-job assessment. The card renders those fields directly. A
  malformed job is skipped without failing the others; if every eligible job is
  malformed, the request returns a fixed user-safe error instead of a card with
  invented content.
- The extraction prompt now asks for atomic qualifications and omits generic
  non-skill lines, but this change does not mutate the stored job database.
  Existing rows keep their previous requirement text and are cleaned by
  normalization at read time. A future stored-job refresh can re-extract pending
  rows with the atomic prompt and re-ingest their vectors.
- There is no authentication, persistence, or routing change beyond replacing the
  home route. Each submission is independent and nothing is stored in the
  browser.
- Styling stays in the existing `styles.css` with plain HTML elements. No UI
  library, CSS framework, or component dependency is added.
- The empty state covers a successful request with no recommended jobs;
  `noConfidentMatch` selects the dedicated no-confident-match message, otherwise
  the generic empty text is shown. Skipped jobs are reported only as a count,
  never as raw technical payloads.
- Related technical choices:
  [0083: Assess each job once and derive the score, lists, and verdict](../decision/0083-assess-each-job-once-and-derive-score-lists-and-verdict.md),
  [0082: Make repeated recommendation runs deterministic where possible](../decision/0082-make-repeated-recommendation-runs-deterministic-where-possible.md),
  [0081: Apply experience-band compatibility to every selected level](../decision/0081-apply-experience-band-compatibility-to-every-selected-level.md),
  [0080: Hide unverifiable converted salaries and never fabricate a location](../decision/0080-hide-unverifiable-converted-salaries-and-never-fabricate-a-location.md),
  [0079: Classify requirements by clause so only concrete skills are scored](../decision/0079-classify-requirements-by-clause-so-only-concrete-skills-are-scored.md),
  [0077: Add an opt-in per-job recommendation debug trace](../decision/0077-add-an-opt-in-per-job-recommendation-debug-trace.md),
  [0074: Drop non-skill requirements and guard against personality leaks](../decision/0074-drop-non-skill-requirements-and-guard-personality-leaks.md),
  [0073: Refine job card order, salary, and the single notice](../decision/0073-refine-job-card-order-salary-and-notice.md),
  [0072: Drop jobs below a minimum displayed score](../decision/0072-drop-jobs-below-a-minimum-displayed-score.md),
  [0070: Screen candidate field relevance before comparison](../decision/0070-screen-candidate-field-relevance-before-comparison.md),
  [0069: Render compact job cards from explainer fields](../decision/0069-render-compact-job-cards-from-explainer-fields.md),
  [0068: Compare only classified skill requirements](../decision/0068-compare-only-classified-skill-requirements.md),
  [0066: Verify evidence quotes before trusting a requirement match](../decision/0066-verify-evidence-quotes-before-trusting-a-match.md),
  [0061: Accept CV PDFs through a multipart recommendation endpoint](../decision/0061-accept-cv-pdfs-through-a-multipart-endpoint.md)
  and
  [0060: Expose job recommendations through an API route](../decision/0060-expose-job-recommendations-through-an-api-route.md).
