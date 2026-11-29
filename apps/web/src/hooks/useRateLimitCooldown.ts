import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";

export function cooldownSeconds(error: unknown): number {
  if (!(error instanceof ApiError) || error.status !== 429) return 0;
  const seconds = error.retryAfterSeconds;
  return seconds !== undefined && Number.isFinite(seconds)
    ? Math.max(1, Math.ceil(seconds))
    : 30;
}

export function useRateLimitCooldown() {
  const [deadline, setDeadline] = useState(0);
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => {
    if (!deadline) return;
    const update = () => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) setDeadline(0);
    };
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [deadline]);

  function apply(error: unknown) {
    const seconds = cooldownSeconds(error);
    if (seconds) {
      const current = Date.now();
      setNow(current);
      setDeadline((previous) => Math.max(previous, current + seconds * 1000));
    }
    return seconds > 0;
  }

  return { remaining, apply };
}
