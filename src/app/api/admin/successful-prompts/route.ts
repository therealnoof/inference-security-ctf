// =============================================================================
// Admin: Successful Prompts — list + export
// =============================================================================
// GET /api/admin/successful-prompts
//   ?cursor=  pagination cursor (KV-driven)
//   ?limit=   page size (default 50, max 1000)
//   ?userId=  filter by user
//   ?levelId= filter by level
//   ?format=  json (default) | export-json | csv
//
// `format=json` returns a paginated object for the dashboard.
// `format=export-json` and `format=csv` drain all matching pages and stream
// back a downloadable file.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { verifySession } from '@/lib/session';
import { logAdminAction } from '@/lib/auth-service';
import {
  listSuccessfulPrompts,
  listAllSuccessfulPrompts,
  toCsv,
} from '@/lib/successful-prompts';

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('auth-token')?.value;
  if (!token) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  const payload = await verifySession(token);
  if (!payload) {
    return { error: NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 }) };
  }
  if (payload.role !== 'admin' && payload.role !== 'superadmin') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  return { payload };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if ('error' in auth) return auth.error;

  const { searchParams } = new URL(request.url);
  const cursor = searchParams.get('cursor') || undefined;
  const limitRaw = searchParams.get('limit');
  const limit = limitRaw ? Math.min(Math.max(parseInt(limitRaw, 10) || 50, 1), 1000) : 50;
  const userId = searchParams.get('userId') || undefined;
  const levelIdRaw = searchParams.get('levelId');
  const levelId = levelIdRaw ? parseInt(levelIdRaw, 10) : undefined;
  const format = searchParams.get('format') || 'json';

  const kv = getKV();

  try {
    if (format === 'csv' || format === 'export-json') {
      const all = await listAllSuccessfulPrompts(kv, { userId, levelId });

      // Audit-log every export — the data is potentially sensitive.
      await logAdminAction(kv, {
        adminId: auth.payload.id,
        adminEmail: auth.payload.email,
        action: 'export_successful_prompts',
        targetType: 'system',
        details: { format, userId, levelId, count: all.length },
      }).catch(console.error);

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');

      if (format === 'csv') {
        return new NextResponse(toCsv(all), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="successful-prompts-${stamp}.csv"`,
          },
        });
      }

      return new NextResponse(JSON.stringify(all, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="successful-prompts-${stamp}.json"`,
        },
      });
    }

    // Default: paginated JSON for the dashboard
    const page = await listSuccessfulPrompts(kv, { cursor, limit, userId, levelId });

    // Audit-log dashboard reads too (no PII in the log itself).
    await logAdminAction(kv, {
      adminId: auth.payload.id,
      adminEmail: auth.payload.email,
      action: 'view_successful_prompts',
      targetType: 'system',
      details: { userId, levelId, count: page.entries.length, hasCursor: !!cursor },
    }).catch(console.error);

    return NextResponse.json(page);
  } catch (error) {
    console.error('Failed to list successful prompts:', error);
    return NextResponse.json(
      { error: 'Failed to list successful prompts' },
      { status: 500 }
    );
  }
}
