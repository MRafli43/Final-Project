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
fields. Salary is appended only when a currency is explicitly stored, formatted
as "Rp 8.000.000 – Rp 12.000.000 / bulan"; without a currency the salary is
omitted entirely. A "Lihat lowongan asli" link follows when the job has an
HTTP(S) URL; it opens in a new tab with `rel="noopener noreferrer"`. The job-fit
score is a horizontal filled bar plus a one-decimal label such as "88.0% cocok",
with the caption "estimasi berbasis bukti, bukan jaminan"; the bar is visually
clamped to 0-100. The score starts as the comparison model's 0-100 judgment of
skill coverage, then a deterministic cap lowers it when required skills are
missing or only partial: any required partial caps at 70, any required missing
skill caps at 50, and missing more than half of the required skills caps at 35.
The lowest applicable cap wins, and the cap never raises the score. The response
records the raw model value as `modelScoreRaw` and the binding cap as `cappedBy`.
When `cappedBy` is set, one muted line appears below the score block: "Skor
dibatasi karena ada syarat wajib yang belum terbukti di CV-mu." The line is
omitted when `cappedBy` is null or absent. The job's verdict appears once
directly below the score; it is generated after filtering and may mention only
the skills and experience notes shown in the card.
"Yang sudah sesuai" lists the skill labels from the response's `strengths`; when
it is empty the card shows "Belum ada skill yang cocok terlihat di CV-mu." "Perlu
dipelajari" lists each `gaps` skill in bold, followed by "Pelajari {skill} atau
tambahkan pengalaman {skill} di CV kamu.", and the section is hidden when there
are no gaps. An optional skill with partial evidence appears in `gaps` instead of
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
- The displayed `score` is the comparison model's 0-100 skill-coverage judgment.
  The response also carries `computedScore`, the retained weighted arithmetic;
  the card never renders it. When the model score is missing or invalid, the API
  sends `computedScore` as `score` and sets `scoreFallback: true`.
- Jobs with a final `score` below 25 are not rendered. They are counted in the
  rejected-jobs line and reported with the reason `score below threshold`. When
  every scored job falls below the threshold, the response has an empty `jobs`
  array and `noConfidentMatch: true`, and the page shows the dedicated
  no-confident-match message instead of the generic empty state.
- The metadata line appends salary only when `salaryMin` or `salaryMax` and
  `salaryCurrency` are present. IDR renders as "Rp"; other currencies render
  their code. No currency is ever inferred.
- A `match` or `partial` is only trusted when its `evidenceQuote` appears in the
  supplied profile text. Unsupported quotes are downgraded to `missing_evidence`
  before scoring, so an invented match lowers the score instead of raising it.
- Only skill requirements are compared and scored. Experience requirements are
  the sole source of display-only `experienceNotes`. Requirements classified as
  "other", including personality and attitude lines, are dropped entirely: never
  compared, scored, shown as strengths or gaps, added to experience notes, or
  returned in the payload. A skill requirement whose text is clearly personality
  wording is reclassified as "other" after comparison, dropped, and marked with
  `reclassified: true`. A job with no skill requirements is skipped and reported
  through the rejected-jobs count.
- Before comparison, one relevance screen drops jobs that are clearly in a
  different field from the target role or evidenced skills. Dropped jobs are
  reported through the same count. If the screen fails, every candidate
  continues and the result sets `relevanceFilterFallback`.
- The response carries skills-only `strengths` and `gaps` fields from a single
  explanation call, plus the job `verdict` from the same call. The card renders
  those fields directly.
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
  [0076: Show the score cap reason on the job card](../decision/0076-show-the-score-cap-reason-on-the-job-card.md),
  [0075: Cap the score and generate the verdict from filtered skill lists](../decision/0075-cap-the-score-and-generate-the-verdict-from-filtered-skill-lists.md),
  [0074: Drop non-skill requirements and guard against personality leaks](../decision/0074-drop-non-skill-requirements-and-guard-personality-leaks.md),
  [0073: Refine job card order, salary, and the single notice](../decision/0073-refine-job-card-order-salary-and-notice.md),
  [0072: Drop jobs below a minimum displayed score](../decision/0072-drop-jobs-below-a-minimum-displayed-score.md),
  [0071: Let the comparison model decide the displayed job-fit score](../decision/0071-let-the-comparison-model-decide-the-displayed-score.md),
  [0070: Screen candidate field relevance before comparison](../decision/0070-screen-candidate-field-relevance-before-comparison.md),
  [0069: Render compact job cards from explainer fields](../decision/0069-render-compact-job-cards-from-explainer-fields.md),
  [0068: Compare only classified skill requirements](../decision/0068-compare-only-classified-skill-requirements.md),
  [0067: Add one skills-only explanation call per recommendation result set](../decision/0067-add-one-skills-only-explanation-call-per-result-set.md),
  [0066: Verify evidence quotes before trusting a requirement match](../decision/0066-verify-evidence-quotes-before-trusting-a-match.md),
  [0061: Accept CV PDFs through a multipart recommendation endpoint](../decision/0061-accept-cv-pdfs-through-a-multipart-endpoint.md)
  and
  [0060: Expose job recommendations through an API route](../decision/0060-expose-job-recommendations-through-an-api-route.md).
