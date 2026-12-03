# 0073: Refine job card order, salary, and the single notice

Status: accepted

## Context

The compact card already reads only explainer fields, but the metadata line
omitted salary, "Perlu dipelajari" echoed a model-written action sentence, and
source provenance was split between a response notice and a per-job
`dataNotice` footnote. The footer note could sit close to the "Syarat lain"
expander and made the same provenance message repeat on every card. The card
needs one predictable order and one notice location.

## Decision

- Render each job card in this order:
  1. Title.
  2. One metadata line: company, source, and location values supplied by the
     response, with salary appended when available.
  3. "Lihat lowongan asli" link when the URL is HTTP(S), opened in a new tab with
     `rel="noopener noreferrer"`.
  4. Score bar, one-decimal "39.6% cocok" label, and the fixed caption
     "estimasi berbasis bukti, bukan jaminan".
  5. Verdict paragraph.
  6. "Yang sudah sesuai" with skill labels only.
  7. "Perlu dipelajari" with the skill label in bold, followed by the fixed
     sentence "Pelajari {skill} atau tambahkan pengalaman {skill} di CV kamu."
  8. "Syarat lain di lowongan ini" toggle, collapsed by default, showing only
     `experienceNotes`. Hide the whole toggle and panel when `experienceNotes` is
     empty.
- Append salary to the metadata line only when `salaryMin` or `salaryMax` and
  `salaryCurrency` are present and the amounts are finite and non-negative.
  Format amounts with Indonesian digit grouping and render both bounds as
  `Rp 8.000.000 – Rp 12.000.000 / bulan`. IDR renders as `Rp`; another explicit
  currency renders its code. Omit salary entirely when the currency is missing,
  so the client never invents a currency symbol.
- Expose `salaryMin`, `salaryMax`, and `salaryCurrency` on the recommendation job
  boundary and select them in the database adapter. Do not add a currency
  conversion or default.
- Render the response notice once above the results list. Never render it inside
  a card or the "Syarat lain" expander. Remove the per-job `dataNotice` footnote
  from the card; the payload field may remain for other clients.
- Replace the notice text with: "Skor ini perkiraan berdasarkan bukti di CV-mu,
  bukan jaminan lolos. Data lowongan berasal dari sumber yang tersimpan dan bisa
  sudah tidak aktif atau berubah."
- When `noConfidentMatch` is true, show "Belum ada lowongan yang cukup cocok
  dengan CV-mu. Coba lengkapi skill atau ubah posisi yang dicari." instead of the
  generic empty-state text. Otherwise keep the generic empty state.
- Reuse the existing `styles.css` classes and remove the now-unused provenance
  rule. Add no emoji, dependency, or component library.

## Consequences

- Every card has the same reading order, and salary appears only when the stored
  job has an explicit currency.
- The model-written gap action is no longer shown. The client builds one fixed,
  predictable learning sentence from the skill label instead, while the response
  may still carry the explainer action.
- Source and score caveats appear exactly once at the top of the result list.
  Per-job provenance no longer repeats below each card.
- An all-below-threshold result shows a specific message rather than a generic
  empty list. A successful response with no candidates keeps the generic message.
- Salary is display-only. It does not affect filtering, scoring, or ranking, and
  unknown currencies are printed as their code rather than guessed.

## Notes

Revises [0069](0069-render-compact-job-cards-from-explainer-fields.md) for card
metadata, gap actions, and the notice location. Extended by
[0080](0080-hide-unverifiable-converted-salaries-and-never-fabricate-a-location.md)
for unverifiable converted salaries and honest location absence. Related records:
[0072](0072-drop-jobs-below-a-minimum-displayed-score.md) (threshold and
`noConfidentMatch`), [0071](0071-let-the-comparison-model-decide-the-displayed-score.md)
(displayed score), and [0070](0070-screen-candidate-field-relevance-before-comparison.md).
Product record 0002 describes the home-page card and empty states. No live model
call, eval, or dev server was used while implementing this record.
