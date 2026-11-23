import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { MissingIpc } from "./components/missing-ipc";
import { hasTauriIpc } from "./lib/ipc";
import { createRuntimeBridge } from "./lib/runtime";
import { KotanaStore } from "./lib/store";
import { StoreContext } from "./lib/store-context";
import "./index.css";

const container = document.getElementById("root");
if (!container) throw new Error("页面缺少 #root 容器。");

const root = createRoot(container);

if (!hasTauriIpc()) {
  // 浏览器里没有 Tauri IPC：解释清楚，而不是抛一个 TypeError。
  root.render(<MissingIpc />);
} else {
  const store = new KotanaStore(createRuntimeBridge());
  root.render(
    <StrictMode>
      <StoreContext.Provider value={store}>
        <App />
      </StoreContext.Provider>
    </StrictMode>,
  );
}
