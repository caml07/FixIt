import { useState, useSyncExternalStore } from "react";
import { useMountEffect } from "../hooks/useMountEffect";
import "./pwa.css";

function subscribeToConnection(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

export function PwaStatus() {
  const online = useSyncExternalStore(
    subscribeToConnection,
    () => navigator.onLine,
    () => true,
  );
  const [update, setUpdate] = useState<ServiceWorker | null>(null);

  useMountEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    let disposed = false;
    let registration: ServiceWorkerRegistration | undefined;
    const checkWaiting = () => {
      if (!disposed && navigator.serviceWorker.controller && registration?.waiting) {
        setUpdate(registration.waiting);
      }
    };
    const onUpdateFound = () => {
      registration?.installing?.addEventListener("statechange", checkWaiting);
    };
    navigator.serviceWorker
      .register("/sw.js")
      .then((result) => {
        if (disposed) return;
        registration = result;
        checkWaiting();
        registration.addEventListener("updatefound", onUpdateFound);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      registration?.removeEventListener("updatefound", onUpdateFound);
    };
  });

  function applyUpdate() {
    if (!update) return;
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => window.location.reload(),
      { once: true },
    );
    update.postMessage("SKIP_WAITING");
  }

  return (
    <aside className="pwa-status" aria-label="App status">
      {!online && (
        <p role="status">
          You appear to be offline. Requests and chat need a connection.
        </p>
      )}
      {update && (
        <p role="status">
          An update is ready. Save your work before updating.{" "}
          <button type="button" onClick={applyUpdate}>
            Update now
          </button>
        </p>
      )}
      <details>
        <summary>Install FixIt</summary>
        <p>
          iPhone: tap Share, then Add to Home Screen. Android or desktop: use Install
          app or Add to Home screen in your browser menu.
        </p>
      </details>
    </aside>
  );
}
