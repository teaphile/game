// Client-side checks that mirror submit_guesses(). The database remains the authority;
// this only gives immediate feedback so players can fix an assignment before submitting.

export interface Assignment {
  answerId: string;
  authorId: string | null;
}

export function assignmentProblems(assignments: Assignment[]): string[] {
  const problems: string[] = [];
  const chosen = assignments.filter((a) => a.authorId !== null);
  const authors = chosen.map((a) => a.authorId as string);
  if (new Set(authors).size !== authors.length) {
    problems.push("Each player can only be matched to one answer.");
  }
  if (chosen.length !== assignments.length) {
    problems.push("Match every anonymous answer before submitting.");
  }
  return problems;
}

export function isCompleteAssignment(assignments: Assignment[]): boolean {
  return assignments.length > 0 && assignmentProblems(assignments).length === 0
    && assignments.every((a) => a.authorId !== null);
}

// Picks an author for each answer that is not already taken by another answer.
export function availableAuthorsFor(
  answerId: string,
  assignments: Assignment[],
  candidateIds: string[],
): string[] {
  const taken = new Set(
    assignments.filter((a) => a.answerId !== answerId && a.authorId).map((a) => a.authorId as string),
  );
  return candidateIds.filter((id) => !taken.has(id));
}
