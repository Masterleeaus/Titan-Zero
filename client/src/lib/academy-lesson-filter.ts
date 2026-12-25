type SearchableLesson = { title: string; moduleTitle: string | null };
const normalize = (value: unknown) => typeof value === "string" ? value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-AU") : "";

export function filterAcademyLessonTitles<T extends SearchableLesson>(lessons: readonly T[], query: string): T[] {
  const terms = normalize(query.slice(0, 120)).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...lessons];
  return lessons.filter(lesson => {
    const text = normalize(lesson.title) + " " + normalize(lesson.moduleTitle);
    return terms.every(term => text.includes(term));
  });
}
