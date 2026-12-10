import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MainWindowRevealer } from "@/components/MainWindowRevealer";
import "./index.css";
import "./i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/components/theme-provider";
import { queryClient } from "@/lib/query/queryClient";
import { Toaster } from "@/components/ui/sonner";

function renderApp() {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <MainWindowRevealer />
      <QueryClientProvider client={queryClient}>
        <ThemeProvider defaultTheme="system" storageKey="session2md-theme">
          <App />
          <Toaster />
        </ThemeProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

if (__TAURI_BRIDGE__) {
  // `pnpm dev:web`: install the localhost IPC shim before mounting so no
  // component fires an invoke against a bridge that is not patched in yet.
  void import("@/dev/bridge").then(({ installDevBridge }) => {
    installDevBridge();
    renderApp();
  });
} else {
  renderApp();
}
