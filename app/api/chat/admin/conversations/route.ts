import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";

type ConversationRow = {
  id: string;
  guest_session_id: string;
  user_email: string | null;
  user_name: string | null;
  source_path: string | null;
  latest_source_path: string | null;
  status: "open" | "closed";
  last_message_preview: string | null;
  last_message_at: string;
  admin_unread_count: number;
  user_unread_count: number;
  created_at: string;
  updated_at: string;
};

export async function GET(request: NextRequest) {
  const admin = await assertAdminAccess();
  if (!admin.ok) return NextResponse.json({ ok: false, error: admin.error }, { status: admin.status });
  const params = request.nextUrl.searchParams;
  const limit = Number(params.get("limit") || 20);
  const offset = Number(params.get("offset") || 0);
  const filter = params.get("filter") || "all";
  const query = (params.get("q") || "").trim();
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 ||
      !["all", "unread", "closed"].includes(filter) || query.length > 200) {
    return NextResponse.json({ ok: false, error: "会话筛选参数无效。" }, { status: 400 });
  }
  try {
    const { data, error } = await createAdminClient().rpc("support_admin_inbox", {
      p_query: query, p_filter: filter, p_offset: offset, p_limit: limit,
    });
    if (error) throw error;
    const rows = (data?.conversations || []) as ConversationRow[];
    return NextResponse.json({
      ok: true, total: data?.total || 0, stats: data?.stats, hasMore: offset + rows.length < (data?.total || 0),
      conversations: rows.map(item => ({
        id: item.id, guestSessionId: item.guest_session_id, userEmail: item.user_email, userName: item.user_name,
        sourcePath: item.latest_source_path || item.source_path, status: item.status,
        lastMessagePreview: item.last_message_preview, lastMessageAt: item.last_message_at,
        adminUnreadCount: item.admin_unread_count, userUnreadCount: item.user_unread_count,
        createdAt: item.created_at, updatedAt: item.updated_at,
      })),
    });
  } catch {
    return NextResponse.json({ ok: false, error: "会话列表加载失败，请稍后重试。" }, { status: 500 });
  }
}
