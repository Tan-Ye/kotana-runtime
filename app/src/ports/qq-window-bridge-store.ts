/**
 * QQ 窗口受控私聊桥接持久化端口契约（Module 2A）。
 */
import type {
  QqWindowBinding,
  QqWindowBridgeAuditRecord,
  QqWindowBridgeRuntimeState,
  QqWindowBridgeSettings,
  QqWindowExchangeRecord,
} from "../domain/qq-window-bridge.js";

export interface QqWindowBridgeStore {
  loadSettings(): Promise<QqWindowBridgeSettings | null>;
  saveSettings(settings: QqWindowBridgeSettings): Promise<void>;
  loadBinding(): Promise<QqWindowBinding | null>;
  saveBinding(binding: QqWindowBinding | null): Promise<void>;
  loadState(): Promise<QqWindowBridgeRuntimeState | null>;
  saveState(state: QqWindowBridgeRuntimeState): Promise<void>;
  appendExchange(record: QqWindowExchangeRecord): Promise<void>;
  listExchanges(limit?: number): Promise<readonly QqWindowExchangeRecord[]>;
  appendAudit(record: QqWindowBridgeAuditRecord): Promise<void>;
  listAudits(limit?: number): Promise<readonly QqWindowBridgeAuditRecord[]>;
}
