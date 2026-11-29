import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { cooldownSeconds, useRateLimitCooldown } from "../hooks/useRateLimitCooldown";
import { ApiError } from "../lib/api";

afterEach(() => vi.useRealTimers());
const limited = (retryAfterSeconds?: number) =>
  new ApiError({
    status: 429,
    code: "RATE_LIMITED",
    message: "Limited",
    retryAfterSeconds,
  });
it("uses the server delay and does not auto-submit after expiry", () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useRateLimitCooldown());
  act(() => {
    result.current.apply(limited(3));
  });
  expect(result.current.remaining).toBe(3);
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.remaining).toBe(2);
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current.remaining).toBe(0);
  unmount();
});
it("uses a fallback only for 429 and never shortens an existing delay", () => {
  vi.useFakeTimers();
  expect(cooldownSeconds(limited())).toBe(30);
  expect(cooldownSeconds(new Error("Network"))).toBe(0);
  const { result, unmount } = renderHook(() => useRateLimitCooldown());
  act(() => {
    result.current.apply(limited(10));
  });
  act(() => {
    result.current.apply(limited(1));
  });
  expect(result.current.remaining).toBe(10);
  unmount();
});
