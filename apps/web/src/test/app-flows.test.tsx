import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../app/App";
import { type Account, adminApi } from "../lib/admin";
import { ApiError } from "../lib/api";
import { authApi } from "../lib/auth";
import { categoryOptions, previewUsers, seedTickets } from "../lib/fixtures";
import { ticketsApi } from "../lib/tickets";

const { socket } = vi.hoisted(() => ({ socket: { on: vi.fn(), disconnect: vi.fn() } }));
vi.mock("socket.io-client", () => ({ io: () => socket }));
vi.mock("../lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/auth")>()),
  previewAuth: false,
}));
vi.mock("../lib/tickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/tickets")>()),
  isPreviewTickets: () => false,
}));
const reporter = previewUsers[0]!;
const agent = previewUsers[1]!;
const admin = previewUsers[2]!;
const openTicket = seedTickets.find((t) => t.status === "OPEN")!;
const denied = (status: number) =>
  new ApiError({ status, code: "DENIED", message: "Request denied" });
beforeEach(() => {
  vi.spyOn(authApi, "current").mockResolvedValue({
    user: reporter,
    mustChangePassword: false,
  });
  vi.spyOn(ticketsApi, "list").mockResolvedValue([...seedTickets]);
  vi.spyOn(ticketsApi, "categories").mockResolvedValue(categoryOptions);
  vi.spyOn(ticketsApi, "get").mockResolvedValue(openTicket);
  vi.spyOn(ticketsApi, "events").mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  socket.on.mockClear();
});
function start(path: string) {
  window.history.replaceState({}, "", path);
  render(<App />);
}
function fill(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it("routes a signed-out user to login, then displays their reporter workspace", async () => {
  vi.mocked(authApi.current).mockRejectedValue(denied(401));
  const signIn = vi
    .spyOn(authApi, "login")
    .mockResolvedValue({ user: reporter, mustChangePassword: false });
  start("/users");
  await screen.findByRole("heading", { name: "Welcome back" });
  fill("Work email", reporter.email);
  const value = crypto.randomUUID();
  fill("Password", value);
  fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "My requests" });
  expect(signIn).toHaveBeenCalledWith(reporter.email, value);
  expect(screen.queryByRole("link", { name: "User management" })).toBeNull();
});
it("blocks reporter navigation to admin and forces provisional users into activation", async () => {
  start("/users");
  await screen.findByRole("heading", { name: "Resource not found" });
  cleanup();
  vi.mocked(authApi.current).mockResolvedValue({
    user: reporter,
    mustChangePassword: true,
  });
  start("/tickets/" + openTicket.id);
  await screen.findByRole("heading", { name: "Choose a new password" });
  expect(ticketsApi.get).not.toHaveBeenCalled();
});
it("shows the session error and retries without treating an outage as logout", async () => {
  vi.mocked(authApi.current).mockRejectedValueOnce(denied(503));
  start("/");
  await screen.findByRole("button", { name: "Retry session" });
  fireEvent.click(screen.getByRole("button", { name: "Retry session" }));
  await screen.findByRole("heading", { name: "My requests" });
});
it("filters the reporter workspace and expires the session on a rejected list", async () => {
  vi.mocked(ticketsApi.list).mockRejectedValueOnce(denied(401));
  start("/requests");
  await screen.findByRole("heading", { name: "Welcome back" });
});
it("creates a request and edits it before claim through the real forms", async () => {
  const created = { ...openTicket, title: "Synthetic request", version: 1 };
  const create = vi.spyOn(ticketsApi, "create").mockResolvedValue(created);
  vi.mocked(ticketsApi.get).mockResolvedValue(created);
  const edit = vi
    .spyOn(ticketsApi, "edit")
    .mockResolvedValue({ ...created, title: "Updated synthetic request", version: 2 });
  start("/requests/new");
  await screen.findByRole("heading", { name: "New request" });
  fill(/Subject/, "Synthetic request");
  fill(/What happened/, "Synthetic network failure");
  fireEvent.click(screen.getByRole("button", { name: /Submit request/ }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  await screen.findByRole("heading", { name: "Synthetic request" });
  fireEvent.click(screen.getByRole("tab", { name: "Details & activity" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
  fill("Subject", "Updated synthetic request");
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(edit).toHaveBeenCalledWith(
      created,
      expect.objectContaining({ title: "Updated synthetic request" }),
      reporter,
    ),
  );
  await screen.findByRole("heading", { name: "Updated synthetic request" });
});
it("submits a ticket with short non-empty required fields and no optional details", async () => {
  const created = { ...openTicket, title: "prueba", description: "prueba", version: 1 };
  const create = vi.spyOn(ticketsApi, "create").mockResolvedValue(created);
  vi.mocked(ticketsApi.get).mockResolvedValue(created);
  start("/requests/new");
  await screen.findByRole("heading", { name: "New request" });
  fill(/Subject/, "prueba");
  fill(/What happened/, "prueba");
  const submit = screen.getByRole<HTMLButtonElement>("button", {
    name: /Submit request/,
  });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "prueba",
        description: "prueba",
        location: undefined,
        equipment: undefined,
      }),
      reporter,
    ),
  );
  await screen.findByRole("heading", { name: "prueba" });
});
it("handles a claim conflict without navigating to the restricted ticket", async () => {
  vi.mocked(authApi.current).mockResolvedValue({
    user: agent,
    mustChangePassword: false,
  });
  const claim = vi.spyOn(ticketsApi, "claim").mockRejectedValue(denied(409));
  start("/inbox");
  await screen.findByRole("heading", { name: "Support inbox" });
  const buttons = await screen.findAllByRole("button", { name: "Claim" });
  fireEvent.click(buttons[0]!);
  await waitFor(() => expect(claim).toHaveBeenCalled());
  await waitFor(() => expect(ticketsApi.list).toHaveBeenCalledTimes(2));
  expect(window.location.pathname).toBe("/inbox");
});
it("refreshes the available inbox without a socket notification or page reload", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.mocked(authApi.current).mockResolvedValue({
    user: agent,
    mustChangePassword: false,
  });
  vi.mocked(ticketsApi.list).mockResolvedValue([]);
  start("/inbox");
  await screen.findByText("Nothing in this view");
  vi.mocked(ticketsApi.list).mockResolvedValue([
    { ...openTicket, title: "New incoming ticket" },
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.getAllByText("New incoming ticket").length).toBeGreaterThan(0);
});
it("unlocks the reporter conversation on an assignment even if the notification was lost", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  start("/tickets/" + openTicket.id);
  await screen.findByText("Conversation opens after assignment");
  vi.mocked(ticketsApi.get).mockResolvedValue({
    ...openTicket,
    status: "ASSIGNED",
    assigneeId: agent.userId,
    priority: null,
    version: 2,
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.queryByText("Conversation opens after assignment")).toBeNull();
  expect(screen.getByText("Connecting", { exact: true })).toBeTruthy();
});
it("admin provisions a masked temporary credential, protects initial admin and disables another account", async () => {
  vi.mocked(authApi.current).mockResolvedValue({
    user: admin,
    mustChangePassword: false,
  });
  const initial: Account = { ...admin, accountStatus: "ACTIVE" };
  const existing: Account = { ...reporter, accountStatus: "ACTIVE" };
  const issued: Account = {
    ...reporter,
    userId: crypto.randomUUID(),
    email: "new@example.test",
    displayName: "Synthetic person",
    accountStatus: "PENDING_PASSWORD_CHANGE",
  };
  const credential = crypto.randomUUID();
  const list = vi.spyOn(adminApi, "list").mockResolvedValue([initial, existing]);
  const create = vi.spyOn(adminApi, "create").mockImplementation(async () => {
    list.mockResolvedValue([initial, existing, issued]);
    return { user: issued, temporaryPassword: credential };
  });
  const change = vi.spyOn(adminApi, "change").mockImplementation(async () => {
    list.mockResolvedValue([
      initial,
      { ...existing, accountStatus: "DISABLED" },
      issued,
    ]);
    return undefined;
  });
  start("/users");
  await screen.findByRole("heading", { name: "User management" });
  const protectedRow = await screen.findByRole("row", {
    name: new RegExp(admin.email),
  });
  expect(within(protectedRow).queryByRole("button")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add user" }));
  fill("Full name", issued.displayName);
  fill("Work email", issued.email);
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByLabelText("Temporary password");
  expect(create).toHaveBeenCalledWith({
    displayName: issued.displayName,
    email: issued.email,
    role: "REPORTER",
  });
  expect(screen.getByLabelText("Temporary password").getAttribute("type")).toBe(
    "password",
  );
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByLabelText("Temporary password")).toBeNull();
  const row = screen.getByRole("row", { name: new RegExp(existing.email) });
  fireEvent.click(within(row).getByRole("button", { name: "Disable" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(change).toHaveBeenCalledWith(existing.userId, "disable"));
  await within(row).findByRole("button", { name: "Reactivate" });
});
