// ============================================================
// Platform operator (the agency running this deployment).
//
// Operators are named in PLATFORM_ADMIN_EMAILS (comma-separated).
// Kept in env rather than a table on purpose: no database write, RLS
// slip or compromised client admin can promote someone to operator.
// Operator routes use the service-role client, so this check is the
// only thing between a signed-in user and every tenant's data — every
// /api/platform route must call requireOperator() first.
// ============================================================

import { createClient } from '@/lib/supabase/server'
import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'

export function operatorEmails(raw = process.env.PLATFORM_ADMIN_EMAILS): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes('@')),
  )
}

export function isOperatorEmail(email: string | null | undefined, raw?: string): boolean {
  if (!email) return false
  return operatorEmails(raw).has(email.trim().toLowerCase())
}

export interface OperatorContext {
  userId: string
  email: string
}

export async function requireOperator(): Promise<OperatorContext> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new UnauthorizedError()
  // An unconfirmed email could be anyone's: require confirmation too.
  if (!user.email || !user.email_confirmed_at || !isOperatorEmail(user.email)) {
    throw new ForbiddenError()
  }
  return { userId: user.id, email: user.email }
}

export async function isCurrentUserOperator(): Promise<boolean> {
  try {
    await requireOperator()
    return true
  } catch {
    return false
  }
}
