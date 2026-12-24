import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";

function normalizeLimit(raw: string | null, fallback: number, max: number) {
  const parsed = Number(raw || fallback);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(parsed), max);
}

export async function GET(request: NextRequest) {
  try {
    const adminCheck = await assertAdminAccess();

    if (!adminCheck.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: adminCheck.error,
        },
        { status: adminCheck.status }
      );
    }

    const conversationId = request.nextUrl.searchParams.get("conversationId")?.trim() || "";
    const shouldMarkRead = request.nextUrl.searchParams.get("markRead") === "1";
    const limit = normalizeLimit(request.nextUrl.searchParams.get("limit"), 100, 100);
    const beforeAt = request.nextUrl.searchParams.get("beforeAt")?.trim() || "";
    const beforeId = request.nextUrl.searchParams.get("beforeId")?.trim() || "";

    if (!conversationId) {
      return NextResponse.json(
        {
          ok: false,
          error: "conversationId is required.",
        },
        { status: 400 }
      );
    }

    const validTimestamp = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(beforeAt);
    const validMessageId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(beforeId);

    if ((beforeAt || beforeId) && (!validTimestamp || !validMessageId || !Number.isFinite(Date.parse(beforeAt)))) {
      return NextResponse.json(
        {
          ok: false,
          error: "A valid beforeAt and beforeId cursor is required.",
        },
        { status: 400 }
      );
    }

    const supabase = createAdminClient();

    const { data: conversation, error: conversationError } = await supabase
      .from("support_conversations")
      .select("id")
      .eq("id", conversationId)
      .maybeSingle();

    if (conversationError) {
      throw conversationError;
    }

    if (!conversation) {
      return NextResponse.json(
        {
          ok: false,
          error: "Conversation not found.",
        },
        { status: 404 }
      );
    }

    let messagesQuery = supabase
      .from("support_messages")
      .select("id, sender_role, body, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });

    if (beforeAt && beforeId) {
      messagesQuery = messagesQuery.or(
        `created_at.lt.${beforeAt},and(created_at.eq.${beforeAt},id.lt.${beforeId})`
      );
    }

    const { data: messages, error: messagesError } = await messagesQuery.limit(limit);

    if (messagesError) {
      throw messagesError;
    }

    if (shouldMarkRead) {
      const { error: markReadError } = await supabase.rpc("support_mark_admin_read", {
        p_conversation_id: conversationId,
      });

      if (markReadError) {
        throw markReadError;
      }
    }

    const nextMessages = [...(messages || [])].reverse();

    return NextResponse.json({
      ok: true,
      messages: nextMessages.map((item) => ({
        id: item.id,
        senderRole: item.sender_role,
        body: item.body,
        createdAt: item.created_at,
      })),
      hasMore: (messages || []).length >= limit,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Failed to load admin chat messages.",
      },
      { status: 500 }
    );
  }
}
