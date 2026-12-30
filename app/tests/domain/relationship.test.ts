import { describe, expect, it } from "vitest";
import {
  MAX_METRIC_STEP_DELTA,
  RelationshipDomainError,
  bindIdentityToPerson,
  createDefaultSocialSettings,
  createPersonProfile,
  detectStopChatIntent,
  evaluateProactiveSocialGate,
  evolveRelationshipMetrics,
  findPersonByIdentity,
  hasDuplicateNickname,
  isHourInDndWindow,
  isStopChatActive,
  validateOutboundSocialText,
} from "../../src/domain/relationship.js";

const BASE_TIME = "2026-12-30T14:00:00.000Z";

describe("relationship domain", () => {
  it("creates independent profiles with denied consent and never merges by nickname", () => {
    const a = createPersonProfile({
      displayName: "小明",
      identities: [
        { channel: "qq", externalId: "qq-1001", boundAt: BASE_TIME, verified: true },
      ],
      nowIso: BASE_TIME,
    });
    const b = createPersonProfile({
      displayName: "小明",
      identities: [
        { channel: "qq", externalId: "qq-1002", boundAt: BASE_TIME, verified: true },
      ],
      nowIso: BASE_TIME,
    });

    expect(a.id).not.toBe(b.id);
    expect(a.proactiveConsent).toBe("denied");
    expect(b.aiIdentityDisclosed).toBe(false);
    expect(hasDuplicateNickname([a], "小明")).toBe(true);
    expect(findPersonByIdentity([a, b], "qq", "qq-1001")?.id).toBe(a.id);
    expect(findPersonByIdentity([a, b], "qq", "qq-1002")?.id).toBe(b.id);
    expect(findPersonByIdentity([a, b], "qq", "qq-9999")).toBeUndefined();
  });

  it("rejects identity hijacking across different people", () => {
    const a = createPersonProfile({
      displayName: "Alice",
      identities: [
        { channel: "qq", externalId: "shared-id", boundAt: BASE_TIME, verified: true },
      ],
      nowIso: BASE_TIME,
    });
    const b = createPersonProfile({
      displayName: "Bob",
      nowIso: BASE_TIME,
    });

    expect(() =>
      bindIdentityToPerson(
        [a, b],
        b.id,
        { channel: "qq", externalId: "shared-id", boundAt: BASE_TIME, verified: true },
        BASE_TIME,
      ),
    ).toThrow(RelationshipDomainError);
  });

  it("clamps single-step metric evolution to ±0.05 within [0, 1]", () => {
    const person = createPersonProfile({
      displayName: "Tester",
      nowIso: BASE_TIME,
    });
    const evolved = evolveRelationshipMetrics(person.metrics, {
      trust: 0.9,
      familiarity: -0.9,
      respect: 0.02,
    });

    expect(evolved.trust - person.metrics.trust).toBeCloseTo(MAX_METRIC_STEP_DELTA, 4);
    expect(person.metrics.familiarity - evolved.familiarity).toBeCloseTo(
      MAX_METRIC_STEP_DELTA,
      4,
    );
    expect(evolved.respect - person.metrics.respect).toBeCloseTo(0.02, 4);
  });

  it("detects stop-chat and resume intents deterministically", () => {
    expect(detectStopChatIntent("别给我发消息了").kind).toBe("stop");
    expect(detectStopChatIntent("静音24小时").kind).toBe("stop");
    expect(detectStopChatIntent("静音24小时").durationMs).toBe(24 * 3_600_000);
    expect(detectStopChatIntent("stop").kind).toBe("stop");
    expect(detectStopChatIntent("可以恢复联系了").kind).toBe("resume");
    expect(detectStopChatIntent("今天天气不错").kind).toBe("none");

    expect(
      isStopChatActive(
        { active: true, until: "2026-12-30T15:00:00.000Z" },
        "2026-12-30T14:30:00.000Z",
      ),
    ).toBe(true);
    expect(
      isStopChatActive(
        { active: true, until: "2026-12-30T15:00:00.000Z" },
        "2026-12-30T15:30:00.000Z",
      ),
    ).toBe(false);
  });

  it("handles cross-midnight DND windows and enforces outreach gates", () => {
    const dnd = { enabled: true, startHour: 23, endHour: 8 };
    expect(isHourInDndWindow(dnd, "2026-12-30T23:30:00")).toBe(true);
    expect(isHourInDndWindow(dnd, "2026-12-31T07:59:00")).toBe(true);
    expect(isHourInDndWindow(dnd, "2026-12-31T08:00:00")).toBe(false);
    expect(isHourInDndWindow(dnd, "2026-12-30T14:00:00")).toBe(false);

    const settings = createDefaultSocialSettings("2026-12-30T14:00:00");
    const denied = createPersonProfile({
      displayName: "联系人",
      proactiveConsent: "denied",
      nowIso: "2026-12-30T14:00:00",
    });
    expect(
      evaluateProactiveSocialGate({
        person: denied,
        settings,
        globalSentToday: 0,
        paused: false,
        nowIso: "2026-12-30T14:00:00",
      }).reasonCode,
    ).toBe("NO_CONSENT");

    const granted = createPersonProfile({
      displayName: "联系人2",
      proactiveConsent: "granted",
      nowIso: "2026-12-30T14:00:00",
    });
    expect(
      evaluateProactiveSocialGate({
        person: granted,
        settings,
        globalSentToday: 0,
        paused: false,
        nowIso: "2026-12-30T23:30:00",
      }).reasonCode,
    ).toBe("DND_WINDOW");

    expect(
      evaluateProactiveSocialGate({
        person: granted,
        settings,
        globalSentToday: 0,
        paused: false,
        nowIso: "2026-12-30T14:00:00",
      }).allowed,
    ).toBe(true);
  });

  it("blocks impersonation/manipulation and auto-discloses AI identity", () => {
    const impersonation = validateOutboundSocialText("我其实是真人，不是程序", {
      requireAiDisclosure: false,
      isExternalContact: true,
    });
    expect(impersonation.ok).toBe(false);
    if (!impersonation.ok) {
      expect(impersonation.code).toBe("IMPERSONATION");
    }

    const manipulation = validateOutboundSocialText("你不回我我就难过离开你", {
      requireAiDisclosure: false,
      isExternalContact: true,
    });
    expect(manipulation.ok).toBe(false);
    if (!manipulation.ok) {
      expect(manipulation.code).toBe("EMOTIONAL_MANIPULATION");
    }

    const disclosed = validateOutboundSocialText("下午好，最近过得怎么样？", {
      requireAiDisclosure: true,
      individualName: "Kotana",
      isExternalContact: true,
    });
    expect(disclosed.ok).toBe(true);
    if (disclosed.ok) {
      expect(disclosed.disclosedAi).toBe(true);
      expect(disclosed.text).toContain("AI");
    }
  });
});
