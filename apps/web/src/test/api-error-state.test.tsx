import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiErrorState, apiErrorPresentation } from "../components/ApiErrorState";
import { ApiError, apiErrorMessage, readData } from "../lib/api";

describe("API error recovery views", () => {
  it.each([
    [401, "Your session has expired"],
    [403, "Access denied"],
    [404, "Resource not found"],
    [409, "This ticket has changed"],
    [413, "That file is too large"],
    [415, "File type not supported"],
    [422, "Check the information"],
    [429, "Too many requests"],
    [501, "This area is not connected yet"],
    [502, "Service temporarily unavailable"],
    [503, "Service temporarily unavailable"],
    [504, "Service temporarily unavailable"],
  ])("shows the correct recovery view for HTTP %s", (status, title) => {
    const presentation = apiErrorPresentation(
      new ApiError({ status, code: "TEST_ERROR", message: "A safe server message." }),
    );
    expect(presentation.title).toBe(title);
  });

  it("shows a request reference and offers retry and workspace navigation", () => {
    const retry = vi.fn();
    render(
      <MemoryRouter>
        <ApiErrorState
          backTo="/inbox"
          error={
            new ApiError({
              status: 503,
              code: "DEPENDENCY_UNAVAILABLE",
              message: "Unavailable",
              requestId: "req-123",
            })
          }
          onRetry={retry}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Service temporarily unavailable" }),
    ).toBeTruthy();
    expect(screen.getByText("Reference req-123")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(retry).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "Back to workspace" }).getAttribute("href"),
    ).toBe("/inbox");
  });

  it("explains the retry delay for rate-limited requests", () => {
    render(
      <MemoryRouter>
        <ApiErrorState
          error={
            new ApiError({
              status: 429,
              code: "RATE_LIMITED",
              message: "Slow down",
              retryAfterSeconds: 8,
            })
          }
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Wait 8 seconds before trying again.")).toBeTruthy();
  });

  it.each([502, 503, 504])(
    "preserves an uncertain mutation on gateway HTTP %s",
    async (status) => {
      const response = new Response("<html>Gateway unavailable</html>", {
        status,
        headers: { "content-type": "text/html" },
      });
      const failure = await readData(response).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect((failure as ApiError).status).toBe(status);
      expect(apiErrorMessage(failure, "")).toMatch(/change was not confirmed/i);
      expect(apiErrorMessage(failure, "")).toMatch(/refresh/i);
    },
  );

  it("treats a lost mutation response as uncertain", () => {
    expect(apiErrorMessage(new TypeError("fetch failed"), "")).toMatch(
      /change was not confirmed/i,
    );
  });

  it("distinguishes a network failure from an API response", () => {
    expect(apiErrorPresentation(new TypeError("fetch failed")).title).toBe(
      "Unable to reach FixIt",
    );
  });
});
