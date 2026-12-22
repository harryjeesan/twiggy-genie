import type { NextRequest } from 'next/server';
import { handleAuth } from '@/lib/account';

export const runtime = 'nodejs';

export function POST(request: NextRequest) {
  return handleAuth(request, 'signup');
}
