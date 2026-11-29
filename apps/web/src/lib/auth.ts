import { ApiError, apiRequest } from "./api";
import type { Role, User } from "./types";

export const previewAuth =
  import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE !== "real";

type AuthSession = { user: User; mustChangePassword: boolean };
type AuthSessionPayload = {
  user?: User & { id?: string };
  mustChangePassword?: boolean;
};

function normalizeSession(data: AuthSessionPayload): AuthSession {
  const user = data.user;
  const userId = user?.userId ?? user?.id;
  if (!user || !userId) {
    throw new ApiError({
      status: 502,
      code: "INVALID_RESPONSE",
      message: "We could not verify your session.",
    });
  }
  if (!previewAuth && typeof data.mustChangePassword !== "boolean") {
    throw new ApiError({
      status: 502,
      code: "INVALID_RESPONSE",
      message: "We could not verify your session.",
    });
  }
  return {
    user: { ...user, userId },
    mustChangePassword: data.mustChangePassword === true,
  };
}

const jsonHeaders: HeadersInit = { "Content-Type": "application/json" };

export const authApi = {
  async current(): Promise<AuthSession> {
    const path = previewAuth ? "/__dev/auth/session" : "/api/v1/auth/me";
    return normalizeSession(await apiRequest<AuthSessionPayload>(path));
  },

  async login(email: string, password: string): Promise<AuthSession> {
    const path = previewAuth ? "/__dev/auth/login" : "/api/v1/auth/login";
    const data = await apiRequest<AuthSessionPayload>(path, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ email, password }),
    });
    return normalizeSession(data);
  },

  async activate(
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
    personal = false,
  ): Promise<void> {
    await apiRequest<unknown>(
      personal ? "/api/v1/auth/password/change" : "/api/v1/auth/password/activate",
      {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      },
      { csrf: true },
    );
  },

  async logout(): Promise<void> {
    if (previewAuth) {
      await apiRequest<unknown>("/__dev/auth/logout", { method: "POST" });
      return;
    }
    await apiRequest<unknown>(
      "/api/v1/auth/logout",
      { method: "POST" },
      { csrf: true },
    );
  },
};

export function defaultPathForRole(role: Role): string {
  if (role === "REPORTER") return "/requests";
  if (role === "ADMIN") return "/all-tickets";
  return "/inbox";
}
