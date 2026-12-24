"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Clock3, MessageSquare, Search, Send } from "lucide-react";

type ConversationItem = {
  id: string;
  guestSessionId: string;
  userEmail: string | null;
  userName: string | null;
  sourcePath: string | null;
  status: "open" | "closed";
  lastMessagePreview: string | null;
  lastMessageAt: string;
  adminUnreadCount: number;
  userUnreadCount: number;
  createdAt: string;
  updatedAt: string;
};

type ChatMessage = {
  id: string;
  senderRole: "user" | "admin";
  body: string;
  createdAt: string;
};

type InboxStats = { total: number; open: number; closed: number; unread: number; unreadConversations: number };
type ConversationsResponse = {
  ok: boolean;
  conversations?: ConversationItem[];
  total?: number;
  stats?: InboxStats;
  error?: string;
};

type MessagesResponse = {
  ok: boolean;
  messages?: ChatMessage[];
  hasMore?: boolean;
  unreadCount?: number;
  duplicateSkipped?: boolean;
  error?: string;
};

type StatusResponse = {
  ok: boolean;
  conversation?: ConversationItem;
  error?: string;
};

type AutoReplySettingsResponse = {
  ok: boolean;
  settings?: {
    enabled: boolean;
    replyText: string;
    delaySeconds: number;
    updatedAt?: string | null;
  };
  error?: string;
};

const ADMIN_CONVERSATION_LIMIT = 20;
const ADMIN_MESSAGE_LIMIT = 100;
const MAX_ADMIN_REPLY_LENGTH = 2000;
type ConversationFilter = "all" | "unread" | "closed";

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function isNearBottom(element: HTMLElement) {
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
  return distance < 56;
}

function compareMessagePosition(left: ChatMessage, right: ChatMessage) {
  const timeDifference = new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  return timeDifference || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function MetricPill({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-[18px] border border-white/70 bg-white/80 px-4 py-3 shadow-[0_20px_50px_rgba(168,85,247,0.08)] ring-1 ring-white/60 backdrop-blur-2xl">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">
        {icon}
        {label}
      </div>
      <div className="mt-2 text-xl font-bold tracking-[-0.03em] text-slate-900">{value}</div>
    </div>
  );
}

export default function AdminChatPanel() {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const listRequestRef = useRef<AbortController | null>(null);
  const messageRequestIdRef = useRef(0);
  const messageRequestConversationRef = useRef("");
  const messageAbortRef = useRef<AbortController | null>(null);
  const activeConversationIdRef = useRef("");
  const hasLoadedOlderRef = useRef(false);
  const previousMessageCountRef = useRef(0);
  const shouldStickToBottomRef = useRef(true);
  const forceScrollRef = useRef(false);
  const sendingRef = useRef(false);

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState<ConversationItem | null>(null);
  const [inboxStats, setInboxStats] = useState<InboxStats | null>(null);
  const [totalConversations, setTotalConversations] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [conversationFilter, setConversationFilter] = useState<ConversationFilter>("all");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [messagesInitialized, setMessagesInitialized] = useState(false);
  const [sending, setSending] = useState(false);
  const [statusChanging, setStatusChanging] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [autoReplyText, setAutoReplyText] = useState("您好，我们已收到您的消息，会尽快回复您。");
  const [autoReplyDelay, setAutoReplyDelay] = useState(10);
  const [autoReplyLoading, setAutoReplyLoading] = useState(true);
  const [autoReplySaving, setAutoReplySaving] = useState(false);
  const [autoReplyNotice, setAutoReplyNotice] = useState("");
  const [autoReplyError, setAutoReplyError] = useState<string | null>(null);

  const reply = selectedConversationId ? replyDrafts[selectedConversationId] || "" : "";

  const selectedConversation = useMemo(
    () => conversations.find((item) => item.id === selectedConversationId) ||
      (selectedSnapshot?.id === selectedConversationId ? selectedSnapshot : null),
    [conversations, selectedConversationId, selectedSnapshot]
  );

  const filteredConversations = useMemo(() => {
    const keyword = search.trim().toLowerCase();

    return conversations.filter((conversation) => {
      if (conversationFilter === "unread" && conversation.adminUnreadCount === 0) return false;
      if (conversationFilter === "closed" && conversation.status !== "closed") return false;
      if (!keyword) return true;

      const haystack = [
        conversation.userEmail || "",
        conversation.userName || "",
        conversation.sourcePath || "",
        conversation.lastMessagePreview || "",
        conversation.status || "",
      ]
        .join(" ")
        .toLowerCase();

      return haystack.includes(keyword);
    });
  }, [conversations, conversationFilter, search]);

  const openCount = inboxStats?.open ?? conversations.filter((item) => item.status === "open").length;
  const unreadCount = inboxStats?.unread ?? conversations.reduce((sum, item) => sum + item.adminUnreadCount, 0);
  const unreadConversationCount = inboxStats?.unreadConversations ?? conversations.filter((item) => item.adminUnreadCount > 0).length;
  const closedCount = inboxStats?.closed ?? conversations.filter((item) => item.status === "closed").length;

  const loadConversations = useCallback(async (keepSelection = true, force = false) => {
    if (listRequestRef.current && !force) return;
    if (force) listRequestRef.current?.abort();
    const controller = new AbortController();
    listRequestRef.current = controller;
    try {
      if (!keepSelection) setLoadingList(true);
      const params = new URLSearchParams({
        limit: String(ADMIN_CONVERSATION_LIMIT), offset: String(pageIndex * ADMIN_CONVERSATION_LIMIT),
        filter: conversationFilter, q: searchQuery,
      });
      const response = await fetch(`/api/chat/admin/conversations?${params}`, {
        cache: "no-store", signal: controller.signal,
      });
      const json = (await response.json()) as ConversationsResponse;
      if (!response.ok || !json.ok) throw new Error(json.error || "Failed to load conversations.");
      if (controller.signal.aborted) return;
      const next = json.conversations || [];
      setConversations(next);
      setInboxStats(json.stats || null);
      const total = json.total ?? next.length;
      setTotalConversations(total);
      if (pageIndex > 0 && pageIndex * ADMIN_CONVERSATION_LIMIT >= total) {
        setPageIndex(Math.max(0, Math.ceil(total / ADMIN_CONVERSATION_LIMIT) - 1));
      }
      setListError(null);
      setSelectedConversationId(prev => keepSelection && prev ? prev : next[0]?.id || "");
      setSelectedSnapshot(prev => next.find(item => item.id === activeConversationIdRef.current) || prev);
    } catch (error) {
      if (!controller.signal.aborted) setListError(error instanceof Error ? error.message : "Failed to load conversations.");
    } finally {
      if (listRequestRef.current === controller) {
        listRequestRef.current = null;
        setLoadingList(false);
      }
    }
  }, [pageIndex, conversationFilter, searchQuery]);

  const loadMessages = async (
    conversationId: string,
    options?: {
      showLoading?: boolean;
      markRead?: boolean;
      forceScroll?: boolean;
      forceReload?: boolean;
      before?: ChatMessage;
      older?: boolean;
    }
  ) => {
    if (!conversationId || activeConversationIdRef.current !== conversationId) return;
    if (messageRequestConversationRef.current === conversationId && !options?.forceReload) return;

    messageAbortRef.current?.abort();
    const abortController = new AbortController();
    messageAbortRef.current = abortController;
    messageRequestConversationRef.current = conversationId;
    const requestId = ++messageRequestIdRef.current;
    const previousScrollHeight = messagesContainerRef.current?.scrollHeight ?? 0;
    const previousScrollTop = messagesContainerRef.current?.scrollTop ?? 0;

    try {
      if (options?.showLoading) {
        setLoadingMessages(true);
      }
      setLoadingOlderMessages(!!options?.older);

      const markRead = options?.markRead ? "1" : "0";
      const before = options?.before
        ? `&beforeAt=${encodeURIComponent(options.before.createdAt)}&beforeId=${encodeURIComponent(options.before.id)}`
        : "";

      const response = await fetch(
        `/api/chat/admin/messages?conversationId=${encodeURIComponent(
          conversationId
        )}&markRead=${markRead}&limit=${ADMIN_MESSAGE_LIMIT}${before}`,
        {
          method: "GET",
          cache: "no-store",
          signal: abortController.signal,
        }
      );

      const json = (await response.json()) as MessagesResponse;

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to load chat messages.");
      }

      const nextMessages = json.messages || [];
      if (
        requestId !== messageRequestIdRef.current ||
        activeConversationIdRef.current !== conversationId
      ) {
        return;
      }

      const shouldAutoScroll =
        !options?.older &&
        (options?.forceScroll ||
          forceScrollRef.current ||
          previousMessageCountRef.current === 0 ||
          shouldStickToBottomRef.current);

      if (options?.older) {
        setMessages((current) => {
          const knownIds = new Set(current.map((item) => item.id));
          const uniqueOlderMessages = nextMessages.filter((item) => !knownIds.has(item.id));
          return [...uniqueOlderMessages, ...current].sort(compareMessagePosition);
        });
      } else {
        setMessages((current) => {
          const oldestIncoming = nextMessages[0];
          if (!oldestIncoming) return nextMessages;

          const incomingIds = new Set(nextMessages.map((item) => item.id));
          const previouslyLoadedOlder = current.filter(
            (item) => compareMessagePosition(item, oldestIncoming) < 0 && !incomingIds.has(item.id)
          );
          return [...previouslyLoadedOlder, ...nextMessages];
        });
      }
      if (options?.older) {
        hasLoadedOlderRef.current = true;
        setHasMoreMessages(!!json.hasMore);
      } else if (!hasLoadedOlderRef.current) {
        setHasMoreMessages(!!json.hasMore);
      }

      if (options?.markRead) {
        setConversations((prev) =>
          prev.map((item) =>
            item.id === conversationId
              ? {
                  ...item,
                  adminUnreadCount: json.unreadCount ?? 0,
                }
              : item
          )
        );
      }

      setMessageError(null);
      setMessagesInitialized(true);

      if (shouldAutoScroll) {
        window.requestAnimationFrame(() => {
          if (messagesContainerRef.current) {
            messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
          }
          forceScrollRef.current = false;
        });
      } else if (options?.older && nextMessages.length > 0) {
        window.requestAnimationFrame(() => {
          if (messagesContainerRef.current) {
            const addedHeight = messagesContainerRef.current.scrollHeight - previousScrollHeight;
            messagesContainerRef.current.scrollTop = previousScrollTop + addedHeight;
          }
        });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (requestId !== messageRequestIdRef.current) return;
      setMessageError(error instanceof Error ? error.message : "Failed to load chat messages.");
    } finally {
      if (requestId === messageRequestIdRef.current) {
        messageRequestConversationRef.current = "";
      }

      if (options?.showLoading && requestId === messageRequestIdRef.current) {
        setLoadingMessages(false);
      }
      if (options?.older && requestId === messageRequestIdRef.current) {
        setLoadingOlderMessages(false);
      }
    }
  };

  const loadAutoReplySettings = useCallback(async () => {
    try {
      setAutoReplyLoading(true);
      setAutoReplyNotice("");
      setAutoReplyError(null);

      const response = await fetch("/api/chat/admin/auto-reply", {
        method: "GET",
        cache: "no-store",
      });

      const json = (await response.json()) as AutoReplySettingsResponse;

      if (!response.ok || !json.ok || !json.settings) {
        throw new Error(json.error || "Failed to load auto reply settings.");
      }

      setAutoReplyEnabled(!!json.settings.enabled);
      setAutoReplyText(json.settings.replyText || "您好，我们已收到您的消息，会尽快回复您。");
      setAutoReplyDelay(
        Number.isFinite(Number(json.settings.delaySeconds))
          ? Math.max(0, Math.min(300, Math.floor(Number(json.settings.delaySeconds))))
          : 10
      );
    } catch (error) {
      setAutoReplyError(error instanceof Error ? error.message : "Failed to load auto reply settings.");
    } finally {
      setAutoReplyLoading(false);
    }
  }, []);

  const saveAutoReplySettings = useCallback(async () => {
    const nextText = autoReplyText.trim();

    if (!nextText) {
      setAutoReplyError("自动回复内容不能为空。");
      setAutoReplyNotice("");
      return;
    }

    try {
      setAutoReplySaving(true);
      setAutoReplyError(null);
      setAutoReplyNotice("");

      const response = await fetch("/api/chat/admin/auto-reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          enabled: autoReplyEnabled,
          replyText: nextText,
          delaySeconds: autoReplyDelay,
        }),
      });

      const json = (await response.json()) as AutoReplySettingsResponse;

      if (!response.ok || !json.ok || !json.settings) {
        throw new Error(json.error || "Failed to save auto reply settings.");
      }

      setAutoReplyEnabled(!!json.settings.enabled);
      setAutoReplyText(json.settings.replyText || "您好，我们已收到您的消息，会尽快回复您。");
      setAutoReplyDelay(
        Number.isFinite(Number(json.settings.delaySeconds))
          ? Math.max(0, Math.min(300, Math.floor(Number(json.settings.delaySeconds))))
          : 10
      );
      setAutoReplyNotice("自动回复设置已保存。");
    } catch (error) {
      setAutoReplyError(error instanceof Error ? error.message : "Failed to save auto reply settings.");
      setAutoReplyNotice("");
    } finally {
      setAutoReplySaving(false);
    }
  }, [autoReplyDelay, autoReplyEnabled, autoReplyText]);

  useEffect(() => {
    void loadAutoReplySettings();
  }, [loadAutoReplySettings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(search.trim());
      setPageIndex(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    void loadConversations(true, true);
    return () => { listRequestRef.current?.abort(); listRequestRef.current = null; };
  }, [loadConversations]);

  useEffect(() => {
    const current = conversations.find(item => item.id === selectedConversationId);
    if (current) setSelectedSnapshot(current);
  }, [conversations, selectedConversationId]);

  useEffect(() => {
    activeConversationIdRef.current = selectedConversationId;
    hasLoadedOlderRef.current = false;
    setMessageError(null);

    if (
      messageRequestConversationRef.current &&
      messageRequestConversationRef.current !== selectedConversationId
    ) {
      messageAbortRef.current?.abort();
      messageRequestConversationRef.current = "";
      messageRequestIdRef.current += 1;
    }

    if (!selectedConversationId) {
      setMessages([]);
      setHasMoreMessages(false);
      setMessagesInitialized(false);
      previousMessageCountRef.current = 0;
      return;
    }

    setMessages([]);
    setHasMoreMessages(false);
    setMessagesInitialized(false);
    previousMessageCountRef.current = 0;
    forceScrollRef.current = true;

    void loadMessages(selectedConversationId, {
      showLoading: true,
      markRead: document.visibilityState === "visible",
      forceScroll: true,
    });

    return () => {
      if (messageRequestConversationRef.current === selectedConversationId) {
        messageAbortRef.current?.abort();
        messageRequestConversationRef.current = "";
        messageRequestIdRef.current += 1;
      }
    };
  }, [selectedConversationId]);

  useEffect(() => {
    const listPoll = window.setInterval(() => {
      if (document.hidden) return;
      void loadConversations(true);
    }, 15000);

    return () => {
      window.clearInterval(listPoll);
    };
  }, [loadConversations]);

  useEffect(() => {
    if (!selectedConversationId) return;

    const messagePoll = window.setInterval(() => {
      if (document.hidden) return;

      void loadMessages(selectedConversationId, {
        markRead: true,
      });
    }, 6000);

    return () => {
      window.clearInterval(messagePoll);
    };
  }, [selectedConversationId]);

  useEffect(() => {
    previousMessageCountRef.current = messages.length;
  }, [messages]);

  const handleReply = async () => {
    const nextBody = reply.trim();
    const targetConversationId = selectedConversationId;
    const submittedDraft = reply;

    if (!targetConversationId || !nextBody || sendingRef.current) return;

    if (nextBody.length > MAX_ADMIN_REPLY_LENGTH) {
      setMessageError(`回复内容不能超过 ${MAX_ADMIN_REPLY_LENGTH} 个字符。`);
      return;
    }

    try {
      sendingRef.current = true;
      setSending(true);
      setMessageError(null);

      const response = await fetch("/api/chat/admin/reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          conversationId: targetConversationId,
          body: nextBody,
        }),
      });

      const json = (await response.json()) as MessagesResponse;

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to send reply.");
      }

      if (json.duplicateSkipped) {
        throw new Error("该回复最近已发送，未重复发送。");
      }

      setReplyDrafts((current) =>
        current[targetConversationId] === submittedDraft
          ? { ...current, [targetConversationId]: "" }
          : current
      );

      const refreshes: Promise<unknown>[] = [loadConversations(true)];
      if (activeConversationIdRef.current === targetConversationId) {
        forceScrollRef.current = true;
        refreshes.push(loadMessages(targetConversationId, {
          markRead: true,
          forceScroll: true,
          forceReload: true,
        }));
      }
      await Promise.all(refreshes);
    } catch (error) {
      if (activeConversationIdRef.current === targetConversationId) {
        setMessageError(error instanceof Error ? error.message : "Failed to send reply.");
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!selectedConversation || statusChanging) return;

    const nextStatus = selectedConversation.status === "open" ? "closed" : "open";

    try {
      setStatusChanging(true);
      setMessageError(null);

      const response = await fetch("/api/chat/admin/status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          conversationId: selectedConversation.id,
          status: nextStatus,
        }),
      });

      const json = (await response.json()) as StatusResponse;

      if (!response.ok || !json.ok || !json.conversation) {
        throw new Error(json.error || "Failed to update conversation status.");
      }

      const updated = json.conversation;
      setConversations(prev => prev.map(item => item.id === updated.id ? updated : item));
      setSelectedSnapshot(prev => prev?.id === updated.id ? updated : prev);
    } catch (error) {
      setMessageError(
        error instanceof Error ? error.message : "Failed to update conversation status."
      );
    } finally {
      setStatusChanging(false);
    }
  };

  return (
    <section className="min-h-0">

      <section className="grid h-[min(86vh,980px)] min-h-[760px] gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col rounded-[24px] border border-white/70 bg-white/78 p-4 shadow-[0_18px_50px_rgba(15,23,42,0.06)] backdrop-blur-2xl">

          <div className="mb-3 grid grid-cols-3 gap-2">
            <div className="rounded-[12px] bg-slate-100 px-3 py-2 text-center text-xs text-slate-600">
              <div className="text-[11px] text-slate-400">总会话</div>
              <div className="text-sm font-semibold text-slate-900">{inboxStats?.total ?? conversations.length}</div>
            </div>
            <div className="rounded-[12px] bg-slate-100 px-3 py-2 text-center text-xs text-slate-600">
              <div className="text-[11px] text-slate-400">未读消息</div>
              <div className="text-sm font-semibold text-slate-900">{unreadCount}</div>
            </div>
            <div className="rounded-[12px] bg-slate-100 px-3 py-2 text-center text-xs text-slate-600">
              <div className="text-[11px] text-slate-400">已关闭</div>
              <div className="text-sm font-semibold text-slate-900">{closedCount}</div>
            </div>
          </div>

          <div className="mb-4 flex shrink-0 items-start justify-between gap-3">
            <div>
              <h3 className="bg-gradient-to-r from-fuchsia-600 to-purple-600 bg-clip-text text-lg font-bold tracking-[-0.03em] text-transparent">
                管理员聊天
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                未读优先排序。前台所有页面右下角聊天浮窗发来的消息都在这里处理。
              </p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/70 bg-white/75 px-3 py-1 text-xs font-medium text-slate-600 shadow-[0_8px_20px_rgba(15,23,42,0.04)]">
              <span>进行中</span>
              <span>{openCount}</span>
            </span>
          </div>

          <div className="mb-4 shrink-0 rounded-[18px] border border-white/70 bg-white/78 px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]">
            <div className="flex items-center gap-3">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索邮箱、页面或消息内容..."
                className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400"
              />
            </div>
          </div>

          <div className="mb-3 flex shrink-0 gap-2" aria-label="会话筛选">
            {([
              ["all", "全部"],
              ["unread", "未读"],
              ["closed", "已关闭"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={conversationFilter === value}
                onClick={() => { setConversationFilter(value); setPageIndex(0); }}
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  conversationFilter === value
                    ? "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700"
                    : "border-slate-200 bg-white/70 text-slate-500 hover:bg-white"
                }`}
              >
                {label}{value === "unread" ? ` ${unreadConversationCount}` : ""}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {loadingList ? (
              <div className="text-sm text-slate-500">Loading conversations...</div>
            ) : listError ? (
              <div className="rounded-[18px] border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {listError}
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                No matching conversations.
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredConversations.map((conversation) => {
                  const isActive = conversation.id === selectedConversationId;

                  return (
                    <button
                      key={conversation.id}
                      type="button"
                      onClick={() => {
                        activeConversationIdRef.current = conversation.id;
                        setSelectedSnapshot(conversation);
                        setSelectedConversationId(conversation.id);
                        forceScrollRef.current = true;
                      }}
                      className={`relative w-full overflow-hidden rounded-[16px] border px-4 py-2 text-left transition-all duration-200 hover:translate-x-[2px] hover:shadow-md ${
                        isActive
                          ? "border-fuchsia-400 bg-gradient-to-br from-fuchsia-100 to-purple-50 text-slate-900 shadow-[0_20px_45px_rgba(168,85,247,0.25)] ring-1 ring-fuchsia-300/60"
                          : "border-white/70 bg-white/80 text-slate-900 shadow-[0_8px_20px_rgba(15,23,42,0.04)] hover:bg-white"
                      }`}
                    >
                      <div className="relative">
                        {conversation.adminUnreadCount > 0 && (
                          <span className="absolute right-0 top-0 inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-bold text-white shadow-sm">
                            {conversation.adminUnreadCount}
                          </span>
                        )}

                        <div className="pr-8 text-[14px] font-semibold leading-tight break-words text-slate-900">
                          {conversation.userEmail || conversation.userName || "游客访客"}
                        </div>

                        <div className="mt-[2px] flex items-center justify-between gap-3 text-[11px] text-slate-500">
                          <span className="truncate pr-2">{conversation.sourcePath || "未知页面"}</span>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[10px] text-slate-400">
                              {formatTime(conversation.lastMessageAt)}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-[4px] text-[10px] font-semibold ${
                                conversation.status === "open"
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-slate-200 text-slate-600"
                              }`}
                            >
                              {conversation.status === "open" ? "活跃" : "关闭"}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="mt-1.5 truncate text-[12.5px] text-slate-500">
                        {conversation.lastMessagePreview || "暂无消息"}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {totalConversations > ADMIN_CONVERSATION_LIMIT && <nav aria-label="会话分页" className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-600">
            <button type="button" disabled={pageIndex === 0} onClick={() => setPageIndex(p => p - 1)}
              className="rounded-full border border-slate-200 bg-white px-3 py-2 disabled:opacity-40">上一页</button>
            <span>{pageIndex + 1} / {Math.max(1, Math.ceil(totalConversations / ADMIN_CONVERSATION_LIMIT))}</span>
            <button type="button" disabled={(pageIndex + 1) * ADMIN_CONVERSATION_LIMIT >= totalConversations}
              onClick={() => setPageIndex(p => p + 1)}
              className="rounded-full border border-slate-200 bg-white px-3 py-2 disabled:opacity-40">下一页</button>
          </nav>}
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden rounded-[28px] border border-white/70 bg-white/78 shadow-[0_18px_54px_rgba(15,23,42,0.06)] backdrop-blur-2xl">

          <div className="shrink-0 border-b border-white/60 px-6 py-4">
            <div className="rounded-[20px] border border-slate-200/80 bg-white/80 px-4 py-4 shadow-[0_8px_20px_rgba(15,23,42,0.04)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={autoReplyEnabled}
                      onChange={(event) => setAutoReplyEnabled(event.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-fuchsia-600"
                    />
                    开启自动回复
                  </label>

                  <div className="inline-flex items-center gap-2 text-sm text-slate-600">
                    <span>延迟</span>
                    <input
                      type="number"
                      value={autoReplyDelay}
                      onChange={(event) => setAutoReplyDelay(Number(event.target.value))}
                      className="h-[30px] w-[70px] rounded border px-2 text-sm"
                    />
                    <span>秒</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    void saveAutoReplySettings();
                  }}
                  disabled={autoReplySaving || autoReplyLoading}
                  className="rounded-full bg-fuchsia-100 px-3 py-1 text-xs font-semibold text-fuchsia-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {autoReplySaving ? "保存中..." : autoReplyLoading ? "读取中..." : "保存"}
                </button>
              </div>

              <textarea
                value={autoReplyText}
                onChange={(event) => setAutoReplyText(event.target.value)}
                rows={2}
                className="mt-3 w-full rounded border px-3 py-2 text-sm"
              />

              {autoReplyNotice ? (
                <div role="status" className="mt-2 text-xs font-medium text-emerald-600">{autoReplyNotice}</div>
              ) : null}
              {autoReplyError ? (
                <div role="alert" className="mt-2 text-xs font-medium text-rose-700">{autoReplyError}</div>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 border-b border-white/60 bg-[linear-gradient(180deg,rgba(255,255,255,0.72),rgba(255,255,255,0.48))] px-6 py-5">

            {selectedConversation ? (
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-bold tracking-[-0.03em] text-slate-900">
                      {selectedConversation.userEmail || selectedConversation.userName || "Guest visitor"}
                    </h3>
                    <span
                      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium ${
                        selectedConversation.status === "open"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-slate-200 bg-slate-100 text-slate-600"
                      }`}
                    >
                      {selectedConversation.status === "open" ? "进行中" : "已关闭"}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>来源：{selectedConversation.sourcePath || "未知"}</span>
                    <span>创建时间：{formatTime(selectedConversation.createdAt)}</span>
                    <span>最后活跃：{formatTime(selectedConversation.lastMessageAt)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleToggleStatus}
                  disabled={statusChanging}
                  className="inline-flex items-center rounded-full border border-white/70 bg-white/75 px-4 py-2 text-sm font-medium text-slate-700 shadow-[0_8px_20px_rgba(15,23,42,0.04)] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {selectedConversation.status === "open" ? "关闭会话" : "重新打开"}
                </button>
              </div>
            ) : (
              <h3 className="text-lg font-bold tracking-[-0.03em] text-slate-900">选择一个会话</h3>
            )}
          </div>

          <div
            ref={messagesContainerRef}
            onScroll={(event) => {
              shouldStickToBottomRef.current = isNearBottom(event.currentTarget);
            }}
            className="min-h-0 flex-1 overflow-y-auto border-t border-white/40 bg-[linear-gradient(180deg,rgba(255,255,255,0.06),rgba(255,255,255,0.16))] px-6 py-5"
          >
            {!selectedConversationId ? (
              <div className="rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                Select a conversation from the left list.
              </div>
            ) : !messagesInitialized && loadingMessages ? (
              <div className="text-sm text-slate-500">Loading messages...</div>
            ) : messages.length === 0 ? (
              <div className="rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                This conversation has no messages yet.
              </div>
            ) : (
              <div className="space-y-3">
                {hasMoreMessages ? (
                  <div className="sticky top-0 z-10 flex justify-center pb-2">
                    <button
                      type="button"
                      disabled={loadingOlderMessages}
                      onClick={() => {
                        const firstMessage = messages[0];
                        if (!firstMessage) return;
                        void loadMessages(selectedConversationId, {
                          older: true,
                          before: firstMessage,
                        });
                      }}
                      className="rounded-full border border-slate-200 bg-white/90 px-4 py-2 text-xs font-semibold text-slate-600 shadow-sm transition hover:bg-white disabled:cursor-wait disabled:opacity-60"
                    >
                      {loadingOlderMessages ? "加载中…" : "加载更早消息"}
                    </button>
                  </div>
                ) : null}
                {messages.map((message) => {
                  const isAdmin = message.senderRole === "admin";

                  return (
                    <div key={message.id} className={`flex ${isAdmin ? "justify-end" : "justify-start"}`}>
                      <div className="max-w-[76%]">
                        <div
                          className={`rounded-[16px] px-3.5 py-2 text-sm ${
                            isAdmin
                              ? "bg-gradient-to-br from-fuchsia-500 to-purple-600 text-white shadow-[0_18px_40px_rgba(168,85,247,0.28)]"
                              : "border border-white/70 bg-white/78 text-slate-800 shadow-[0_12px_28px_rgba(15,23,42,0.06)]"
                          }`}
                        >
                          <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                            {message.body}
                          </div>
                        </div>
                        <div className={`mt-[2px] text-[11px] text-slate-400/80 ${isAdmin ? "text-right" : "text-left"}`}>
                          {formatTime(message.createdAt)}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>
            )}

            {messageError ? (
              <div role="alert" className="mt-4 rounded-[18px] border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {messageError}
              </div>
            ) : null}
          </div>

          <div className="shrink-0 border-t border-white/60 bg-[linear-gradient(180deg,rgba(255,255,255,0.34),rgba(255,255,255,0.46))] px-6 py-4">
            <div className="relative">
              <textarea
                value={reply}
                onChange={(event) => {
                  if (!selectedConversationId) return;
                  const value = event.target.value.slice(0, MAX_ADMIN_REPLY_LENGTH);
                  setReplyDrafts((current) => ({ ...current, [selectedConversationId]: value }));
                }}
                placeholder={
                  selectedConversation?.status === "closed"
                    ? "该会话已关闭..."
                    : "写回复内容..."
                }
                rows={4}
                maxLength={MAX_ADMIN_REPLY_LENGTH}
                aria-label="客服回复"
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    void handleReply();
                  }
                }}
                disabled={!selectedConversationId || selectedConversation?.status === "closed"}
                className="min-h-[88px] w-full resize-none rounded-[20px] border border-white/50 bg-white/78 px-4 py-3 pr-16 text-sm text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] outline-none backdrop-blur-sm transition-all duration-200 focus:border-fuchsia-300 focus:bg-white disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400"
              />

              <button
                type="button"
                onClick={handleReply}
                aria-label="Send customer support reply"
                disabled={
                  !selectedConversationId ||
                  !reply.trim() ||
                  sending ||
                  selectedConversation?.status === "closed"
                }
                className="absolute bottom-3 right-3 inline-flex h-11 w-11 items-center justify-center rounded-[15px] bg-gradient-to-br from-fuchsia-500 via-purple-600 to-indigo-600 text-white shadow-[0_14px_32px_rgba(168,85,247,0.32)] transition-all duration-200 hover:-translate-y-0.5 hover:scale-[1.02] hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </section>
  );
}
