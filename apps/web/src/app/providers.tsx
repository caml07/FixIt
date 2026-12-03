import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { io } from "socket.io-client";
import { useMountEffect } from "../hooks/useMountEffect";
import { ApiError } from "../lib/api";
import { authApi } from "../lib/auth";
import { categoryOptions } from "../lib/fixtures";
import { isPreviewTickets, ticketsApi } from "../lib/tickets";
import type {
  ActivityItem,
  Priority,
  Ticket,
  TicketCategory,
  TicketDraft,
  TicketStatus,
  User,
} from "../lib/types";

export type AuthState =
  | { status: "loading"; user: null }
  | { status: "signed-out"; user: null }
  | { status: "error"; user: null; error: unknown }
  | { status: "password-change"; user: User }
  | { status: "signed-in"; user: User };

interface AuthContextValue {
  state: AuthState;
  signIn: (email: string, password: string) => Promise<User>;
  signOut: () => Promise<void>;
  activate: (
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
    personal?: boolean,
  ) => Promise<void>;
  retrySession: () => Promise<void>;
  expireSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<AuthState>({ status: "loading", user: null });

  useMountEffect(() => {
    let active = true;
    authApi
      .current()
      .then(({ user, mustChangePassword }) => {
        if (active)
          setState({
            status: mustChangePassword ? "password-change" : "signed-in",
            user,
          });
      })
      .catch((cause) => {
        if (!active) return;
        if (cause instanceof ApiError && cause.status === 401) {
          setState({ status: "signed-out", user: null });
        } else {
          setState({ status: "error", user: null, error: cause });
        }
      });
    return () => {
      active = false;
    };
  });

  const signIn = useCallback(async (email: string, password: string) => {
    const { user, mustChangePassword } = await authApi.login(email, password);
    setState({ status: mustChangePassword ? "password-change" : "signed-in", user });
    return user;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await authApi.logout();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setState({ status: "signed-out", user: null });
        return;
      }
      throw cause;
    }
    setState({ status: "signed-out", user: null });
  }, []);

  const activate = useCallback(
    async (
      currentPassword: string,
      newPassword: string,
      confirmPassword: string,
      personal = false,
    ) => {
      try {
        await authApi.activate(currentPassword, newPassword, confirmPassword, personal);
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) {
          setState({ status: "signed-out", user: null });
        }
        throw cause;
      }
      setState({ status: "signed-out", user: null });
    },
    [],
  );

  const retrySession = useCallback(async () => {
    setState({ status: "loading", user: null });
    try {
      const { user, mustChangePassword } = await authApi.current();
      setState({ status: mustChangePassword ? "password-change" : "signed-in", user });
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setState({ status: "signed-out", user: null });
      } else {
        setState({ status: "error", user: null, error: cause });
      }
      throw cause;
    }
  }, []);

  const expireSession = useCallback(() => {
    setState({ status: "signed-out", user: null });
  }, []);

  const value = useMemo(
    () => ({ state, signIn, signOut, activate, retrySession, expireSession }),
    [signIn, signOut, activate, retrySession, expireSession, state],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider.");
  return value;
}

interface TicketsContextValue {
  tickets: Ticket[];
  isLoading: boolean;
  error: unknown | null;
  categories: TicketCategory[];
  categoriesError: unknown | null;
  isPreview: boolean;
  ticketSignal: { ticketId: string | null; version: number } | null;
  refresh: () => Promise<void>;
  loadTicket: (ticketId: string) => Promise<Ticket>;
  loadEvents: (ticketId: string) => Promise<ActivityItem[]>;
  createTicket: (draft: TicketDraft) => Promise<Ticket>;
  claimTicket: (ticketId: string, agent: User) => Promise<Ticket>;
  uploadAttachment: (ticketId: string, file: File) => Promise<Ticket>;
  updateStatus: (ticketId: string, status: TicketStatus) => Promise<Ticket>;
  updatePriority: (
    ticketId: string,
    priority: Priority,
    reason?: string,
  ) => Promise<Ticket>;
  getTicket: (ticketId: string) => Ticket | undefined;
}

const TicketsContext = createContext<TicketsContextValue | null>(null);

export function TicketsProvider({ children, user }: PropsWithChildren<{ user: User }>) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<unknown | null>(null);
  const [categories, setCategories] = useState<TicketCategory[]>(categoryOptions);
  const [categoriesError, setCategoriesError] = useState<unknown | null>(null);
  const [ticketSignal, setTicketSignal] =
    useState<TicketsContextValue["ticketSignal"]>(null);
  const listRequest = useRef(0);
  const { expireSession } = useAuth();
  const { showToast } = useToast();

  const withAuthFailure = useCallback(
    async <T,>(operation: () => Promise<T>): Promise<T> => {
      try {
        return await operation();
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) expireSession();
        throw cause;
      }
    },
    [expireSession],
  );

  const replaceTicket = useCallback((updated: Ticket, invalidateList = true) => {
    if (invalidateList) listRequest.current++;
    setTickets((current) => {
      const exists = current.some((ticket) => ticket.id === updated.id);
      return exists
        ? current.map((ticket) => (ticket.id === updated.id ? updated : ticket))
        : [updated, ...current];
    });
  }, []);

  const refresh = useCallback(
    async (background = false) => {
      const requestId = ++listRequest.current;
      if (!background) {
        setIsLoading(true);
        setError(null);
      }
      try {
        const items = await withAuthFailure(() => ticketsApi.list(user));
        if (requestId === listRequest.current) {
          setTickets(items);
          setError(null);
        }
      } catch (cause) {
        if (!background && requestId === listRequest.current) setError(cause);
        throw cause;
      } finally {
        if (!background) setIsLoading(false);
      }
    },
    [user, withAuthFailure],
  );

  useEffect(() => {
    if (isPreviewTickets()) return;
    const socket = io({
      path: "/socket.io",
      transports: ["websocket"],
      withCredentials: true,
    });
    let connectedBefore = false;
    socket.on("connect", () => {
      if (connectedBefore) {
        setTicketSignal({ ticketId: null, version: 0 });
        void refresh(true).catch(() => undefined);
      }
      connectedBefore = true;
    });
    socket.on("ticket:updated", (signal: { ticketId: string; version: number }) => {
      if (
        !signal ||
        typeof signal.ticketId !== "string" ||
        !Number.isSafeInteger(signal.version) ||
        signal.version < 1
      )
        return;
      setTicketSignal(signal);
      void refresh(true).catch(() => undefined);
      showToast("Ticket activity updated.", "info");
    });
    socket.on(
      "chat:notification",
      (signal: { ticketId: string; messageId: string }) => {
        if (
          !signal ||
          typeof signal.ticketId !== "string" ||
          typeof signal.messageId !== "string"
        )
          return;
        showToast("New message in a ticket.", "info");
      },
    );
    return () => {
      socket.disconnect();
    };
  }, [refresh, showToast]);

  useMountEffect(() => {
    if (isPreviewTickets()) return;
    let active = true;
    let refreshing = false;
    // Socket notifications are best-effort and new tickets are not pushed
    // to unassigned agents. Reconcile from the authorized REST endpoints.
    const timer = window.setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      void refresh(true)
        .then(() => {
          if (active) setTicketSignal({ ticketId: null, version: 0 });
        })
        .catch(() => undefined)
        .finally(() => {
          refreshing = false;
        });
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  });

  useMountEffect(() => {
    let active = true;
    void refresh().catch(() => undefined);
    withAuthFailure(() => ticketsApi.categories())
      .then((items) => {
        if (active) {
          setCategories(items);
          setCategoriesError(null);
        }
      })
      .catch((cause) => {
        if (active) setCategoriesError(cause);
      });
    return () => {
      active = false;
    };
  });

  const loadTicket = useCallback(
    async (ticketId: string) => {
      const ticket = await withAuthFailure(() => ticketsApi.get(ticketId, user));
      replaceTicket(ticket, false);
      return ticket;
    },
    [replaceTicket, user, withAuthFailure],
  );

  const loadEvents = useCallback(
    (ticketId: string) => withAuthFailure(() => ticketsApi.events(ticketId, user)),
    [user, withAuthFailure],
  );

  const createTicket = useCallback(
    async (draft: TicketDraft) => {
      const ticket = await withAuthFailure(() => ticketsApi.create(draft, user));
      replaceTicket(ticket);
      return ticket;
    },
    [replaceTicket, user, withAuthFailure],
  );

  const claimTicket = useCallback(
    async (ticketId: string, agent: User) => {
      const current = tickets.find((ticket) => ticket.id === ticketId);
      const source =
        current ?? (await withAuthFailure(() => ticketsApi.get(ticketId, agent)));
      const updated = await withAuthFailure(() => ticketsApi.claim(source, agent));
      replaceTicket(updated);
      return updated;
    },
    [replaceTicket, tickets, withAuthFailure],
  );

  const currentTicket = useCallback(
    async (ticketId: string) => {
      const current = tickets.find((ticket) => ticket.id === ticketId);
      return current?.version !== null && current
        ? current
        : await withAuthFailure(() => ticketsApi.get(ticketId, user));
    },
    [tickets, user, withAuthFailure],
  );

  const updateStatus = useCallback(
    async (ticketId: string, status: TicketStatus) => {
      const ticket = await currentTicket(ticketId);
      const updated = await withAuthFailure(() =>
        ticketsApi.updateStatus(ticket, status, user),
      );
      replaceTicket(updated);
      return updated;
    },
    [currentTicket, replaceTicket, user, withAuthFailure],
  );

  const updatePriority = useCallback(
    async (ticketId: string, priority: Priority, reason?: string) => {
      const ticket = await currentTicket(ticketId);
      const updated = await withAuthFailure(() =>
        ticketsApi.updatePriority(ticket, priority, user, reason),
      );
      replaceTicket(updated);
      return updated;
    },
    [currentTicket, replaceTicket, user, withAuthFailure],
  );

  const uploadAttachment = useCallback(
    async (ticketId: string, file: File) => {
      const ticket = await currentTicket(ticketId);
      const updated = await withAuthFailure(() =>
        ticketsApi.uploadAttachment(ticket, file, user),
      );
      replaceTicket(updated);
      return updated;
    },
    [currentTicket, replaceTicket, user, withAuthFailure],
  );

  const getTicket = useCallback(
    (ticketId: string) => tickets.find((ticket) => ticket.id === ticketId),
    [tickets],
  );

  const value = useMemo(
    () => ({
      tickets,
      isLoading,
      error,
      categories,
      categoriesError,
      isPreview: isPreviewTickets(),
      ticketSignal,
      refresh,
      loadTicket,
      loadEvents,
      createTicket,
      claimTicket,
      uploadAttachment,
      updateStatus,
      updatePriority,
      getTicket,
    }),
    [
      claimTicket,
      categories,
      categoriesError,
      createTicket,
      error,
      getTicket,
      isLoading,
      loadEvents,
      loadTicket,
      refresh,
      tickets,
      ticketSignal,
      uploadAttachment,
      updatePriority,
      updateStatus,
    ],
  );
  return <TicketsContext.Provider value={value}>{children}</TicketsContext.Provider>;
}

export function useTickets(): TicketsContextValue {
  const value = useContext(TicketsContext);
  if (!value) throw new Error("useTickets must be used inside TicketsProvider.");
  return value;
}

interface ToastContextValue {
  showToast: (message: string, tone?: "success" | "error" | "info") => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: PropsWithChildren) {
  const [toast, setToast] = useState<{
    message: string;
    tone: "success" | "error" | "info";
  } | null>(null);
  const showToast = useCallback(
    (message: string, tone: "success" | "error" | "info" = "info") => {
      setToast({ message, tone });
      window.setTimeout(() => setToast(null), 3600);
    },
    [],
  );
  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {toast ? (
        <div className={`toast toast-${toast.tone}`} role="status" aria-live="polite">
          <span className="toast-mark" />
          {toast.message}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside ToastProvider.");
  return value;
}
