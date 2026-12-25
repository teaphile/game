import { describe, expect, it } from "vitest";
import { assignmentProblems, availableAuthorsFor, isCompleteAssignment } from "@/lib/game/assignments";
import { formatCountdown, remainingSeconds, serverClockOffsetMs } from "@/lib/game/timer";
import { dailyPromptFor, istDateKey } from "@/lib/game/daily-prompt";
import { friendlyError } from "@/lib/errors";
import { gameSettingsSchema, usernameSchema, answerSchema, inviteTokenSchema } from "@/lib/validation/schemas";
import questions from "@/data/prompts/questions.json";

describe("guess assignments", () => {
  const a = { answerId: "a1", authorId: "u1" };
  const b = { answerId: "a2", authorId: "u2" };

  it("accepts a complete one-to-one assignment", () => {
    expect(isCompleteAssignment([a, b])).toBe(true);
  });

  it("flags a duplicated author and an unmatched answer", () => {
    expect(assignmentProblems([a, { answerId: "a2", authorId: "u1" }])).toContain(
      "Each player can only be matched to one answer.",
    );
    expect(isCompleteAssignment([a, { answerId: "a2", authorId: null }])).toBe(false);
  });

  it("offers only authors not already used by other answers", () => {
    const options = availableAuthorsFor("a2", [a, { answerId: "a2", authorId: null }], ["u1", "u2", "u3"]);
    expect(options).toEqual(["u2", "u3"]);
  });
});

describe("countdown", () => {
  it("uses the server clock offset rather than the device clock", () => {
    const localNow = 1_000_000;
    const serverNowIso = new Date(localNow + 5_000).toISOString();
    const offset = serverClockOffsetMs(serverNowIso, localNow);
    const deadline = new Date(localNow + 15_000).toISOString();
    expect(remainingSeconds(deadline, offset, localNow)).toBe(10);
  });

  it("never goes negative and formats as m:ss", () => {
    expect(remainingSeconds(new Date(0).toISOString(), 0, 5_000)).toBe(0);
    expect(formatCountdown(65)).toBe("1:05");
    expect(formatCountdown(null)).toBe("—");
  });
});

describe("daily prompt", () => {
  it("is deterministic for a club and an IST day", () => {
    const now = new Date("2026-12-25T10:00:00Z");
    expect(dailyPromptFor("club-1", now).id).toBe(dailyPromptFor("club-1", now).id);
    expect(istDateKey(new Date("2026-12-25T19:00:00Z"))).toBe("2026-12-26");
  });
});

describe("error mapping", () => {
  it("maps known codes to player text, preferring the longest code", () => {
    expect(friendlyError(new Error("invalid_answer_length"))).toBe("Answers need 1–180 characters.");
    expect(friendlyError("invalid_mode_settings")).toBe("Choose Classic or Blitz.");
  });

  it("falls back for unknown errors", () => {
    expect(friendlyError(new Error("boom"), "Fallback")).toBe("Fallback");
  });
});

describe("validation", () => {
  it("accepts a valid username and rejects bad ones", () => {
    expect(usernameSchema.safeParse("Party_Fox").success).toBe(true);
    expect(usernameSchema.safeParse("ab").success).toBe(false);
    expect(usernameSchema.safeParse("has space").success).toBe(false);
  });

  it("rejects over-long answers", () => {
    expect(answerSchema.safeParse("x".repeat(181)).success).toBe(false);
    expect(answerSchema.safeParse("   ").success).toBe(false);
  });

  it("requires blitz to be three rounds", () => {
    expect(gameSettingsSchema.safeParse({ mode: "blitz", rounds: 5, category: "any" }).success).toBe(false);
    expect(gameSettingsSchema.safeParse({ mode: "blitz", rounds: 3, category: "any" }).success).toBe(true);
  });

  it("requires invite tokens to be 64 hex characters", () => {
    expect(inviteTokenSchema.safeParse("a".repeat(64)).success).toBe(true);
    expect(inviteTokenSchema.safeParse("not-a-token").success).toBe(false);
  });
});

describe("question bank", () => {
  const prompts = questions as { id: string; category: string; language: string; body: string }[];

  it("has at least 120 unique, well-formed prompts", () => {
    expect(prompts.length).toBeGreaterThanOrEqual(120);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
    for (const p of prompts) {
      expect(p.body.length).toBeGreaterThanOrEqual(10);
      expect(p.body.length).toBeLessThanOrEqual(300);
    }
  });
});
