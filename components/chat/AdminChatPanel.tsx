"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, MessageSquare, Search, Send, Settings2 } from "lucide-react";
import { chatBrand, chatInput, chatPrimaryButton, chatSecondaryButton, SupportMessageBubble } from "./SupportChatUI";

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

export default function AdminChatPanel() {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const threadPanelRef = useRef<HTMLElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const listRequestRef = useRef<AbortController | null>(null);
  const loadConversationsRef = useRef<((keepSelection?: boolean, force?: boolean) => Promise<void>) | null>(null);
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
  const [compactLayout, setCompactLayout] = useState(false);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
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
      setSelectedConversationId(prev => keepSelection && prev ? prev :
        window.matchMedia("(min-width: 1024px)").matches ? next[0]?.id || "" : "");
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
  loadConversationsRef.current = loadConversations;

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

      if (options?.markRead && json.unreadCount !== undefined) {
        // Refresh the server-filtered page and totals after acknowledging messages.
        void loadConversationsRef.current?.(true, true);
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
    if (!compactLayout || !mobileThreadOpen) return;
    const panel = threadPanelRef.current;
    const viewport = window.visualViewport;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const fitViewport = () => {
      if (!panel || !viewport) return;
      panel.style.top = `${viewport.offsetTop}px`;
      panel.style.bottom = "auto";
      panel.style.height = `${viewport.height}px`;
    };
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
    return () => {
      document.body.style.overflow = previousOverflow;
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      if (panel) {
        panel.style.removeProperty("top");
        panel.style.removeProperty("bottom");
        panel.style.removeProperty("height");
      }
    };
  }, [compactLayout, mobileThreadOpen]);

  useEffect(() => {
    const input = replyInputRef.current;
    if (!input) return;
    const resize = () => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight + 2}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [reply, selectedConversationId, mobileThreadOpen]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1023px)");
    const update = () => setCompactLayout(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    void loadAutoReplySettings();
  }, [loadAutoReplySettings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(search.trim());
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

    if (compactLayout && !mobileThreadOpen) return;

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
  }, [selectedConversationId, compactLayout, mobileThreadOpen]);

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
    if (!selectedConversationId || (compactLayout && !mobileThreadOpen)) return;

    const messagePoll = window.setInterval(() => {
      if (document.hidden) return;

      void loadMessages(selectedConversationId, {
        markRead: true,
      });
    }, 6000);

    return () => {
      window.clearInterval(messagePoll);
    };
  }, [selectedConversationId, compactLayout, mobileThreadOpen]);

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

  return <section className="space-y-4" aria-label="客服聊天工作区">
    <header className="rounded-[24px] border border-white/70 bg-white/80 p-4 shadow-[0_10px_30px_rgba(15,23,42,0.05)] md:p-5">
      <div className="flex items-center gap-3">
        <span className={`inline-flex h-11 w-11 items-center justify-center rounded-2xl text-white ${chatBrand}`}>
          <MessageSquare className="h-5 w-5" aria-hidden />
        </span>
        <div>
          <h2 className="text-xl font-bold tracking-[-0.04em] text-slate-950">客服聊天</h2>
          <p className="mt-0.5 text-sm text-slate-500">查看访客消息并处理回复。</p>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        {[
          ["总会话", inboxStats?.total ?? conversations.length],
          ["进行中", openCount], ["未读消息", unreadCount], ["已关闭", closedCount],
        ].map(([label, value]) => <div key={label} className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
          <div className="text-xs font-medium text-slate-500">{label}</div>
          <div className="mt-1 text-xl font-bold text-slate-950">{value}</div>
        </div>)}
      </div>
    </header>

    <details className="rounded-[22px] border border-slate-200/80 bg-white/85 px-4 py-3 md:px-5">
      <summary className="cursor-pointer text-sm font-semibold text-slate-800 focus-visible:outline-2 focus-visible:outline-slate-500">
        <Settings2 className="mr-2 inline h-4 w-4 text-slate-500" aria-hidden />自动回复设置
      </summary>
      <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
            <input type="checkbox" checked={autoReplyEnabled} onChange={e => setAutoReplyEnabled(e.target.checked)}
              className="h-4 w-4 accent-slate-950" />开启自动回复
          </label>
          <label className="inline-flex items-center gap-2 text-sm text-slate-600">
            延迟 <input type="number" min={0} max={300} value={autoReplyDelay}
              onChange={e => setAutoReplyDelay(Number(e.target.value))}
              className="w-20 rounded-xl border border-slate-200 bg-white px-3 py-2" /> 秒
          </label>
        </div>
        <label className="block text-sm font-medium text-slate-700">回复内容
          <textarea value={autoReplyText} onChange={e => setAutoReplyText(e.target.value)}
            rows={2} className={`mt-1 ${chatInput}`} />
        </label>
        <button type="button" onClick={() => void saveAutoReplySettings()} disabled={autoReplySaving || autoReplyLoading}
          className={chatPrimaryButton}>{autoReplySaving ? "保存中..." : autoReplyLoading ? "读取中..." : "保存"}</button>
        {autoReplyNotice && <div role="status" className="text-sm text-emerald-700">{autoReplyNotice}</div>}
        {autoReplyError && <div role="alert" className="text-sm text-red-700">{autoReplyError}</div>}
      </div>
    </details>

    <div className="grid h-[min(72dvh,760px)] min-h-[min(240px,90dvh)] gap-3 lg:h-[max(360px,calc(100dvh-12rem))] lg:max-h-[960px] lg:grid-cols-[320px_minmax(0,1fr)]">
      <section aria-label="会话列表" className={`${mobileThreadOpen ? "hidden lg:flex" : "flex"} min-h-0 flex-col rounded-[24px] border border-slate-200/80 bg-white/90 p-4 shadow-sm`}>
        <h3 className="text-lg font-bold tracking-[-0.03em] text-slate-950">会话列表</h3>
        <p className="mt-1 text-xs text-slate-500">未读会话优先显示</p>
        <div className="mt-4 flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 focus-within:border-slate-500">
          <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
          <input value={search} onChange={e => { setSearch(e.target.value); setPageIndex(0); }} aria-label="搜索会话"
            placeholder="搜索邮箱、页面或消息内容..."
            className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400" />
        </div>
        <div className="my-3 flex flex-wrap gap-2" aria-label="会话筛选">
          {([["all", "全部"], ["unread", "未读"], ["closed", "已关闭"]] as const).map(([value, label]) =>
            <button key={value} type="button" aria-pressed={conversationFilter === value}
              onClick={() => { setConversationFilter(value); setPageIndex(0); }}
              className={"rounded-full px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-slate-500 " +
                (conversationFilter === value ? "bg-slate-950 text-white" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50")}>
              {label}{value === "unread" ? ` ${unreadConversationCount}` : ""}
            </button>)}
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {loadingList ? <p role="status" className="text-sm text-slate-500">正在加载会话…</p> :
            listError ? <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm text-red-700">{listError}</p> :
            conversations.length === 0 ? <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">No matching conversations.</p> :
            conversations.map(conversation => {
              const active = conversation.id === selectedConversationId;
              return <button key={conversation.id} type="button" data-testid="support-conversation" aria-pressed={active}
                onClick={() => {
                  activeConversationIdRef.current = conversation.id;
                  setSelectedSnapshot(conversation);
                  setSelectedConversationId(conversation.id);
                  if (compactLayout) setMobileThreadOpen(true);
                  forceScrollRef.current = true;
                }}
                className={"w-full rounded-2xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-slate-500 " +
                  (active ? "border-slate-400 bg-slate-100" : "border-slate-100 bg-white hover:border-slate-300 hover:bg-slate-50")}>
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-semibold text-slate-950">
                    {conversation.userEmail || conversation.userName || "游客访客"}
                  </span>
                  {conversation.adminUnreadCount > 0 && <span className="shrink-0 rounded-full bg-rose-600 px-2 py-0.5 text-xs font-bold text-white">
                    {conversation.adminUnreadCount}
                  </span>}
                </div>
                <div className="mt-1 truncate text-xs text-slate-600">{conversation.lastMessagePreview || "暂无消息"}</div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                  <span className="truncate">{conversation.sourcePath || "未知页面"}</span>
                  <span>{formatTime(conversation.lastMessageAt)}</span>
                  {conversation.status === "closed" && <span className="rounded-full bg-slate-200 px-2 py-0.5">已关闭</span>}
                </div>
              </button>;
            })}
        </div>
        {totalConversations > ADMIN_CONVERSATION_LIMIT && <nav aria-label="会话分页" className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-600">
          <button type="button" className={chatSecondaryButton} disabled={pageIndex === 0} onClick={() => setPageIndex(p => p - 1)}>上一页</button>
          <span>{pageIndex + 1} / {Math.max(1, Math.ceil(totalConversations / ADMIN_CONVERSATION_LIMIT))}</span>
          <button type="button" className={chatSecondaryButton} disabled={(pageIndex + 1) * ADMIN_CONVERSATION_LIMIT >= totalConversations}
            onClick={() => setPageIndex(p => p + 1)}>下一页</button>
        </nav>}
      </section>

      <section ref={threadPanelRef} aria-label="会话内容" className={`${mobileThreadOpen ? "flex" : "hidden lg:flex"} fixed inset-0 z-40 min-h-0 min-w-0 flex-col overflow-hidden bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:static lg:rounded-[24px] lg:border lg:border-slate-200/80 lg:bg-white/90 lg:pt-0 lg:pb-0 lg:shadow-sm`}>
        <header className="flex shrink-0 flex-col gap-1 border-b border-slate-200 px-4 py-2.5 md:px-6 lg:flex-row lg:items-start lg:gap-3 lg:py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 lg:order-2 lg:ml-auto">
            <button type="button" onClick={() => setMobileThreadOpen(false)}
              className={`gap-2 lg:hidden ${chatSecondaryButton}`}>
              <ArrowLeft className="h-4 w-4" aria-hidden />返回会话列表
            </button>
            {selectedConversation && <button type="button" onClick={handleToggleStatus} disabled={statusChanging}
              className={`ml-auto ${chatSecondaryButton}`}>
              {selectedConversation.status === "open" ? "关闭会话" : "重新打开"}
            </button>}
          </div>
          {selectedConversation ? <div className="min-w-0 lg:order-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-words text-base font-bold tracking-[-0.03em] text-slate-950">
                {selectedConversation.userEmail || selectedConversation.userName || "Guest visitor"}
              </h3>
              <span className={"rounded-full border px-2.5 py-0.5 text-xs font-medium " +
                (selectedConversation.status === "open" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-100 text-slate-600")}>
                {selectedConversation.status === "open" ? "进行中" : "已关闭"}
              </span>
            </div>
            <details className="mt-1 text-xs text-slate-500">
              <summary className="cursor-pointer font-medium text-slate-600">会话详情</summary>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                <span>来源：{selectedConversation.sourcePath || "未知"}</span>
                <span>创建时间：{formatTime(selectedConversation.createdAt)}</span>
                <span>最后活跃：{formatTime(selectedConversation.lastMessageAt)}</span>
              </div>
            </details>
          </div> : <h3 className="text-lg font-bold text-slate-950">选择一个会话</h3>}
        </header>
        <div ref={messagesContainerRef} data-testid="support-message-scroll" onScroll={e => { shouldStickToBottomRef.current = isNearBottom(e.currentTarget); }}
          className="min-h-0 flex-1 overscroll-contain overflow-y-auto bg-slate-50 px-4 py-3 md:px-6">
          {!selectedConversationId ? <p className="text-sm text-slate-500">请先选择会话。</p> :
            !messagesInitialized && loadingMessages ? <p role="status" className="text-sm text-slate-500">正在加载消息…</p> :
            messages.length === 0 ? <p className="text-sm text-slate-500">该会话暂无消息。</p> :
            <div className="space-y-3">
              {hasMoreMessages && <div className="flex justify-center">
                <button type="button" disabled={loadingOlderMessages} className={chatSecondaryButton} onClick={() => {
                  if (messages[0]) void loadMessages(selectedConversationId, { older: true, before: messages[0] });
                }}>{loadingOlderMessages ? "加载中…" : "加载更早消息"}</button>
              </div>}
              {messages.map(message => <SupportMessageBubble key={message.id} own={message.senderRole === "admin"}
                body={message.body} time={formatTime(message.createdAt)} />)}
              <div ref={bottomRef} />
            </div>}
          {messageError && <div role="alert" className="mt-3 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{messageError}</div>}
        </div>
        <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-2.5 md:px-6">
          <div className="flex items-end gap-2">
            <textarea ref={replyInputRef} value={reply} onChange={e => {
              if (selectedConversationId) setReplyDrafts(current => ({ ...current, [selectedConversationId]: e.target.value.slice(0, MAX_ADMIN_REPLY_LENGTH) }));
            }} placeholder={selectedConversation?.status === "closed" ? "该会话已关闭..." : "写回复内容..."}
              rows={1} maxLength={MAX_ADMIN_REPLY_LENGTH} aria-label="客服回复"
              onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void handleReply(); } }}
              disabled={!selectedConversationId || selectedConversation?.status === "closed"}
              className={`${chatInput} min-h-11 max-h-32 min-w-0 flex-1 resize-none overflow-y-auto py-2.5 leading-5`} />
            <button type="button" onClick={handleReply} aria-label="Send customer support reply"
              disabled={!selectedConversationId || !reply.trim() || sending || selectedConversation?.status === "closed"}
              className={`shrink-0 gap-2 ${chatPrimaryButton}`}><Send className="h-4 w-4" aria-hidden />{sending ? "发送中" : "发送"}</button>
          </div>
          <span className="mt-1 hidden text-xs text-slate-500 sm:block">Ctrl / ⌘ + Enter 发送</span>
        </div>
      </section>
    </div>
  </section>;
}
