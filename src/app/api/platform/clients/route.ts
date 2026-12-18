import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { requireOperator } from '@/lib/platform/operator'
import { createAccessLink, listClients, parseNewClient } from '@/lib/platform/clients'
import { shopifyBaseConfig } from '@/lib/shopify/admin-api'

export async function GET() {
  try {
    await requireOperator()
    return NextResponse.json({ clients: await listClients(supabaseAdmin()) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * Create a client account and its owner, and return a one-time link
 * the operator sends to the owner to set a password. Works whatever the
 * signup mode: the email is provisioned first so the signup trigger
 * lets it through.
 */
export async function POST(request: Request) {
  try {
    const op = await requireOperator()
    const parsed = parseNewClient(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { name, ownerEmail, ownerName } = parsed.value
    const base = shopifyBaseConfig()
    if (!base) return NextResponse.json({ error: 'NEXT_PUBLIC_SITE_URL is not set' }, { status: 503 })

    const db = supabaseAdmin()
    const { data: taken } = await db.from('profiles').select('user_id').ilike('email', ownerEmail).limit(1)
    if (taken?.length) {
      return NextResponse.json({ error: 'A user with this email already exists' }, { status: 409 })
    }

    const { error: provErr } = await db
      .from('platform_provisioned_emails')
      .upsert({ email: ownerEmail, account_name: name, created_by: op.userId })
    if (provErr) return NextResponse.json({ error: provErr.message }, { status: 500 })

    const { data: created, error: createErr } = await db.auth.admin.createUser({
      email: ownerEmail,
      email_confirm: true,
      user_metadata: { full_name: ownerName },
    })
    if (createErr || !created.user) {
      return NextResponse.json({ error: createErr?.message ?? 'Could not create the user' }, { status: 502 })
    }

    // handle_new_user gave the owner a fresh account; name it.
    const { data: profile } = await db
      .from('profiles')
      .select('account_id')
      .eq('user_id', created.user.id)
      .maybeSingle()
    if (!profile?.account_id) {
      return NextResponse.json({ error: 'The account was not created' }, { status: 500 })
    }
    await db.from('accounts').update({ name }).eq('id', profile.account_id)

    let accessLink: string | null = null
    try {
      accessLink = await createAccessLink(db, ownerEmail, base.appUrl)
    } catch (err) {
      console.error('[platform] access link failed:', err)
    }
    return NextResponse.json({ account_id: profile.account_id, access_link: accessLink }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
