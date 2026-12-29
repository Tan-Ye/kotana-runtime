/**
 * companion-presence 的公开库入口。
 *
 * 只导出领域模型、端口与应用服务；文件存储和投递渠道等具体实现
 * 放在 `companion-presence/adapters`，供宿主装配时使用。
 */
export {
  CompanionPresenceError,
  type CompanionPresenceErrorCode,
} from "./domain/errors.js";
export {
  DEFAULT_PERSONA,
  LEGACY_DAFEIYU_PERSONA,
  isPersona,
  updatePersona,
  type Persona,
  type UpdatePersonaInput,
} from "./domain/persona.js";
export {
  DEFAULT_PROACTIVE_SETTINGS,
  MAX_PROACTIVE_INTERVAL_MINUTES,
  MIN_PROACTIVE_INTERVAL_MINUTES,
  PROACTIVE_CHANNEL_ORDER,
  isProactiveChannelId,
  isProactiveDeliveryRecord,
  updateProactiveSettings,
  type ProactiveChannelId,
  type ProactiveDeliveryAttempt,
  type ProactiveDeliveryRecord,
  type ProactiveSettings,
  type UpdateProactiveSettingsInput,
} from "./domain/proactive.js";
export type { PersonaStore } from "./ports/persona-store.js";
export type { ProactiveSettingsStore } from "./ports/proactive-settings-store.js";
export type { ProactiveChannel } from "./ports/proactive-channel.js";
export type {
  ProactiveActivityStore,
  ProactiveChannelActivity,
} from "./ports/proactive-activity-store.js";
export type {
  ProactiveMessageModel,
  ProactiveModelMessage,
  ProactiveModelRequest,
  ProactiveModelResponse,
} from "./ports/proactive-message-model.js";
export type { WriteQueue } from "./ports/write-queue.js";
export {
  PersonaService,
  type PersonaServiceOptions,
} from "./application/persona-service.js";
export {
  ProactiveService,
  type ProactiveActivityContext,
  type ProactiveServiceOptions,
  type ProactiveStatus,
} from "./application/proactive-service.js";
export {
  ProactiveDeliveryError,
  ProactiveDeliveryService,
  type ProactiveDeliveryServiceOptions,
} from "./application/proactive-delivery-service.js";
