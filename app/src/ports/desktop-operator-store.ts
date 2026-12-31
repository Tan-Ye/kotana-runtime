/**
 * 受控 GUI 操作宿主持久化存储端口。
 */
import type {
  DesktopOperatorSettings,
  GuiActionReceipt,
  GuiActionReceiptStatus,
  GuiAuditRecord,
  GuiWriteGrant,
} from "../domain/desktop-operator.js";

export interface GuiReceiptListOptions {
  readonly grantId?: string;
  readonly status?: GuiActionReceiptStatus;
  readonly limit?: number;
}

export interface DesktopOperatorStore {
  loadSettings(): Promise<DesktopOperatorSettings | null>;
  saveSettings(settings: DesktopOperatorSettings): Promise<void>;
  listGrants(): Promise<readonly GuiWriteGrant[]>;
  saveGrants(grants: readonly GuiWriteGrant[]): Promise<void>;
  appendReceipt(receipt: GuiActionReceipt): Promise<void>;
  listReceipts(
    options?: GuiReceiptListOptions,
  ): Promise<readonly GuiActionReceipt[]>;
  appendAudit(record: GuiAuditRecord): Promise<void>;
  listAudits(limit?: number): Promise<readonly GuiAuditRecord[]>;
}
