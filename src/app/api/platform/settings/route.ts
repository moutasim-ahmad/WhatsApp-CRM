import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireOperator } from '@/lib/platform/operator'

const MODES = new Set(['open', 'invite_only'])

export async function GET() {
  try {
    await requireOperator()
    const { data, error } = await supabaseAdmin().from('platform_settings').select('signup_mode').maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ signup_mode: data?.signup_mode ?? 'invite_only' })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    await requireOperator()
    const body = (await request.json().catch(() => null)) as { signup_mode?: unknown } | null
    const mode = body?.signup_mode
    if (typeof mode !== 'string' || !MODES.has(mode)) {
      return NextResponse.json({ error: 'signup_mode must be open or invite_only' }, { status: 400 })
    }
    const { error } = await supabaseAdmin()
      .from('platform_settings')
      .upsert({ id: true, signup_mode: mode, updated_at: new Date().toISOString() })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ signup_mode: mode })
  } catch (err) {
    return toErrorResponse(err)
  }
}
