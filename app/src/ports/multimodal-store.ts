import type {
  BodyActionReceipt,
  MediaKind,
  MediaObservationRecord,
  MultimodalAuditRecord,
  MultimodalBodySettings,
} from "../domain/multimodal.js";

/** 查询媒体观察记录选项。 */
export interface MediaObservationListOptions {
  readonly kind?: MediaKind;
  readonly limit?: number;
}

/** 多模态与受控电脑空间持久化端口。 */
export interface MultimodalStore {
  loadSettings(): Promise<MultimodalBodySettings | null>;
  saveSettings(settings: MultimodalBodySettings): Promise<void>;
  appendObservation(record: MediaObservationRecord): Promise<void>;
  listObservations(
    options?: MediaObservationListOptions,
  ): Promise<readonly MediaObservationRecord[]>;
  appendReceipt(receipt: BodyActionReceipt): Promise<void>;
  listReceipts(limit?: number): Promise<readonly BodyActionReceipt[]>;
  appendAudit(record: MultimodalAuditRecord): Promise<void>;
  listAudits(limit?: number): Promise<readonly MultimodalAuditRecord[]>;
}
