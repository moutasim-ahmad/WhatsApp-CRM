// ============================================================
// Which send-time values a template needs. Pure.
//
// Drives the sequence editor: it shows exactly one input per body
// variable, one for a variable TEXT header, and one per dynamic URL /
// COPY_CODE button, so a merchant can't save a step that Meta will
// reject for a missing parameter.
// ============================================================

import type { MessageTemplate, TemplateButton } from '@/types'
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators'

export interface TemplateSlots {
  /** Body variable names in send order ("1", "2"… or named). */
  body: string[]
  headerVariable: boolean
  /** Button indexes needing a value, with their kind. */
  buttons: { index: number; kind: 'url' | 'copy_code'; label: string; url?: string }[]
}

export function templateSlots(
  t: Pick<MessageTemplate, 'body_text' | 'header_type' | 'header_content' | 'buttons'>,
): TemplateSlots {
  const body = extractTemplateVariables(t.body_text ?? '')
  const headerVariable =
    t.header_type === 'text' && extractTemplateVariables(t.header_content ?? '').length > 0
  const buttons: TemplateSlots['buttons'] = []
  ;((t.buttons ?? []) as TemplateButton[]).forEach((b, index) => {
    if (b.type === 'URL' && /\{\{\s*1\s*\}\}/.test(b.url)) {
      buttons.push({ index, kind: 'url', label: b.text, url: b.url })
    } else if (b.type === 'COPY_CODE') {
      buttons.push({ index, kind: 'copy_code', label: b.text })
    }
  })
  return { body, headerVariable, buttons }
}

/** Sensible defaults for a freshly chosen template. */
export function defaultStepValues(slots: TemplateSlots): {
  params: string[]
  header_text?: string
  button_params?: Record<string, string>
} {
  const guesses = ['{{first_name|there}}', '{{items}}', '{{total}}', '{{checkout_url}}']
  const params = slots.body.map((_, i) =>
    i === slots.body.length - 1 && slots.buttons.every((b) => b.kind !== 'url')
      ? '{{checkout_url}}'
      : (guesses[i] ?? '{{store_name}}'),
  )
  const out: ReturnType<typeof defaultStepValues> = { params }
  if (slots.headerVariable) out.header_text = '{{store_name}}'
  const buttons: Record<string, string> = {}
  for (const b of slots.buttons) {
    if (b.kind === 'url') buttons[String(b.index)] = '{{checkout_path}}'
  }
  if (Object.keys(buttons).length) out.button_params = buttons
  return out
}
