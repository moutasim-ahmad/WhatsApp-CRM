// ============================================================
// Checkout-recovery settings — types + validation. Pure, no I/O.
//
// One settings row per account (checkout_recovery_settings). The
// sequence is an ordered list of template sends, each with a delay
// measured from the moment the checkout was abandoned (cumulative,
// not relative to the previous step), so "1h, 24h, 72h" reads the way
// merchants think about it.
//
// Business-initiated WhatsApp messages outside a 24h customer window
// MUST be approved templates, so a step is always a template — there
// is deliberately no free-text step type.
// ============================================================

export interface RecoveryStep {
  /** Minutes after abandonment. Strictly increasing across steps. */
  delay_minutes: number
  template_name: string
  /** Meta language code, e.g. "en_US". */
  language: string
  /** Body parameters in {{1}}, {{2}}… order. Each may use variables. */
  params: string[]
  /** TEXT header {{1}} value, for templates whose header has a variable. */
  header_text?: string
  /**
   * Per-button values keyed by button index ("0", "1"…): the URL suffix
   * for a dynamic URL button (usually "{{checkout_path}}"), or a code
   * for a COPY_CODE button.
   */
  button_params?: Record<string, string>
}

export interface RecoverySettings {
  enabled: boolean
  require_marketing_consent: boolean
  min_cart_value: number
  /** Digits only, e.g. "44". Used when a checkout phone lacks a "+". */
  default_country_code: string | null
  steps: RecoveryStep[]
}

export const MAX_STEPS = 5
export const MIN_DELAY_MINUTES = 15
export const MAX_DELAY_MINUTES = 30 * 24 * 60
export const MAX_PARAMS = 20
export const MAX_PARAM_LENGTH = 1000

export const DEFAULT_SETTINGS: RecoverySettings = {
  enabled: false,
  require_marketing_consent: true,
  min_cart_value: 0,
  default_country_code: null,
  steps: [],
}

/** Meta template names: lowercase letters, digits, underscores. */
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,512}$/
/** Meta language codes: "en", "en_US", "pt_BR", "zh_Hant_HK"… */
const LANGUAGE_RE = /^[a-z]{2,3}(_[A-Za-z]{2,4}){0,2}$/

export type ValidationResult =
  | { ok: true; value: RecoverySettings }
  | { ok: false; error: string }

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function validateStep(raw: unknown, index: number): RecoveryStep | string {
  const label = `Step ${index + 1}`
  if (!isObject(raw)) return `${label}: must be an object`

  const delay = raw.delay_minutes
  if (typeof delay !== 'number' || !Number.isInteger(delay)) {
    return `${label}: delay_minutes must be a whole number`
  }
  if (delay < MIN_DELAY_MINUTES || delay > MAX_DELAY_MINUTES) {
    return `${label}: delay must be between ${MIN_DELAY_MINUTES} minutes and 30 days`
  }

  const name = typeof raw.template_name === 'string' ? raw.template_name.trim() : ''
  if (!TEMPLATE_NAME_RE.test(name)) {
    return `${label}: choose an approved template`
  }

  const language = typeof raw.language === 'string' ? raw.language.trim() : ''
  if (!LANGUAGE_RE.test(language)) {
    return `${label}: language must be a Meta language code such as en_US`
  }

  const paramsRaw = raw.params ?? []
  if (!Array.isArray(paramsRaw)) return `${label}: params must be a list`
  if (paramsRaw.length > MAX_PARAMS) return `${label}: at most ${MAX_PARAMS} parameters`
  const params: string[] = []
  for (const p of paramsRaw) {
    if (typeof p !== 'string') return `${label}: every parameter must be text`
    if (!p.trim()) return `${label}: parameters cannot be empty (Meta rejects blank values)`
    if (p.length > MAX_PARAM_LENGTH) return `${label}: a parameter is too long`
    params.push(p)
  }

  const out: RecoveryStep = { delay_minutes: delay, template_name: name, language, params }

  if (raw.header_text !== undefined && raw.header_text !== null && raw.header_text !== '') {
    if (typeof raw.header_text !== 'string' || !raw.header_text.trim()) {
      return `${label}: header value must be text`
    }
    if (raw.header_text.length > MAX_PARAM_LENGTH) return `${label}: header value is too long`
    out.header_text = raw.header_text
  }

  if (raw.button_params !== undefined && raw.button_params !== null) {
    if (!isObject(raw.button_params)) return `${label}: button values must be an object`
    const buttons: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw.button_params)) {
      if (!/^[0-9]$/.test(k)) return `${label}: button index must be 0-9`
      if (typeof v !== 'string') return `${label}: button values must be text`
      if (!v.trim()) continue
      if (v.length > MAX_PARAM_LENGTH) return `${label}: a button value is too long`
      buttons[k] = v
    }
    if (Object.keys(buttons).length) out.button_params = buttons
  }

  return out
}

export function validateSettings(raw: unknown): ValidationResult {
  if (!isObject(raw)) return { ok: false, error: 'Settings must be an object' }

  const enabled = raw.enabled === true
  const require_marketing_consent = raw.require_marketing_consent !== false

  const minRaw = raw.min_cart_value ?? 0
  const min_cart_value = typeof minRaw === 'number' ? minRaw : Number(minRaw)
  if (!Number.isFinite(min_cart_value) || min_cart_value < 0 || min_cart_value > 1e9) {
    return { ok: false, error: 'Minimum cart value must be a positive number' }
  }

  let default_country_code: string | null = null
  if (raw.default_country_code != null && raw.default_country_code !== '') {
    const cc = String(raw.default_country_code).replace(/^\+/, '').trim()
    if (!/^[1-9][0-9]{0,3}$/.test(cc)) {
      return { ok: false, error: 'Default country code must be digits, e.g. 44' }
    }
    default_country_code = cc
  }

  const stepsRaw = raw.steps ?? []
  if (!Array.isArray(stepsRaw)) return { ok: false, error: 'steps must be a list' }
  if (stepsRaw.length > MAX_STEPS) {
    return { ok: false, error: `At most ${MAX_STEPS} follow-ups` }
  }
  const steps: RecoveryStep[] = []
  for (let i = 0; i < stepsRaw.length; i++) {
    const s = validateStep(stepsRaw[i], i)
    if (typeof s === 'string') return { ok: false, error: s }
    if (i > 0 && s.delay_minutes <= steps[i - 1].delay_minutes) {
      return {
        ok: false,
        error: `Step ${i + 1}: must be scheduled later than step ${i}`,
      }
    }
    steps.push(s)
  }

  if (enabled && steps.length === 0) {
    return { ok: false, error: 'Add at least one follow-up before enabling recovery' }
  }

  return {
    ok: true,
    value: { enabled, require_marketing_consent, min_cart_value, default_country_code, steps },
  }
}

/**
 * Read a stored row back into settings. Never throws: a row that no
 * longer validates (hand-edited in SQL, older shape) yields recovery
 * switched off rather than a cron crash.
 */
export function settingsFromRow(row: Record<string, unknown> | null | undefined): RecoverySettings {
  if (!row) return DEFAULT_SETTINGS
  const result = validateSettings({
    ...row,
    min_cart_value: row.min_cart_value == null ? 0 : Number(row.min_cart_value),
  })
  if (result.ok) return result.value
  return { ...DEFAULT_SETTINGS, enabled: false }
}
