import { Plus, RefreshCw, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useAuth, useToast } from "../app/providers";
import { ApiErrorState } from "../components/ApiErrorState";
import { Avatar } from "../components/Avatar";
import { PageHeader } from "../components/PageHeader";
import { PasswordField } from "../components/PasswordField";
import { useMountEffect } from "../hooks/useMountEffect";
import { type Account, type AccountAction, adminApi } from "../lib/admin";
import { ApiError } from "../lib/api";

const roleLabels = {
  REPORTER: "Reporter",
  SUPPORT_AGENT: "Support agent",
  ADMIN: "Administrator",
};
const statusLabels = {
  ACTIVE: "Active",
  PENDING_PASSWORD_CHANGE: "Pending password change",
  DISABLED: "Disabled",
};
const actionLabels = {
  "reset-password": "Reset password",
  disable: "Disable",
  reactivate: "Reactivate",
  "change-role": "Change role",
};
type Confirmation = { account: Account; action: AccountAction | "change-role" };

export function RealUsersPage() {
  const { expireSession } = useAuth();
  const { showToast } = useToast();
  const [users, setUsers] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"REPORTER" | "SUPPORT_AGENT">("REPORTER");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [issued, setIssued] = useState<{ email: string; value: string } | null>(null);
  function handleError(error: unknown) {
    if (error instanceof ApiError && error.status === 401) expireSession();
    return error instanceof Error
      ? error.message
      : "The request could not be confirmed.";
  }
  async function refresh() {
    setLoading(true);
    setListError(null);
    try {
      setUsers(await adminApi.list());
    } catch (error) {
      handleError(error);
      setListError(error);
    } finally {
      setLoading(false);
    }
  }
  useMountEffect(() => {
    let active = true;
    adminApi
      .list()
      .then((items) => {
        if (active) setUsers(items);
      })
      .catch((error) => {
        if (active) {
          handleError(error);
          setListError(error);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  });
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || issued) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await adminApi.create({
        displayName: name.trim(),
        email: email.trim().toLowerCase(),
        role,
      });
      setIssued({ email: result.user.email, value: result.temporaryPassword });
      setFormOpen(false);
      setName("");
      setEmail("");
      setRole("REPORTER");
      showToast("Account created. Share its temporary password securely.", "success");
      await refresh();
    } catch (error) {
      setActionError(handleError(error));
    } finally {
      setBusy(false);
    }
  }
  async function change() {
    if (!confirmation || busy || issued) return;
    const { account, action } = confirmation;
    setBusy(true);
    setActionError(null);
    try {
      if (action === "change-role") {
        if (account.role === "ADMIN") return;
        await adminApi.changeRole(
          account.userId,
          account.role,
          account.role === "REPORTER" ? "SUPPORT_AGENT" : "REPORTER",
        );
      } else {
        const result = await adminApi.change(account.userId, action);
        if (result?.temporaryPassword)
          setIssued({ email: account.email, value: result.temporaryPassword });
      }
      setConfirmation(null);
      showToast("Account updated.", "success");
      await refresh();
    } catch (error) {
      setActionError(handleError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content page-enter">
      <PageHeader
        title="User management"
        description="Manage access to the service desk and issue temporary credentials."
        action={
          <button
            className="button button-primary"
            type="button"
            disabled={busy || !!issued || !!confirmation}
            onClick={() => {
              setFormOpen((open) => !open);
              setActionError(null);
            }}
          >
            {formOpen ? <X size={16} /> : <Plus size={17} />}{" "}
            {formOpen ? "Close form" : "Add user"}
          </button>
        }
      />
      {issued && (
        <section className="inline-user-form" aria-label="Temporary credentials">
          <div className="inline-user-form-heading">
            <div>
              <h2>Temporary password</h2>
              <p>
                Shown once for {issued.email}. Share securely; the user must change it
                at first sign-in.
              </p>
            </div>
          </div>
          <PasswordField
            label="Temporary password"
            id="issued-password"
            value={issued.value}
            readOnly
            autoComplete="off"
            spellCheck={false}
          />
          <div className="inline-user-form-actions">
            <span className="field-helper">
              Expires in 72 hours. Closing this panel removes the password from view.
            </span>
            <button
              className="button button-secondary"
              type="button"
              onClick={() => setIssued(null)}
            >
              Done
            </button>
          </div>
        </section>
      )}
      {formOpen && (
        <form className="inline-user-form" onSubmit={create}>
          <div className="inline-user-form-heading">
            <div>
              <h2>Provision an account</h2>
              <p>
                Auth generates a one-time temporary password. The initial administrator
                is protected.
              </p>
            </div>
          </div>
          <div className="form-grid">
            <div className="form-field">
              <label className="field-label" htmlFor="user-name">
                Full name
              </label>
              <input
                className="text-input"
                id="user-name"
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label className="field-label" htmlFor="user-email">
                Work email
              </label>
              <input
                className="text-input"
                id="user-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label className="field-label" htmlFor="user-role">
                Role
              </label>
              <select
                className="text-input select-input"
                id="user-role"
                value={role}
                onChange={(e) => setRole(e.target.value as typeof role)}
              >
                <option value="REPORTER">Reporter</option>
                <option value="SUPPORT_AGENT">Support agent</option>
              </select>
            </div>
          </div>
          <div className="inline-user-form-actions">
            <span className="field-helper">No public registration.</span>
            <button
              className="button button-primary"
              type="submit"
              disabled={busy || !name.trim() || !email.includes("@")}
            >
              {busy ? "Creating…" : "Create account"}
            </button>
          </div>
        </form>
      )}
      {confirmation && (
        <section className="inline-user-form" aria-label="Confirm account action">
          <div className="inline-user-form-heading">
            <div>
              <h2>
                {actionLabels[confirmation.action]} — {confirmation.account.displayName}
              </h2>
              <p>
                {confirmation.action === "change-role"
                  ? `Change ${roleLabels[confirmation.account.role]} to ${confirmation.account.role === "REPORTER" ? "Support agent" : "Reporter"}. This signs the user out of all devices. Active assigned tickets must be reassigned first.`
                  : confirmation.action === "disable"
                    ? "This revokes active sessions and prevents sign-in."
                    : "This issues a new temporary password and revokes existing sessions."}
              </p>
            </div>
          </div>
          <div className="inline-user-form-actions">
            <button
              className="button button-secondary"
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmation(null);
                setActionError(null);
              }}
            >
              Cancel
            </button>
            <button
              className="button button-primary"
              type="button"
              disabled={busy}
              onClick={() => void change()}
            >
              {busy ? "Updating…" : "Confirm"}
            </button>
          </div>
        </section>
      )}
      {actionError && (
        <p role="alert" className="form-error">
          {actionError} If the result is uncertain, refresh the account list before
          retrying.
        </p>
      )}
      {listError ? (
        <ApiErrorState
          error={listError}
          backTo="/all-tickets"
          onRetry={() => void refresh()}
          retryLabel="Reload accounts"
        />
      ) : (
        <section className="queue-panel users-panel">
          <div className="queue-toolbar">
            <div className="queue-toolbar-copy">
              <strong>
                {loading ? "Loading accounts…" : `${users.length} accounts`}
              </strong>
              <span>
                Managed by Auth ·{" "}
                {users.filter((user) => user.accountStatus === "ACTIVE").length} active
              </span>
            </div>
            <button
              type="button"
              className="button button-secondary"
              disabled={loading || busy}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
          <div className="users-table-wrap">
            <table className="ticket-table users-table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Role</th>
                  <th scope="col">Email</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.userId}>
                    <td>
                      <div className="user-table-name">
                        <Avatar name={user.displayName} size="medium" />
                        <span>
                          <strong>{user.displayName}</strong>
                          <small>
                            {user.role === "ADMIN" ? "Protected account" : user.email}
                          </small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span
                        className={`role-label role-${user.role.toLowerCase().replaceAll("_", "-")}`}
                      >
                        {roleLabels[user.role]}
                      </span>
                    </td>
                    <td>{user.email}</td>
                    <td>
                      <span
                        className={`account-status account-${user.accountStatus.toLowerCase()}`}
                      >
                        <i />
                        {statusLabels[user.accountStatus]}
                      </span>
                    </td>
                    <td>
                      <div className="account-actions">
                        {user.role === "ADMIN" ? (
                          <span className="field-helper">Protected</span>
                        ) : (
                          (user.accountStatus === "DISABLED"
                            ? (["reactivate"] as const)
                            : (["change-role", "reset-password", "disable"] as const)
                          ).map((action) => (
                            <button
                              key={action}
                              className="button button-secondary"
                              type="button"
                              disabled={
                                busy ||
                                !!issued ||
                                !!confirmation ||
                                formOpen ||
                                loading
                              }
                              onClick={() => {
                                setConfirmation({ account: user, action });
                                setActionError(null);
                              }}
                            >
                              {actionLabels[action]}
                            </button>
                          ))
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
