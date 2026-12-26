import type { RecordIssue } from "@sincpro/mobile/records";
import type { FormSection } from "@sincpro/mobile-ui/Form";

export interface RecordSection extends Omit<FormSection, "errors"> {
  fields?: readonly string[];
}

export function sectionsWithIssues(
  sections: readonly RecordSection[],
  issues: readonly RecordIssue[],
): FormSection[] {
  if (!sections.length) throw new Error("A record needs at least one section");
  const grouped = sections.map((section) => ({ ...section, errors: [] as RecordIssue[] }));
  for (const issue of issues) {
    const target =
      grouped.find((section) => section.id === issue.section) ??
      grouped.find(
        (section) =>
          section.fields?.includes(issue.id) ||
          section.fields?.includes(issue.id.split(".")[0]),
      ) ??
      grouped[0];
    target.errors.push(issue);
  }
  return grouped;
}
