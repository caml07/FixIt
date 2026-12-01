import { ApiError, apiRequest } from "./api";
import type { Role, User } from "./types";

export type AccountStatus = "ACTIVE" | "PENDING_PASSWORD_CHANGE" | "DISABLED";
export type Account = User & { accountStatus: AccountStatus };
type AccountPayload = Omit<Account, "userId"> & { id: string };
export type AccountAction = "reset-password" | "disable" | "reactivate";
const path = "/api/v1/admin/users";
function normalize({ id, ...user }: AccountPayload): Account {
  return { ...user, userId: id };
}
type Issued = { user: AccountPayload; temporaryPassword: string };
export const adminApi = {
  async list(): Promise<Account[]> {
    const accounts: Account[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const page: { items: AccountPayload[]; page: { nextCursor: string | null } } =
        await apiRequest(`${path}?${query}`);
      accounts.push(...page.items.map(normalize));
      cursor = page.page.nextCursor;
      if (cursor && seen.has(cursor))
        throw new ApiError({
          status: 502,
          code: "INVALID_RESPONSE",
          message: "Account pagination did not advance.",
        });
      if (cursor) seen.add(cursor);
    } while (cursor);
    return accounts;
  },
  async create(input: {
    displayName: string;
    email: string;
    role: Exclude<Role, "ADMIN">;
  }) {
    const data = await apiRequest<Issued>(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      { csrf: true },
    );
    return { user: normalize(data.user), temporaryPassword: data.temporaryPassword };
  },
  async changeRole(
    userId: string,
    expectedRole: Exclude<Role, "ADMIN">,
    role: Exclude<Role, "ADMIN">,
  ) {
    return apiRequest<void>(
      `${path}/${encodeURIComponent(userId)}/role`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRole, role }),
      },
      { csrf: true },
    );
  },
  async change(userId: string, action: AccountAction) {
    return apiRequest<{ temporaryPassword?: string } | undefined>(
      `${path}/${encodeURIComponent(userId)}/${action}`,
      { method: "POST" },
      { csrf: true },
    );
  },
};
