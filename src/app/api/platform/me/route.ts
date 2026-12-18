import { NextResponse } from 'next/server'
import { isCurrentUserOperator } from '@/lib/platform/operator'

/** Whether to show the operator console link. Not an auth check. */
export async function GET() {
  return NextResponse.json({ operator: await isCurrentUserOperator() })
}
