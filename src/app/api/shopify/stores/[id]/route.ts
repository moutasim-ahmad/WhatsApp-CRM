import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'

/**
 * Disconnect a store from the CRM: forget the token and stop pending
 * follow-ups. The app stays installed in Shopify until the merchant
 * removes it there (Shopify then sends app/uninstalled).
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireRole('admin')
    const { id } = await params
    const db = supabaseAdmin()
    const { data, error } = await db
      .from('shopify_stores')
      .update({ status: 'uninstalled', access_token: null, uninstalled_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data?.length) return NextResponse.json({ error: 'Store not found' }, { status: 404 })

    await db
      .from('abandoned_checkouts')
      .update({ status: 'skipped', skip_reason: 'store_disconnected', next_run_at: null })
      .eq('account_id', ctx.accountId)
      .eq('store_id', id)
      .in('status', ['pending', 'contacted'])

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
