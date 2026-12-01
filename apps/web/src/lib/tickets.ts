import { ApiError, apiRequest } from "./api";
import {
  activityByTicket,
  categoryOptions,
  previewUsers,
  seedTickets,
} from "./fixtures";
import type {
  ActivityItem,
  Priority,
  Ticket,
  TicketAttachment,
  TicketCategory,
  TicketDraft,
  TicketStatus,
  User,
} from "./types";

type TicketRecord = {
  id: string;
  reporterId: string;
  assigneeId: string | null;
  title: string;
  description: string;
  category: string;
  location?: string | null;
  equipment?: string | null;
  reporterUrgency: Ticket["urgency"];
  effectivePriority: Priority | null;
  attachments: TicketAttachment[];
  status: TicketStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
};

type TicketSummary = Pick<
  TicketRecord,
  | "id"
  | "category"
  | "title"
  | "reporterUrgency"
  | "effectivePriority"
  | "status"
  | "createdAt"
>;

type TicketEvent = {
  id: string;
  ticketId: string;
  actorUserId: string;
  eventType:
    | "CREATED"
    | "EDITED"
    | "CLAIMED"
    | "REASSIGNED"
    | "STATUS_CHANGED"
    | "PHOTO_ADDED"
    | "ATTACHMENT_ADDED"
    | "PRIORITY_UPDATED";
  fromStatus?: TicketStatus | null;
  toStatus?: TicketStatus | null;
  fromPriority?: Priority | null;
  toPriority?: Priority | null;
  ticketVersion: number;
  recordedAt: string;
  reason?: string | null;
};

type TicketScope = "mine" | "available" | "assigned" | "all";

export function isPreviewTickets(): boolean {
  return import.meta.env.DEV && import.meta.env.VITE_TICKETS_MODE !== "real";
}

function referenceFor(id: string): string {
  return `FX-${id.slice(0, 8).toUpperCase()}`;
}

function mapRecord(record: TicketRecord, user: User): Ticket {
  return {
    id: record.id,
    reference: referenceFor(record.id),
    title: record.title,
    category: record.category,
    status: record.status,
    urgency: record.reporterUrgency,
    priority: record.effectivePriority,
    reporterId: record.reporterId,
    reporterName: record.reporterId === user.userId ? user.displayName : "Requester",
    assigneeId: record.assigneeId,
    assigneeName: record.assigneeId
      ? record.assigneeId === user.userId
        ? user.displayName
        : "Assigned agent"
      : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    description: record.description,
    location: record.location ?? undefined,
    equipment: record.equipment ?? undefined,
    version: record.version,
    attachments: record.attachments ?? [],
  };
}

function mapSummary(summary: TicketSummary, user: User, scope: TicketScope): Ticket {
  const isAssignedScope = scope === "assigned";
  const isMineScope = scope === "mine";
  return {
    id: summary.id,
    reference: referenceFor(summary.id),
    title: summary.title,
    category: summary.category,
    status: summary.status,
    urgency: summary.reporterUrgency,
    priority: summary.effectivePriority,
    reporterId: isMineScope ? user.userId : null,
    reporterName: isMineScope ? user.displayName : "Requester",
    assigneeId: isAssignedScope ? user.userId : null,
    assigneeName: isAssignedScope
      ? user.displayName
      : summary.status === "OPEN"
        ? null
        : "Assigned agent",
    createdAt: summary.createdAt,
    updatedAt: summary.createdAt,
    description: "",
    version: null,
    summaryOnly: scope === "available",
    attachments: [],
  };
}

async function listScope(scope: TicketScope, user: User): Promise<Ticket[]> {
  const items: Ticket[] = [];
  let cursor: string | null = null;

  for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
    const query = new URLSearchParams({ limit: "50", scope });
    if (cursor) query.set("cursor", cursor);
    const data = await apiRequest<{
      items: TicketSummary[];
      page: { nextCursor: string | null };
    }>(`/api/v1/tickets?${query.toString()}`);
    items.push(...data.items.map((item) => mapSummary(item, user, scope)));
    cursor = data.page.nextCursor;
    if (!cursor) return items;
  }

  throw new ApiError({
    status: 422,
    code: "PAGINATION_LIMIT",
    message: "The ticket list is too large to load in one pass.",
  });
}

function eventLabel(event: TicketEvent): string {
  switch (event.eventType) {
    case "CREATED":
      return "Ticket created";
    case "CLAIMED":
      return "Ticket claimed";
    case "REASSIGNED":
      return "Ticket reassigned";
    case "STATUS_CHANGED":
      return "Status updated";
    case "PHOTO_ADDED":
    case "ATTACHMENT_ADDED":
      return "Evidence added";
    case "PRIORITY_UPDATED":
      return `Priority set to ${event.toPriority ?? "updated"}`;
    case "EDITED":
      return "Ticket updated";
  }
}

function eventDetail(event: TicketEvent): string {
  if (event.reason) return event.reason;
  if (event.eventType === "STATUS_CHANGED") {
    return `Status changed from ${event.fromStatus ?? "—"} to ${event.toStatus ?? "—"}.`;
  }
  if (event.eventType === "PRIORITY_UPDATED") {
    return `Official priority changed from ${event.fromPriority ?? "unset"} to ${event.toPriority ?? "unset"}.`;
  }
  if (event.eventType === "CLAIMED")
    return "A support agent took ownership of this request.";
  if (event.eventType === "REASSIGNED")
    return "The ticket was assigned to another support agent.";
  if (event.eventType === "PHOTO_ADDED" || event.eventType === "ATTACHMENT_ADDED") {
    return "Evidence was attached to this request.";
  }
  if (event.eventType === "CREATED")
    return "Request received and added to the support queue.";
  return "Ticket details were updated.";
}

function mapEvent(event: TicketEvent, user: User): ActivityItem {
  return {
    id: event.id,
    label: eventLabel(event),
    detail: eventDetail(event),
    actor: event.actorUserId === user.userId ? user.displayName : "Team member",
    createdAt: event.recordedAt,
  };
}

function jsonHeaders(): HeadersInit {
  return { "Content-Type": "application/json" };
}

export const ticketsApi = {
  async list(user: User): Promise<Ticket[]> {
    if (isPreviewTickets()) {
      const data = await apiRequest<{
        items: (Partial<Ticket> &
          Pick<Ticket, "id" | "status" | "assigneeId" | "version" | "priority">)[];
      }>("/__dev/tickets");
      return data.items
        .map((item) => {
          const base = seedTickets.find((ticket) => ticket.id === item.id);
          const merged = { ...base, ...item } as Ticket;
          return {
            ...merged,
            updatedAt: merged.updatedAt ?? merged.createdAt,
            assigneeName:
              previewUsers.find((previewUser) => previewUser.userId === item.assigneeId)
                ?.displayName ?? null,
          };
        })
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    }

    const scopes: TicketScope[] =
      user.role === "REPORTER"
        ? ["mine"]
        : user.role === "SUPPORT_AGENT"
          ? ["available", "assigned"]
          : ["all"];
    const pages = await Promise.all(scopes.map((scope) => listScope(scope, user)));
    const unique = new Map<string, Ticket>();
    for (const page of pages) {
      for (const ticket of page) unique.set(ticket.id, ticket);
    }
    return [...unique.values()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
  },

  async get(ticketId: string, user: User): Promise<Ticket> {
    if (isPreviewTickets()) {
      const ticket = (await this.list(user)).find((item) => item.id === ticketId);
      if (!ticket) {
        throw new ApiError({
          status: 404,
          code: "NOT_FOUND",
          message: "This ticket is not available.",
        });
      }
      return ticket;
    }
    const record = await apiRequest<TicketRecord>(`/api/v1/tickets/${ticketId}`);
    return mapRecord(record, user);
  },

  async categories(): Promise<TicketCategory[]> {
    if (isPreviewTickets()) return categoryOptions;
    const data = await apiRequest<{ items: { code: string; label: string }[] }>(
      "/api/v1/categories",
    );
    return data.items.map((item) => ({ value: item.code, label: item.label }));
  },

  async events(ticketId: string, user: User): Promise<ActivityItem[]> {
    if (isPreviewTickets()) return activityByTicket[ticketId] ?? [];
    const events: TicketEvent[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 20; pageNumber += 1) {
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      const data = await apiRequest<{
        items: TicketEvent[];
        nextCursor: string | null;
      }>(`/api/v1/tickets/${ticketId}/events?${query.toString()}`);
      events.push(...data.items);
      cursor = data.nextCursor;
      if (!cursor) return events.map((event) => mapEvent(event, user));
    }
    throw new ApiError({
      status: 422,
      code: "PAGINATION_LIMIT",
      message: "The ticket activity is too large to load in one pass.",
    });
  },

  async create(draft: TicketDraft, user: User): Promise<Ticket> {
    if (isPreviewTickets()) {
      const result = await apiRequest<{
        ticketId: string;
        version: number;
        reference?: string;
        createdAt?: string;
      }>("/__dev/tickets", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify(draft),
      });
      const createdAt = result.createdAt ?? new Date().toISOString();
      return {
        id: result.ticketId,
        reference: result.reference ?? referenceFor(result.ticketId),
        title: draft.title,
        category: draft.category,
        status: "OPEN",
        urgency: draft.urgency,
        priority: null,
        reporterId: user.userId,
        reporterName: user.displayName,
        assigneeId: null,
        assigneeName: null,
        createdAt,
        updatedAt: createdAt,
        description: draft.description,
        location: draft.location,
        equipment: draft.equipment,
        version: result.version,
        attachments: [],
      };
    }

    const record = await apiRequest<TicketRecord>(
      "/api/v1/tickets",
      {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          category: draft.category,
          reporterUrgency: draft.urgency,
          location: draft.location,
          equipment: draft.equipment,
        }),
      },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async claim(ticket: Ticket, user: User): Promise<Ticket> {
    if (isPreviewTickets()) {
      const result = await apiRequest<{
        status: TicketStatus;
        assigneeId: string;
        version: number;
      }>(`/__dev/tickets/${ticket.id}/claim`, { method: "POST" });
      return {
        ...ticket,
        status: result.status,
        assigneeId: result.assigneeId,
        assigneeName: user.displayName,
        version: result.version,
        updatedAt: new Date().toISOString(),
      };
    }
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}/claim`,
      { method: "POST" },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async edit(
    ticket: Ticket,
    draft: Pick<TicketDraft, "title" | "description" | "category" | "urgency">,
    user: User,
  ): Promise<Ticket> {
    if (ticket.version === null)
      throw new ApiError({
        status: 409,
        code: "VERSION_REQUIRED",
        message: "Reload the ticket before editing.",
      });
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}`,
      {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          category: draft.category,
          reporterUrgency: draft.urgency,
          expectedVersion: ticket.version,
        }),
      },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async reassign(
    ticket: Ticket,
    assigneeId: string,
    reason: string,
    user: User,
  ): Promise<Ticket> {
    if (ticket.version === null)
      throw new ApiError({
        status: 409,
        code: "VERSION_REQUIRED",
        message: "Reload the ticket before reassigning.",
      });
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}/assignee`,
      {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify({ assigneeId, reason, expectedVersion: ticket.version }),
      },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async updateStatus(
    ticket: Ticket,
    status: TicketStatus,
    user: User,
  ): Promise<Ticket> {
    if (ticket.version === null) {
      throw new ApiError({
        status: 409,
        code: "VERSION_REQUIRED",
        message: "Refresh the ticket before changing its status.",
      });
    }
    if (isPreviewTickets()) {
      const result = await apiRequest<{ status: TicketStatus; version: number }>(
        `/__dev/tickets/${ticket.id}/state`,
        {
          method: "PATCH",
          headers: jsonHeaders(),
          body: JSON.stringify({ status }),
        },
      );
      return {
        ...ticket,
        status: result.status,
        version: result.version,
        updatedAt: new Date().toISOString(),
      };
    }
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}/status`,
      {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify({ to: status, expectedVersion: ticket.version }),
      },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async updatePriority(
    ticket: Ticket,
    priority: Priority,
    user: User,
    reason?: string,
  ): Promise<Ticket> {
    if (ticket.version === null) {
      throw new ApiError({
        status: 409,
        code: "VERSION_REQUIRED",
        message: "Refresh the ticket before changing its priority.",
      });
    }
    if (isPreviewTickets()) {
      const result = await apiRequest<{ priority: Priority; version: number }>(
        `/__dev/tickets/${ticket.id}/priority`,
        {
          method: "PATCH",
          headers: jsonHeaders(),
          body: JSON.stringify({ priority, reason }),
        },
      );
      return {
        ...ticket,
        priority: result.priority,
        version: result.version,
        updatedAt: new Date().toISOString(),
      };
    }
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}/priority`,
      {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify({ priority, expectedVersion: ticket.version, reason }),
      },
      { csrf: true },
    );
    return mapRecord(record, user);
  },

  async uploadAttachment(ticket: Ticket, file: File, user: User): Promise<Ticket> {
    if (ticket.version === null) {
      throw new ApiError({
        status: 409,
        code: "VERSION_REQUIRED",
        message: "Refresh the ticket before uploading evidence.",
      });
    }
    if (isPreviewTickets()) {
      throw new ApiError({
        status: 501,
        code: "PREVIEW_UNSUPPORTED",
        message: "Evidence uploads are available in the connected Tickets service.",
      });
    }
    const body = new FormData();
    body.append("expectedVersion", String(ticket.version));
    body.append("file", file);
    const record = await apiRequest<TicketRecord>(
      `/api/v1/tickets/${ticket.id}/attachments`,
      { method: "POST", body },
      { csrf: true },
    );
    return mapRecord(record, user);
  },
};
