import assert from 'node:assert/strict'
import test from 'node:test'
import {
  capSkillList,
  formatSalary,
  jobMetaParts,
  maxDisplayedGaps,
  maxDisplayedStrengths,
  selectCardSkills,
} from '../src/lib/job-card-format.ts'

test('the card caps strengths at four and gaps at three', () => {
  const strengths = ['A', 'B', 'C', 'D', 'E', 'F']
  const gaps = ['A', 'B', 'C', 'D', 'E']
  const cappedStrengths = capSkillList(strengths, maxDisplayedStrengths)
  const cappedGaps = capSkillList(gaps, maxDisplayedGaps)
  assert.deepEqual(cappedStrengths.items, ['A', 'B', 'C', 'D'])
  assert.equal(cappedStrengths.overflow, 2)
  assert.deepEqual(cappedGaps.items, ['A', 'B', 'C'])
  assert.equal(cappedGaps.overflow, 2)
})

test('a short or absent skill list has no overflow', () => {
  assert.deepEqual(capSkillList(['A'], maxDisplayedStrengths), { items: ['A'], overflow: 0 })
  assert.deepEqual(capSkillList(undefined as unknown as string[], maxDisplayedGaps), {
    items: [],
    overflow: 0,
  })
})

test('the card merges hard and soft skills, dedupes, and caps the total', () => {
  const result = selectCardSkills(
    [
      { skill: 'SQL' },
      { skill: 'Excel' },
      { skill: 'Python' },
      { skill: 'Docker' },
      { skill: 'AWS' },
    ],
    [{ skill: 'sql' }, { skill: 'Komunikasi dengan vendor' }],
    maxDisplayedStrengths,
  )
  assert.deepEqual(
    result.hard.map((item) => item.skill),
    ['SQL', 'Excel', 'Python', 'Docker'],
  )
  assert.deepEqual(result.soft, [])
  assert.equal(result.overflow, 2)
})

test('the card keeps a soft skill only when it fits the total hard-first budget', () => {
  const result = selectCardSkills(
    [{ skill: 'SQL' }, { skill: 'Excel' }],
    [{ skill: 'Koordinasi tim produksi', action: 'Latih koordinasi produksi.' }],
    maxDisplayedStrengths,
  )
  assert.deepEqual(
    result.hard.map((item) => item.skill),
    ['SQL', 'Excel'],
  )
  assert.deepEqual(result.soft, [
    { skill: 'Koordinasi tim produksi', action: 'Latih koordinasi produksi.' },
  ])
  assert.equal(result.overflow, 0)
})

test('missing grouped lists render safely without inventing skills', () => {
  assert.deepEqual(selectCardSkills(undefined, undefined, maxDisplayedGaps), {
    hard: [],
    soft: [],
    overflow: 0,
  })
})

test('IDR amounts render as a Rupiah range', () => {
  assert.equal(
    formatSalary({ salaryMin: 5_000_000, salaryMax: 6_500_000, salaryCurrency: 'IDR' }),
    'Rp 5.000.000 – Rp 6.500.000 / bulan',
  )
})

test('an Rp alias is normalized to IDR without converting the amount', () => {
  assert.equal(formatSalary({ salaryMin: 8_000_000, salaryCurrency: 'Rp' }), 'Rp 8.000.000 / bulan')
})

test('a verified foreign currency is printed as its code', () => {
  assert.equal(
    formatSalary({ salaryMin: 24_555, salaryMax: 35_078, salaryCurrency: 'PHP' }),
    'PHP 24.555 – PHP 35.078 / bulan',
  )
})

test('a converted amount with sub-cent precision is not presented as a source salary', () => {
  // This is the stored Kalibrr value for an Indonesia-scoped listing. The long
  // fractional tail shows an actor-side conversion, so the currency is unverified.
  assert.equal(
    formatSalary({
      salaryMin: 24554.903990419618,
      salaryMax: 35078.434272028026,
      salaryCurrency: 'PHP',
    }),
    undefined,
  )
})

test('salary without a stored currency is omitted instead of guessed', () => {
  assert.equal(formatSalary({ salaryMin: 5_000_000, salaryMax: 6_500_000 }), undefined)
  assert.equal(formatSalary({ salaryMin: 5_000_000, salaryCurrency: '   ' }), undefined)
})

test('salary without an amount is omitted', () => {
  assert.equal(formatSalary({ salaryCurrency: 'IDR' }), undefined)
})

test('invalid salary values are ignored', () => {
  assert.equal(formatSalary({ salaryMin: -1, salaryCurrency: 'IDR' }), undefined)
  assert.equal(formatSalary({ salaryMin: Number.NaN, salaryCurrency: 'IDR' }), undefined)
  assert.equal(
    formatSalary({ salaryMin: Number.POSITIVE_INFINITY, salaryCurrency: 'IDR' }),
    undefined,
  )
})

test('a stored location is displayed with company and source', () => {
  assert.deepEqual(
    jobMetaParts({
      company: 'Contoh Co',
      source: 'glints',
      location: 'Sawangan, Depok, Jawa Barat, Indonesia',
    }),
    ['Contoh Co', 'glints', 'Sawangan, Depok, Jawa Barat, Indonesia'],
  )
})

test('an absent or blank location is omitted, never fabricated', () => {
  assert.deepEqual(jobMetaParts({ company: 'Contoh Co', source: 'kalibrr' }), [
    'Contoh Co',
    'kalibrr',
  ])
  assert.deepEqual(jobMetaParts({ company: 'Contoh Co', location: '   ' }), ['Contoh Co'])
})

test('salary is appended after the location when all metadata is present', () => {
  assert.deepEqual(
    jobMetaParts({
      company: 'Contoh Co',
      source: 'glints',
      location: 'Bandung',
      salaryMin: 5_000_000,
      salaryMax: 6_000_000,
      salaryCurrency: 'IDR',
    }),
    ['Contoh Co', 'glints', 'Bandung', 'Rp 5.000.000 – Rp 6.000.000 / bulan'],
  )
})

test('an unverified converted salary does not add a metadata part', () => {
  assert.deepEqual(
    jobMetaParts({
      company: 'Contoh Co',
      source: 'kalibrr',
      salaryMin: 24554.903990419618,
      salaryMax: 35078.434272028026,
      salaryCurrency: 'PHP',
    }),
    ['Contoh Co', 'kalibrr'],
  )
})
