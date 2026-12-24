"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, MessageCircle, Send, UserRound, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { chatBrand, chatInput, chatPrimaryButton, SupportMessageBubble } from "./SupportChatUI";

const GUEST_SESSION_STORAGE_KEY = "ndjc_support_guest_session_id";
const GUEST_ACCESS_TOKEN_STORAGE_KEY = "ndjc_support_guest_access_token";
const MAX_CHAT_MESSAGE_LENGTH = 2000;
const CHAT_MESSAGE_LIMIT = 100;

type ChatMessage = {
  id: string;
  senderRole: "user" | "admin";
  body: string;
  createdAt: string;
};

type ConversationSummary = {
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
  accessToken: string;
};

type ChatSupabaseClient = ReturnType<typeof createClient>;

type BootstrapResponse = {
  ok: boolean;
  conversation?: {
    id: string;
    guestSessionId: string;
    userEmail: string | null;
    userName: string | null;
    sourcePath: string | null;
    accessToken: string;
  };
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

type ConversationResponse = {
  ok: boolean;
  conversation?: ConversationSummary | null;
  error?: string;
};

function formatMessageTime(value: string) {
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

function createGuestSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `guest_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function isNearBottom(element: HTMLElement) {
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
  return distance < 48;
}

function compareMessagePosition(left: ChatMessage, right: ChatMessage) {
  const timeDifference = new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  return timeDifference || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

export default function FloatingChatWidget() {
  const supabase = useMemo<ChatSupabaseClient | null>(() => {
    const hasUrl = !!process.env.NEXT_PUBLIC_WEB_SUPABASE_URL;
    const hasKey = !!process.env.NEXT_PUBLIC_WEB_SUPABASE_PUBLISHABLE_KEY;

    if (!hasUrl || !hasKey) {
      return null;
    }

    try {
      return createClient();
    } catch {
      return null;
    }
  }, []);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messageRequestRef = useRef<{ conversationId: string; controller: AbortController } | null>(null);
  const messageRequestIdRef = useRef(0);
  const activeConversationIdRef = useRef("");
  const hasLoadedOlderRef = useRef(false);
  const summaryPollingRef = useRef(false);
  const contactSaveTimerRef = useRef<number | null>(null);
  const previousMessageCountRef = useRef(0);
  const shouldStickToBottomRef = useRef(true);
  const forceScrollRef = useRef(false);
  const sendingRef = useRef(false);

  const [isOpen, setIsOpen] = useState(false);
  const [contactInfoOpen, setContactInfoOpen] = useState(false);
  const [guestSessionId, setGuestSessionId] = useState("");
  const [guestAccessToken, setGuestAccessToken] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const [userEmail, setUserEmail] = useState("");
  const [userName, setUserName] = useState("");
  const [authChecked, setAuthChecked] = useState(false);
  const [accountEmail, setAccountEmail] = useState("");
  const [bootstrapping, setBootstrapping] = useState(false);
  const [sending, setSending] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  const syncGuestSessionId = (nextId: string) => {
    setGuestSessionId(nextId);

    if (typeof window !== "undefined") {
      window.localStorage.setItem(GUEST_SESSION_STORAGE_KEY, nextId);
    }
  };

  const syncGuestAccessToken = (nextToken: string) => {
    setGuestAccessToken(nextToken);

    if (typeof window !== "undefined") {
      window.localStorage.setItem(GUEST_ACCESS_TOKEN_STORAGE_KEY, nextToken);
    }
  };

  useEffect(() => {
    const existingGuestSessionId =
      typeof window !== "undefined"
        ? window.localStorage.getItem(GUEST_SESSION_STORAGE_KEY)
        : null;

    const existingGuestAccessToken =
      typeof window !== "undefined"
        ? window.localStorage.getItem(GUEST_ACCESS_TOKEN_STORAGE_KEY)
        : null;

    if (existingGuestSessionId) {
      setGuestSessionId(existingGuestSessionId);
    } else {
      const nextId = createGuestSessionId();
      syncGuestSessionId(nextId);
    }

    if (existingGuestAccessToken) {
      setGuestAccessToken(existingGuestAccessToken);
    }
  }, []);

  useEffect(() => {
    if (!supabase) {
      setAuthChecked(true);
      return;
    }

    let mounted = true;

    supabase.auth.getUser().then(({ data }) => {
      if (!mounted) return;

      const email = data.user?.email || "";
      setAccountEmail(email);
      setUserEmail(email);

      if (email) {
        setUserName((prev) => prev || email.split("@")[0] || "");
      }

      setAuthChecked(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;

      const email = session?.user?.email || "";
      setAccountEmail(email);
      setUserEmail(email);

      if (email) {
        setUserName((prev) => prev || email.split("@")[0] || "");
      }

      setAuthChecked(true);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const saveContactInfo = async () => {
    if ((!conversationId && !guestSessionId) || (!userEmail.trim() && !userName.trim())) {
      return;
    }

    try {
      await fetch("/api/chat/contact", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          conversationId: conversationId || null,
          guestSessionId: guestSessionId || null,
          accessToken: guestAccessToken || null,
          userEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail.trim()) ? userEmail.trim() : null,
          userName: userName.trim() || null,
        }),
      });
    } catch {
      // Do not block the main chat flow.
    }
  };

  const scrollToBottom = (behavior: ScrollBehavior = "auto") => {
    bottomRef.current?.scrollIntoView({ behavior });
  };

  const refreshConversationSummary = async (
    targetGuestSessionId = guestSessionId,
    targetAccessToken = guestAccessToken
  ) => {
    if (!targetGuestSessionId || summaryPollingRef.current) return;

    try {
      summaryPollingRef.current = true;

      const query = new URLSearchParams({
        guestSessionId: targetGuestSessionId,
        accessToken: targetAccessToken || "",
      });

      const response = await fetch(`/api/chat/conversation?${query.toString()}`, {
        method: "GET",
        cache: "no-store",
      });

      const json = (await response.json()) as ConversationResponse;

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to load conversation summary.");
      }

      if (!json.conversation) return;

      setConversationId(json.conversation.id);
      setUnreadCount(json.conversation.userUnreadCount || 0);

      if (json.conversation.guestSessionId && json.conversation.guestSessionId !== targetGuestSessionId) {
        syncGuestSessionId(json.conversation.guestSessionId);
      }

      if (json.conversation.accessToken) {
        syncGuestAccessToken(json.conversation.accessToken);
      }

      if (!userEmail && json.conversation.userEmail) {
        setUserEmail(json.conversation.userEmail);
      }

      if (!userName && json.conversation.userName) {
        setUserName(json.conversation.userName);
      }
    } catch {
      // Do not make the widget button fail as a whole.
    } finally {
      summaryPollingRef.current = false;
    }
  };

  const loadMessages = async (
    targetConversationId: string,
    targetGuestSessionId: string,
    options?: {
      markRead?: boolean;
      forceScroll?: boolean;
      accessToken?: string;
      before?: ChatMessage;
      older?: boolean;
      forceReload?: boolean;
    }
  ) => {
    const targetAccessToken = options?.accessToken || guestAccessToken;
    if (!targetAccessToken || activeConversationIdRef.current !== targetConversationId) return;
    const currentRequest = messageRequestRef.current;
    if (currentRequest?.conversationId === targetConversationId && !options?.forceReload) return;

    currentRequest?.controller.abort();
    const controller = new AbortController();
    const requestId = ++messageRequestIdRef.current;
    messageRequestRef.current = { conversationId: targetConversationId, controller };
    const previousScrollHeight = messagesContainerRef.current?.scrollHeight ?? 0;
    const previousScrollTop = messagesContainerRef.current?.scrollTop ?? 0;

    try {
      setLoadingOlderMessages(!!options?.older);

      const markRead = options?.markRead ? "1" : "0";
      const query = new URLSearchParams({
        conversationId: targetConversationId,
        guestSessionId: targetGuestSessionId,
        accessToken: targetAccessToken,
        markRead,
        limit: String(CHAT_MESSAGE_LIMIT),
      });

      if (options?.before) {
        query.set("beforeAt", options.before.createdAt);
        query.set("beforeId", options.before.id);
      }

      const response = await fetch(`/api/chat/messages?${query.toString()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      const json = (await response.json()) as MessagesResponse;

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to load messages.");
      }

      if (requestId !== messageRequestIdRef.current || activeConversationIdRef.current !== targetConversationId) return;

      const nextMessages = json.messages || [];
      const shouldAutoScroll =
        !options?.older &&
        (options?.forceScroll ||
          forceScrollRef.current ||
          previousMessageCountRef.current === 0 ||
          shouldStickToBottomRef.current);

      if (options?.older) {
        setMessages((current) => {
          const knownIds = new Set(current.map((item) => item.id));
          return [...nextMessages.filter((item) => !knownIds.has(item.id)), ...current].sort(compareMessagePosition);
        });
        hasLoadedOlderRef.current = true;
        setHasMoreMessages(!!json.hasMore);
      } else {
        setMessages((current) => {
          const oldestIncoming = nextMessages[0];
          if (!oldestIncoming) return nextMessages;
          const incomingIds = new Set(nextMessages.map((item) => item.id));
          const older = current.filter(
            (item) => compareMessagePosition(item, oldestIncoming) < 0 && !incomingIds.has(item.id)
          );
          return [...older, ...nextMessages];
        });
        if (!hasLoadedOlderRef.current) setHasMoreMessages(!!json.hasMore);
      }
      setLoadError(null);

      if (options?.markRead) {
        setUnreadCount(json.unreadCount ?? 0);
      }

      if (shouldAutoScroll) {
        window.requestAnimationFrame(() => {
          scrollToBottom("auto");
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
      setLoadError(error instanceof Error ? error.message : "Failed to load messages.");
    } finally {
      if (requestId === messageRequestIdRef.current) {
        messageRequestRef.current = null;
        if (options?.older) setLoadingOlderMessages(false);
      }
    }
  };

  const bootstrapConversation = async () => {
    if (!guestSessionId || bootstrapping) return;

    try {
      setBootstrapping(true);
      setLoadError(null);

      const response = await fetch("/api/chat/bootstrap", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guestSessionId,
          userEmail: userEmail.trim() || null,
          userName: userName.trim() || null,
          sourcePath: typeof window !== "undefined" ? window.location.pathname : "/",
        }),
      });

      const json = (await response.json()) as BootstrapResponse;

      if (!response.ok || !json.ok || !json.conversation) {
        throw new Error(json.error || "Failed to start support chat.");
      }

      if (activeConversationIdRef.current !== json.conversation.id) {
        messageRequestRef.current?.controller.abort();
        messageRequestIdRef.current += 1;
        activeConversationIdRef.current = json.conversation.id;
        hasLoadedOlderRef.current = false;
        setMessages([]);
        setHasMoreMessages(false);
      }
      setConversationId(json.conversation.id);

      if (json.conversation.guestSessionId && json.conversation.guestSessionId !== guestSessionId) {
        syncGuestSessionId(json.conversation.guestSessionId);
      }

      if (json.conversation.accessToken) {
        syncGuestAccessToken(json.conversation.accessToken);
      }

      if (!userEmail && json.conversation.userEmail) {
        setUserEmail(json.conversation.userEmail);
      }

      if (!userName && json.conversation.userName) {
        setUserName(json.conversation.userName);
      }

      forceScrollRef.current = true;

      await loadMessages(json.conversation.id, json.conversation.guestSessionId, {
        markRead: document.visibilityState === "visible",
        forceScroll: true,
        accessToken: json.conversation.accessToken,
        forceReload: true,
      });

      await refreshConversationSummary(json.conversation.guestSessionId, json.conversation.accessToken);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to start support chat.");
    } finally {
      setBootstrapping(false);
    }
  };

  useEffect(() => {
    if (!guestSessionId || !authChecked) return;
    void refreshConversationSummary();
  }, [guestSessionId, authChecked]);

  useEffect(() => () => {
    messageRequestRef.current?.controller.abort();
    messageRequestIdRef.current += 1;
  }, []);

  useEffect(() => {
    if (!isOpen || !guestSessionId || !authChecked) return;
    void bootstrapConversation();
  }, [isOpen, guestSessionId, authChecked]);

  useEffect(() => {
    if (!isOpen || !conversationId || !guestSessionId || !guestAccessToken) return;

    const poll = window.setInterval(() => {
      if (document.hidden) return;

      void loadMessages(conversationId, guestSessionId, {
        markRead: true,
      });
    }, 6000);

    return () => {
      window.clearInterval(poll);
    };
  }, [isOpen, conversationId, guestSessionId, guestAccessToken]);

  useEffect(() => {
    if (isOpen || !guestSessionId) return;

    const poll = window.setInterval(() => {
      if (document.hidden) return;
      void refreshConversationSummary();
    }, 15000);

    return () => {
      window.clearInterval(poll);
    };
  }, [isOpen, guestSessionId]);

  useEffect(() => {
    previousMessageCountRef.current = messages.length;
  }, [messages]);

  useEffect(() => {
    if (!isOpen || !conversationId) return;

    if (contactSaveTimerRef.current) {
      window.clearTimeout(contactSaveTimerRef.current);
    }

    contactSaveTimerRef.current = window.setTimeout(() => {
      void saveContactInfo();
    }, 700);

    return () => {
      if (contactSaveTimerRef.current) {
        window.clearTimeout(contactSaveTimerRef.current);
      }
    };
  }, [conversationId, guestSessionId, userEmail, userName, isOpen]);

  const handleSend = async () => {
    const nextBody = draft.trim();

    if (!nextBody || !conversationId || !guestSessionId || !guestAccessToken || sendingRef.current) return;

    if (nextBody.length > MAX_CHAT_MESSAGE_LENGTH) {
      setLoadError(`Message must be under ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
      return;
    }

    try {
      sendingRef.current = true;
      setSending(true);
      setLoadError(null);

      await saveContactInfo();

      forceScrollRef.current = true;

      const response = await fetch("/api/chat/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          conversationId,
          guestSessionId,
          accessToken: guestAccessToken,
          body: nextBody,
        }),
      });

      const json = (await response.json()) as MessagesResponse;

      if (!response.ok || !json.ok) {
        throw new Error(json.error || "Failed to send message.");
      }

      if (json.duplicateSkipped) {
        throw new Error("This message was recently sent. It wasn't sent again.");
      }

      setDraft("");

      await loadMessages(conversationId, guestSessionId, {
        markRead: document.visibilityState === "visible",
        forceScroll: true,
        forceReload: true,
      });

      await refreshConversationSummary();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to send message.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const shouldShowContactToggle = !accountEmail;
  const shouldShowContactPanel = contactInfoOpen && !accountEmail;

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)} aria-expanded={isOpen} aria-controls="support-chat-window"
        className="fixed bottom-4 right-4 z-[80] inline-flex h-12 items-center justify-center rounded-full border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-900 shadow-lg transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-slate-500 sm:bottom-6 sm:right-6 sm:h-14 sm:px-5"
      >
        <div className="relative mr-2">
          <MessageCircle className="h-5 w-5 text-slate-700" aria-hidden />
          {!isOpen && unreadCount > 0 ? (
            <span className="absolute -right-2 -top-2 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          ) : null}
        </div>
        <span>Chat</span>
      </button>

      <AnimatePresence>
        {isOpen ? (
          <motion.div
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            id="support-chat-window" role="dialog" aria-label="Think it Done Chat"
            className="fixed bottom-[5rem] right-4 z-[80] flex h-[min(600px,calc(100dvh-7rem))] w-[min(392px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-[0_24px_64px_rgba(15,23,42,0.16)] sm:bottom-24 sm:right-6"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-5 sm:py-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white ${chatBrand}`}>
                    <MessageCircle className="h-4 w-4" aria-hidden />
                  </span>
                  <div className="text-[15px] font-bold tracking-[-0.02em] text-slate-950">Think it Done Chat</div>
                  
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Replies may be delayed due to time zone differences
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsOpen(false)} aria-label="Close chat"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!authChecked ? (
              <div className="px-5 py-6 text-sm text-slate-500">Checking chat identity...</div>
            ) : (
              <>
                {shouldShowContactToggle ? (
                  <div className="shrink-0 border-b border-slate-100 px-4 py-2 sm:px-5">
                    <button
                      type="button"
                      onClick={() => setContactInfoOpen((prev) => !prev)} aria-expanded={contactInfoOpen}
                      className="flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-left transition hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-slate-500"
                    >
                      <div className="flex items-center gap-3">
                        <UserRound className="h-4 w-4 text-slate-400" />
                        <div>
                          <div className="text-sm font-semibold text-slate-900">{userEmail ? "Edit contact info" : "Add contact info"}</div>
                          <div className="mt-0.5 text-xs text-slate-500">Optional. Helps us follow up later.</div>
                        </div>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 text-slate-400 transition-transform ${contactInfoOpen ? "rotate-180" : ""}`}
                      />
                    </button>
                  </div>
                ) : null}

                {shouldShowContactPanel ? (
                  <div className="max-h-[35dvh] shrink-0 space-y-2 overflow-y-auto border-b border-slate-100 bg-white px-4 py-3 sm:px-5">
                    <input
                      value={userName}
                      onChange={(event) => setUserName(event.target.value)}
                      placeholder="Your name"
                      className={chatInput}
                    />

                    <input
                      value={userEmail}
                      onChange={(event) => setUserEmail(event.target.value)}
                      placeholder="Your email" type="email" aria-label="Your email"
                      className={chatInput}
                    />
                  </div>
                ) : null}

                <div
                  ref={messagesContainerRef}
                  onScroll={(event) => {
                    shouldStickToBottomRef.current = isNearBottom(event.currentTarget);
                  }}
                  className="min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-4 sm:px-5"
                >
                  {bootstrapping ? (
                    <div className="text-sm text-slate-500">Opening support chat...</div>
                  ) : messages.length === 0 ? (
                    <div className="rounded-[16px] border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-500">
                      Send your first message. Replies will appear here.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {hasMoreMessages ? (
                        <div className="flex justify-center pb-2">
                          <button
                            type="button"
                            disabled={loadingOlderMessages}
                            onClick={() => {
                              const firstMessage = messages[0];
                              if (!firstMessage) return;
                              void loadMessages(conversationId, guestSessionId, {
                                before: firstMessage,
                                older: true,
                                forceReload: true,
                              });
                            }}
                            className="rounded-full border border-slate-200 bg-white/90 px-4 py-2 text-xs font-semibold text-slate-600 shadow-sm transition hover:bg-white disabled:cursor-wait disabled:opacity-60"
                          >
                            {loadingOlderMessages ? "Loading…" : "Load earlier messages"}
                          </button>
                        </div>
                      ) : null}
                      {messages.map(message => <SupportMessageBubble key={message.id} own={message.senderRole === "user"}
                        body={message.body} time={formatMessageTime(message.createdAt)} />)}
                      <div ref={bottomRef} />
                    </div>
                  )}
                </div>

                {loadError ? (
                  <div role="alert" className="px-5 pb-2 text-xs text-rose-600">{loadError}</div>
                ) : null}

                <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-5">
                  <div className="relative">
                    <textarea
                      value={draft}
                      onChange={(event) => setDraft(event.target.value.slice(0, MAX_CHAT_MESSAGE_LENGTH))}
                      placeholder="Type your message…"
                      rows={3}
                      maxLength={MAX_CHAT_MESSAGE_LENGTH}
                      aria-label="Type your message" className={`${chatInput} min-h-[76px] resize-none pr-16`}
                    />

                    <button
                      type="button"
                      onClick={handleSend}
                      aria-label="Send message"
                      disabled={sending || bootstrapping || !conversationId || !draft.trim()}
                      className={`absolute bottom-3 right-3 h-10 w-10 !rounded-xl !px-0 ${chatPrimaryButton}`}
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
