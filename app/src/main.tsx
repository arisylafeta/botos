import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installAppErrorReporting } from "./lib/error-reporting";
import { registerServiceWorker } from "./lib/notifications/push";
import { installSheen } from "./lib/sheen";
import { queryClient } from "./query-client";
import { router } from "./router";
import "./styles.css";

// Before anything draws, so an error the first screen throws is told to OpenBot too.
installAppErrorReporting();
installSheen();
void registerServiceWorker();

// After a deploy replaces hashed JS chunks, reload once cleanly instead of failing on stale imports.
window.addEventListener("vite:preloadError", (event) => {
  const key = "supabots:chunk-reload";
  try {
    if (sessionStorage.getItem(key) === "1") return;
    sessionStorage.setItem(key, "1");
  } catch {
    // Private browsing or disabled storage: still attempt a reload.
  }
  event.preventDefault();
  window.location.reload();
});

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Supabots could not find the application root element.");
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>
  </StrictMode>,
);
