/**
 * Deterministic requirement normalization.
 *
 * Stored job requirements are often compound, generic, or mixed with work
 * conditions. The recommendation pipeline must never hand raw phrases such as
 * "Terbiasa bekerja dengan angka" to a model and then trust the model to invent a
 * clean skill label. This module turns each requirement into atomic, assessable
 * skill concepts, keeps provenance back to the stored requirement IDs, and records
 * why every other clause was excluded.
 */

export type RequirementCategory = 'skill' | 'experience' | 'other'
export type RequirementImportance = 'required' | 'optional'

export type SourceRequirement = {
  id: string
  text: string
  importance: RequirementImportance
  kind?: RequirementCategory
}

/** One atomic, assessable skill concept. */
export type SkillConcept = {
  /** Stable ID used for the assessment call; derived from the source requirement. */
  id: string
  /** Canonical requirement text sent to the model and returned in the payload. */
  text: string
  /** Concise deterministic display label. Never supplied by the model. */
  label: string
  importance: RequirementImportance
  /** Every stored requirement this concept came from. */
  sourceRequirementIds: string[]
  kind: 'skill'
}

export type ExcludedCriterion = {
  text: string
  kind: Exclude<RequirementCategory, 'skill'>
  reason: string
  sourceRequirementIds: string[]
}

export type SourceRequirementTrace = {
  id: string
  text: string
  kind: RequirementCategory
  importance: RequirementImportance
  reclassified: boolean
  reclassifyReason?: string
  conceptIds: string[]
  excludedReason?: string
}

export type NormalizedJobRequirements = {
  concepts: SkillConcept[]
  excluded: ExcludedCriterion[]
  experienceNotes: string[]
  sourceTraces: SourceRequirementTrace[]
}

/**
 * Personality, attitude, and generic trait wording. These are job criteria but not
 * learnable skills, so they never become scored concepts.
 */
const personalityPattern =
  /\b(?:teamwork|team work|team player|communication|communicat\w*|komunikasi|self[- ]motivat\w*|motivat\w*|eager to learn|willing to learn|willingness to learn|fast learner|quick learner|quick study|learn(?:s|ing)? quickly|attention to detail|detail[- ]oriented|attitude|personality|interpersonal|collaborat\w*|proactive|proaktif|hard[- ]working|disciplin\w*|enjoys?|passionate|passion|analytical|ability to work|tight deadlines?|deadlines?|under pressure|stressful|work(?:ing)? independently|independent(?:ly)?|self[- ]starter|team environment|work(?:ing)? (?:in|on) a team|cross[- ]functional|problem[- ]solving|critical thinking|time management|multitask\w*|adaptab\w*|flexib\w*|leadership|organizational skills|kemampuan analisis|analitis|perhatian terhadap detail|perhatian pada detail|bekerja mandiri|kerja mandiri|memimpin tim|pekerja keras|kerja keras|rajin|sopan|ramah|percaya diri|loyal|setia|menjaga kerahasiaan|kerahasiaan data|bekerja dengan target|bekerja di bawah tekanan|tenggat waktu|minat|tertarik|inisiatif|jujur|honest|tegas|teliti|telaten|cermat|tekun|ulet|sabar|disiplin|kerjasama|kerja sama|berintegritas|integritas|integrity|kreatif|creative|komunikatif)\b/i

/**
 * Work-style wording that is not a learnable skill. Kept separate from
 * personality wording so a concrete tool inside the same clause can be rescued.
 */
const workStylePattern =
  /\b(?:self[- ]?learning|belajar mandiri|willing(?:ness)? to learn|mau belajar|eager to learn|fast learner|quick learner|inisiatif|initiative|proactive|proaktif|mandiri|work(?:ing)? independently|independent(?:ly)?|self[- ]starter|prioritas kerja|prioritas pekerjaan|skala prioritas|penentuan prioritas|memprioritaskan|menetapkan prioritas|work\s+priorit(?:y|ies)|priorit(?:y|ies|ize|ise) work|bekerja dengan target|bekerja dengan angka|mencapai target|target[- ]oriented|result[- ]oriented|computer literate|literasi komputer|menguasai komputer|multitask\w*|time management|organizational skills|problem[- ]solving|critical thinking|adaptab\w*|flexib\w*|leadership|memimpin tim|supervis\w*|mengawasi|membawahi|lead(?:ing)? (?:a |the )?team|manage a team|team management|responsible|responsibility|bertanggung jawab|tanggung jawab)\b/i

/**
 * Availability and work-arrangement requirements. Onsite/hybrid/remote, travel,
 * relocation, shift, overtime, and start-date wording must never become skill
 * gaps, even though the posting may legitimately require them.
 */
const availabilityPattern =
  /\b(?:on[- ]?site|work(?:ing)? from (?:the )?office|wfo|hybrid|remote|work(?:ing)? from home|wfh|willing(?:ness)? to travel|travel required|travel(?:ing)? (?:is )?required|dinas luar kota|perjalanan dinas|bersedia (?:dinas|perjalanan|ditempatkan|dipindahkan|relokasi|lembur|shift)|ditempatkan di|penempatan di|domisili|berdomisili|domicil\w*|tinggal di|relocat\w*|rotating shift|shift kerja|kerja shift|siap lembur|overtime|weekend|hari sabtu|shift malam|full[- ]time|kontrak kerja|contract position|available immediately|immediately available|segera (?:bisa )?mulai|mulai bekerja segera|own (?:a )?(?:vehicle|transportation|car|motorcycle)|kendaraan pribadi|memiliki kendaraan|sim\s*[abc]|surat izin mengemudi)\b/i

/**
 * Education, degree, certification, and tenure are display-only. Indonesian
 * education markers are included so "Minimal S1 ..." and equivalent wording are
 * notes rather than comparable skills.
 */
const educationPattern =
  /\b(?:degree|bachelor|doctorate|phd|diploma|education|educational|equivalent|computer\s+science|information\s+technology|teknik\s+informatika|sistem\s+informasi|ilmu\s+komputer|sarjana|magister|doktor|gelar|ijazah|pendidikan|jurusan|program\s+studi|sma|smk|setara|certification|certified|certificate|sertifikasi|sertifikat|brevet|cpa|acca|cfa|chartered|accredited|licensed|license|lisensi|kursus|pelatihan)\b|\bmaster(?:'s)?(?:\s+(?:degree|of|in)\b)|\b(?:(?:minimal|lulusan|pendidikan|gelar|ijazah|sarjana)\s+(?:s[1-3]|d[3-4])|(?:s[1-3]|d[3-4])\s+(?:teknik|informatika|ilmu|komputer|manajemen|akuntansi|ekonomi|hukum|kedokteran|jurusan|program\s+studi))\b/i
const tenurePattern =
  /\b\d+\s*(?:\+|plus)?\s*(?:years?|yrs?|tahun|thn)\b|\b(?:years?|yrs?)\s+of\s+experience\b|\bpengalaman\s+(?:di|dalam|pada|kerja|minimal|selama)\b/i
/** Seniority wording only; it does not make an entire requirement a note. */
const seniorityPattern = /\b(?:senior|junior|principal|staff|manager|director|head\s+of)\b/i

const connectorPrefixPattern = /^(?:dan|atau|and|or|serta|dengan|with|maupun|plus|s\/d|sampai)\b/i
const fragmentTailPattern = /^(?:dll|dsb|etc|dan lain-lain|sebagainya)\b/i

/**
 * Tool and technology names that can rescue a concrete skill from a clause that
 * also contains a trait, seniority, or tenure word. This is intentionally not the
 * primary classifier: clause structure and education/tenure rules decide first,
 * and this lexicon only prevents a real tool from being discarded with the
 * surrounding non-skill wording.
 */
const concreteSkillLexicon = new Set(
  `excel word powerpoint outlook access office google sheets workspace power bi tableau
  looker sap oracle accurate zahir myob quickbooks xero erp crm sql mysql postgresql postgres
  sqlite python java javascript typescript react node docker kubernetes aws azure gcp git linux
  bash html css php laravel golang rust c++ c# .net api rest graphql ppn pph e-faktur e-bupot
  e-spt ifrs psak gaap audit auditing budgeting forecasting vlookup xlookup pivot vba macro
  sharepoint jira confluence figma photoshop illustrator canva seo hubspot salesforce zoho
  netsuite dynamics odoo hana etl r matlab spss stata sas protocol protocols network networking
  tcp ip http dns vpn firewall security cybersecurity teams slack notion asana trello`
    .split(/\s+/)
    .filter((term) => term.length > 0),
)

/** Tokens that look like a concrete tool, acronym, standard, or versioned term. */
function isConcreteToken(token: string): boolean {
  const lower = token.toLowerCase()
  if (concreteSkillLexicon.has(lower)) return true
  // C++, C#, and similar symbols. A bare tenure marker such as "3+" is not a
  // concrete skill even though it contains a symbol.
  if (/[+#]/.test(token) && /\p{L}/u.test(token)) return true
  // PPh21, S3, D3.js, Office365.
  if (/\d/.test(token) && /[A-Za-z]/.test(token)) return true
  // SQL, SAP, ERP, PPN, API.
  if (/^[A-Z]{2,}[A-Z0-9]*$/.test(token)) return true
  // TypeScript, JavaScript, PowerPoint, QuickBooks.
  if (/^[A-Z][a-z]+[A-Z]/.test(token)) return true
  return false
}

function extractConcreteSkill(clause: string): string | undefined {
  const tokens = clause.match(/[\p{L}\p{N}+#.-]+/gu) ?? []
  const concrete = tokens.filter(isConcreteToken)
  if (concrete.length === 0) return undefined
  return concrete.join(' ').slice(0, 100).trim()
}

/**
 * Split a requirement into clauses without splitting inside parentheses and
 * without treating a slash as a separator. Keeping "S1 Akuntansi/Perpajakan"
 * together prevents a study field from leaking into the scored skills, while
 * "ERP (Accurate, SAP)" stays one clause.
 */
function splitClauses(value: string): string[] {
  const pieces: string[] = []
  let depth = 0
  let current = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!
    if (char === '(') {
      depth += 1
      current += char
      continue
    }
    if (char === ')') {
      depth = Math.max(0, depth - 1)
      current += char
      continue
    }
    if (depth === 0) {
      const rest = value.slice(index)
      // "with"/"dengan" usually introduce a tool that belongs to the same skill
      // phrase ("APIs with TypeScript", "ERP dengan Accurate"), so they are not
      // clause separators. Coordinating conjunctions still separate distinct skills.
      const separator = rest.match(/^(?:[,;&]|(?:and|or|dan|atau|serta)\b(?=\s|$))/i)
      // `rest` is a slice, so its leading word boundary cannot see the previous
      // character. Require a non-word character before an alphabetic connector so
      // "for client" is not split on the "or" inside "for".
      const isWordSeparator = separator !== null && /^[A-Za-z]/.test(separator[0])
      const previousIsWord = index > 0 && /[\p{L}\p{N}_]/u.test(value[index - 1]!)
      if (separator && !(isWordSeparator && previousIsWord)) {
        const piece = current.trim()
        if (piece.length > 0) pieces.push(piece)
        current = ''
        index += separator[0].length - 1
        continue
      }
    }
    current += char
  }
  const tail = current.trim()
  if (tail.length > 0) pieces.push(tail)
  return pieces
}

const labelStopWords = new Set([
  'a',
  'an',
  'and',
  'the',
  'to',
  'of',
  'in',
  'on',
  'for',
  'with',
  'using',
  'use',
  'dan',
  'dengan',
  'yang',
  'untuk',
  'di',
  'pada',
  'dalam',
  'atau',
  'serta',
  'menguasai',
  'memahami',
  'mengelola',
  'melakukan',
  'membuat',
  'mampu',
  'mahir',
  'terbiasa',
  'menggunakan',
  'mengoperasikan',
  'menyusun',
  'menetapkan',
  'menganalisis',
  'melaporkan',
  'memproses',
  'menerapkan',
  'build',
  'create',
  'develop',
  'able',
  'work',
  'skills',
  'skill',
  'kemampuan',
  'keahlian',
  'bekerja',
  'proficient',
  'advanced',
  'basic',
  'strong',
  'knowledge',
  'experience',
  'ability',
  'years',
  'year',
  'months',
  'month',
  'minimum',
  'minimal',
  'relevant',
  'related',
  'professional',
  'working',
  'familiar',
  'comfortable',
  'is',
  'are',
  'be',
  'have',
  'has',
])

/** Nouns that only repeat a category or preference and cannot stand alone as a skill. */
const genericSkillTokens = new Set([
  'angka',
  'skala',
  'prioritas',
  'priorities',
  'priority',
  'target',
  'targets',
  'pekerjaan',
  'kerja',
  'tugas',
  'hal',
  'sesuatu',
  'kemampuan',
  'keahlian',
  'skill',
  'skills',
  'data',
  'informasi',
  'laporan',
  'dokumen',
  'proses',
  'kegiatan',
  'aktivitas',
  'operasional',
  'administratif',
  'umum',
  'lainnya',
  'koordinasi',
  'dll',
  'dsb',
  'etc',
  'job',
  'role',
  'fictional',
  'coordinator',
  'specialist',
  'officer',
  'staff',
  'associate',
  'analyst',
  'manager',
  'director',
  'supervisor',
  'engineer',
  'consultant',
  'intern',
  'trainee',
  'lead',
  'head',
  'senior',
  'junior',
  'mid',
])

/** A lone action verb is a fragment of a requirement, not a skill name. */
const actionOnlyTokens = new Set([
  'build',
  'create',
  'develop',
  'deploy',
  'run',
  'store',
  'write',
  'analyze',
  'analyse',
  'maintain',
  'manage',
  'handle',
  'operate',
  'clean',
  'set',
  'use',
  'using',
  'menggunakan',
  'menguasai',
  'memahami',
  'mengelola',
  'melakukan',
  'membuat',
  'mampu',
  'menyusun',
  'menetapkan',
  'menerapkan',
  'memproses',
  'melaporkan',
  'mendukung',
  'membantu',
  'memastikan',
])

/** Tools that appear across almost every field and cannot alone prove relevance. */
const crossDomainAnchors = new Set([
  'excel',
  'word',
  'powerpoint',
  'outlook',
  'office',
  'google',
  'sheets',
  'workspace',
  'teams',
  'slack',
  'english',
  'indonesia',
  'communication',
  'komunikasi',
  'microsoft',
  'computer',
  'komputer',
])

/**
 * Words that describe a commercial function, industry, or seniority rather than
 * the candidate's technical field. Sharing one (for example "FMCG" or "sales")
 * is incidental and cannot establish that a job belongs to the candidate's field.
 */
const weakRelevanceTokens = new Set([
  'sales',
  'marketing',
  'retail',
  'fmcg',
  'regional',
  'operations',
  'operational',
  'business',
  'commercial',
  'customer',
  'service',
  'administration',
  'administrative',
  'management',
])

const leadingVerbPattern =
  /^(?:(?:menguasai|memahami|mengelola|melakukan|membuat|mampu|mahir|terbiasa|menggunakan|mengoperasikan|menyusun|menetapkan|menganalisis|melaporkan|memproses|menerapkan|mendukung|membantu|memastikan|proficient\s+(?:in|with)|knowledge\s+of|experience\s+(?:in|with)|ability\s+to|able\s+to|build|develop|create|use|using|write|analyze|analyse|deploy|run|store|operate|maintain|set|work|clean|manage|handle|is|are|be|have|has|familiar\s+with|comfortable\s+using)\b[\s:,-]*)+/i

const trailingPurposePattern = /\s+(?:for|untuk|di|pada|dalam|to|agar|supaya|sebagai|as)\s+\S.*$/i

function fallbackLabel(requirementText: string): string {
  const cleaned = requirementText.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= 100) return cleaned
  const cut = cleaned.slice(0, 100)
  const boundary = cut.lastIndexOf(' ')
  return (boundary > 40 ? cut.slice(0, boundary) : cut).trim()
}

/** Concise deterministic label derived from the concept text, never from a model. */
/** Concrete tool tokens, keeping a directly following version or tax number. */
function concreteLabelTokens(label: string): string[] {
  const tokens = label.match(/[\p{L}\p{N}+#.-]+/gu) ?? []
  const result: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (!isConcreteToken(token)) continue
    result.push(token)
    const next = tokens[index + 1]
    if (next !== undefined && /^\d+$/.test(next)) result.push(next)
  }
  return [...new Set(result)]
}

/** Skills whose meaning depends on their domain head noun, not only the acronym. */
const domainLabelPattern =
  /\b(?:perpajakan|pajak|akuntansi|auditing|audit|keuangan|finance|taxation|tax)\b/i

/** Render parenthetical alternatives with an ampersand, e.g. "(PPh dan PPN)". */
function parentheticalAlternatives(label: string): string {
  return label.replace(/\(([^)]*)\)/g, (_match, inner: string) => {
    const parts = inner
      .split(/\s*(?:,|&|\bdan\b|\band\b|\batau\b|\bor\b)\s*/i)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    return parts.length > 1 ? `(${parts.join(' & ')})` : `(${inner.trim()})`
  })
}

function collapseRepeatedWord(label: string): string {
  return label.replace(/\b([\p{L}]+)-\1\b/giu, '$1')
}

export function deriveSkillLabel(requirementText: string): string {
  let label = requirementText.normalize('NFKC').replace(/\s+/g, ' ').trim()
  label = label.replace(leadingVerbPattern, '')
  label = label.replace(/^(?:the|a|an|yang|ini|itu)\s+/i, '')
  // A purpose or location tail ("for local development", "di Jakarta") is not
  // part of the skill name.
  label = label.replace(trailingPurposePattern, '')
  label = label.replace(/\s+(?:dashboards?|queries|reports?)$/i, '')
  label = label.replace(/[\s:;,.-]+$/u, '').trim()
  if (label.length === 0) return fallbackLabel(requirementText)
  // Prefer concrete tools from a compound phrase so the card shows "Excel",
  // "SQL", or "PPh 21" rather than a full sentence. Domain phrases such as
  // "dasar-dasar perpajakan (PPh dan PPN)" keep their context: reducing them to
  // acronyms alone would lose the skill's meaning.
  const words = label.split(' ')
  if (words.length > 1) {
    const concrete = concreteLabelTokens(label)
    if (domainLabelPattern.test(label)) {
      label = parentheticalAlternatives(label)
      label = collapseRepeatedWord(label)
    } else if (concrete.length > 0) {
      label = concrete.join(' ')
    }
  }
  label = label.charAt(0).toUpperCase() + label.slice(1)
  const labelWords = label.split(' ')
  if (labelWords.length > 8) label = labelWords.slice(0, 8).join(' ')
  return label.slice(0, 80).trim()
}

/** True when a label is only acronyms, tools, numbers, or connectors. */
function isConcreteOnlyLabel(label: string): boolean {
  const tokens = labelTokens(label)
  if (tokens.length === 0) return false
  return tokens.every(
    (token) => isConcreteToken(token) || /^\d+$/.test(token) || token === 'dan' || token === 'and',
  )
}

/**
 * Keep the model's concise label, but restore domain context when the model
 * echoed only acronyms from a requirement whose meaning lives in its head noun.
 * "PPh PPN" becomes "Dasar perpajakan (PPh & PPN)"; unrelated labels are kept.
 */
export function refineSkillLabel(label: string, requirementTexts: readonly string[]): string {
  const cleaned = label.normalize('NFKC').replace(/\s+/g, ' ').trim()
  if (cleaned.length === 0) return ''
  if (!isConcreteOnlyLabel(cleaned)) return cleaned
  const domainSource = requirementTexts.find((text) => domainLabelPattern.test(text))
  return domainSource ? deriveSkillLabel(domainSource) : cleaned
}

/** Case-, punctuation-, and whitespace-insensitive key for equivalent labels. */
export function skillLabelKey(value: string): string {
  return (
    value
      .normalize('NFKC')
      .toLowerCase()
      // Keep + and # so C#, C++, and a bare C remain distinct concrete skills.
      .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
      .trim()
  )
}

const labelAliases: Record<string, string> = {
  'data visualisation': 'data visualization',
  'visualisasi data': 'data visualization',
  'data visualisasi': 'data visualization',
  'e faktur': 'e faktur',
  'e bupot': 'e bupot',
  'accounting software': 'accounting software',
  'perangkat lunak akuntansi': 'accounting software',
}

function conceptKey(label: string): string {
  const key = skillLabelKey(label)
  return labelAliases[key] ?? key
}

function labelTokens(label: string): string[] {
  // Tokenize the original label, not the comparison key: the key strips symbols
  // such as # and +, which would make "C#" and "C++" look like a lone "c".
  return [
    ...label
      .normalize('NFKC')
      .toLowerCase()
      .matchAll(/[\p{L}\p{N}+#]+/gu),
  ].map((match) => match[0])
}

/** Words that only appear in sentence fragments, never in a skill name. */
const fragmentWords = new Set([
  'their',
  'its',
  'his',
  'her',
  'our',
  'practical',
  'implementation',
  'implementing',
  'applied',
])

/**
 * Reject generic nouns and fragments. A single generic noun such as "Angka" or
 * "Skala prioritas" is not an assessable skill; a domain phrase such as "Analisis
 * data" or "Perpajakan PPh 21" is.
 */
export function isAssessableLabel(label: string): boolean {
  const tokens = labelTokens(label)
  if (tokens.length === 0) return false
  if (tokens.some((token) => fragmentWords.has(token))) return false
  if (tokens.every((token) => actionOnlyTokens.has(token))) return false
  if (tokens.some((token) => isConcreteToken(token) || concreteSkillLexicon.has(token))) return true
  const meaningful = tokens.filter(
    (token) => token.length > 2 && !labelStopWords.has(token) && !genericSkillTokens.has(token),
  )
  if (meaningful.length === 0) return false
  // One lone generic-looking noun is not enough; require a domain phrase.
  if (tokens.length === 1 && meaningful.length === 1) return true
  return meaningful.length >= 1
}

/** Generic soft adjectives that must never become learning gaps by themselves. */
const genericTraitWords = new Set([
  'teliti',
  'telaten',
  'cermat',
  'tekun',
  'ulet',
  'sabar',
  'rapi',
  'ramah',
  'sopan',
  'jujur',
  'honest',
  'disiplin',
  'komunikatif',
  'komunikasi',
  'communication',
  'interpersonal',
  'teamwork',
  'team',
  'player',
  'collaborative',
  'kolaboratif',
  'proactive',
  'proaktif',
  'inisiatif',
  'initiative',
  'kreatif',
  'creative',
  'mandiri',
  'independent',
  'motivated',
  'motivasi',
  'ambitious',
  'loyal',
  'setia',
  'integritas',
  'integrity',
  'attitude',
  'personality',
  'detail',
  'oriented',
  'attention',
  'analitis',
  'analytical',
  'kritis',
  'critical',
  'thinking',
  'adaptif',
  'adaptable',
  'fleksibel',
  'flexible',
  'leadership',
  'kepemimpinan',
  'organizational',
  'multitasking',
  'multitask',
  'learner',
  'belajar',
])

/**
 * A label made only of soft-trait words. Used to reject invented soft-skill gaps
 * such as "Teliti" while keeping a concrete coordination skill that also names
 * a domain, such as "Koordinasi tim produksi".
 */
export function isGenericTraitLabel(label: string): boolean {
  const tokens = labelTokens(label)
  if (tokens.length === 0) return true
  return tokens.every((token) => genericTraitWords.has(token) || labelStopWords.has(token))
}

type ClauseClassification = {
  kind: RequirementCategory
  text: string
  note?: string
  reason?: string
}

function classifyClause(clause: string): ClauseClassification {
  if (educationPattern.test(clause))
    return { kind: 'experience', text: clause, reason: 'education or certification wording' }
  if (tenurePattern.test(clause)) {
    const concrete = extractConcreteSkill(clause)
    return concrete
      ? { kind: 'skill', text: concrete, note: clause }
      : { kind: 'experience', text: clause, reason: 'tenure or experience wording' }
  }
  if (
    personalityPattern.test(clause) ||
    workStylePattern.test(clause) ||
    availabilityPattern.test(clause)
  ) {
    const concrete = extractConcreteSkill(clause)
    return concrete
      ? { kind: 'skill', text: concrete }
      : { kind: 'other', text: clause, reason: 'work condition, trait, or preference wording' }
  }
  if (seniorityPattern.test(clause)) {
    const concrete = extractConcreteSkill(clause)
    return concrete
      ? { kind: 'skill', text: concrete, note: clause }
      : { kind: 'experience', text: clause, reason: 'seniority or experience wording' }
  }
  return { kind: 'skill', text: clause }
}

export type RequirementClassification = {
  kind: RequirementCategory
  text: string
  experienceNotes: string[]
  reason?: string
}

/**
 * Classify one requirement by clause. Education or certification in a clause is
 * decisive for that clause, so "S1 Akuntansi/Perpajakan" never leaks a study field
 * into scored skills. Other clauses are split so a personality, availability, or
 * tenure clause can be ignored while a concrete skill in another clause survives.
 */
export function classifyRequirementDetailed(value: string): RequirementClassification {
  const original = value.trim()
  const clauses = splitClauses(original)
  const classified = clauses.map(classifyClause)
  const skillClauses = classified.filter((clause) => clause.kind === 'skill')
  const experienceClauses = classified.filter((clause) => clause.kind === 'experience')

  if (skillClauses.length > 0) {
    return {
      kind: 'skill',
      text:
        skillClauses.length === classified.length
          ? original
          : skillClauses.map((clause) => clause.text).join(', '),
      experienceNotes: [
        ...experienceClauses.map((clause) => clause.text),
        ...classified.flatMap((clause) => (clause.note ? [clause.note] : [])),
      ],
      reason: experienceClauses.length > 0 ? 'mixed with non-skill wording' : undefined,
    }
  }
  if (experienceClauses.length > 0) {
    return {
      kind: 'experience',
      text: original,
      experienceNotes: [original],
      reason: 'education, certification, tenure, or seniority wording',
    }
  }
  return {
    kind: 'other',
    text: original,
    experienceNotes: [],
    reason: 'work condition, trait, or preference wording',
  }
}

/** Backward-compatible shape used by focused classifier tests. */
export function classifyRequirement(value: string): { kind: RequirementCategory; text: string } {
  const classification = classifyRequirementDetailed(value)
  return { kind: classification.kind, text: classification.text }
}

function excludedReasonFor(classification: ClauseClassification): string {
  if (classification.reason) return classification.reason
  return classification.kind === 'experience'
    ? 'education, certification, tenure, or seniority wording'
    : 'work condition, trait, or preference wording'
}

/**
 * Normalize every stored requirement into atomic skill concepts plus excluded
 * criteria and display notes. IDs stay traceable to the stored requirement: a
 * requirement that yields one concept keeps its original ID; a requirement that
 * yields several concepts gets `<id>#<n>`.
 */
export function normalizeJobRequirements(
  requirements: readonly SourceRequirement[],
): NormalizedJobRequirements {
  const concepts: SkillConcept[] = []
  const conceptByKey = new Map<string, SkillConcept>()
  const excluded: ExcludedCriterion[] = []
  const experienceNotes: string[] = []
  const sourceTraces: SourceRequirementTrace[] = []

  for (const requirement of requirements) {
    const original = requirement.text.trim()
    // Education and certification stay one whole display-only note even when
    // the sentence contains "or"/"atau": "Minimal S1 Teknik Informatika atau
    // setara" must not become two fragments.
    const clauses = educationPattern.test(original) ? [original] : splitClauses(original)
    const classifications = clauses.map((clause) => ({
      clause,
      classification: classifyClause(clause),
    }))

    const assessable: { clause: string; classification: ClauseClassification; label: string }[] = []
    const requirementExcluded: ExcludedCriterion[] = []
    for (const [index, entry] of classifications.entries()) {
      const { clause, classification } = entry
      if (connectorPrefixPattern.test(clause) || fragmentTailPattern.test(clause)) {
        requirementExcluded.push({
          text: clause,
          kind: 'other',
          reason: 'fragmented source text',
          sourceRequirementIds: [requirement.id],
        })
        continue
      }
      if (classification.kind !== 'skill') {
        requirementExcluded.push({
          text: classification.text,
          kind: classification.kind,
          reason: excludedReasonFor(classification),
          sourceRequirementIds: [requirement.id],
        })
        continue
      }
      const label = deriveSkillLabel(classification.text)
      if (!isAssessableLabel(label)) {
        requirementExcluded.push({
          text: clause,
          kind: 'other',
          reason: 'generic, non-assessable, or incomplete wording',
          sourceRequirementIds: [requirement.id],
        })
        continue
      }
      // A lone verb or connector-free fragment is not a clean skill concept.
      if (classification.text.trim().length < 2) {
        requirementExcluded.push({
          text: clause,
          kind: 'other',
          reason: 'fragmented source text',
          sourceRequirementIds: [requirement.id],
        })
        continue
      }
      assessable.push({ clause, classification, label })
      void index
    }

    const requirementConcepts: SkillConcept[] = []
    for (const [index, entry] of assessable.entries()) {
      const conceptId =
        assessable.length === 1 ? requirement.id : `${requirement.id}#${String(index + 1)}`
      const key = conceptKey(entry.label)
      const existing = conceptByKey.get(key)
      if (existing) {
        if (!existing.sourceRequirementIds.includes(requirement.id))
          existing.sourceRequirementIds.push(requirement.id)
        if (requirement.importance === 'required') existing.importance = 'required'
        requirementConcepts.push(existing)
        continue
      }
      const concept: SkillConcept = {
        id: conceptId,
        text: entry.classification.text.trim(),
        label: entry.label,
        importance: requirement.importance,
        sourceRequirementIds: [requirement.id],
        kind: 'skill',
      }
      conceptByKey.set(key, concept)
      concepts.push(concept)
      requirementConcepts.push(concept)
    }

    for (const criterion of requirementExcluded) {
      excluded.push(criterion)
      if (criterion.kind === 'experience' && !experienceNotes.includes(criterion.text))
        experienceNotes.push(criterion.text)
    }

    const hasSkill = requirementConcepts.length > 0
    const reclassified = requirement.kind === 'skill' && !hasSkill
    sourceTraces.push({
      id: requirement.id,
      text: original,
      kind: hasSkill
        ? 'skill'
        : requirementExcluded.some((criterion) => criterion.kind === 'experience')
          ? 'experience'
          : 'other',
      importance: requirement.importance,
      reclassified,
      ...(reclassified
        ? { reclassifyReason: requirementExcluded[0]?.reason ?? 'not an assessable skill' }
        : {}),
      conceptIds: [...new Set(requirementConcepts.map((concept) => concept.id))],
      ...(requirementExcluded.length > 0
        ? {
            excludedReason: [
              ...new Set(requirementExcluded.map((criterion) => criterion.reason)),
            ].join('; '),
          }
        : {}),
    })
  }

  return { concepts, excluded, experienceNotes, sourceTraces }
}

/**
 * Non-generic tokens that connect the candidate evidence to a job. Cross-domain
 * office tools are tracked separately so they cannot alone admit an unrelated
 * job when the target role is blank.
 */
function domainTokens(value: string): Set<string> {
  return new Set(
    labelTokens(value).filter(
      (token) =>
        token.length > 2 &&
        !labelStopWords.has(token) &&
        !genericSkillTokens.has(token) &&
        !/^\d+$/u.test(token),
    ),
  )
}

export type RelevanceJobText = {
  title: string
  descriptionText?: string
  requirements: readonly { text: string }[]
}

export type EvidenceRelevance = {
  relevant: boolean
  anchors: string[]
  titleAnchors: string[]
  crossDomainOnly: boolean
}

/**
 * Deterministic CV-to-role relevance gate for a blank target role. The model
 * screen can still remove a false positive, but it can no longer admit a job that
 * shares only seniority, a commercial function, an industry label such as FMCG,
 * or an office tool with the CV.
 *
 * A job is relevant when its title or posting body shares a strong
 * technical/domain anchor with the CV. Incidental tokens such as "sales",
 * "regional", "operations", and "FMCG" are never strong anchors by themselves.
 */
export function evidenceRelevanceForJob(
  job: RelevanceJobText,
  evidenceTexts: readonly string[],
): EvidenceRelevance {
  const evidence = domainTokens(evidenceTexts.join(' '))
  const titleTokens = domainTokens(job.title)
  const bodyTokens = domainTokens(
    [job.descriptionText ?? '', ...job.requirements.map((requirement) => requirement.text)].join(
      ' ',
    ),
  )

  const titleAnchors = [...titleTokens].filter((token) => evidence.has(token))
  const bodyAnchors = [...bodyTokens].filter((token) => evidence.has(token))
  const anchors = [...new Set([...titleAnchors, ...bodyAnchors])]
  const crossDomainOnly =
    anchors.length > 0 && anchors.every((token) => crossDomainAnchors.has(token))
  const isStrong = (token: string) =>
    !crossDomainAnchors.has(token) && !weakRelevanceTokens.has(token)
  const strongTitle = titleAnchors.filter(isStrong)
  const strongBody = bodyAnchors.filter(isStrong)
  // A single concrete domain or technical anchor is enough; commercial and
  // seniority words are filtered out above, so incidental overlap such as FMCG,
  // sales, or "management" cannot admit a job on its own.
  const relevant = strongTitle.length > 0 || strongBody.length > 0
  return { relevant, anchors, titleAnchors, crossDomainOnly }
}
