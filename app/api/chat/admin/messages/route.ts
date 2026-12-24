import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertAdminAccess } from "@/lib/chat/assertAdminAccess";
import { readSupportMessageCursor, supportMessageBeforeFilter } from "@/lib/chat/messageCursor";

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
    const cursorResult = readSupportMessageCursor(request.nextUrl.searchParams);

    if (!conversationId) {
      return NextResponse.json(
        {
          ok: false,
          error: "conversationId is required.",
        },
        { status: 400 }
      );
    }

    if (!cursorResult.ok) {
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

    if (cursorResult.cursor) {
      messagesQuery = messagesQuery.or(supportMessageBeforeFilter(cursorResult.cursor));
    }

    const { data: messages, error: messagesError } = await messagesQuery.limit(limit + 1);

    if (messagesError) {
      throw messagesError;
    }

    const hasMore = (messages || []).length > limit;
    const nextMessages = (messages || []).slice(0, limit).reverse();

    let unreadCount: number | undefined;
    const newest = nextMessages[nextMessages.length - 1];
    if (shouldMarkRead && !cursorResult.cursor && newest) {
      const { data, error } = await supabase.rpc("support_mark_read_through", {
        p_conversation_id: conversationId, p_message_id: newest.id, p_reader: "admin",
      });
      if (error) throw error;
      unreadCount = Number(data);
    }

    return NextResponse.json({
      ok: true,
      messages: nextMessages.map((item) => ({
        id: item.id,
        senderRole: item.sender_role,
        body: item.body,
        createdAt: item.created_at,
      })),
      hasMore,
      unreadCount,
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
