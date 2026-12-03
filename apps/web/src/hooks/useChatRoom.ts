import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { ApiError, apiRequest } from "../lib/api";
import type { ChatMessage } from "../lib/types";

type RoomState = "locked" | "connecting" | "connected" | "offline" | "error";
type ChatPublicError = { code?: string; message?: string };
type Ack = { ok: boolean; error?: ChatPublicError };

interface UseChatRoomOptions {
  ticketId: string;
  enabled: boolean;
  canSend: boolean;
  onUnauthorized?: () => void;
}

const chatErrorStatuses: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION_ERROR: 422,
  RATE_LIMITED: 429,
  DEPENDENCY_UNAVAILABLE: 503,
};

function chatApiError(error?: ChatPublicError): ApiError {
  const code = error?.code ?? "DEPENDENCY_UNAVAILABLE";
  return new ApiError({
    status: chatErrorStatuses[code] ?? 503,
    code,
    message: error?.message ?? "The conversation service is temporarily unavailable.",
  });
}

function socketPublicError(cause: unknown): ChatPublicError | undefined {
  if (!cause || typeof cause !== "object" || !("data" in cause)) return undefined;
  const data = cause.data;
  if (!data || typeof data !== "object") return undefined;
  const value = data as ChatPublicError;
  return typeof value.code === "string" ? value : undefined;
}

export function useChatRoom({
  ticketId,
  enabled,
  canSend,
  onUnauthorized,
}: UseChatRoomOptions) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [state, setState] = useState<RoomState>(enabled ? "connecting" : "locked");
  const [error, setError] = useState<unknown | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const pendingMessage = useRef<{ body: string; id: string } | null>(null);
  const history = useRef({
    messages: new Map<string, ChatMessage>(),
    anchor: null as string | null,
    cursor: null as string | null,
    seen: new Set<string>(),
  });
  const request = useRef<AbortController | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const mergeMessages = useCallback(
    (incoming: ChatMessage[], discard?: Set<string>) => {
      const current = history.current.messages;
      for (const id of discard ?? []) current.delete(id);
      for (const message of incoming) current.set(message.id, message);
      setMessages(
        [...current.values()].sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
        ),
      );
    },
    [],
  );

  const clearHistory = useCallback(() => {
    request.current?.abort();
    request.current = null;
    history.current = {
      messages: new Map(),
      anchor: null,
      cursor: null,
      seen: new Set(),
    };
    setMessages([]);
    setHasOlder(false);
    setLoadingOlder(false);
  }, []);

  const reportError = useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) onUnauthorized?.();
      setError(cause);
    },
    [onUnauthorized],
  );

  const fetchPage = useCallback(
    async (cursor: string | null, seen: Set<string>, signal: AbortSignal) => {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const data = await apiRequest<{
        items: ChatMessage[];
        nextCursor: string | null;
      }>(`/api/v1/tickets/${ticketId}/messages?${query.toString()}`, { signal });
      const next = data.nextCursor ?? null;
      if (next !== null && (typeof next !== "string" || !next || seen.has(next))) {
        throw new ApiError({
          status: 503,
          code: "PAGINATION_ERROR",
          message: "The conversation history could not be recovered.",
        });
      }
      return { items: data.items, next };
    },
    [ticketId],
  );

  const loadHistory = useCallback(async () => {
    request.current?.abort();
    const operation = new AbortController();
    request.current = operation;
    setLoadingOlder(false);
    const previous = history.current;
    const baseline = new Set(previous.messages.keys());
    const recovered: ChatMessage[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let anchor: string | null = null;
    let overlap = false;
    try {
      // Initial load is one page; reconnect/send scans at most twenty pages
      // to recover the interval since the last confirmed REST anchor.
      for (let page = 0; page < 20; page++) {
        const { items, next } = await fetchPage(cursor, seen, operation.signal);
        if (operation.signal.aborted) return false;
        if (page === 0) anchor = items.at(-1)?.id ?? null;
        recovered.push(...items);
        overlap =
          previous.anchor !== null && items.some((item) => item.id === previous.anchor);
        cursor = next;
        if (next) seen.add(next);
        if (!previous.anchor || overlap || !next) break;
      }
      if (operation.signal.aborted) return false;
      // If the gap exceeds the bounded recovery window, present a contiguous
      // recent history, not two disconnected ranges. Older pages remain accessible.
      mergeMessages(recovered, previous.anchor && !overlap ? baseline : undefined);
      history.current.anchor = anchor;
      if (!overlap) {
        history.current.cursor = cursor;
        history.current.seen = seen;
        setHasOlder(cursor !== null);
      }
      return true;
    } catch (cause) {
      if (operation.signal.aborted) return false;
      throw cause;
    } finally {
      if (request.current === operation) request.current = null;
    }
  }, [fetchPage, mergeMessages]);

  const loadOlder = useCallback(async () => {
    const { cursor, seen } = history.current;
    if (!cursor || request.current || !socketRef.current?.connected) return;
    const operation = new AbortController();
    request.current = operation;
    setLoadingOlder(true);
    try {
      const { items, next } = await fetchPage(cursor, seen, operation.signal);
      if (operation.signal.aborted) return;
      mergeMessages(items);
      history.current.cursor = next;
      if (next) seen.add(next);
      setHasOlder(next !== null);
      setError(null);
    } catch (cause) {
      if (operation.signal.aborted) return;
      if (cause instanceof ApiError && cause.code === "PAGINATION_ERROR") {
        history.current.cursor = null;
        setHasOlder(false);
      }
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        clearHistory();
        setState("error");
      }
      reportError(cause);
    } finally {
      if (request.current === operation) {
        request.current = null;
        setLoadingOlder(false);
      }
    }
  }, [clearHistory, fetchPage, mergeMessages, reportError]);

  useEffect(() => {
    pendingMessage.current = null;
    clearHistory();
    if (!enabled) {
      setState("locked");
      setError(null);
      return;
    }

    let disposed = false;
    let connectionEpoch = 0;
    let joining = false;
    let joined = false;
    let accessDenied = false;
    setState("connecting");
    setError(null);
    const socket = io({
      path: "/socket.io",
      transports: ["websocket"],
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: 8,
      reconnectionDelay: 700,
    });
    socketRef.current = socket;

    async function joinRoom() {
      if (disposed || joining || !socket.connected || accessDenied) return;
      joining = true;
      const epoch = ++connectionEpoch;
      setState("connecting");
      setError(null);
      try {
        const ack = (await socket
          .timeout(5000)
          .emitWithAck("ticket:join", { ticketId })) as Ack;
        if (disposed || epoch !== connectionEpoch) return;
        if (!ack.ok) throw chatApiError(ack.error);
        const recovered = await loadHistory();
        if (!disposed && epoch === connectionEpoch && recovered) {
          joined = true;
          setState("connected");
        }
      } catch (cause) {
        if (!disposed && epoch === connectionEpoch) {
          if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
            accessDenied = true;
            clearHistory();
          }
          setState("error");
          reportError(cause);
        }
      } finally {
        if (epoch === connectionEpoch) joining = false;
      }
    }

    socket.on("connect", () => {
      accessDenied = false;
      void joinRoom();
    });

    socket.on("chat:message", (message: ChatMessage) => {
      if (!disposed && !accessDenied) mergeMessages([message]);
    });
    socket.on("disconnect", () => {
      if (!disposed) {
        connectionEpoch++;
        joining = false;
        joined = false;
        request.current?.abort();
        request.current = null;
        setLoadingOlder(false);
        setState("offline");
        reportError(new TypeError("The live conversation connection was interrupted."));
      }
    });

    // A successful WebSocket handshake does not guarantee that the room join
    // or an individual broadcast succeeded. Recover from persisted history.
    const timer = window.setInterval(() => {
      if (disposed || !socket.connected || accessDenied || joining) return;
      if (!joined) {
        void joinRoom();
        return;
      }
      if (request.current || pendingMessage.current) return;
      const epoch = connectionEpoch;
      void loadHistory().catch((cause) => {
        if (disposed || epoch !== connectionEpoch) return;
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
          accessDenied = true;
          joined = false;
          clearHistory();
          setState("error");
          reportError(cause);
        }
      });
    }, 5000);
    socket.on("connect_error", (cause: unknown) => {
      if (!disposed) {
        setState("offline");
        const publicError = socketPublicError(cause);
        if (
          publicError &&
          ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(publicError.code ?? "")
        )
          clearHistory();
        reportError(
          publicError
            ? chatApiError(publicError)
            : new TypeError(
                "The live conversation connection is unavailable. Retrying automatically.",
              ),
        );
      }
    });

    return () => {
      disposed = true;
      window.clearInterval(timer);
      pendingMessage.current = null;
      request.current?.abort();
      request.current = null;
      socket.disconnect();
      socketRef.current = null;
    };
  }, [clearHistory, enabled, loadHistory, mergeMessages, reportError, ticketId]);

  const send = useCallback(
    async (body: string) => {
      const socket = socketRef.current;
      if (!canSend) {
        throw new ApiError({
          status: 403,
          code: "FORBIDDEN",
          message: "This conversation is read-only.",
        });
      }
      if (!socket?.connected) {
        throw new TypeError("The live connection is not ready yet.");
      }
      if (pendingMessage.current?.body !== body) {
        pendingMessage.current = { body, id: crypto.randomUUID() };
      }
      const pending = pendingMessage.current;
      const ack = (await socket.timeout(5000).emitWithAck("chat:send", {
        ticketId,
        clientMessageId: pending.id,
        body,
      })) as Ack;
      if (socketRef.current !== socket || pendingMessage.current !== pending)
        throw new TypeError(
          "The conversation changed before the message response arrived.",
        );
      if (!ack.ok) {
        const cause = chatApiError(ack.error);
        reportError(cause);
        throw cause;
      }
      try {
        if (!(await loadHistory()))
          throw new TypeError("The message response could not be reconciled.");
        if (pendingMessage.current === pending) pendingMessage.current = null;
      } catch (cause) {
        if (socketRef.current === socket && pendingMessage.current === pending)
          reportError(cause);
        throw cause;
      }
    },
    [canSend, loadHistory, reportError, ticketId],
  );

  const retry = useCallback(() => {
    const socket = socketRef.current;
    if (!socket) return;
    if (socket.connected) socket.disconnect();
    setState("connecting");
    setError(null);
    socket.connect();
  }, []);

  return { messages, state, error, send, retry, hasOlder, loadingOlder, loadOlder };
}
