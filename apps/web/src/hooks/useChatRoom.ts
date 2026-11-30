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

  const mergeMessages = useCallback((incoming: ChatMessage[]) => {
    setMessages((current) => {
      const merged = new Map(current.map((message) => [message.id, message]));
      for (const message of incoming) merged.set(message.id, message);
      return [...merged.values()].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      );
    });
  }, []);

  const reportError = useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) onUnauthorized?.();
      setError(cause);
    },
    [onUnauthorized],
  );

  const loadHistory = useCallback(async () => {
    const history: ChatMessage[] = [];
    let cursor: string | null = null;
    const seenCursors = new Set<string>();
    while (true) {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const data = await apiRequest<{
        items: ChatMessage[];
        nextCursor: string | null;
      }>(`/api/v1/tickets/${ticketId}/messages?${query.toString()}`);
      history.push(...data.items);
      cursor = data.nextCursor;
      if (!cursor) {
        mergeMessages(history);
        return;
      }
      if (seenCursors.has(cursor)) {
        throw new ApiError({
          status: 503,
          code: "PAGINATION_ERROR",
          message: "The conversation history could not be recovered.",
        });
      }
      seenCursors.add(cursor);
    }
  }, [mergeMessages, ticketId]);

  useEffect(() => {
    pendingMessage.current = null;
    if (!enabled) {
      setState("locked");
      setMessages([]);
      setError(null);
      return;
    }

    let disposed = false;
    setState("connecting");
    setMessages([]);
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

    socket.on("connect", async () => {
      if (disposed) return;
      setState("connecting");
      setError(null);
      try {
        const ack = (await socket
          .timeout(5000)
          .emitWithAck("ticket:join", { ticketId })) as Ack;
        if (!ack.ok) throw chatApiError(ack.error);
        await loadHistory();
        if (!disposed) setState("connected");
      } catch (cause) {
        if (!disposed) {
          setState("error");
          reportError(cause);
        }
      }
    });

    socket.on("chat:message", (message: ChatMessage) => {
      if (!disposed) mergeMessages([message]);
    });
    socket.on("disconnect", () => {
      if (!disposed) {
        setState("offline");
        reportError(new TypeError("The live conversation connection was interrupted."));
      }
    });
    socket.on("connect_error", (cause: unknown) => {
      if (!disposed) {
        setState("offline");
        const publicError = socketPublicError(cause);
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
      if (socket.connected) {
        socket.emit("ticket:leave", { ticketId }, () => socket.disconnect());
      } else {
        socket.disconnect();
      }
      socketRef.current = null;
    };
  }, [enabled, loadHistory, mergeMessages, reportError, ticketId]);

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
      const ack = (await socket.timeout(5000).emitWithAck("chat:send", {
        ticketId,
        clientMessageId: pendingMessage.current.id,
        body,
      })) as Ack;
      if (!ack.ok) {
        const cause = chatApiError(ack.error);
        reportError(cause);
        throw cause;
      }
      try {
        await loadHistory();
        pendingMessage.current = null;
      } catch (cause) {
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

  return { messages, state, error, send, retry };
}
