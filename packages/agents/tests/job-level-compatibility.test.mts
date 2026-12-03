import assert from 'node:assert/strict'
import { test } from 'node:test'
import { levelCompatibility, parseExperienceYears, type RecommendationJob } from '../src/index.js'
import { classifyRequirement } from '../src/tools/recommend-jobs.js'

/** A job-shaped fixture with one required requirement per supplied text. */
function job(title: string, ...texts: string[]): Pick<RecommendationJob, 'title' | 'requirements'> {
  return {
    title,
    requirements: (texts.length > 0 ? texts : ['Build APIs with TypeScript']).map(
      (text, index) => ({
        id: `r${index + 1}`,
        text,
        importance: 'required' as const,
      }),
    ),
  }
}

test('years-of-experience wording is parsed across English and Indonesian forms', () => {
  assert.deepEqual(parseExperienceYears('2 years of experience'), { min: 2 })
  assert.deepEqual(parseExperienceYears('Pengalaman minimal 3 tahun'), { min: 3 })
  assert.deepEqual(parseExperienceYears('2-5 years of experience'), { min: 2, max: 5 })
  assert.deepEqual(parseExperienceYears('10–15 years of experience'), { min: 10, max: 15 })
  assert.deepEqual(parseExperienceYears('up to 2 years'), { max: 2 })
  assert.deepEqual(parseExperienceYears('more than 5 years'), { min: 5.001 })
  assert.equal(parseExperienceYears('Experience in finance is a plus'), undefined)
})

test('non-overlapping bands split at 2 and 5 years', () => {
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '2 years of experience')).levels],
    ['junior'],
  )
  assert.deepEqual([...levelCompatibility(job('Accountant', 'Minimum 3 years')).levels], ['mid'])
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '5 years of experience')).levels],
    ['mid'],
  )
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '6 years of experience')).levels],
    ['senior'],
  )
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', 'more than 5 years of experience')).levels],
    ['senior'],
  )
})

test('a range covers every band it spans', () => {
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '2-5 years of experience')).levels],
    ['junior', 'mid'],
  )
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '5-10 years of experience')).levels],
    ['mid', 'senior'],
  )
  assert.deepEqual(
    [...levelCompatibility(job('Accountant', '0-2 years of experience')).levels],
    ['junior'],
  )
})

test('explicit years are primary and a clear title is secondary', () => {
  // Same senior title, different stated experience: the years decide.
  const directorYears = levelCompatibility(
    job('Finance Director', '10-15 years of experience in corporate finance'),
  )
  assert.equal(directorYears.conflict, false)
  assert.deepEqual([...directorYears.levels], ['senior'])

  const internTitle = levelCompatibility(job('Finance Intern'))
  assert.equal(internTitle.hasYears, false)
  assert.deepEqual([...internTitle.levels], ['junior'])
})

test('a clear senior title without years is Senior only', () => {
  for (const title of [
    'Senior Accountant',
    'Finance Manager',
    'Head of Finance',
    'Chief Financial Officer',
    'VP Finance',
  ]) {
    assert.deepEqual([...levelCompatibility(job(title)).levels], ['senior'], title)
  }
})

test('ambiguous title words do not decide a level', () => {
  for (const title of [
    'Staff Accountant',
    'Accounting Supervisor',
    'Finance Associate',
    'Operations Officer',
    'Data Analyst',
  ]) {
    const evidence = levelCompatibility(job(title))
    assert.equal(evidence.hasTitle, false, title)
    assert.deepEqual([...evidence.levels], ['junior', 'mid', 'senior'], title)
  }
})

test('a title and stated experience conflict is rejected, never guessed', () => {
  const evidence = levelCompatibility(job('Finance Director', '3 years of experience'))
  assert.equal(evidence.conflict, true)
  assert.equal(evidence.levels.size, 0)
})

test('tight deadlines and pressure are non-skill criteria', () => {
  assert.equal(classifyRequirement('Able to work under tight deadlines').kind, 'other')
  assert.equal(classifyRequirement('Can work under pressure').kind, 'other')
  assert.equal(classifyRequirement('Mampu bekerja di bawah tekanan').kind, 'other')
})

test('a concrete skill beside a tight-deadline clause stays assessable', () => {
  const english = classifyRequirement('Able to work under tight deadlines and proficient in Excel')
  assert.equal(english.kind, 'skill')
  assert.equal(english.text, 'proficient in Excel')

  const indonesian = classifyRequirement('Menguasai Excel dan mampu bekerja di bawah tekanan')
  assert.equal(indonesian.kind, 'skill')
  assert.equal(indonesian.text, 'Menguasai Excel')
})
