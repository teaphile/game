import { z } from "zod";
import { ANSWER_MAX } from "@/lib/constants";

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,20}$/, "Use 3–20 letters, numbers or underscores.");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Add a display name.")
  .max(40, "Keep the display name under 40 characters.");

export const clubNameSchema = z
  .string()
  .trim()
  .min(2, "Club names need at least 2 characters.")
  .max(40, "Keep the club name under 40 characters.");

export const answerSchema = z
  .string()
  .trim()
  .min(1, "Write an answer first.")
  .max(ANSWER_MAX, `Keep it under ${ANSWER_MAX} characters.`);

export const inviteTokenSchema = z.string().regex(/^[0-9a-f]{64}$/, "This invitation link is not valid.");

export const uuidSchema = z.uuid();

export const reportReasonSchema = z.enum(["offensive", "personal_info", "harassment", "other"]);

export const guessAssignmentSchema = z.object({
  answer_id: z.uuid(),
  author_id: z.uuid(),
});

export const guessSetSchema = z.array(guessAssignmentSchema).min(1).max(7);

export const gameSettingsSchema = z
  .object({
    mode: z.enum(["classic", "blitz"]),
    rounds: z.union([z.literal(3), z.literal(5), z.literal(7)]),
    category: z.enum([
      "any", "funny", "friendship", "unexpected", "chaos", "hypothetical",
      "childhood", "personality", "group_habits", "embarrassing_light", "what_would_you_do",
    ]),
  })
  .refine((v) => v.mode !== "blitz" || v.rounds === 3, {
    message: "Blitz games are three rounds.",
    path: ["rounds"],
  });

export type GameSettings = z.infer<typeof gameSettingsSchema>;
