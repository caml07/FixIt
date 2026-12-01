import { afterEach, expect, it, vi } from "vitest";
import { adminApi } from "../lib/admin";

afterEach(() => vi.unstubAllGlobals());
const user = {
  id: "id-1",
  displayName: "Synthetic",
  email: "synthetic@example.test",
  role: "REPORTER",
  accountStatus: "PENDING_PASSWORD_CHANGE",
};
const envelope = (data: unknown) =>
  new Response(JSON.stringify({ data }), { status: 200 });
it("lists every page and normalizes account IDs and statuses", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(envelope({ items: [user], page: { nextCursor: "next" } }))
    .mockResolvedValueOnce(
      envelope({
        items: [{ ...user, id: "id-2", accountStatus: "DISABLED" }],
        page: { nextCursor: null },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  const accounts = await adminApi.list();
  expect(accounts.map((a) => [a.userId, a.accountStatus])).toEqual([
    ["id-1", "PENDING_PASSWORD_CHANGE"],
    ["id-2", "DISABLED"],
  ]);
  expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/v1/admin/users?limit=50&cursor=next");
});
it("creates an account with current CSRF and returns the issued credential", async () => {
  const issued = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(envelope({ csrfToken: csrf }))
    .mockResolvedValueOnce(envelope({ user, temporaryPassword: issued }));
  vi.stubGlobal("fetch", fetchMock);
  const result = await adminApi.create({
    displayName: user.displayName,
    email: user.email,
    role: "REPORTER",
  });
  expect(result.user.userId).toBe("id-1");
  expect(result.temporaryPassword).toBe(issued);
  expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("X-CSRF-Token")).toBe(
    csrf,
  );
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body)).toEqual({
    displayName: user.displayName,
    email: user.email,
    role: "REPORTER",
  });
});
it("handles a disable response with no content and does not suppress access denial", async () => {
  const csrf = crypto.randomUUID();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(envelope({ csrfToken: csrf }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(envelope({ csrfToken: csrf }))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "Denied" } }),
        { status: 403 },
      ),
    );
  vi.stubGlobal("fetch", fetchMock);
  await expect(adminApi.change("id-1", "disable")).resolves.toBeUndefined();
  expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/v1/admin/users/id-1/disable");
  await expect(adminApi.change("id-1", "reactivate")).rejects.toMatchObject({
    status: 403,
  });
});

it("changes only a non-admin role with expected role and fresh CSRF", async () => {
  const csrf = crypto.randomUUID();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(envelope({ csrfToken: csrf }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    adminApi.changeRole("id-1", "REPORTER", "SUPPORT_AGENT"),
  ).resolves.toBeUndefined();
  expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/v1/admin/users/id-1/role");
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body)).toEqual({
    expectedRole: "REPORTER",
    role: "SUPPORT_AGENT",
  });
  expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("X-CSRF-Token")).toBe(
    csrf,
  );
});
