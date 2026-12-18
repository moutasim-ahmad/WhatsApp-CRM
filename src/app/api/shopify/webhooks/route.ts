import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveShopifyApp } from '@/lib/shopify/app-credentials'
import { mapShopifyCheckout, mapShopifyOrder } from '@/lib/shopify/payloads'
import { isValidShopDomain, verifyWebhookHmac } from '@/lib/shopify/security'
import { markRecovered, upsertCheckout } from '@/lib/recovery/store'
import { normalizeRecoveryPhone } from '@/lib/recovery/checkout'

/**
 * Single endpoint for every Shopify topic, including the three
 * mandatory privacy webhooks configured in the app settings.
 *
 * Shopify retries non-2xx responses for 48h, so: 401 on a bad
 * signature (never retried into success), 200 for anything we
 * understood or deliberately ignore, 500 only for a transient failure
 * we want Shopify to retry.
 */
export async function POST(request: Request) {
  // The HMAC is over the exact bytes — read raw before parsing.
  const raw = await request.text()
  const topic = (request.headers.get('x-shopify-topic') ?? '').toLowerCase()
  const shop = (request.headers.get('x-shopify-shop-domain') ?? '').toLowerCase()

  const db = supabaseAdmin()

  // Each client store may be on its own custom app, so the secret is
  // chosen by the (not yet trusted) shop header. Choosing it buys an
  // attacker nothing: the signature must still match that secret.
  let app
  try {
    app = await resolveShopifyApp(db, isValidShopDomain(shop) ? shop : null)
  } catch (err) {
    console.error('[shopify webhook] app lookup failed:', err)
    return NextResponse.json({ error: 'temporarily unavailable' }, { status: 500 })
  }
  if (!app) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  if (!verifyWebhookHmac(raw, request.headers.get('x-shopify-hmac-sha256'), app.cfg.apiSecret)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  if (!isValidShopDomain(shop)) return NextResponse.json({ ok: true, ignored: 'shop' })

  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return NextResponse.json({ ok: true, ignored: 'body' })
  }

  try {
    // Privacy topics are answered even for shops we no longer hold.
    if (topic === 'shop/redact') {
      await redactShop(db, shop)
      return NextResponse.json({ ok: true })
    }

    const { data: store } = await db
      .from('shopify_stores')
      .select('id, account_id, status')
      .eq('shop_domain', shop)
      .maybeSingle()

    if (topic === 'customers/redact') {
      if (store) await redactCustomer(db, store.account_id as string, payload)
      return NextResponse.json({ ok: true })
    }
    if (topic === 'customers/data_request') {
      // We hold only checkout rows (name, email, phone, cart). The
      // merchant can export them from the Recovery page; Shopify only
      // needs the 200 acknowledgement here.
      console.info('[shopify] data request received for', shop)
      return NextResponse.json({ ok: true })
    }

    if (!store || store.status !== 'active') {
      return NextResponse.json({ ok: true, ignored: 'store not connected' })
    }
    const accountId = store.account_id as string

    switch (topic) {
      case 'checkouts/create':
      case 'checkouts/update': {
        const checkout = mapShopifyCheckout(payload)
        if (!checkout) return NextResponse.json({ ok: true, ignored: 'payload' })
        const outcome = await upsertCheckout(db, {
          accountId,
          source: 'shopify',
          storeId: store.id as string,
          checkout,
        })
        return NextResponse.json({ ok: true, outcome })
      }
      case 'orders/create': {
        const order = mapShopifyOrder(payload)
        if (!order?.checkout_token) return NextResponse.json({ ok: true, ignored: 'no checkout' })
        const recovered = await markRecovered(db, {
          accountId,
          source: 'shopify',
          externalId: order.checkout_token,
          orderId: order.order_id,
          amount: order.total_price,
        })
        return NextResponse.json({ ok: true, recovered })
      }
      case 'app/uninstalled': {
        await db
          .from('shopify_stores')
          .update({ status: 'uninstalled', access_token: null, uninstalled_at: new Date().toISOString() })
          .eq('id', store.id)
        // Stop follow-ups for this shop: the merchant removed us.
        await db
          .from('abandoned_checkouts')
          .update({ status: 'skipped', skip_reason: 'store_uninstalled', next_run_at: null })
          .eq('account_id', accountId)
          .eq('store_id', store.id)
          .in('status', ['pending', 'contacted'])
        return NextResponse.json({ ok: true })
      }
      default:
        return NextResponse.json({ ok: true, ignored: 'topic' })
    }
  } catch (err) {
    console.error('[shopify webhook] failed:', topic, shop, err)
    return NextResponse.json({ error: 'temporary failure' }, { status: 500 })
  }
}

async function redactShop(db: SupabaseClient, shop: string) {
  const { data: store } = await db
    .from('shopify_stores')
    .select('id, account_id')
    .eq('shop_domain', shop)
    .maybeSingle()
  if (!store) return
  await db
    .from('abandoned_checkouts')
    .delete()
    .eq('account_id', store.account_id)
    .eq('store_id', store.id)
  await db.from('shopify_stores').delete().eq('id', store.id)
}

async function redactCustomer(db: SupabaseClient, accountId: string, payload: unknown) {
  const customer = (payload as { customer?: { email?: string; phone?: string } })?.customer ?? {}
  const email = customer.email?.trim().toLowerCase()
  const digits = normalizeRecoveryPhone(customer.phone ?? null, null)
  if (email) {
    await db
      .from('abandoned_checkouts')
      .delete()
      .eq('account_id', accountId)
      .eq('source', 'shopify')
      .ilike('email', email)
  }
  if (digits) {
    await db
      .from('abandoned_checkouts')
      .delete()
      .eq('account_id', accountId)
      .eq('source', 'shopify')
      .eq('phone', `+${digits}`)
  }
}
