import { createFileRoute } from '@tanstack/react-router'
import { useId, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  jobMetaParts,
  maxDisplayedGaps,
  maxDisplayedStrengths,
  selectCardSkills,
  type CardSkillItem,
} from '../lib/job-card-format'
import { emptyRecommendationsMessage } from '../lib/recommend-messages'

export const Route = createFileRoute('/')({
  component: HomePage,
})

type JobStrength = { skill: string }
type JobGap = { skill: string; action: string }

type RecommendedJob = {
  id: string
  title: string
  company: string
  source?: string
  url?: string
  /** Rendered only when the response supplies it; never invented from the source. */
  location?: string
  salaryMin?: number
  salaryMax?: number
  salaryCurrency?: string
  fictional: boolean
  score: number
  verdict: string
  /** Validated grouped assessment, rendered hard-first inside each section. */
  hardSkillMatch?: JobStrength[]
  softSkillMatch?: JobStrength[]
  hardSkillGap?: JobGap[]
  softSkillGap?: JobGap[]
  /** Flat compatibility lists; used only when the grouped fields are absent. */
  strengths?: JobStrength[]
  gaps?: JobGap[]
  /** Skills the API capped out of the rendered lists. */
  strengthOverflow?: number
  gapOverflow?: number
  /** Display-only experience qualifications; never scored. */
  experienceNotes?: string[]
}

type RecommendResult = {
  jobs: RecommendedJob[]
  rejectedJobs: { id: string; reason: string }[]
  notice: string
}

type Level = '' | 'junior' | 'mid' | 'senior'

const maxCvBytes = 5 * 1024 * 1024
const maxTargetRoleChars = 120

const messages = {
  missingFile: 'Pilih file CV berformat PDF terlebih dahulu.',
  notPdf: 'File CV harus berformat PDF.',
  tooLarge: 'File terlalu besar. Maksimal 5 MB.',
  unreadable: 'PDF tidak bisa dibaca. Pastikan PDF berbasis teks, bukan hasil scan.',
  timeout: 'Permintaan memakan waktu terlalu lama. Silakan coba lagi.',
  generic: 'Terjadi kesalahan saat meminta rekomendasi. Silakan coba lagi.',
  invalidResult: 'Terjadi kesalahan saat membaca hasil rekomendasi. Silakan coba lagi.',
  network: 'Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.',
} as const

const truncatedNotice = 'Hanya bagian pertama CV yang digunakan karena batas panjang.'

function positiveCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function CardSkillList({
  items,
  showActions,
}: {
  items: readonly CardSkillItem[]
  showActions: boolean
}) {
  return (
    <ul>
      {items.map((item, index) => (
        <li key={`${item.skill}-${index}`}>
          <p className="requirement">{item.skill}</p>
          {showActions ? (
            <p className="learning-action">
              {item.action ??
                `Pelajari ${item.skill} atau tambahkan pengalaman ${item.skill} di CV kamu.`}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function safeHttpUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** Only a plain `error` string is read, so a raw response body is never rendered. */
async function readServerError(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json()
    if (typeof data !== 'object' || data === null) return ''
    const error = (data as { error?: unknown }).error
    return typeof error === 'string' ? error.trim() : ''
  } catch {
    return ''
  }
}

async function readResult(
  response: Response,
): Promise<{ result: RecommendResult; truncated: boolean } | null> {
  try {
    const data: unknown = await response.json()
    if (typeof data !== 'object' || data === null) return null
    const { jobs, rejectedJobs, notice, truncated } = data as Record<string, unknown>
    if (!Array.isArray(jobs) || !Array.isArray(rejectedJobs)) return null

    return {
      result: {
        jobs: jobs as RecommendedJob[],
        rejectedJobs: rejectedJobs as RecommendResult['rejectedJobs'],
        notice: typeof notice === 'string' ? notice : '',
      },
      truncated: truncated === true,
    }
  } catch {
    return null
  }
}

function HomePage() {
  const [targetRole, setTargetRole] = useState('')
  const [level, setLevel] = useState<Level>('')
  const [cv, setCv] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<RecommendResult | null>(null)
  const [truncated, setTruncated] = useState(false)

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    setCv(event.target.files?.[0] ?? null)
    setError('')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (loading) return

    setError('')
    setResult(null)
    setTruncated(false)

    if (cv === null) {
      setError(messages.missingFile)
      return
    }
    if (cv.type.toLowerCase() !== 'application/pdf') {
      setError(messages.notPdf)
      return
    }
    if (cv.size > maxCvBytes) {
      setError(messages.tooLarge)
      return
    }

    const role = targetRole.trim()
    const form = new FormData()
    form.append('cv', cv)
    if (role.length > 0) form.append('targetRole', role)
    if (level.length > 0) form.append('level', level)

    setLoading(true)
    try {
      // Let the browser add the multipart boundary; do not set Content-Type.
      const response = await fetch('/api/cv-recommend', { method: 'POST', body: form })

      if (response.status === 413) {
        setError(messages.tooLarge)
        return
      }
      if (response.status === 422) {
        const serverMessage = await readServerError(response)
        setError(
          serverMessage.length > 0
            ? `${messages.unreadable} ${serverMessage}`
            : messages.unreadable,
        )
        return
      }
      if (response.status === 504) {
        setError(messages.timeout)
        return
      }
      if (!response.ok) {
        setError(messages.generic)
        return
      }

      const parsed = await readResult(response)
      if (parsed === null) {
        setError(messages.invalidResult)
        return
      }
      setResult(parsed.result)
      setTruncated(parsed.truncated)
    } catch {
      setError(messages.network)
    } finally {
      setLoading(false)
    }
  }

  return (
    <section>
      <h1>Kerja Woy</h1>
      <p>Unggah CV Anda dalam format PDF, lalu kami carikan lowongan yang paling sesuai.</p>

      <form className="recommender-form" onSubmit={handleSubmit} aria-busy={loading}>
        <div className="field">
          <label htmlFor="target-role">Posisi yang dicari</label>
          <input
            id="target-role"
            type="text"
            maxLength={maxTargetRoleChars}
            value={targetRole}
            onChange={(event) => setTargetRole(event.target.value)}
            placeholder="Contoh: Backend Engineer"
            disabled={loading}
          />
        </div>

        <div className="field">
          <label htmlFor="level">Level</label>
          <select
            id="level"
            value={level}
            onChange={(event) => setLevel(event.target.value as Level)}
            disabled={loading}
          >
            <option value="">Kosongkan</option>
            <option value="junior">Junior</option>
            <option value="mid">Mid</option>
            <option value="senior">Senior</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="cv">CV (PDF)</label>
          <input
            id="cv"
            type="file"
            accept="application/pdf"
            onChange={handleFileChange}
            aria-describedby="cv-hint"
            disabled={loading}
          />
          <p className="field-hint muted" id="cv-hint">
            Maks 5 MB, PDF berbasis teks (bukan hasil scan)
          </p>
        </div>

        <button type="submit" disabled={loading}>
          Carikan saya kerja
        </button>
      </form>

      {loading ? (
        <p className="loading" role="status">
          Mencari pekerjaan yang cocok…
        </p>
      ) : null}
      {error.length > 0 ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {result !== null ? <RecommendationResults result={result} truncated={truncated} /> : null}
    </section>
  )
}

function RecommendationResults({
  result,
  truncated,
}: {
  result: RecommendResult
  truncated: boolean
}) {
  if (result.jobs.length === 0) {
    return (
      <section className="results" aria-live="polite">
        <h2>Hasil rekomendasi</h2>
        {result.notice.length > 0 ? <p className="notice">{result.notice}</p> : null}
        {truncated ? <p className="notice">{truncatedNotice}</p> : null}
        <p className="empty">{emptyRecommendationsMessage}</p>
      </section>
    )
  }

  return (
    <section className="results" aria-live="polite">
      <h2>Hasil rekomendasi</h2>
      {result.notice.length > 0 ? <p className="notice">{result.notice}</p> : null}
      {truncated ? <p className="notice">{truncatedNotice}</p> : null}
      <ol className="job-list">
        {result.jobs.map((job) => (
          <RecommendationJobCard key={job.id} job={job} />
        ))}
      </ol>
      {result.rejectedJobs.length > 0 ? (
        <p className="muted">
          {result.rejectedJobs.length} lowongan dilewati karena persyaratannya belum lengkap.
        </p>
      ) : null}
    </section>
  )
}

function RecommendationJobCard({ job }: { job: RecommendedJob }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const url = safeHttpUrl(job.url)
  const scoreValue = Number.isFinite(job.score) ? job.score : 0
  const barPercent = Math.min(100, Math.max(0, scoreValue))
  const scoreLabel = `${scoreValue.toFixed(1)}% cocok`
  const verdict = typeof job.verdict === 'string' ? job.verdict.trim() : ''
  // The grouped lists are the validated contract. An older payload that only has
  // the flat lists is treated as hard skills so the card still renders, but the
  // grouped answer always wins when it is present.
  const grouped = [job.hardSkillMatch, job.softSkillMatch, job.hardSkillGap, job.softSkillGap].some(
    (list) => Array.isArray(list),
  )
  const cappedStrengths = grouped
    ? selectCardSkills(job.hardSkillMatch, job.softSkillMatch, maxDisplayedStrengths)
    : selectCardSkills(job.strengths, undefined, maxDisplayedStrengths)
  const cappedGaps = grouped
    ? selectCardSkills(job.hardSkillGap, job.softSkillGap, maxDisplayedGaps)
    : selectCardSkills(job.gaps, undefined, maxDisplayedGaps)
  const strengthGroups = cappedStrengths
  const gapGroups = cappedGaps
  const strengths = [...strengthGroups.hard, ...strengthGroups.soft]
  const gaps = [...gapGroups.hard, ...gapGroups.soft]
  // Trust the larger count so an older or inconsistent payload still reveals that
  // more skills exist without ever rendering more than the hard limits.
  const strengthOverflow = Math.max(strengthGroups.overflow, positiveCount(job.strengthOverflow))
  const gapOverflow = Math.max(gapGroups.overflow, positiveCount(job.gapOverflow))
  const showGroupLabels =
    grouped && (strengthGroups.hard.length > 0 || strengthGroups.soft.length > 0)
  const showGapGroupLabels = grouped && (gapGroups.hard.length > 0 || gapGroups.soft.length > 0)
  const experienceNotes = Array.isArray(job.experienceNotes)
    ? job.experienceNotes.map((note) => note.trim()).filter((note) => note.length > 0)
    : []
  const metaParts = jobMetaParts(job)

  return (
    <li className="job-card">
      <h3>{job.title}</h3>

      {metaParts.length > 0 ? (
        <p className="job-meta">
          {metaParts.map((part, index) => (
            <span key={`${part}-${index}`}>
              {index > 0 ? <span aria-hidden="true"> · </span> : null}
              {part}
            </span>
          ))}
        </p>
      ) : null}

      {url !== undefined ? (
        <p className="job-link-row">
          <a className="job-link" href={url} target="_blank" rel="noopener noreferrer">
            Lihat lowongan asli
          </a>
        </p>
      ) : null}

      <div className="score-block">
        <div
          className="score-bar"
          role="progressbar"
          aria-label="Kesesuaian bukti"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={barPercent}
        >
          <div className="score-bar-fill" style={{ width: `${barPercent}%` }} />
        </div>
        <p className="score-label">{scoreLabel}</p>
        <p className="score-caption">estimasi berbasis bukti, bukan jaminan</p>
      </div>

      {verdict.length > 0 ? <p className="verdict">{verdict}</p> : null}

      <section className="assessment-group">
        <h4>Yang sudah sesuai</h4>
        {strengths.length > 0 ? (
          <>
            {strengthGroups.hard.length > 0 ? (
              <div className="skill-subgroup">
                {showGroupLabels ? <h5>Hard skill</h5> : null}
                <CardSkillList items={strengthGroups.hard} showActions={false} />
              </div>
            ) : null}
            {strengthGroups.soft.length > 0 ? (
              <div className="skill-subgroup">
                {showGroupLabels ? <h5>Soft skill</h5> : null}
                <CardSkillList items={strengthGroups.soft} showActions={false} />
              </div>
            ) : null}
            {strengthOverflow > 0 ? (
              <p className="muted">+{strengthOverflow} skill lain juga sesuai.</p>
            ) : null}
          </>
        ) : (
          <p className="muted">Belum ada skill yang cocok terlihat di CV-mu.</p>
        )}
      </section>

      {gaps.length > 0 ? (
        <section className="assessment-group">
          <h4>Perlu dipelajari</h4>
          {gapGroups.hard.length > 0 ? (
            <div className="skill-subgroup">
              {showGapGroupLabels ? <h5>Hard skill</h5> : null}
              <CardSkillList items={gapGroups.hard} showActions />
            </div>
          ) : null}
          {gapGroups.soft.length > 0 ? (
            <div className="skill-subgroup">
              {showGapGroupLabels ? <h5>Soft skill</h5> : null}
              <CardSkillList items={gapGroups.soft} showActions />
            </div>
          ) : null}
          {gapOverflow > 0 ? (
            <p className="muted">+{gapOverflow} skill lain perlu dipelajari.</p>
          ) : null}
        </section>
      ) : null}

      {experienceNotes.length > 0 ? (
        <>
          <button
            type="button"
            className="details-toggle"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setExpanded((value) => !value)}
          >
            Syarat lain di lowongan ini
          </button>
          <div className="assessment-group all-requirements" id={detailsId} hidden={!expanded}>
            <ul>
              {experienceNotes.map((note, index) => (
                <li key={`${note}-${index}`}>
                  <p className="requirement">{note}</p>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : null}
    </li>
  )
}
