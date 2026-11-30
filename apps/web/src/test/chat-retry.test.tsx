import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";

const socket = vi.hoisted(() => {
  const handlers = new Map<string, (...args: never[]) => void>();
  return {
    handlers,
    connected: true,
    on: vi.fn((event: string, handler: (...args: never[]) => void) =>
      handlers.set(event, handler),
    ),
    emit: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn(),
    timeout: vi.fn(),
  };
});
vi.mock("socket.io-client", () => ({ io: () => socket }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  socket.handlers.clear();
});

it("reuses the message id when a send times out and is retried", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementation(
        async () =>
          new Response(JSON.stringify({ data: { items: [] } }), { status: 200 }),
      ),
  );
  const sent: string[] = [];
  let first = true;
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async (event: string, data: { clientMessageId?: string }) => {
      if (event === "ticket:join") return { ok: true };
      sent.push(data.clientMessageId ?? "");
      if (first) {
        first = false;
        throw new Error("timeout");
      }
      return { ok: true };
    },
  }));
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({ ticketId: "ticket", enabled: true, canSend: true }),
  );
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  await waitFor(() => expect(result.current.state).toBe("connected"));
  await expect(result.current.send("Hello")).rejects.toThrow("timeout");
  await act(async () => {
    await result.current.send("Hello");
  });
  expect(sent).toHaveLength(2);
  expect(sent[0]).toBe(sent[1]);
  unmount();
});

it("reconnects when joining the ticket failed while the socket stayed connected", async () => {
  socket.disconnect.mockClear();
  socket.connect.mockClear();
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async () => ({ ok: false, error: { message: "Unavailable" } }),
  }));
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({ ticketId: "ticket", enabled: true, canSend: true }),
  );
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  await waitFor(() => expect(result.current.state).toBe("error"));
  expect(result.current.error).toBeInstanceOf(ApiError);
  expect((result.current.error as ApiError).status).toBe(503);
  act(() => result.current.retry());
  expect(socket.disconnect).toHaveBeenCalledOnce();
  expect(socket.connect).toHaveBeenCalledOnce();
  unmount();
});

it("opens the room when an OPEN ticket becomes assigned after the detail page mounts", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { items: [], nextCursor: null } }), {
        status: 200,
      }),
    ),
  );
  socket.on.mockClear();
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async () => ({ ok: true }),
  }));

  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, rerender, unmount } = renderHook(
    ({ enabled }: { enabled: boolean }) =>
      useChatRoom({ ticketId: "ticket", enabled, canSend: enabled }),
    { initialProps: { enabled: false } },
  );

  expect(result.current.state).toBe("locked");
  rerender({ enabled: true });
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  await waitFor(() => expect(result.current.state).toBe("connected"));
  expect(socket.on).toHaveBeenCalledWith("connect", expect.any(Function));
  unmount();
});

it("expires the local session when the Chat handshake reports UNAUTHORIZED", async () => {
  const onUnauthorized = vi.fn();
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({
      ticketId: "ticket",
      enabled: true,
      canSend: true,
      onUnauthorized,
    }),
  );
  const connectError = socket.handlers.get("connect_error");
  expect(connectError).toBeDefined();

  act(() => {
    connectError?.(
      Object.assign(new Error("Unauthorized"), {
        data: { code: "UNAUTHORIZED", message: "Session expired." },
      }) as never,
    );
  });

  expect(onUnauthorized).toHaveBeenCalledOnce();
  expect(result.current.error).toBeInstanceOf(ApiError);
  expect((result.current.error as ApiError).status).toBe(401);
  unmount();
});

it("recovers a conversation longer than one thousand messages", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async (input: string) => {
      const cursor = new URL(input, "https://fixit.test").searchParams.get("cursor");
      const page = cursor ? Number(cursor) : 0;
      const items = Array.from({ length: 50 }, (_, i) => ({
        id: `message-${page * 50 + i}`,
        createdAt: new Date((page * 50 + i) * 1000).toISOString(),
      }));
      return new Response(
        JSON.stringify({
          data: { items, nextCursor: page < 20 ? String(page + 1) : null },
        }),
        { status: 200 },
      );
    }),
  );
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async () => ({ ok: true }),
  }));
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({ ticketId: "ticket", enabled: true, canSend: true }),
  );
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  await waitFor(() => expect(result.current.state).toBe("connected"));
  expect(result.current.messages).toHaveLength(1050);
  unmount();
});

it("stops recovery if the server repeats a pagination cursor", async () => {
  const fetchHistory = vi.fn().mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { items: [], nextCursor: "same" } }), {
        status: 200,
      }),
  );
  vi.stubGlobal("fetch", fetchHistory);
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async () => ({ ok: true }),
  }));
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({ ticketId: "ticket", enabled: true, canSend: true }),
  );
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  await waitFor(() => expect(result.current.state).toBe("error"));
  expect(fetchHistory).toHaveBeenCalledTimes(2);
  expect(result.current.error).toMatchObject({ code: "PAGINATION_ERROR" });
  unmount();
});
