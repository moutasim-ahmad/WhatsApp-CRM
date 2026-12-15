import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/** Last-30-day recovery tiles for the caller's account (RLS-scoped RPC). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase.rpc('checkout_recovery_stats', {
      p_account_id: accountId,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ stats: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}
