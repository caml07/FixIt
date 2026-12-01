import { LifeBuoy } from "lucide-react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ApiErrorState } from "../components/ApiErrorState";
import { AppShell } from "../components/AppShell";
import { PwaStatus } from "../components/PwaStatus";
import { ApiError } from "../lib/api";
import { defaultPathForRole } from "../lib/auth";
import { ActivatePasswordPage } from "../pages/ActivatePasswordPage";
import { LoginPage } from "../pages/LoginPage";
import { NewTicketPage } from "../pages/NewTicketPage";
import { TicketDetailPage } from "../pages/TicketDetailPage";
import { UsersPage } from "../pages/UsersPage";
import { WorkspacePage } from "../pages/WorkspacePage";
import { AuthProvider, TicketsProvider, ToastProvider, useAuth } from "./providers";

function LoadingScreen() {
  return (
    <main className="loading-screen">
      <span className="brand-mark">
        <LifeBuoy size={22} />
      </span>
      <strong>FixIt</strong>
      <span>Preparing your workspace…</span>
    </main>
  );
}

function AppGate() {
  const { state, retrySession } = useAuth();
  if (state.status === "loading") return <LoadingScreen />;
  if (state.status === "error") {
    return (
      <main className="page-content page-enter">
        <ApiErrorState
          error={state.error}
          onRetry={() => void retrySession().catch(() => undefined)}
          retryLabel="Retry session"
        />
      </main>
    );
  }
  if (state.status === "signed-out") {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (state.status === "password-change") return <ActivatePasswordPage />;

  const user = state.user;
  const home = defaultPathForRole(user.role);
  return (
    <TicketsProvider user={user}>
      <Routes>
        <Route path="/" element={<Navigate replace to={home} />} />
        <Route path="/login" element={<Navigate replace to={home} />} />
        <Route element={<AppShell />}>
          {user.role === "REPORTER" ? (
            <>
              <Route path="/requests" element={<WorkspacePage scope="reporter" />} />
              <Route path="/requests/new" element={<NewTicketPage />} />
            </>
          ) : null}
          {user.role === "SUPPORT_AGENT" ? (
            <Route path="/inbox" element={<WorkspacePage scope="support" />} />
          ) : null}
          {user.role === "ADMIN" ? (
            <>
              <Route path="/all-tickets" element={<WorkspacePage scope="admin" />} />
              <Route path="/users" element={<UsersPage />} />
            </>
          ) : null}
          <Route path="/tickets/:ticketId" element={<TicketDetailPage />} />
          <Route path="/account/password" element={<ActivatePasswordPage personal />} />
          <Route
            path="*"
            element={
              <div className="page-content page-enter">
                <ApiErrorState
                  backTo={home}
                  error={
                    new ApiError({
                      status: 404,
                      code: "ROUTE_NOT_FOUND",
                      message: "This page does not exist.",
                    })
                  }
                />
              </div>
            }
          />
        </Route>
      </Routes>
    </TicketsProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <PwaStatus />
      <ToastProvider>
        <AuthProvider>
          <AppGate />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
