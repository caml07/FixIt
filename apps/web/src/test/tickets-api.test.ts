import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError } from "../lib/api";
import { ticketsApi } from "../lib/tickets";
import type { Ticket, User } from "../lib/types";

const reporter: User = {
  userId: "10000000-0000-4000-8000-000000000001",
  role: "REPORTER",
  displayName: "Jordan Reporter",
  email: "jordan@example.test",
};

const agent: User = {
  userId: "20000000-0000-4000-8000-000000000002",
  role: "SUPPORT_AGENT",
  displayName: "Casey Agent",
  email: "casey@example.test",
};

const admin: User = {
  userId: "30000000-0000-4000-8000-000000000003",
  role: "ADMIN",
  displayName: "Avery Admin",
  email: "avery@example.test",
};

const ticketId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const requestId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const createdAt = "2026-11-28T18:30:00.000Z";

function envelope<T>(data: T, status = 200): Response {
  return new Response(JSON.stringify({ data, requestId }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function ticketRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: ticketId,
    reporterId: reporter.userId,
    assigneeId: null,
    category: "NETWORK",
    title: "Shared drive unavailable",
    description: "The shared drive cannot be reached from the lab.",
    location: "Building A · Room 204",
    equipment: "Dell Latitude",
    reporterUrgency: "HIGH",
    effectivePriority: null,
    attachments: [],
    status: "OPEN",
    version: 1,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: ticketId,
    category: "NETWORK",
    title: "Shared drive unavailable",
    reporterUrgency: "HIGH",
    effectivePriority: null,
    status: "OPEN",
    createdAt,
    ...overrides,
  };
}

function ticketView(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: ticketId,
    reference: "FX-AAAAAAAA",
    title: "Shared drive unavailable",
    category: "NETWORK",
    status: "ASSIGNED",
    urgency: "HIGH",
    priority: null,
    reporterId: reporter.userId,
    reporterName: "Requester",
    assigneeId: agent.userId,
    assigneeName: agent.displayName,
    createdAt,
    updatedAt: createdAt,
    description: "The shared drive cannot be reached from the lab.",
    version: 3,
    attachments: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("VITE_TICKETS_MODE", "real");
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ticketsApi against Contract-First 0.5.0", () => {
  it("edits only allowed fields using the version visible when the form opened", async () => {
    const mock = vi.mocked(fetch);
    const csrf = crypto.randomUUID();
    mock
      .mockResolvedValueOnce(envelope({ csrfToken: csrf }))
      .mockResolvedValueOnce(envelope(ticketRecord({ version: 4, title: "Updated" })));
    const result = await ticketsApi.edit(
      ticketView({ status: "OPEN" }),
      {
        title: "Updated",
        description: "New description",
        category: "NETWORK",
        urgency: "NORMAL",
      },
      reporter,
    );
    expect(result.version).toBe(4);
    expect(mock.mock.calls[1]?.[0]).toBe(`/api/v1/tickets/${ticketId}`);
    expect(JSON.parse(String(mock.mock.calls[1]?.[1]?.body))).toEqual({
      title: "Updated",
      description: "New description",
      category: "NETWORK",
      reporterUrgency: "NORMAL",
      expectedVersion: 3,
    });
    expect(new Headers(mock.mock.calls[1]?.[1]?.headers).get("X-CSRF-Token")).toBe(
      csrf,
    );
  });
  it("reassigns with a reason and expectedVersion; preserves eligibility denials", async () => {
    const mock = vi.mocked(fetch);
    const csrf = crypto.randomUUID();
    mock.mockResolvedValueOnce(envelope({ csrfToken: csrf })).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "ASSIGNEE_INELIGIBLE", message: "Agent is not eligible." },
        }),
        { status: 409 },
      ),
    );
    await expect(
      ticketsApi.reassign(ticketView(), agent.userId, "Workload transfer", admin),
    ).rejects.toMatchObject({ status: 409, code: "ASSIGNEE_INELIGIBLE" });
    expect(mock.mock.calls[1]?.[0]).toBe(`/api/v1/tickets/${ticketId}/assignee`);
    expect(JSON.parse(String(mock.mock.calls[1]?.[1]?.body))).toEqual({
      assigneeId: agent.userId,
      reason: "Workload transfer",
      expectedVersion: 3,
    });
  });
  it("loads both permitted Support Agent scopes and maps summary-only records safely", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("scope=available")) {
        return envelope({
          items: [summary()],
          page: { nextCursor: null },
        });
      }
      if (url.includes("scope=assigned")) {
        return envelope({
          items: [
            summary({
              id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              status: "IN_PROGRESS",
            }),
          ],
          page: { nextCursor: null },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const tickets = await ticketsApi.list(agent);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      "/api/v1/tickets?limit=50&scope=assigned",
      "/api/v1/tickets?limit=50&scope=available",
    ]);
    expect(tickets).toHaveLength(2);
    expect(tickets[0]).toMatchObject({
      id: ticketId,
      reference: "FX-AAAAAAAA",
      reporterName: "Requester",
      assigneeId: null,
      assigneeName: null,
      version: null,
      description: "",
    });
    expect(tickets[1]).toMatchObject({
      assigneeId: agent.userId,
      assigneeName: agent.displayName,
      version: null,
    });
  });

  it("requests only the authenticated Reporter's own scope", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      envelope({ items: [summary()], page: { nextCursor: null } }),
    );

    const tickets = await ticketsApi.list(reporter);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "/api/v1/tickets?limit=50&scope=mine",
    );
    expect(tickets[0]).toMatchObject({
      reporterId: reporter.userId,
      reporterName: reporter.displayName,
      version: null,
    });
  });

  it("follows ticket-list cursors instead of silently truncating a scope", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(
        envelope({ items: [summary()], page: { nextCursor: "next-page" } }),
      )
      .mockResolvedValueOnce(
        envelope({
          items: [summary({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" })],
          page: { nextCursor: null },
        }),
      );

    const tickets = await ticketsApi.list(reporter);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "/api/v1/tickets?limit=50&scope=mine&cursor=next-page",
    );
    expect(tickets).toHaveLength(2);
  });

  it("requests the Admin all scope without inventing user identities", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      envelope({
        items: [summary({ status: "ASSIGNED" })],
        page: { nextCursor: null },
      }),
    );

    const tickets = await ticketsApi.list(admin);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "/api/v1/tickets?limit=50&scope=all",
    );
    expect(tickets[0]).toMatchObject({
      reporterName: "Requester",
      assigneeName: "Assigned agent",
      version: null,
    });
  });

  it("fetches a full, authorized ticket detail and preserves server version and attachments", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      envelope(
        ticketRecord({
          assigneeId: agent.userId,
          status: "IN_PROGRESS",
          version: 7,
          attachments: [
            {
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              contentType: "image/png",
              sizeBytes: 4096,
              uploadedAt: createdAt,
            },
          ],
        }),
      ),
    );

    const ticket = await ticketsApi.get(ticketId, reporter);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`/api/v1/tickets/${ticketId}`);
    expect(ticket).toMatchObject({
      reporterName: reporter.displayName,
      assigneeName: "Assigned agent",
      version: 7,
      description: "The shared drive cannot be reached from the lab.",
      attachments: [{ contentType: "image/png", sizeBytes: 4096 }],
    });
  });

  it("obtains a session-bound CSRF token and sends reporterUrgency on ticket creation", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(envelope({ csrfToken: "csrf" }))
      .mockResolvedValueOnce(envelope(ticketRecord(), 201));

    const ticket = await ticketsApi.create(
      {
        title: "Shared drive unavailable",
        description: "The shared drive cannot be reached from the lab.",
        category: "NETWORK",
        urgency: "HIGH",
        location: "Building A · Room 204",
        equipment: "Dell Latitude",
      },
      reporter,
    );

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/auth/csrf",
      expect.objectContaining({ credentials: "include" }),
    );
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe("/api/v1/tickets");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf");
    expect(JSON.parse(String(init?.body))).toEqual({
      title: "Shared drive unavailable",
      description: "The shared drive cannot be reached from the lab.",
      category: "NETWORK",
      reporterUrgency: "HIGH",
      location: "Building A · Room 204",
      equipment: "Dell Latitude",
    });
    expect(ticket.version).toBe(1);
  });

  it("does not create a ticket if obtaining a CSRF token fails", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Not signed in" } }), {
        status: 401,
      }),
    );
    await expect(
      ticketsApi.create(
        {
          title: "Network",
          description: "Offline",
          category: "NETWORK",
          urgency: "HIGH",
        },
        reporter,
      ),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses expectedVersion and the contract's `to` field for status changes", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(envelope({ csrfToken: "csrf" }))
      .mockResolvedValueOnce(
        envelope(ticketRecord({ status: "IN_PROGRESS", version: 4 })),
      );

    await ticketsApi.updateStatus(ticketView(), "IN_PROGRESS", agent);

    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe(`/api/v1/tickets/${ticketId}/status`);
    expect(init?.method).toBe("PATCH");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf");
    expect(JSON.parse(String(init?.body))).toEqual({
      to: "IN_PROGRESS",
      expectedVersion: 3,
    });
  });

  it("sends expectedVersion and a reason when changing official priority", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(envelope({ csrfToken: "csrf" }))
      .mockResolvedValueOnce(
        envelope(
          ticketRecord({
            status: "IN_PROGRESS",
            effectivePriority: "P1_CRITICAL",
            version: 4,
          }),
        ),
      );

    await ticketsApi.updatePriority(
      ticketView(),
      "P1_CRITICAL",
      agent,
      "The outage blocks a scheduled lab session.",
    );

    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe(`/api/v1/tickets/${ticketId}/priority`);
    expect(JSON.parse(String(init?.body))).toEqual({
      priority: "P1_CRITICAL",
      expectedVersion: 3,
      reason: "The outage blocks a scheduled lab session.",
    });
  });

  it("uploads evidence as multipart form data with CSRF and the current version", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(envelope({ csrfToken: "csrf" }))
      .mockResolvedValueOnce(envelope(ticketRecord({ version: 4 }), 201));
    const file = new File([new Uint8Array([1, 2, 3])], "evidence.png", {
      type: "image/png",
    });

    await ticketsApi.uploadAttachment(ticketView(), file, agent);

    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe(`/api/v1/tickets/${ticketId}/attachments`);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("csrf");
    expect(init?.body).toBeInstanceOf(FormData);
    const formData = init?.body as FormData;
    expect(formData.get("expectedVersion")).toBe("3");
    expect(formData.get("file")).toBe(file);
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
  });

  it("maps timeline events without inventing actor identities", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      envelope({
        items: [
          {
            id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            ticketId,
            actorUserId: agent.userId,
            eventType: "CLAIMED",
            ticketVersion: 2,
            fromStatus: "OPEN",
            toStatus: "ASSIGNED",
            recordedAt: createdAt,
            reason: null,
          },
        ],
        nextCursor: null,
      }),
    );

    const events = await ticketsApi.events(ticketId, agent);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `/api/v1/tickets/${ticketId}/events?limit=50`,
    );
    expect(events[0]).toMatchObject({
      label: "Ticket claimed",
      actor: agent.displayName,
      createdAt,
    });
  });

  it("loads every timeline page before returning the activity list", async () => {
    const fetchMock = vi.mocked(fetch);
    const event = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      ticketId,
      actorUserId: agent.userId,
      eventType: "CLAIMED",
      ticketVersion: 2,
      fromStatus: "OPEN",
      toStatus: "ASSIGNED",
      recordedAt: createdAt,
      reason: null,
    };
    fetchMock
      .mockResolvedValueOnce(envelope({ items: [event], nextCursor: "older-events" }))
      .mockResolvedValueOnce(envelope({ items: [event], nextCursor: null }));

    const events = await ticketsApi.events(ticketId, agent);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      `/api/v1/tickets/${ticketId}/events?limit=50&cursor=older-events`,
    );
    expect(events).toHaveLength(2);
  });

  it("preserves HTTP status, API code, request ID and Retry-After for recovery UI", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: "FORBIDDEN", message: "Permission denied." },
            requestId,
          }),
          {
            status: 403,
            headers: { "Content-Type": "application/json", "Retry-After": "4" },
          },
        ),
    );

    await expect(ticketsApi.list(agent)).rejects.toMatchObject({
      name: "ApiError",
      status: 403,
      code: "FORBIDDEN",
      requestId,
      retryAfterSeconds: 4,
    } satisfies Partial<ApiError>);
  });
});
