import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth, useToast } from "../app/providers";
import { PasswordField } from "../components/PasswordField";
import { useRateLimitCooldown } from "../hooks/useRateLimitCooldown";
import { defaultPathForRole } from "../lib/auth";

export function ActivatePasswordPage({ personal = false }: { personal?: boolean }) {
  const { activate, signOut, state } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cooldown = useRateLimitCooldown();
  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || cooldown.remaining > 0) return;
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await activate(currentPassword, newPassword, confirmPassword, personal);
      showToast("Password updated. Sign in again with your new password.", "success");
      navigate("/login", { replace: true });
    } catch (cause) {
      if (cooldown.apply(cause)) {
        setCurrentPassword("");
        setError(null);
      } else
        setError(
          cause instanceof Error ? cause.message : "Could not change the password.",
        );
    } finally {
      setPending(false);
    }
  }

  async function leave() {
    if (personal && state.status === "signed-in") {
      navigate(defaultPathForRole(state.user.role));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await signOut();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign out.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main
      className={personal ? "page-content page-enter" : "auth-page auth-page-single"}
    >
      <section className="auth-form-panel">
        <div className="auth-form-wrap">
          <div className="auth-heading">
            <h1>{personal ? "Change password" : "Choose a new password"}</h1>
            <p>
              {personal
                ? "Change your personal password. All existing sessions will end."
                : "Change your temporary password to continue."}{" "}
              You will sign in again afterward.
            </p>
          </div>
          <form className="auth-form" onSubmit={submit}>
            <PasswordField
              label={personal ? "Current password" : "Temporary password"}
              id="temporary-password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
            <PasswordField
              label="New password"
              id="new-password"
              autoComplete="new-password"
              minLength={15}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <span className="field-helper">Use at least 15 characters.</span>
            <PasswordField
              label="Confirm new password"
              id="confirm-password"
              autoComplete="new-password"
              minLength={15}
              required
              value={confirmPassword}
              aria-invalid={mismatch}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
            {mismatch && (
              <p className="form-error" role="status">
                The new passwords do not match.
              </p>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            {cooldown.remaining > 0 && (
              <p className="form-error" role="status">
                Too many attempts. Try again in {cooldown.remaining} seconds.
              </p>
            )}
            <button
              className="button button-primary auth-submit"
              disabled={
                pending ||
                mismatch ||
                cooldown.remaining > 0 ||
                !currentPassword ||
                newPassword.length < 15 ||
                !confirmPassword
              }
              type="submit"
            >
              {pending ? "Updating…" : "Update password"}
            </button>
          </form>
          <button
            className="button button-secondary"
            disabled={pending}
            onClick={() => void leave()}
            type="button"
          >
            {personal ? "Cancel" : "Sign out"}
          </button>
        </div>
      </section>
    </main>
  );
}
