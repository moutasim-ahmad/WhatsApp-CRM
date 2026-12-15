// ============================================================
// POST /api/v1/checkouts/{id}/complete — the cart became an order
// (scope: checkouts:write). Stops any remaining follow-ups and records
// the order for recovered-revenue reporting.
//
//   { "order_id": "1042", "total": 59.90 }   both optional
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { markRecovered } from '@/lib/recovery/store';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireApiKey(request, 'checkouts:write');
    const { id } = await params;
    const externalId = decodeURIComponent(id).trim().slice(0, 200);
    if (!externalId) return fail('bad_request', "checkout id is required", 400);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown> | null;
    const total = body?.total === undefined ? null : Number(body.total);
    if (total !== null && (!Number.isFinite(total) || total < 0)) {
      return fail('bad_request', "'total' must be a positive number", 400);
    }
    const orderId =
      typeof body?.order_id === 'string' || typeof body?.order_id === 'number'
        ? String(body.order_id)
        : null;

    const recovered = await markRecovered(ctx.supabase, {
      accountId: ctx.accountId,
      source: 'api',
      externalId,
      orderId,
      amount: total,
    });
    return ok({ recovered });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
