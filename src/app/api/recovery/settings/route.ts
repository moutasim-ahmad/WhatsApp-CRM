import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { DEFAULT_SETTINGS, settingsFromRow, validateSettings } from '@/lib/recovery/settings'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { shopifyAvailableFor } from '@/lib/shopify/app-credentials'

/** Settings + whether this deployment can connect Shopify at all. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('checkout_recovery_settings')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({
      settings: data ? settingsFromRow(data) : DEFAULT_SETTINGS,
      shopify_configured: await shopifyAvailableFor(supabaseAdmin(), accountId),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** Replace the account's settings. Admin+; RLS enforces the same. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const body = await request.json().catch(() => null)
    const result = validateSettings(body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })

    const { error } = await supabase.from('checkout_recovery_settings').upsert(
      { account_id: accountId, ...result.value, updated_by: userId },
      { onConflict: 'account_id' },
    )
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ settings: result.value })
  } catch (err) {
    return toErrorResponse(err)
  }
}
