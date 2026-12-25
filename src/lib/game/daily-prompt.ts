import prompts from "@/data/prompts/questions.json";

export interface PromptRecord {
  id: string;
  category: string;
  language: string;
  body: string;
  difficulty: number;
  tags: string[];
}

// Deterministic per club and per calendar day (India Standard Time). No job, no
// external API, and no penalty for skipped days.
export function istDateKey(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function hash32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function dailyPromptFor(clubId: string, now: Date = new Date()): PromptRecord {
  const pool = prompts as PromptRecord[];
  const index = hash32(`${clubId}:${istDateKey(now)}`) % pool.length;
  return pool[index] as PromptRecord;
}
