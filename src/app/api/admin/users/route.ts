// =============================================================================
// Admin API Routes - User Management
// =============================================================================
// These API routes handle admin operations like listing and managing users.
// All routes require admin or superadmin role.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from "next/server";
import {
  getAllUsers,
  getUserById,
  suspendUser,
  unsuspendUser,
  banUser,
  deleteUser,
  changeUserRole,
  logAdminAction
} from "@/lib/auth-service";
import { getKV } from "@/lib/cloudflare";
import { canManageRole, hasPermission, UserRole, UserStatus } from "@/types/auth";
import { verifySession } from "@/lib/session";

// Check admin permission using cookie-based auth with HMAC-signed tokens
async function checkAdminPermission(request: NextRequest, requiredPermission: string) {
  const token = request.cookies.get('auth-token')?.value;

  if (!token) {
    return {
      authorized: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    };
  }

  const payload = await verifySession(token);

  if (!payload) {
    return {
      authorized: false,
      error: NextResponse.json({ error: "Invalid or expired token" }, { status: 401 })
    };
  }

  // Check if user is admin or superadmin
  if (payload.role !== 'admin' && payload.role !== 'superadmin') {
    return {
      authorized: false,
      error: NextResponse.json({ error: "Forbidden - Admin access required" }, { status: 403 })
    };
  }

  return {
    authorized: true,
    userId: payload.id,
    userEmail: payload.email,
    userRole: payload.role as UserRole
  };
}

// -----------------------------------------------------------------------------
// GET /api/admin/users - List Users
// -----------------------------------------------------------------------------

export async function GET(request: NextRequest) {
  const auth = await checkAdminPermission(request, 'users:view_all');
  if (!auth.authorized) return auth.error;

  const { searchParams } = new URL(request.url);
  const page = parseInt(searchParams.get('page') || '1');
  const limit = parseInt(searchParams.get('limit') || '20');
  const search = searchParams.get('search') || undefined;
  const role = searchParams.get('role') as UserRole | undefined;
  const status = searchParams.get('status') as UserStatus | undefined;

  try {
    const kv = getKV();
    const result = await getAllUsers(kv, {
      page,
      limit,
      search,
      role: role && role !== 'all' as any ? role : undefined,
      status: status && status !== 'all' as any ? status : undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    console.error('Error fetching users:', error);
    return NextResponse.json(
      { error: "Failed to fetch users" },
      { status: 500 }
    );
  }
}

// -----------------------------------------------------------------------------
// POST /api/admin/users - Bulk Actions
// -----------------------------------------------------------------------------

export async function POST(request: NextRequest) {
  const auth = await checkAdminPermission(request, 'users:edit');
  if (!auth.authorized) return auth.error;

  try {
    const body = await request.json();
    const { action, userIds, reason, newRole } = body;
    const kv = getKV();

    if (action && userIds && Array.isArray(userIds)) {
      const results = [];

      // Fail fast on unknown actions before touching any user
      const validActions = ['suspend', 'unsuspend', 'ban', 'delete', 'change_role'];
      if (!validActions.includes(action)) {
        return NextResponse.json(
          { error: `Unknown action: ${action}` },
          { status: 400 }
        );
      }
      if (action === 'change_role' && !newRole) {
        return NextResponse.json(
          { error: "newRole required for change_role action" },
          { status: 400 }
        );
      }

      for (const userId of userIds) {
        // Enforce role hierarchy — an admin cannot act on users at or above their role
        const target = await getUserById(kv, userId);
        if (!target) {
          results.push({ userId, success: false, error: 'User not found' });
          continue;
        }
        if (!canManageRole(auth.userRole!, target.role)) {
          results.push({ userId, success: false, error: 'Forbidden: cannot manage this user' });
          continue;
        }

        let result;
        switch (action) {
          case 'suspend':
            result = await suspendUser(kv, userId, reason || 'Bulk action', auth.userId!);
            break;
          case 'unsuspend':
            result = await unsuspendUser(kv, userId);
            break;
          case 'ban':
            result = await banUser(kv, userId, reason || 'Bulk action', auth.userId!);
            break;
          case 'delete':
            result = await deleteUser(kv, userId);
            break;
          case 'change_role':
            result = await changeUserRole(kv, userId, newRole, auth.userId!);
            break;
        }

        results.push({ userId, ...result });
      }

      // Audit log the bulk action
      await logAdminAction(kv, {
        adminId: auth.userId!,
        adminEmail: auth.userEmail || '',
        action: `bulk_${action}`,
        targetType: 'user',
        targetId: userIds.join(','),
        details: { userIds, action, reason, newRole, results },
      }).catch(console.error);

      return NextResponse.json({ results });
    }

    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 }
    );
  } catch (error) {
    console.error('Error processing admin action:', error);
    return NextResponse.json(
      { error: "Failed to process action" },
      { status: 500 }
    );
  }
}
