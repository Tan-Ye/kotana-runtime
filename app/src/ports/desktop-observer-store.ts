/**
 * 桌面感知宿主持久化存储端口。
 */
import type {
  DesktopAuditRecord,
  DesktopBinding,
  DesktopObservationRecord,
  DesktopObservationStatus,
  DesktopObserverSettings,
} from "../domain/desktop-observer.js";

export interface DesktopObservationListOptions {
  readonly bindingId?: string;
  readonly statuses?: readonly DesktopObservationStatus[];
  readonly limit?: number;
}

export interface DesktopObserverStore {
  loadSettings(): Promise<DesktopObserverSettings | null>;
  saveSettings(settings: DesktopObserverSettings): Promise<void>;
  listBindings(): Promise<readonly DesktopBinding[]>;
  saveBindings(bindings: readonly DesktopBinding[]): Promise<void>;
  appendObservation(record: DesktopObservationRecord): Promise<void>;
  listObservations(
    options?: DesktopObservationListOptions,
  ): Promise<readonly DesktopObservationRecord[]>;
  appendAudit(record: DesktopAuditRecord): Promise<void>;
  listAudits(limit?: number): Promise<readonly DesktopAuditRecord[]>;
}
