import type { RecordIssue } from "@sincpro/mobile/records";
import type { FormSection } from "@sincpro/mobile-ui/Form";

type Paths<T, Depth extends number[]> = Depth["length"] extends 6
  ? never
  : T extends Date
    ? never
    : T extends readonly (infer Item)[]
      ? Segment<`${number}`, Item, Depth>
      : T extends object
        ? {
            [K in keyof T & string]: Segment<K, T[K], Depth>;
          }[keyof T & string]
        : never;

type Segment<K extends string, Value, Depth extends number[]> =
  K | `${K}.${Paths<Value, [...Depth, 0]>}`;

/** Paths in a draft, including optional objects and indexed rows. Bounded for recursive models. */
export type RecordFieldPath<D> = Paths<D, []>;

export interface RecordSection<D extends object = Record<string, unknown>> extends Omit<
  FormSection,
  "errors"
> {
  fields?: readonly RecordFieldPath<D>[];
}

export function sectionsWithIssues(
  sections: readonly RecordSection[],
  issues: readonly RecordIssue[],
): FormSection[] {
  if (!sections.length) throw new Error("A record needs at least one section");
  const grouped = sections.map((section) => ({ ...section, errors: [] as RecordIssue[] }));
  const byId = new Map(grouped.map((section) => [section.id, section]));
  if (byId.size !== sections.length) throw new Error("Duplicate record section id");
  for (const issue of issues) {
    let target = issue.section ? byId.get(issue.section) : undefined;
    const path = issue.id.split(".");
    while (!target && path.length) {
      const field = path.join(".");
      target = grouped.find((section) => section.fields?.includes(field));
      path.pop();
    }
    (target ?? grouped[0]).errors.push(issue);
  }
  return grouped;
}
