import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireOperator } from '@/lib/platform/operator'
import { normalizeShopDomain } from '@/lib/shopify/shop-domain'
import { encrypt } from '@/lib/whatsapp/encryption'

/**
 * Register a custom-distribution Shopify app for one of this client's
 * stores (the bridge for stores that must go live before the public
 * app is approved). The secret is encrypted and never returned.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const op = await requireOperator()
    const { id } = await params
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const shop = normalizeShopDomain(typeof body?.shop_domain === 'string' ? body.shop_domain : null)
    const clientId = typeof body?.client_id === 'string' ? body.client_id.trim() : ''
    const clientSecret = typeof body?.client_secret === 'string' ? body.client_secret.trim() : ''
    if (!shop) return NextResponse.json({ error: 'Enter the store as my-store.myshopify.com' }, { status: 400 })
    if (!clientId || clientId.length > 255 || !clientSecret || clientSecret.length > 512) {
      return NextResponse.json({ error: 'Client id and client secret are required' }, { status: 400 })
    }

    const db = supabaseAdmin()
    const { data: account } = await db.from('accounts').select('id').eq('id', id).maybeSingle()
    if (!account) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

    const { data: store } = await db
      .from('shopify_stores')
      .select('account_id, status')
      .eq('shop_domain', shop)
      .maybeSingle()
    if (store && store.status === 'active' && store.account_id !== id) {
      return NextResponse.json({ error: 'That store is connected to another client' }, { status: 409 })
    }

    const { error } = await db.from('shopify_app_credentials').upsert({
      shop_domain: shop,
      account_id: id,
      client_id: clientId,
      client_secret: encrypt(clientSecret),
      created_by: op.userId,
      updated_at: new Date().toISOString(),
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ shop_domain: shop })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** Remove a per-store app. Refused while the store is connected with it. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireOperator()
    const { id } = await params
    const shop = normalizeShopDomain(new URL(request.url).searchParams.get('shop'))
    if (!shop) return NextResponse.json({ error: 'shop is required' }, { status: 400 })
    const db = supabaseAdmin()
    const { data: store } = await db
      .from('shopify_stores')
      .select('status')
      .eq('shop_domain', shop)
      .eq('account_id', id)
      .maybeSingle()
    if (store?.status === 'active') {
      // Its webhooks are signed with this app's secret; deleting it
      // would make every event (privacy ones included) fail to verify.
      return NextResponse.json({ error: 'Disconnect the store first' }, { status: 409 })
    }
    const { error } = await db.from('shopify_app_credentials').delete().eq('shop_domain', shop).eq('account_id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
