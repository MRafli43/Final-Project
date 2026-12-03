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

A successful result lists up to five recommended jobs, highest score first. The
pipeline still assesses at most five eligible jobs, so the fifth assessed job is
no longer cut from the response. Fewer than five jobs are shown when fewer pass
the relevance, level, and score filters; slots are never filled with a job that
did not qualify.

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
clamped to 0-100. The score is the assessment model's hard-skill fit, bounded to
0-100 by the server and lowered below 100 when a claimed required match is
rejected. Optional and soft skills never lower the score. The job's verdict
appears once directly below the score; the same assessment writes it, and if any
item is rejected the server rebuilds it from the validated displayed lists.
"Yang sudah sesuai" renders the validated hard and soft match lists, hard skills
first and then soft skills, capped at four total; when both groups exist they are
labelled "Hard skill" and "Soft skill". When the section is empty the card shows
"Belum ada skill yang cocok terlihat di CV-mu." If more than four matched skills
exist, the card appends "+N skill lain juga sesuai." "Perlu dipelajari" renders
the validated hard and soft gap lists, hard first, capped at three total, with
the same group labels; each item is followed by "Pelajari {skill} atau tambahkan
pengalaman {skill} di CV kamu.", and the section is hidden when there are no
gaps. If more than three gaps exist, the card appends "+N skill lain perlu
dipelajari." A "Syarat lain di lowongan ini" toggle appears only when
`experienceNotes` is present and reveals those notes; it is collapsed by
default. The card does not render assessments, statuses, evidence, explanations,
or raw requirement text. The response notice appears once above the results
list, not inside a card or the "Syarat lain" expander. Its text is "Skor ini
perkiraan berdasarkan bukti di CV-mu, bukan jaminan lolos. Data lowongan berasal
dari sumber yang tersimpan dan bisa sudah tidak aktif atau berubah." When the
upload exceeds the server's text cap, one notice explains that only the first
part of the CV was used. When the result contains no jobs, the page shows exactly
"Belum ada lowongan yang cukup relevan dengan profil dan level pilihanmu di
database saat ini." It never asks the visitor to upload another CV or to provide a
target role.

## Notes

- The page calls `POST /api/cv-recommend` with `multipart/form-data` and lets the
  browser set the boundary. It sends `cv` plus `targetRole` and `level` only when
  they are not blank.
- The browser never extracts, stores, or displays CV text. The API returns only
  recommendations, `truncated`, and `cvChars`; the page does not render `cvChars`.
- The page renders the tool result directly and never recalculates the score. The
  two summary sections read `hardSkillMatch`, `softSkillMatch`, `hardSkillGap`,
  and `softSkillGap` from the response, and fall back to the flat `strengths` and
  `gaps` only for an older payload. The expandable line shows only
  `experienceNotes`.
- The displayed `score` comes from the one validated per-job assessment. The
  server bounds it to 0-100 and lowers it below 100 after a rejected required
  match; there is no separate weighted or fallback score. Soft skills, optional
  skills, and excluded criteria never lower it.
- Jobs with a final `score` below 25 are not rendered. They are counted in the
  rejected-jobs line and reported with the reason `score below threshold`. When
  every scored job falls below the threshold, the response has an empty `jobs`
  array and `noConfidentMatch: true`. Any empty `jobs` array shows the single
  empty-state message; the field remains in the payload for compatibility but no
  longer selects a different message.
- The metadata line appends salary only when `salaryMin` or `salaryMax` and
  `salaryCurrency` are present and the amounts look source-entered. IDR renders
  as "Rp"; other currencies render their code. No currency is ever inferred or
  converted. A value with more than two decimal places is treated as an
  unverified actor-side conversion, so the whole salary block is omitted. A
  missing or blank `location` is omitted instead of fabricated.
- A match is only trusted when its `evidenceQuote` appears verbatim in the cited
  profile text and every `sourceRequirementIds` value refers to a real stored
  requirement. An unsupported quote, unknown evidence, or renamed requirement ID
  rejects the item instead of turning it into a fabricated strength or gap.
- Before assessment, stored requirements are normalized into atomic skill
  concepts. A compound "Menguasai ERP dan PPh 21" becomes separate ERP and
  "PPh 21" concepts, while a logical alternative such as "Java or C#" stays one
  item. Duplicate or synonymous concepts merge, and each displayed skill keeps
  provenance back to the stored requirement IDs.
- Only assessable requirements are sent to the assessment model; normalization
  supplies their stable source IDs, duplicate collapsing, and exclusions rather
  than the semantic meaning. Experience requirements are the sole source of
  display-only `experienceNotes`. Requirements classified as "other", including
  personality, attitude, work conditions, availability, and preferences, are
  dropped entirely: never assessed, scored, shown as strengths or gaps, added to
  experience notes, or returned in the payload as a skill. Even if the model
  returns an excluded criterion, the server rejects that item instead of letting
  it raise the score. A job with no assessable skill concepts is skipped and
  reported through the rejected-jobs count.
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
- Strengths and gaps are rendered from the one validated assessment. Strengths
  put hard matches before soft matches and are hard-capped at four total;
  `strengthOverflow` reports any valid matches left out. Gaps put hard gaps
  before soft gaps and are hard-capped at three total; `gapOverflow` reports the
  rest. Equivalent labels are deduplicated across both categories while distinct
  concrete skills remain, and the same skill cannot appear as both a strength and
  a gap. The card re-applies the same caps defensively. The flat
  `strengths` and `gaps` arrays are derived from exactly the same capped
  selection.
- The model chooses each concise label from the full job context. The server
  trims and bounds it, restores a domain phrase when the model returned only
  acronyms, and rejects generic traits or sentence fragments. A requirement such
  as "Memahami dasar-dasar perpajakan (PPh dan PPN)" is shown as "Dasar
  perpajakan (PPh & PPN)", never "PPh PPN"; "Teliti" and "their practical
  implementation in business operations" never become gaps.
- Before assessment, one relevance screen drops jobs that are clearly in a
  different field from the target role or evidenced skills. When the target role
  is blank, a deterministic CV anchor gate runs first: a shared seniority word,
  commercial or industry word such as FMCG or sales, or one cross-domain office
  tool such as Excel cannot admit an unrelated job. A chemical-engineering CV
  therefore does not receive a Regional Sales Manager, hotel Director of
  Operations, or Information Security Manager role merely because of incidental
  overlap; a genuinely relevant senior process/manufacturing role still passes.
  Returning fewer jobs is acceptable. Dropped jobs are reported through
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
- The response carries `hardSkillMatch`, `softSkillMatch`, `hardSkillGap`,
  `softSkillGap`, `verdict`, and the flat compatibility arrays `strengths` and
  `gaps`, all derived from the same validated per-job assessment. The card renders
  the grouped fields directly. A malformed job is skipped without failing the
  others; if every eligible job is malformed, the request returns a fixed
  user-safe error instead of a card with invented content.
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
- The empty state covers a successful request with no recommended jobs and uses
  exactly "Belum ada lowongan yang cukup relevan dengan profil dan level
  pilihanmu di database saat ini." in every empty case. It never asks for another
  CV or a target role. Skipped jobs are reported only as a count, never as raw
  technical payloads.
- Related technical choices:
  [0085: Return up to five jobs and use one empty-state message](../decision/0085-return-up-to-five-jobs-and-use-one-empty-state-message.md),
  [0084: Return grouped skill assessments from one full job context](../decision/0084-return-grouped-skill-assessments-from-one-job-context.md),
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
