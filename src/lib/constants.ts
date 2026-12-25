export const CATEGORY_OPTIONS = [
  { value: "any", label: "Surprise me" },
  { value: "funny", label: "Funny" },
  { value: "friendship", label: "Friendship" },
  { value: "unexpected", label: "Unexpected situations" },
  { value: "chaos", label: "Chaos" },
  { value: "hypothetical", label: "Hypotheticals" },
  { value: "childhood", label: "Childhood memories" },
  { value: "personality", label: "Personality" },
  { value: "group_habits", label: "Group habits" },
  { value: "embarrassing_light", label: "Light embarrassment" },
  { value: "what_would_you_do", label: "What would you do?" },
] as const;

export type CategoryValue = (typeof CATEGORY_OPTIONS)[number]["value"];

export const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  CATEGORY_OPTIONS.map((c) => [c.value, c.label]),
);

export const MODE_OPTIONS = [
  { value: "classic", label: "Classic", blurb: "Answer, guess, vote, reveal. 3, 5 or 7 rounds." },
  { value: "blitz", label: "Blitz", blurb: "Shorter timers and a fast three-round game." },
] as const;

export type ModeValue = (typeof MODE_OPTIONS)[number]["value"];

export const MODE_LABEL: Record<string, string> = { classic: "Classic", blitz: "Blitz" };

export const AVATAR_OPTIONS = [
  { key: "violet", label: "Violet" },
  { key: "lime", label: "Lime" },
  { key: "ember", label: "Ember" },
  { key: "sky", label: "Sky" },
  { key: "rose", label: "Rose" },
  { key: "teal", label: "Teal" },
  { key: "sand", label: "Sand" },
  { key: "slate", label: "Slate" },
] as const;

export const ANSWER_MAX = 180;
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 8;
