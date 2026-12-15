import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { processDueCheckouts } from '@/lib/recovery/runner'

/**
 * Send due abandoned-checkout follow-ups. Hit it on a schedule (every
 * 5 minutes is plenty) with the same `x-cron-secret` header the
 * automations cron uses (`AUTOMATION_CRON_SECRET`).
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const want = Buffer.from(expected)
  if (supplied.length !== want.length || !timingSafeEqual(supplied, want)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const summary = await processDueCheckouts(supabaseAdmin(), { limit: 50 })
    return NextResponse.json(summary)
  } catch (err) {
    console.error('[recovery cron] failed:', err)
    return NextResponse.json({ error: 'recovery pass failed' }, { status: 500 })
  }
}
