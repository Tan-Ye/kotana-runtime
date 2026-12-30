import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { ErrorBoundary } from "./components/error-boundary";
import { MissingIpc } from "./components/missing-ipc";
import { hasTauriIpc } from "./lib/ipc";
import { createRuntimeBridge } from "./lib/runtime";
import {
  getBrowserStandaloneInvoke,
  setBrowserStandaloneActive,
} from "./lib/standalone-mock";
import { KotanaStore } from "./lib/store";
import { StoreContext } from "./lib/store-context";
import "./index.css";

function isInitialStandaloneRequested(): boolean {
  if (import.meta.env["VITE_KOTANA_STANDALONE"] === "1") {
    return true;
  }
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("standalone") === "1" || params.get("preview") === "1";
}

function BrowserRoot() {
  const [standalone, setStandalone] = useState(() => {
    const initial = isInitialStandaloneRequested();
    setBrowserStandaloneActive(initial);
    return initial;
  });

  const store = useMemo(() => {
    if (!standalone) return null;
    const mockInvoke = getBrowserStandaloneInvoke();
    return new KotanaStore(createRuntimeBridge(mockInvoke ?? undefined));
  }, [standalone]);

  function enterStandalone(): void {
    setBrowserStandaloneActive(true);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("standalone", "1");
      window.history.replaceState(null, "", url.toString());
    }
    setStandalone(true);
  }

  function exitStandalone(): void {
    setBrowserStandaloneActive(false);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("standalone");
      url.searchParams.delete("preview");
      window.history.replaceState(null, "", url.toString());
    }
    setStandalone(false);
  }

  if (!standalone || store === null) {
    return <MissingIpc onEnterStandalone={enterStandalone} />;
  }

  return (
    <StoreContext.Provider value={store}>
      <App standalonePreview onExitStandalone={exitStandalone} />
    </StoreContext.Provider>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("页面缺少 #root 容器。");

const root = createRoot(container);

if (hasTauriIpc()) {
  const store = new KotanaStore(createRuntimeBridge());
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <StoreContext.Provider value={store}>
          <App />
        </StoreContext.Provider>
      </ErrorBoundary>
    </StrictMode>,
  );
} else {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <BrowserRoot />
      </ErrorBoundary>
    </StrictMode>,
  );
}
