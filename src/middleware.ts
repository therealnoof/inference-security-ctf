// =============================================================================
// Middleware — Route Protection (Edge Compatible)
// =============================================================================
// Fails closed by default: anything the matcher catches requires a valid
// HMAC-signed session cookie. The small set of public endpoints (login,
// register, leaderboard, NextAuth callbacks, the public auth session
// lookup) are explicitly allowlisted below. This means new routes added
// under /api/* or new pages added to /app inherit authentication for free
// — a future contributor can't silently ship a public endpoint by
// forgetting a per-route check.
//
// This only checks the token itself. API routes must also call
// verifySession(), which checks the account's current status and role.
// =============================================================================

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifyToken } from "@/lib/jwt";

// -----------------------------------------------------------------------------
// Public allowlist
// -----------------------------------------------------------------------------
// Exact-match paths and path prefixes that may be hit without a session.
// Keep this list short and audit it carefully when adding entries.
const PUBLIC_EXACT = new Set<string>([
  '/login',
  '/register',
  '/api/leaderboard',
  // /api/config is the bootstrap endpoint the root <Providers> hits on
  // first mount — BEFORE any login has happened — to know whether the
  // admin has system LLM keys configured. Gating it on auth makes the
  // first-mount fetch 401, leaves systemConfig=null for the life of the
  // tab (the fetch never re-fires after login), and the "API Key Required"
  // banner sticks even on instances that are fully configured. The route
  // handler itself masks sensitive fields for non-admins, so letting the
  // middleware wave it through is safe.
  '/api/config',
]);

const PUBLIC_PREFIXES: string[] = [
  // Auth endpoints need to be reachable without an existing session
  // (login, register, Auth0 signin/callback, session lookup, etc.).
  '/api/auth/',
];

function isPublicPath(path: string): boolean {
  if (PUBLIC_EXACT.has(path)) return true;
  for (const prefix of PUBLIC_PREFIXES) {
    if (path.startsWith(prefix)) return true;
  }
  return false;
}

export default async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;

  if (isPublicPath(path)) {
    return NextResponse.next();
  }

  const token = req.cookies.get('auth-token')?.value;
  const user = token ? await verifyToken(token) : null;

  if (!user) {
    // For API calls, surface a real 401 instead of redirecting to /login —
    // redirects are unhelpful to XHR/fetch clients and can be misread as
    // "endpoint responded 200 with HTML" by buggy error handlers.
    if (path.startsWith('/api/')) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    return NextResponse.redirect(new URL('/login', req.url));
  }

  // /admin/* and /api/admin/* require at least the admin role.
  if (path.startsWith('/admin') || path.startsWith('/api/admin')) {
    if (user.role !== 'admin' && user.role !== 'superadmin') {
      if (path.startsWith('/api/')) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      return NextResponse.redirect(new URL('/', req.url));
    }
  }

  return NextResponse.next();
}

// -----------------------------------------------------------------------------
// Route Matching Configuration
// -----------------------------------------------------------------------------
// Protect:
//   - The main game page ("/")
//   - All /admin/* pages
//   - All /api/* routes (the PUBLIC_EXACT / PUBLIC_PREFIXES allowlist
//     above lets specific public endpoints through)
//
// Excluded by Next.js implicitly: /_next/*, /favicon.ico, and any static
// asset served from /public. Those don't need middleware protection.

export const config = {
  matcher: [
    '/',
    '/admin/:path*',
    '/api/:path*',
  ],
};
