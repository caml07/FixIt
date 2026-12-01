import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("loads all available pages without requesting private ticket details", async () => {
  vi.stubEnv("VITE_TICKETS_MODE", "real");
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      const query = new URL(url, "https://example.invalid").searchParams;
      if (query.get("scope") === "assigned") {
        return new Response(
          JSON.stringify({ data: { items: [], page: { nextCursor: null } } }),
        );
      }
      if (query.get("scope") === "available") {
        const second = query.get("cursor") === "next";
        return new Response(
          JSON.stringify({
            data: {
              items: [
                {
                  id: second ? "two" : "one",
                  title: "Synthetic",
                  category: "NETWORK",
                  status: "OPEN",
                  reporterUrgency: "NORMAL",
                  effectivePriority: null,
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
              page: { nextCursor: second ? null : "next" },
            },
          }),
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
  const { ticketsApi } = await import("../lib/tickets");
  const items = await ticketsApi.list({
    userId: "agent",
    role: "SUPPORT_AGENT",
    displayName: "Agent",
    email: "agent@invalid.example",
  });
  expect(items.map((item) => item.id)).toEqual(["one", "two"]);
  expect(items.every((item) => item.summaryOnly)).toBe(true);
  expect(calls).toHaveLength(3);
});

it("surfaces a ticket list error instead of displaying an empty queue", async () => {
  vi.stubEnv("VITE_TICKETS_MODE", "real");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Unavailable" } }), {
        status: 503,
      }),
    ),
  );
  const { ticketsApi } = await import("../lib/tickets");
  await expect(
    ticketsApi.list({
      userId: "reporter",
      role: "REPORTER",
      displayName: "Reporter",
      email: "reporter@invalid.example",
    }),
  ).rejects.toThrow("Unavailable");
});
