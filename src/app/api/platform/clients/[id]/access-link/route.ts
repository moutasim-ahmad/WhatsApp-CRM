import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireOperator } from '@/lib/platform/operator'
import { createAccessLink } from '@/lib/platform/clients'
import { shopifyBaseConfig } from '@/lib/shopify/admin-api'

/** A fresh set-password link for the client's owner. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireOperator()
    const { id } = await params
    const base = shopifyBaseConfig()
    if (!base) return NextResponse.json({ error: 'NEXT_PUBLIC_SITE_URL is not set' }, { status: 503 })
    const db = supabaseAdmin()
    const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', id).maybeSingle()
    if (!account) return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    const { data: owner } = await db
      .from('profiles')
      .select('email')
      .eq('user_id', account.owner_user_id)
      .maybeSingle()
    if (!owner?.email) return NextResponse.json({ error: 'Owner has no email' }, { status: 404 })
    const link = await createAccessLink(db, owner.email as string, base.appUrl)
    return NextResponse.json({ access_link: link })
  } catch (err) {
    return toErrorResponse(err)
  }
}
