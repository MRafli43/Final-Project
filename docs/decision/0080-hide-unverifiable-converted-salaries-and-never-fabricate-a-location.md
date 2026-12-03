# 0080: Hide unverifiable converted salaries and never fabricate a location

Status: accepted

## Context

The recommendation card rendered `PHP 24.555 – PHP 35.078 / bulan` for an
Indonesia-scoped Kalibrr listing. The stored row was
`24554.903990419618–35078.434272028026 PHP`. Those long fractional tails are the
signature of an actor-side currency conversion: Kalibrr's Indonesian market pay
should not be synthesized into Philippine pesos, and the stored amount cannot be
verified against the source listing.

The same Kalibrr rows have `location: null`. The card omitted the location, but
it was not clear whether absence meant "no location supplied" or a display
fallback. Showing a guessed city would be worse than showing nothing.

## Decision

- Keep the importer behavior from
  [0044](0044-import-kalibrr-jobs-into-sqlite.md): pass the stored currency and
  amounts through unchanged. Do not rewrite converted rows or infer a new
  currency during display.
- At the recommendation adapter, emit the salary block only when all of these
  hold:
  - `salaryCurrency` is present after trimming
  - at least one bound is present
  - every present bound is finite, non-negative, and has at most two decimal
    places
- Treat sub-cent fractional precision as an unverified conversion and omit the
  **whole** salary block. Do not convert PHP to IDR, do not round it into a new
  claim, and do not show the numbers under a guessed currency.
- Repeat the same verification in the platform formatter as defense in depth.
  Format a verified IDR amount as `Rp 5.000.000 – Rp 6.500.000 / bulan`; render
  any other verified currency as its uppercase code on both bounds. Never infer
  a currency when the field is missing.
- Pass `location` through only when the stored value is non-blank. Omit it from
  the metadata line when absent. Never derive a location from the source,
  company, URL, description, or another row.
- Keep company, source, and location order in the metadata line, followed by
  salary when it is verified.

## Consequences

- The misleading PHP amount disappears from the Kalibrr card instead of being
  converted a second time.
- Some genuine salaries may be hidden if a source itself stores more than two
  decimal places. That is accepted: a missing salary is safer than a wrong
  currency or amount.
- Kalibrr cards currently show no location because the stored rows have none.
  This record does not paper over that gap; fixing it requires the Kalibrr reader
  or actor to capture location, followed by a re-sync.
- Salary remains display-only. It does not affect retrieval, filtering, scoring,
  or ranking.
- A blank location produces the same metadata line as a missing one; neither
  fabricates a fallback.

## Notes

Extends [0073](0073-refine-job-card-order-salary-and-notice.md)'s salary and
metadata rules. Related:
[0044](0044-import-kalibrr-jobs-into-sqlite.md),
[0071](0071-let-the-comparison-model-decide-the-displayed-score.md), and product
record [0002](../product/0002-home-job-recommender.md).

Covered by `packages/agents/tests/job-data-adapter.test.mts` (a converted Kalibrr
salary is omitted while a source-entered IDR salary keeps its currency and a
stored location) and `apps/platform/tests/job-card-format.test.mts` (IDR aliases,
foreign currency codes, sub-cent suppression, absent currency, and location
presence/absence). All tests are offline.

Known ambiguity: sub-cent precision is a strong conversion signal for these
datasets, not a proof for every possible source. If a future importer preserves
source currency and exact source precision, this check can be relaxed deliberately
after inspecting that source.
