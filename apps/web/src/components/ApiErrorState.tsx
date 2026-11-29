import {
  AlertTriangle,
  Clock3,
  FileQuestion,
  FileWarning,
  RefreshCw,
  ServerCrash,
  ShieldAlert,
} from "lucide-react";
import { useId } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../lib/api";

type ErrorIcon =
  | "alert"
  | "clock"
  | "file"
  | "file-warning"
  | "refresh"
  | "server"
  | "shield";

export interface ApiErrorPresentation {
  code: string;
  title: string;
  description: string;
  icon: ErrorIcon;
}

export function apiErrorPresentation(error: unknown): ApiErrorPresentation {
  if (!(error instanceof ApiError)) {
    return {
      code: "CONNECTION",
      title: "Unable to reach FixIt",
      description:
        "Check your connection and try again. Your work has not been confirmed as saved.",
      icon: "server",
    };
  }

  switch (error.status) {
    case 401:
      return {
        code: "401 · UNAUTHENTICATED",
        title: "Your session has expired",
        description:
          "Sign in again to continue. Unsaved changes may need to be submitted again.",
        icon: "shield",
      };
    case 403:
      return {
        code: "403 · FORBIDDEN",
        title: "Access denied",
        description: "Your account does not have permission to perform this action.",
        icon: "shield",
      };
    case 404:
      return {
        code: "404 · NOT FOUND",
        title: "Resource not found",
        description:
          "This ticket may no longer exist or may not be available to your account.",
        icon: "file",
      };
    case 409:
      return {
        code: "409 · CONFLICT",
        title: "This ticket has changed",
        description:
          "Someone updated this ticket while you were working. Refresh it before trying again.",
        icon: "refresh",
      };
    case 413:
      return {
        code: "413 · PAYLOAD TOO LARGE",
        title: "That file is too large",
        description: "Choose a smaller file and try uploading it again.",
        icon: "file-warning",
      };
    case 415:
      return {
        code: "415 · UNSUPPORTED MEDIA",
        title: "File type not supported",
        description: "Use a JPEG, PNG, WebP image or an MP4 video.",
        icon: "file-warning",
      };
    case 422:
      return {
        code: "422 · VALIDATION",
        title: "Check the information",
        description: "One or more fields are invalid. Review the form and try again.",
        icon: "alert",
      };
    case 429:
      return {
        code: "429 · RATE LIMITED",
        title: "Too many requests",
        description: error.retryAfterSeconds
          ? `Wait ${error.retryAfterSeconds} seconds before trying again.`
          : "Wait a moment before trying again.",
        icon: "clock",
      };
    case 502:
    case 503:
    case 504:
      return {
        code: `${error.status} · SERVICE UNAVAILABLE`,
        title: "Service temporarily unavailable",
        description:
          "A FixIt service is not responding. Your request was not confirmed; check the ticket before repeating a change.",
        icon: "server",
      };
    case 501:
      return {
        code: "501 · NOT CONNECTED",
        title: "This area is not connected yet",
        description:
          "User provisioning is not available in this UI build. No account changes have been made.",
        icon: "alert",
      };
    default:
      return {
        code: `${error.status} · REQUEST FAILED`,
        title: "Something went wrong",
        description:
          "The request could not be completed. Try again or return to your workspace.",
        icon: "alert",
      };
  }
}

function ErrorIconView({ name }: { name: ErrorIcon }) {
  const common = { size: 22, strokeWidth: 1.8 };
  switch (name) {
    case "clock":
      return <Clock3 {...common} />;
    case "file":
      return <FileQuestion {...common} />;
    case "file-warning":
      return <FileWarning {...common} />;
    case "refresh":
      return <RefreshCw {...common} />;
    case "server":
      return <ServerCrash {...common} />;
    case "shield":
      return <ShieldAlert {...common} />;
    default:
      return <AlertTriangle {...common} />;
  }
}

export function ApiErrorState({
  error,
  onRetry,
  retryLabel = "Try again",
  backTo,
  backLabel = "Back to workspace",
  compact = false,
}: {
  error: unknown;
  onRetry?: () => void;
  retryLabel?: string;
  backTo?: string;
  backLabel?: string;
  compact?: boolean;
}) {
  const presentation = apiErrorPresentation(error);
  const requestId = error instanceof ApiError ? error.requestId : undefined;
  const titleId = useId();

  return (
    <section
      aria-labelledby={titleId}
      className={`api-error-state${compact ? " api-error-state-compact" : ""}`}
      role="alert"
    >
      <div className="api-error-content">
        <span className="api-error-icon">
          <ErrorIconView name={presentation.icon} />
        </span>
        <p className="api-error-code">{presentation.code}</p>
        <h2 id={titleId}>{presentation.title}</h2>
        <p className="api-error-description">{presentation.description}</p>
        {requestId ? (
          <p className="api-error-reference">Reference {requestId}</p>
        ) : null}
        <div className="api-error-actions">
          {onRetry ? (
            <button className="button button-primary" onClick={onRetry} type="button">
              <RefreshCw size={15} />
              {retryLabel}
            </button>
          ) : null}
          {backTo ? (
            <Link className="button button-secondary" to={backTo}>
              {backLabel}
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}
