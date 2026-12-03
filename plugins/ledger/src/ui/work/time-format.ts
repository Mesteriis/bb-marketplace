/** Time on the screen reads in hours and minutes; seconds stay in the data. */
export function hoursMinutes(seconds: number) {
  if (seconds > 0 && seconds < 60) return "меньше минуты";
  const total = Math.floor(Math.max(0, seconds) / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours && `${hours} ч`, (minutes || !hours) && `${minutes} мин`].filter(Boolean).join(" ");
}

type SummaryRow = { seconds: number | null; needsReview: boolean; target: { projectId: string } | null };

/** The month line: total, per project in first-seen order, and how many records wait for review. */
export function monthSummary(rows: readonly SummaryRow[], projectName: (id: string) => string) {
  const perProject = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    if (row.seconds === null) continue;
    total += row.seconds;
    if (row.target) perProject.set(row.target.projectId, (perProject.get(row.target.projectId) ?? 0) + row.seconds);
  }
  return {
    total: hoursMinutes(total),
    projects: [...perProject].map(([id, seconds]) => ({ id, name: projectName(id), time: hoursMinutes(seconds) })),
    review: rows.filter(row => row.needsReview).length,
  };
}
