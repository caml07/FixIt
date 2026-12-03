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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  socket.handlers.clear();
});

it("retries a failed room join automatically and recovers a missed broadcast from history", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const message = {
    id: "missed",
    createdAt: new Date(0).toISOString(),
    body: "Persisted message",
  };
  const historyFetch = vi.fn().mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { items: [], nextCursor: null } }), {
        status: 200,
      }),
  );
  vi.stubGlobal("fetch", historyFetch);
  let attempts = 0;
  socket.timeout.mockImplementation(() => ({
    emitWithAck: async () =>
      ++attempts === 1
        ? { ok: false, error: { code: "DEPENDENCY_UNAVAILABLE" } }
        : { ok: true },
  }));
  const { useChatRoom } = await import("../hooks/useChatRoom");
  const { result, unmount } = renderHook(() =>
    useChatRoom({ ticketId: "ticket", enabled: true, canSend: true }),
  );
  await act(async () => {
    socket.handlers.get("connect")?.();
  });
  expect(result.current.state).toBe("error");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(result.current.state).toBe("connected");
  historyFetch.mockImplementation(
    async () =>
      new Response(JSON.stringify({ data: { items: [message], nextCursor: null } }), {
        status: 200,
      }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(result.current.messages).toEqual([message]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(result.current.messages).toEqual([message]);
  unmount();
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

it("loads a long conversation progressively, without scanning it again after a send", async () => {
  const historyFetch = vi.fn(async (input: string) => {
    const cursor = new URL(input, "https://fixit.test").searchParams.get("cursor");
    const page = cursor ? Number(cursor) : 0;
    const items = Array.from({ length: 50 }, (_, i) => ({
      id: `message-${1050 - page * 50 - i}`,
      createdAt: new Date((1050 - page * 50 - i) * 1000).toISOString(),
    })).reverse();
    return new Response(
      JSON.stringify({
        data: { items, nextCursor: page < 20 ? String(page + 1) : null },
      }),
      { status: 200 },
    );
  });
  vi.stubGlobal("fetch", historyFetch);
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
  expect(historyFetch).toHaveBeenCalledTimes(1);
  expect(result.current.messages).toHaveLength(50);
  for (let page = 1; page <= 20; page++) {
    await act(async () => {
      await result.current.loadOlder();
    });
    expect(result.current.messages).toHaveLength((page + 1) * 50);
  }
  expect(result.current.hasOlder).toBe(false);
  await act(async () => {
    await result.current.send("Hello");
  });
  expect(historyFetch).toHaveBeenCalledTimes(22);
  expect(result.current.messages).toHaveLength(1050);
  unmount();
});

it("rejects a repeated cursor without discarding already loaded history", async () => {
  const historyFetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          data: {
            items: [{ id: "known", createdAt: new Date(0).toISOString() }],
            nextCursor: "same",
          },
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal("fetch", historyFetch);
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
  await act(async () => {
    await result.current.loadOlder();
  });
  expect(historyFetch).toHaveBeenCalledTimes(2);
  expect(result.current.error).toMatchObject({ code: "PAGINATION_ERROR" });
  expect(result.current.messages).toHaveLength(1);
  expect(result.current.hasOlder).toBe(false);
  unmount();
});

it("reconnects from the newest page until the previously confirmed history overlaps", async () => {
  const msg = (i: number) => ({
    id: `m-${i}`,
    createdAt: new Date(i * 1000).toISOString(),
  });
  let reconnected = false;
  const historyFetch = vi.fn(async (input: string) => {
    const cursor = new URL(input, "https://fixit.test").searchParams.get("cursor");
    const items = !reconnected
      ? [msg(1), msg(2)]
      : cursor
        ? [msg(2), msg(3)]
        : [msg(4), msg(5)];
    return new Response(
      JSON.stringify({
        data: { items, nextCursor: reconnected && !cursor ? "older" : null },
      }),
      { status: 200 },
    );
  });
  vi.stubGlobal("fetch", historyFetch);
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
  reconnected = true;
  await act(async () => {
    socket.handlers.get("disconnect")?.();
    socket.handlers.get("connect")?.();
  });
  await waitFor(() =>
    expect(result.current.messages.map((m) => m.id)).toEqual([
      "m-1",
      "m-2",
      "m-3",
      "m-4",
      "m-5",
    ]),
  );
  expect(historyFetch).toHaveBeenCalledTimes(3);
  unmount();
});
