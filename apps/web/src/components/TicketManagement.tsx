import { type FormEvent, useState } from "react";
import { useAuth, useTickets, useToast } from "../app/providers";
import { type Account, adminApi } from "../lib/admin";
import { ApiError } from "../lib/api";
import { ticketsApi } from "../lib/tickets";
import type { Ticket, Urgency, User } from "../lib/types";

export function TicketManagement({
  ticket,
  user,
  onUpdated,
  onRefresh,
}: {
  ticket: Ticket;
  user: User;
  onUpdated: (ticket: Ticket) => void;
  onRefresh: () => Promise<Ticket>;
}) {
  const { categories, refresh } = useTickets();
  const { expireSession } = useAuth();
  const { showToast } = useToast();
  const [mode, setMode] = useState<"edit" | "assign" | null>(null);
  const [base, setBase] = useState(ticket);
  const [agents, setAgents] = useState<Account[]>([]);
  const [title, setTitle] = useState(ticket.title);
  const [description, setDescription] = useState(ticket.description);
  const [category, setCategory] = useState(ticket.category);
  const [urgency, setUrgency] = useState(ticket.urgency);
  const [assignee, setAssignee] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit =
    user.role === "REPORTER" &&
    ticket.reporterId === user.userId &&
    ticket.status === "OPEN";
  const canAssign =
    user.role === "ADMIN" && ["ASSIGNED", "IN_PROGRESS"].includes(ticket.status);
  const eligible = agents.filter(
    (a) =>
      a.role === "SUPPORT_AGENT" &&
      a.accountStatus === "ACTIVE" &&
      a.userId !== ticket.assigneeId,
  );
  const stale = base.version !== ticket.version;
  function handleError(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 401) expireSession();
    setError(
      cause instanceof Error ? cause.message : "The change could not be confirmed.",
    );
  }
  async function open(next: "edit" | "assign") {
    setBase(ticket);
    setTitle(ticket.title);
    setDescription(ticket.description);
    setCategory(ticket.category);
    setUrgency(ticket.urgency);
    setReason("");
    setAssignee("");
    setError(null);
    setMode(next);
    if (next === "assign") {
      setBusy(true);
      try {
        setAgents(await adminApi.list());
      } catch (cause) {
        handleError(cause);
      } finally {
        setBusy(false);
      }
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || base.version === null) return;
    setBusy(true);
    setError(null);
    try {
      const updated =
        mode === "edit"
          ? await ticketsApi.edit(
              base,
              {
                title: title.trim(),
                description: description.trim(),
                category,
                urgency,
              },
              user,
            )
          : await ticketsApi.reassign(base, assignee, reason.trim(), user);
      onUpdated(updated);
      setMode(null);
      showToast(
        mode === "edit" ? "Ticket details updated." : "Ticket reassigned.",
        "success",
      );
      await refresh().catch(() => undefined);
    } catch (cause) {
      handleError(cause);
      if (cause instanceof ApiError && cause.status === 409)
        await onRefresh().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }
  if (!canEdit && !canAssign) {
    if (user.role === "ADMIN")
      return (
        <p className="field-helper">
          {ticket.status === "OPEN"
            ? "An active support agent must claim this ticket before it can be reassigned."
            : "Reassignment is available only while a ticket is assigned or in progress."}
        </p>
      );
    return null;
  }
  return (
    <section className="inline-user-form">
      {!mode ? (
        <button
          type="button"
          className="button button-secondary button-full"
          disabled={ticket.version === null}
          onClick={() => void open(canEdit ? "edit" : "assign")}
        >
          {canEdit ? "Edit request" : "Reassign agent"}
        </button>
      ) : (
        <form onSubmit={submit}>
          <div className="inline-user-form-heading">
            <div>
              <h2>{mode === "edit" ? "Edit request" : "Reassign agent"}</h2>
              <p>
                {mode === "edit"
                  ? "Available until a support agent claims the ticket."
                  : "Choose an active support agent and document the reason."}
              </p>
            </div>
          </div>
          {mode === "edit" ? (
            <div className="form-field">
              <label className="field-label" htmlFor="edit-title">
                Subject
              </label>
              <input
                id="edit-title"
                className="text-input"
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <label className="field-label" htmlFor="edit-description">
                Description
              </label>
              <textarea
                id="edit-description"
                className="text-input"
                required
                maxLength={5000}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <label className="field-label" htmlFor="edit-category">
                Category
              </label>
              <select
                id="edit-category"
                className="text-input select-input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <label className="field-label" htmlFor="edit-urgency">
                Proposed urgency
              </label>
              <select
                id="edit-urgency"
                className="text-input select-input"
                value={urgency}
                onChange={(e) => setUrgency(e.target.value as Urgency)}
              >
                <option value="LOW">Low</option>
                <option value="NORMAL">Normal</option>
                <option value="HIGH">High</option>
              </select>
            </div>
          ) : (
            <div className="form-field">
              <label className="field-label" htmlFor="reassign-agent">
                Support agent
              </label>
              <select
                id="reassign-agent"
                className="text-input select-input"
                required
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              >
                <option value="">Select an agent</option>
                {eligible.map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.displayName} · {a.email}
                  </option>
                ))}
              </select>
              <label className="field-label" htmlFor="reassign-reason">
                Reason for reassignment
              </label>
              <textarea
                id="reassign-reason"
                className="text-input"
                required
                maxLength={500}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              {!busy && !eligible.length && (
                <p className="field-helper">
                  No other active support agents are available.
                </p>
              )}
            </div>
          )}
          {stale && (
            <p role="alert" className="form-error">
              The ticket has changed. Cancel and reopen this form to review the current
              version.
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="inline-user-form-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={busy}
              onClick={() => setMode(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="button button-primary"
              disabled={
                busy ||
                stale ||
                (mode === "edit"
                  ? !title.trim() ||
                    !description.trim() ||
                    (title.trim() === base.title &&
                      description.trim() === base.description &&
                      category === base.category &&
                      urgency === base.urgency)
                  : !assignee || !reason.trim())
              }
            >
              {busy
                ? "Working…"
                : mode === "edit"
                  ? "Save changes"
                  : "Confirm reassignment"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
