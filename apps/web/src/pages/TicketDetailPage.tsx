import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  Clock3,
  LockKeyhole,
  MapPin,
  Monitor,
  Paperclip,
  Send,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth, useTickets, useToast } from "../app/providers";
import { ApiErrorState } from "../components/ApiErrorState";
import { Avatar } from "../components/Avatar";
import { PriorityBadge, StatusBadge, UrgencyBadge } from "../components/Badges";
import { PageHeader } from "../components/PageHeader";
import { TicketManagement } from "../components/TicketManagement";
import { useChatRoom } from "../hooks/useChatRoom";
import { ApiError, apiErrorMessage } from "../lib/api";
import { attachmentAccept, validateAttachmentBatch } from "../lib/attachments";
import { categoryOptions } from "../lib/fixtures";
import type {
  ActivityItem,
  ChatMessage,
  Priority,
  Ticket,
  TicketStatus,
  User,
} from "../lib/types";

function categoryLabel(value: string): string {
  return categoryOptions.find((category) => category.value === value)?.label ?? value;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(
    new Date(value),
  );
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function MessageBubble({
  message,
  own,
  senderName,
}: {
  message: ChatMessage;
  own: boolean;
  senderName: string;
}) {
  return (
    <article className={`message-row ${own ? "message-row-own" : ""}`}>
      {!own ? <Avatar name={senderName} size="small" tone="forest" /> : null}
      <div className="message-content">
        <div className="message-meta">
          <strong>{own ? "You" : senderName}</strong>
          <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
        </div>
        <p className="message-bubble">{message.body}</p>
      </div>
      {own ? <Avatar name={senderName} size="small" /> : null}
    </article>
  );
}

function ChatConversation({ ticket, user }: { ticket: Ticket; user: User }) {
  const { expireSession } = useAuth();
  const enabled = ticket.status !== "OPEN";
  const canSend = ticket.status === "ASSIGNED" || ticket.status === "IN_PROGRESS";
  const { messages, state, error, send, retry, hasOlder, loadingOlder, loadOlder } =
    useChatRoom({
      ticketId: ticket.id,
      enabled,
      canSend,
      onUnauthorized: expireSession,
    });
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown | null>(null);

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = body.trim();
    if (!message || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await send(message);
      setBody("");
    } catch (cause) {
      setSendError(cause);
    } finally {
      setSending(false);
    }
  }

  const stateLabel =
    state === "connected"
      ? "Live"
      : state === "connecting"
        ? "Connecting"
        : state === "locked"
          ? "Waiting for assignment"
          : state === "offline"
            ? "Reconnecting"
            : "Unavailable";

  return (
    <section className="conversation-panel" aria-label="Ticket conversation">
      <div className="conversation-heading">
        <div>
          <h2>Conversation</h2>
          <p>Messages shared with the people working on this ticket.</p>
        </div>
        <span className={`connection-pill connection-${state}`}>
          {state === "connected" ? (
            <Wifi size={13} />
          ) : state === "offline" || state === "error" ? (
            <WifiOff size={13} />
          ) : (
            <span className="connection-dot" />
          )}
          {stateLabel}
        </span>
      </div>

      {!enabled ? (
        <div className="conversation-locked">
          <span>
            <LockKeyhole size={20} />
          </span>
          <h3>Conversation opens after assignment</h3>
          <p>
            This request is waiting for a support agent. Once someone claims it, you can
            share updates here.
          </p>
        </div>
      ) : (
        <>
          {error ? (
            <ApiErrorState
              compact
              error={error}
              onRetry={
                error instanceof ApiError &&
                [401, 403, 404, 409, 422, 429].includes(error.status)
                  ? undefined
                  : retry
              }
              retryLabel="Reconnect"
            />
          ) : null}
          <div
            className="message-list"
            aria-live="polite"
            aria-relevant="additions text"
          >
            {hasOlder ? (
              <button
                className="button button-secondary"
                type="button"
                disabled={loadingOlder || state !== "connected" || sending}
                onClick={() => void loadOlder()}
              >
                {loadingOlder ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
            ) : null}
            {messages.length ? (
              messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  own={message.senderId === user.userId}
                  senderName={
                    message.senderId === user.userId
                      ? user.displayName
                      : message.senderId === ticket.reporterId
                        ? ticket.reporterName
                        : (ticket.assigneeName ?? "Support team")
                  }
                />
              ))
            ) : state === "connected" ? (
              <div className="conversation-empty">
                <span>
                  <Activity size={18} />
                </span>
                <strong>No messages yet</strong>
                <p>
                  Start with a short update about what you have tried or what happens
                  next.
                </p>
              </div>
            ) : (
              <div className="conversation-loading">
                <span className="loading-line" />
                <span className="loading-line loading-line-short" />
                <span className="loading-line loading-line-mid" />
              </div>
            )}
          </div>
          {canSend ? (
            <form className="message-composer" onSubmit={handleSend}>
              <textarea
                aria-label="Write a message"
                maxLength={2000}
                onChange={(event) => setBody(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Write an update…"
                rows={2}
                value={body}
              />
              <div className="composer-footer">
                <span>{body.length}/2000 · Ctrl + Enter to send</span>
                <button
                  className="button button-primary composer-send"
                  disabled={!body.trim() || sending || state !== "connected"}
                  type="submit"
                >
                  {sending ? "Sending…" : "Send message"}
                  <Send size={15} />
                </button>
              </div>
              {sendError ? (
                <ApiErrorState
                  compact
                  error={sendError}
                  onRetry={
                    sendError instanceof ApiError &&
                    [401, 403, 404, 409, 422, 429].includes(sendError.status)
                      ? undefined
                      : retry
                  }
                  retryLabel="Reconnect"
                />
              ) : null}
            </form>
          ) : (
            <div className="conversation-readonly">
              <ShieldCheck size={15} /> This conversation is read-only because the
              ticket is {ticket.status.toLowerCase().replaceAll("_", " ")}.
            </div>
          )}
        </>
      )}
    </section>
  );
}

function DetailsPanel({
  ticket,
  user,
  onPriorityChange,
  onUploadAttachment,
  onRefreshTicket,
  isPreview,
}: {
  ticket: Ticket;
  user: User;
  onPriorityChange: (priority: Priority, reason?: string) => Promise<void>;
  onUploadAttachment: (file: File) => Promise<void>;
  onRefreshTicket: () => Promise<Ticket>;
  isPreview: boolean;
}) {
  const canSetPriority =
    user.role === "ADMIN" ||
    (user.role === "SUPPORT_AGENT" && ticket.assigneeId === user.userId);
  const canUploadEvidence =
    user.role === "REPORTER" &&
    ticket.reporterId === user.userId &&
    ticket.status === "OPEN";
  const [priorityValue, setPriorityValue] = useState<Priority>(
    ticket.priority ?? "P3_NORMAL",
  );
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<unknown | null>(null);
  const [uploadPending, setUploadPending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  async function savePriority() {
    setSaving(true);
    setError(null);
    try {
      await onPriorityChange(
        priorityValue,
        ticket.priority ? reason.trim() : undefined,
      );
      setReason("");
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 409
          ? "The ticket changed. Its latest version is loaded; review and save again."
          : apiErrorMessage(cause, "Priority could not be updated."),
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleEvidenceChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    const validation = validateAttachmentBatch([file], ticket.attachments ?? []);
    if (validation) {
      setUploadError(new ApiError(validation));
      return;
    }

    setUploadError(null);
    setUploadPending(true);
    try {
      await onUploadAttachment(file);
    } catch (cause) {
      setUploadError(cause);
    } finally {
      setUploadPending(false);
    }
  }

  return (
    <section className="detail-rail-panel">
      <div className="rail-panel-heading">
        <h2>Details</h2>
        <span>Ticket record</span>
      </div>
      <div className="issue-summary">
        <h3>Issue description</h3>
        <p>{ticket.description}</p>
      </div>
      <div className="ticket-attachments">
        <h3>Evidence</h3>
        {ticket.attachments?.length ? (
          ticket.attachments.map((attachment) => (
            <a
              className="ticket-attachment-link"
              download
              href={`/api/v1/tickets/${ticket.id}/attachments/${attachment.id}`}
              key={attachment.id}
            >
              <Paperclip size={15} />
              <span>
                <strong>
                  {attachment.contentType.split("/").pop()?.toUpperCase() ?? "FILE"}
                </strong>
                <small>
                  {formatBytes(attachment.sizeBytes)} ·{" "}
                  {formatDate(attachment.uploadedAt)}
                </small>
              </span>
            </a>
          ))
        ) : (
          <p className="activity-empty">No evidence attached to this ticket.</p>
        )}
        <div className="ticket-evidence-actions">
          <input
            accept={attachmentAccept}
            className="visually-hidden"
            onChange={(event) => void handleEvidenceChange(event)}
            ref={fileInput}
            type="file"
          />
          <button
            className="button button-secondary"
            disabled={isPreview || !canUploadEvidence || uploadPending}
            onClick={() => fileInput.current?.click()}
            type="button"
          >
            <Paperclip size={14} />
            {uploadPending ? "Uploading evidence…" : "Add evidence"}
          </button>
          {isPreview ? (
            <span className="field-helper">
              Evidence uploads require the connected Tickets service.
            </span>
          ) : !canUploadEvidence ? (
            <span className="field-helper">
              Evidence can be added by the requester while the ticket is open.
            </span>
          ) : null}
        </div>
        {uploadError ? (
          <ApiErrorState
            compact
            error={uploadError}
            onRetry={
              uploadError instanceof ApiError &&
              [409, 502, 503, 504].includes(uploadError.status)
                ? () => {
                    void onRefreshTicket()
                      .then(() => setUploadError(null))
                      .catch(() => undefined);
                  }
                : undefined
            }
            retryLabel="Refresh ticket"
          />
        ) : null}
      </div>
      <dl className="ticket-details-list">
        <div>
          <dt>Category</dt>
          <dd>{categoryLabel(ticket.category)}</dd>
        </div>
        <div>
          <dt>Urgency proposed</dt>
          <dd>
            <UrgencyBadge urgency={ticket.urgency} />
          </dd>
        </div>
        <div>
          <dt>Official priority</dt>
          <dd>
            <PriorityBadge priority={ticket.priority} />
          </dd>
        </div>
        <div>
          <dt>Requester</dt>
          <dd>
            <span className="detail-person">
              <Avatar name={ticket.reporterName} size="small" />
              <span>{ticket.reporterName}</span>
            </span>
          </dd>
        </div>
        <div>
          <dt>Assigned to</dt>
          <dd>
            {ticket.assigneeName ? (
              <span className="detail-person">
                <Avatar name={ticket.assigneeName} size="small" tone="forest" />
                <span>{ticket.assigneeName}</span>
              </span>
            ) : (
              <span className="muted-inline">Unassigned</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{formatDate(ticket.createdAt)}</dd>
        </div>
        {ticket.location ? (
          <div>
            <dt>Location</dt>
            <dd>
              <MapPin size={14} />
              {ticket.location}
            </dd>
          </div>
        ) : null}
        {ticket.equipment ? (
          <div>
            <dt>Equipment</dt>
            <dd>
              <Monitor size={14} />
              {ticket.equipment}
            </dd>
          </div>
        ) : null}
      </dl>
      {canSetPriority && ["ASSIGNED", "IN_PROGRESS"].includes(ticket.status) ? (
        <div className="priority-editor">
          <label className="field-label" htmlFor="official-priority">
            Set official priority
          </label>
          <select
            className="text-input select-input"
            id="official-priority"
            onChange={(event) => setPriorityValue(event.target.value as Priority)}
            value={priorityValue}
          >
            <option value="P1_CRITICAL">P1 · Critical</option>
            <option value="P2_HIGH">P2 · High</option>
            <option value="P3_NORMAL">P3 · Normal</option>
            <option value="P4_LOW">P4 · Low</option>
          </select>
          {ticket.priority ? (
            <input
              className="text-input priority-reason-input"
              onChange={(event) => setReason(event.target.value)}
              placeholder="Reason for changing priority"
              value={reason}
            />
          ) : null}
          <button
            className="button button-secondary button-full"
            disabled={
              saving ||
              priorityValue === ticket.priority ||
              (Boolean(ticket.priority) && !reason.trim())
            }
            onClick={savePriority}
            type="button"
          >
            {saving ? "Saving…" : "Save priority"}
          </button>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ActivityPanel({
  items,
  loading,
  error,
  onRetry,
}: {
  items: ActivityItem[];
  loading: boolean;
  error: unknown | null;
  onRetry: () => void;
}) {
  return (
    <section className="detail-rail-panel activity-panel">
      <div className="rail-panel-heading">
        <h2>Activity</h2>
        <span>Audit trail</span>
      </div>
      {error ? (
        <ApiErrorState
          compact
          error={error}
          onRetry={onRetry}
          retryLabel="Retry activity"
        />
      ) : loading ? (
        <div
          aria-label="Loading ticket activity"
          className="activity-loading"
          role="status"
        >
          <span className="loading-line" />
          <span className="loading-line loading-line-short" />
          <span className="loading-line loading-line-mid" />
        </div>
      ) : items.length ? (
        <ol className="activity-list">
          {items.map((item) => (
            <li key={item.id}>
              <span className="activity-marker" />
              <div className="activity-item-copy">
                <strong>{item.label}</strong>
                <p>{item.detail}</p>
                <div>
                  <span>{item.actor}</span>
                  <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time>
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="activity-empty">Updates to this request will appear here.</p>
      )}
    </section>
  );
}

function TicketDetailView({
  ticket,
  events,
  eventsLoading,
  eventsError,
  onReloadTicket,
  onReloadEvents,
  onTicketUpdated,
  isPreview,
}: {
  ticket: Ticket;
  events: ActivityItem[];
  eventsLoading: boolean;
  eventsError: unknown | null;
  onReloadTicket: () => Promise<Ticket>;
  onReloadEvents: () => Promise<void>;
  onTicketUpdated: (ticket: Ticket) => void;
  isPreview: boolean;
}) {
  const { state } = useAuth();
  const { claimTicket, updateStatus, updatePriority, uploadAttachment } = useTickets();
  const { showToast } = useToast();
  const [activeMobileTab, setActiveMobileTab] = useState<"conversation" | "details">(
    "conversation",
  );
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<unknown | null>(null);
  if (state.status !== "signed-in") return null;
  const user = state.user;
  const isAssignedAgent =
    user.role === "SUPPORT_AGENT" && ticket.assigneeId === user.userId;
  const backTo =
    user.role === "REPORTER"
      ? "/requests"
      : user.role === "ADMIN"
        ? "/all-tickets"
        : "/inbox";

  async function runStatusAction(status: TicketStatus, success: string) {
    setActionPending(true);
    setActionError(null);
    try {
      const updated = await updateStatus(ticket.id, status);
      onTicketUpdated(updated);
      await onReloadEvents().catch(() => undefined);
      showToast(success, "success");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await onReloadTicket().catch(() => undefined);
        await onReloadEvents().catch(() => undefined);
        showToast("The ticket changed. The latest version has been loaded.", "info");
      } else {
        setActionError(cause);
        showToast(apiErrorMessage(cause, "The ticket could not be updated."), "error");
      }
    } finally {
      setActionPending(false);
    }
  }

  async function handleClaim() {
    setActionPending(true);
    setActionError(null);
    try {
      const updated = await claimTicket(ticket.id, user);
      onTicketUpdated(updated);
      await onReloadEvents().catch(() => undefined);
      showToast("Ticket assigned to you. Conversation is now available.", "success");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await onReloadTicket().catch(() => undefined);
        await onReloadEvents().catch(() => undefined);
        showToast(
          "The ticket was claimed by someone else. The latest version has been loaded.",
          "info",
        );
      } else {
        setActionError(cause);
        showToast(apiErrorMessage(cause, "This ticket could not be claimed."), "error");
      }
    } finally {
      setActionPending(false);
    }
  }

  async function handlePriorityChange(priority: Priority, reason?: string) {
    try {
      const updated = await updatePriority(ticket.id, priority, reason);
      onTicketUpdated(updated);
      await onReloadEvents().catch(() => undefined);
      showToast("Official priority updated.", "success");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await onReloadTicket().catch(() => undefined);
        await onReloadEvents().catch(() => undefined);
      }
      throw cause;
    }
  }

  async function handleUploadAttachment(file: File) {
    try {
      const updated = await uploadAttachment(ticket.id, file);
      onTicketUpdated(updated);
      await onReloadEvents().catch(() => undefined);
      showToast("Evidence uploaded to this ticket.", "success");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await onReloadTicket().catch(() => undefined);
      }
      throw cause;
    }
  }

  const action =
    ticket.status === "OPEN" && user.role === "SUPPORT_AGENT" ? (
      <button
        className="button button-primary"
        disabled={actionPending}
        onClick={handleClaim}
        type="button"
      >
        {actionPending ? "Claiming…" : "Claim ticket"}
        <ArrowRight size={16} />
      </button>
    ) : ticket.status === "ASSIGNED" && isAssignedAgent ? (
      <button
        className="button button-primary"
        disabled={actionPending || !ticket.priority}
        onClick={() => runStatusAction("IN_PROGRESS", "Work started.")}
        type="button"
      >
        {actionPending
          ? "Updating…"
          : !ticket.priority
            ? "Set priority to start work"
            : "Start work"}
        <ArrowRight size={16} />
      </button>
    ) : ticket.status === "IN_PROGRESS" && isAssignedAgent ? (
      <button
        className="button button-primary"
        disabled={actionPending}
        onClick={() => runStatusAction("RESOLVED", "Ticket marked as resolved.")}
        type="button"
      >
        {actionPending ? "Updating…" : "Mark resolved"}
        <Check size={16} />
      </button>
    ) : ticket.status === "RESOLVED" && user.role === "REPORTER" ? (
      <button
        className="button button-primary"
        disabled={actionPending}
        onClick={() =>
          runStatusAction("CLOSED", "Request closed. Thank you for confirming.")
        }
        type="button"
      >
        {actionPending ? "Updating…" : "Confirm & close"}
        <Check size={16} />
      </button>
    ) : null;

  return (
    <div className="page-content page-enter">
      <PageHeader
        title={ticket.title}
        description={`${ticket.reference} · ${categoryLabel(ticket.category)} · Updated ${formatDate(ticket.updatedAt)}`}
        back={
          <Link className="back-link" to={backTo}>
            <ArrowLeft size={15} />
            Back to{" "}
            {user.role === "REPORTER"
              ? "my requests"
              : user.role === "ADMIN"
                ? "all tickets"
                : "inbox"}
          </Link>
        }
        action={action}
      />
      {actionError ? (
        <ApiErrorState
          backTo={backTo}
          compact
          error={actionError}
          onRetry={() => {
            void onReloadTicket()
              .then(() => onReloadEvents().catch(() => undefined))
              .then(() => setActionError(null))
              .catch(() => undefined);
          }}
          retryLabel="Refresh ticket"
        />
      ) : null}
      <div className="ticket-detail-statusline">
        <StatusBadge status={ticket.status} />
        <PriorityBadge priority={ticket.priority} />
        <UrgencyBadge urgency={ticket.urgency} />
        <span className="ticket-version-label">Record v{ticket.version ?? "—"}</span>
      </div>

      <div
        className="detail-mobile-tabs"
        role="tablist"
        aria-label="Ticket detail sections"
      >
        <button
          aria-selected={activeMobileTab === "conversation"}
          className={activeMobileTab === "conversation" ? "is-active" : ""}
          onClick={() => setActiveMobileTab("conversation")}
          role="tab"
          type="button"
        >
          Conversation
        </button>
        <button
          aria-selected={activeMobileTab === "details"}
          className={activeMobileTab === "details" ? "is-active" : ""}
          onClick={() => setActiveMobileTab("details")}
          role="tab"
          type="button"
        >
          Details & activity
        </button>
      </div>

      <div className="ticket-detail-grid">
        <div
          className={`ticket-detail-main ${activeMobileTab === "details" ? "mobile-section-hidden" : ""}`}
        >
          <ChatConversation
            key={`${ticket.id}:${ticket.status}`}
            ticket={ticket}
            user={user}
          />
        </div>
        <aside
          className={`ticket-detail-rail ${activeMobileTab === "conversation" ? "mobile-section-hidden" : ""}`}
        >
          {!isPreview && (
            <TicketManagement
              ticket={ticket}
              user={user}
              onUpdated={(updated) => {
                onTicketUpdated(updated);
                void onReloadEvents().catch(() => undefined);
              }}
              onRefresh={onReloadTicket}
            />
          )}
          <DetailsPanel
            isPreview={isPreview}
            key={`${ticket.id}:${ticket.priority ?? "unset"}`}
            onUploadAttachment={handleUploadAttachment}
            onRefreshTicket={onReloadTicket}
            onPriorityChange={handlePriorityChange}
            ticket={ticket}
            user={user}
          />
          <ActivityPanel
            error={eventsError}
            items={events}
            loading={eventsLoading}
            onRetry={() => void onReloadEvents().catch(() => undefined)}
          />
        </aside>
      </div>
      <div className="ticket-detail-footer">
        <Clock3 size={14} />
        {isPreview
          ? "Ticket changes are local to this preview."
          : "Changes are saved by Tickets and recorded in the audit timeline."}
      </div>
    </div>
  );
}

export function TicketDetailPage() {
  const { ticketId = "" } = useParams();
  const { state } = useAuth();
  const { loadTicket, loadEvents, isPreview, ticketSignal } = useTickets();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [events, setEvents] = useState<ActivityItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<unknown | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<unknown | null>(null);

  const reloadTicket = useCallback(async () => {
    const updated = await loadTicket(ticketId);
    setTicket(updated);
    setError(null);
    return updated;
  }, [loadTicket, ticketId]);

  const reloadEvents = useCallback(async () => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const updated = await loadEvents(ticketId);
      setEvents(updated);
    } catch (cause) {
      setEventsError(cause);
      throw cause;
    } finally {
      setEventsLoading(false);
    }
  }, [loadEvents, ticketId]);

  const reloadAll = useCallback(async () => {
    await Promise.all([reloadTicket(), reloadEvents().catch(() => undefined)]);
  }, [reloadEvents, reloadTicket]);

  useEffect(() => {
    if (
      !ticketSignal ||
      (ticketSignal.ticketId !== null && ticketSignal.ticketId !== ticketId)
    )
      return;
    let active = true;
    loadTicket(ticketId)
      .then((updated) => {
        if (!active) return;
        setTicket((current) =>
          current?.id === updated.id && (current.version ?? 0) > (updated.version ?? 0)
            ? current
            : updated,
        );
        setError(null);
      })
      .catch((cause) => {
        if (
          active &&
          cause instanceof ApiError &&
          [401, 403, 404].includes(cause.status)
        )
          setError(cause);
      });
    loadEvents(ticketId)
      .then((items) => {
        if (active) {
          setEvents(items);
          setEventsError(null);
        }
      })
      .catch((cause) => {
        if (active) setEventsError(cause);
      });
    return () => {
      active = false;
    };
  }, [ticketSignal, ticketId, loadTicket, loadEvents]);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    setTicket(null);
    setEvents([]);
    setEventsLoading(true);
    setEventsError(null);

    if (!ticketId) {
      setError(
        new ApiError({
          status: 404,
          code: "NOT_FOUND",
          message: "This ticket is not available.",
        }),
      );
      setIsLoading(false);
      setEventsLoading(false);
      return () => {
        active = false;
      };
    }

    loadTicket(ticketId)
      .then((loaded) => {
        if (active) setTicket(loaded);
      })
      .catch((cause) => {
        if (active) setError(cause);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    loadEvents(ticketId)
      .then((items) => {
        if (active) setEvents(items);
      })
      .catch((cause) => {
        if (active) setEventsError(cause);
      })
      .finally(() => {
        if (active) setEventsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [loadEvents, loadTicket, ticketId]);

  const backTo =
    state.status === "signed-in" && state.user.role === "REPORTER"
      ? "/requests"
      : state.status === "signed-in" && state.user.role === "ADMIN"
        ? "/all-tickets"
        : "/inbox";

  if (isLoading) {
    return (
      <div
        aria-label="Loading ticket"
        className="page-content page-enter ticket-detail-loading"
        role="status"
      >
        <span className="loading-line" />
        <span className="loading-line loading-line-short" />
        <span className="loading-line loading-line-mid" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="page-content page-enter">
        <ApiErrorState
          backTo={backTo}
          error={error}
          onRetry={() => void reloadAll().catch(() => undefined)}
          retryLabel="Reload ticket"
        />
      </div>
    );
  }
  if (!ticket) {
    return (
      <div className="page-content page-enter">
        <ApiErrorState
          backTo={backTo}
          error={
            new ApiError({
              status: 404,
              code: "NOT_FOUND",
              message: "This ticket is not available.",
            })
          }
        />
      </div>
    );
  }
  return (
    <TicketDetailView
      key={ticket.id}
      events={events}
      eventsError={eventsError}
      eventsLoading={eventsLoading}
      isPreview={isPreview}
      onReloadEvents={reloadEvents}
      onReloadTicket={reloadTicket}
      onTicketUpdated={setTicket}
      ticket={ticket}
    />
  );
}
