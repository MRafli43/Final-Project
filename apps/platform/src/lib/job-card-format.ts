/** The job fields the card metadata line can display. */
export type JobMetadata = {
  company?: string
  source?: string
  location?: string
  salaryMin?: number
  salaryMax?: number
  salaryCurrency?: string
}

/** Hard display limits; the API applies the same limits and the card re-applies them. */
export const maxDisplayedStrengths = 4
export const maxDisplayedGaps = 3

/** Cap a rendered skill list and report how many valid items were left out. */
export function capSkillList<T>(
  items: readonly T[],
  limit: number,
): { items: T[]; overflow: number } {
  if (!Array.isArray(items)) return { items: [], overflow: 0 }
  const bounded = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
  return {
    items: items.slice(0, bounded),
    overflow: Math.max(0, items.length - bounded),
  }
}

const salaryFormatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 })

/** Currency codes that mean the same stored currency; no conversion is performed. */
const currencyAliases: Record<string, string> = {
  IDR: 'IDR',
  RP: 'IDR',
  'RP.': 'IDR',
}

function salaryAmount(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * A source-entered amount has at most two decimal places. Longer fractional
 * precision is the signature of an actor-side conversion, so the card must not
 * present it as if it were the source salary.
 */
function isSourcePlausibleAmount(value: number): boolean {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
}

/**
 * Salary is appended only when a currency is explicitly stored and both bounds
 * (when present) look source-entered. An unknown currency is printed as its
 * code, never replaced with a guessed symbol. A converted amount with sub-cent
 * precision is omitted instead of being converted again or shown under the
 * wrong currency.
 */
export function formatSalary(job: JobMetadata): string | undefined {
  const stored = job.salaryCurrency?.trim().toUpperCase()
  if (stored === undefined || stored.length === 0) return undefined
  const currency = currencyAliases[stored] ?? stored
  const min = salaryAmount(job.salaryMin)
  const max = salaryAmount(job.salaryMax)
  if (min === undefined && max === undefined) return undefined
  if (min !== undefined && !isSourcePlausibleAmount(min)) return undefined
  if (max !== undefined && !isSourcePlausibleAmount(max)) return undefined

  const prefix = currency === 'IDR' ? 'Rp' : currency
  const lower = min === undefined ? undefined : `${prefix} ${salaryFormatter.format(min)}`
  const upper = max === undefined ? undefined : `${prefix} ${salaryFormatter.format(max)}`
  const range =
    lower !== undefined && upper !== undefined ? `${lower} – ${upper}` : (lower ?? upper)!
  return `${range} / bulan`
}

/**
 * One metadata line: company, source, and location values actually supplied by
 * the response, with salary appended when available. Missing or blank values are
 * omitted, never replaced with an invented location or currency.
 */
export function jobMetaParts(job: JobMetadata): string[] {
  const parts = [job.company, job.source, job.location]
    .map((value) => value?.trim() ?? '')
    .filter((value) => value.length > 0)
  const salary = formatSalary(job)
  if (salary !== undefined) parts.push(salary)
  return parts
}
