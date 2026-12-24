import type { SupabaseClient } from "@supabase/supabase-js";

export type SupportAutoReplySettings = {
  enabled: boolean;
  replyText: string;
  delaySeconds: number;
  updatedAt: string | null;
};

type AutoReplySettingsRow = {
  id: boolean;
  enabled: boolean;
  reply_text: string;
  delay_seconds: number;
  updated_at: string | null;
};

const DEFAULT_AUTO_REPLY_TEXT = "您好，我们已收到您的消息，会尽快回复您。";
const DEFAULT_AUTO_REPLY_DELAY_SECONDS = 10;

function normalizeReplyText(value: string | null | undefined) {
  const next = (value || "").trim();
  return next || DEFAULT_AUTO_REPLY_TEXT;
}

async function ensureSettingsRow(supabase: SupabaseClient<any, any, any>) {
  const { data, error } = await supabase
    .from("support_auto_reply_settings")
    .select("id, enabled, reply_text, delay_seconds, updated_at")
    .eq("id", true)
    .maybeSingle<AutoReplySettingsRow>();

  if (error) {
    throw error;
  }

  if (data) {
    return data;
  }

  const { data: inserted, error: insertError } = await supabase
    .from("support_auto_reply_settings")
    .insert({
      id: true,
      enabled: false,
      reply_text: DEFAULT_AUTO_REPLY_TEXT,
      delay_seconds: DEFAULT_AUTO_REPLY_DELAY_SECONDS,
    })
    .select("id, enabled, reply_text, delay_seconds, updated_at")
    .single<AutoReplySettingsRow>();

  if (insertError) {
    throw insertError;
  }

  return inserted;
}

export async function getSupportAutoReplySettings(
  supabase: SupabaseClient<any, any, any>
): Promise<SupportAutoReplySettings> {
  const row = await ensureSettingsRow(supabase);

  return {
    enabled: !!row.enabled,
    replyText: normalizeReplyText(row.reply_text),
    delaySeconds:
      Number.isFinite(Number(row.delay_seconds)) && Number(row.delay_seconds) >= 0
        ? Math.min(300, Math.floor(Number(row.delay_seconds)))
        : DEFAULT_AUTO_REPLY_DELAY_SECONDS,
    updatedAt: row.updated_at || null,
  };
}

export async function processConversationAutoReply(
  supabase: SupabaseClient<any, any, any>,
  conversationId: string
) {
  const { data, error } = await supabase.rpc("support_process_auto_reply", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
  return data === true;
}
