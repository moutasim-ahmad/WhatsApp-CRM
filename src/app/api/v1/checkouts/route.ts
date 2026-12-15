// ============================================================
// POST /api/v1/checkouts — report an abandoned checkout from any
// store platform (scope: checkouts:write). Idempotent on `id`: send it
// again whenever the cart changes; the first follow-up is pushed back
// while the shopper is still active. See src/lib/recovery/api-input.ts
// for the body.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { parseApiCheckout } from '@/lib/recovery/api-input';
import { upsertCheckout } from '@/lib/recovery/store';

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'checkouts:write');
    const body = await request.json().catch(() => null);
    const parsed = parseApiCheckout(body);
    if (!parsed.ok) return fail('bad_request', parsed.error, 400);

    const outcome = await upsertCheckout(ctx.supabase, {
      accountId: ctx.accountId,
      source: 'api',
      checkout: parsed.value,
    });

    const { data } = await ctx.supabase
      .from('abandoned_checkouts')
      .select('id, external_id, status, skip_reason, next_run_at, messages_sent')
      .eq('account_id', ctx.accountId)
      .eq('source', 'api')
      .eq('external_id', parsed.value.external_id)
      .maybeSingle();

    return ok({ outcome, checkout: data }, outcome === 'created' ? 201 : 200);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
