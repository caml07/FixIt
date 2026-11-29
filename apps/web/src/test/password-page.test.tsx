import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { ActivatePasswordPage } from "../pages/ActivatePasswordPage";

const { activate, signOut, showToast } = vi.hoisted(() => ({
  activate: vi.fn(),
  signOut: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock("../app/providers", () => ({
  useAuth: () => ({
    activate,
    signOut,
    state: { status: "signed-in", user: { role: "ADMIN" } },
  }),
  useToast: () => ({ showToast }),
}));
beforeEach(() => {
  activate.mockReset();
  signOut.mockReset();
  showToast.mockReset();
});
afterEach(cleanup);
function open(personal = false) {
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<ActivatePasswordPage personal={personal} />} />
        <Route path="/login" element={<h1>Login destination</h1>} />
        <Route path="/all-tickets" element={<h1>Admin destination</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), {
    target: { value },
  });
}
it("hides temporary and personal passwords independently, rejects mismatch and submits confirmation", async () => {
  activate.mockResolvedValue(undefined);
  open();
  const current = screen.getByLabelText("Temporary password");
  const next = screen.getByLabelText("New password", { exact: true });
  expect(current.getAttribute("type")).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Show temporary password" }));
  expect(current.getAttribute("type")).toBe("text");
  expect(next.getAttribute("type")).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Hide temporary password" }));
  expect(current.getAttribute("type")).toBe("password");
  const oldValue = crypto.randomUUID();
  const newValue = crypto.randomUUID();
  fill("Temporary password", oldValue);
  fill("New password", newValue);
  fill("Confirm new password", crypto.randomUUID());
  const submit = screen.getByRole<HTMLButtonElement>("button", {
    name: "Update password",
  });
  expect(submit.disabled).toBe(true);
  expect(activate).not.toHaveBeenCalled();
  fill("Confirm new password", newValue);
  fireEvent.click(submit);
  await screen.findByText("Login destination");
  expect(activate).toHaveBeenCalledWith(oldValue, newValue, newValue, false);
});
it("personal change handles server errors without leaving the page", async () => {
  activate.mockRejectedValue(new Error("Incorrect current password"));
  open(true);
  const newValue = crypto.randomUUID();
  fill("Current password", crypto.randomUUID());
  fill("New password", newValue);
  fill("Confirm new password", newValue);
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toBe("Incorrect current password");
  expect(activate.mock.calls[0]?.[3]).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByText("Admin destination");
  expect(signOut).not.toHaveBeenCalled();
});
it("clears current password and disables submit after a rate limit", async () => {
  activate.mockRejectedValue(
    new ApiError({
      status: 429,
      code: "RATE_LIMITED",
      message: "Limited",
      retryAfterSeconds: 30,
    }),
  );
  open(true);
  const newValue = crypto.randomUUID();
  fill("Current password", crypto.randomUUID());
  fill("New password", newValue);
  fill("Confirm new password", newValue);
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toMatch(/Too many attempts/),
  );
  expect(screen.getByLabelText<HTMLInputElement>("Current password").value).toBe("");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Update password" }).disabled,
  ).toBe(true);
});
