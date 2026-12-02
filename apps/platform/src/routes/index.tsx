import { createFileRoute } from '@tanstack/react-router'
import { useId, useState, type ChangeEvent, type FormEvent } from 'react'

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
  /** Not part of the current route response; rendered only if a response supplies it. */
  location?: string
  salaryMin?: number
  salaryMax?: number
  salaryCurrency?: string
  fictional: boolean
  score: number
  /** The cap that lowered the score, or null/absent when no cap applied. */
  cappedBy?: number | null
  verdict: string
  strengths?: JobStrength[]
  gaps?: JobGap[]
  /** Display-only experience qualifications; never scored. */
  experienceNotes?: string[]
}

type RecommendResult = {
  jobs: RecommendedJob[]
  rejectedJobs: { id: string; reason: string }[]
  notice: string
  noConfidentMatch: boolean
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

const salaryFormatter = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 })

function salaryAmount(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Salary is appended only when a currency is explicitly stored. An unknown
 * currency is printed as its code, never replaced with a guessed symbol.
 */
function formatSalary(job: RecommendedJob): string | undefined {
  const currency = job.salaryCurrency?.trim().toUpperCase()
  if (currency === undefined || currency.length === 0) return undefined
  const min = salaryAmount(job.salaryMin)
  const max = salaryAmount(job.salaryMax)
  if (min === undefined && max === undefined) return undefined

  const prefix = currency === 'IDR' ? 'Rp' : currency
  const lower = min === undefined ? undefined : `${prefix} ${salaryFormatter.format(min)}`
  const upper = max === undefined ? undefined : `${prefix} ${salaryFormatter.format(max)}`
  const range = lower !== undefined && upper !== undefined ? `${lower} – ${upper}` : (lower ?? upper)!
  return `${range} / bulan`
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
    const { jobs, rejectedJobs, notice, truncated, noConfidentMatch } = data as Record<
      string,
      unknown
    >
    if (!Array.isArray(jobs) || !Array.isArray(rejectedJobs)) return null

    return {
      result: {
        jobs: jobs as RecommendedJob[],
        rejectedJobs: rejectedJobs as RecommendResult['rejectedJobs'],
        notice: typeof notice === 'string' ? notice : '',
        noConfidentMatch: noConfidentMatch === true,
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
        <p className="empty">
          {result.noConfidentMatch
            ? 'Belum ada lowongan yang cukup cocok dengan CV-mu. Coba lengkapi skill atau ubah posisi yang dicari.'
            : 'Belum ada rekomendasi yang bisa ditampilkan. Coba unggah CV lain atau lengkapi posisi yang dicari.'}
        </p>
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
  const cappedBy =
    typeof job.cappedBy === 'number' && Number.isFinite(job.cappedBy) ? job.cappedBy : null
  const verdict = typeof job.verdict === 'string' ? job.verdict.trim() : ''
  const strengths = Array.isArray(job.strengths)
    ? job.strengths
        .map((item) => (typeof item?.skill === 'string' ? item.skill.trim() : ''))
        .filter((skill) => skill.length > 0)
    : []
  const gaps = Array.isArray(job.gaps)
    ? job.gaps
        .map((item) => (typeof item?.skill === 'string' ? item.skill.trim() : ''))
        .filter((skill) => skill.length > 0)
    : []
  const experienceNotes = Array.isArray(job.experienceNotes)
    ? job.experienceNotes.map((note) => note.trim()).filter((note) => note.length > 0)
    : []
  const salary = formatSalary(job)
  const metaParts = [job.company, job.source, job.location]
    .map((value) => value?.trim() ?? '')
    .filter((value) => value.length > 0)
  if (salary !== undefined) metaParts.push(salary)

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

      {cappedBy !== null ? (
        <p className="muted">
          Skor dibatasi karena ada syarat wajib yang belum terbukti di CV-mu.
        </p>
      ) : null}

      {verdict.length > 0 ? <p className="verdict">{verdict}</p> : null}

      <section className="assessment-group">
        <h4>Yang sudah sesuai</h4>
        {strengths.length > 0 ? (
          <ul>
            {strengths.map((skill, index) => (
              <li key={`${skill}-${index}`}>
                <p className="requirement">{skill}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Belum ada skill yang cocok terlihat di CV-mu.</p>
        )}
      </section>

      {gaps.length > 0 ? (
        <section className="assessment-group">
          <h4>Perlu dipelajari</h4>
          <ul>
            {gaps.map((skill, index) => (
              <li key={`${skill}-${index}`}>
                <p className="requirement">{skill}</p>
                <p className="learning-action">
                  Pelajari {skill} atau tambahkan pengalaman {skill} di CV kamu.
                </p>
              </li>
            ))}
          </ul>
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
