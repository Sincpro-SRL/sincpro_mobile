import type { RecordReading } from "@sincpro/client-framework/react";
import { fieldNameOf, nameHeldBy, placeLabelsOf } from "@sincpro/client-framework/records";
import { nameOf } from "@sincpro/criteria";
import type { RecordIssue } from "@sincpro/mobile/records";

/** A record, as far as it takes to call it by its name. */
type Named = Pick<RecordReading<object>, "meta" | "record" | "locale">;

/** What a record is called: the name it holds, or its structure's until it is read. */
export function titleOf({ meta, record, locale }: Named): string {
  return (record === null ? null : nameHeldBy(meta, record, locale)) ?? nameOf(meta, locale);
}

/** What was refused of the fields, as the sections of a form place it. */
export function issuesOf<T extends object>({
  edit,
  meta,
  locale,
}: RecordReading<T>): RecordIssue[] {
  return Object.entries(edit.errors).map(([place, message]) => ({
    id: fieldNameOf(place),
    label: placeLabelsOf(meta, [place], edit.values, locale)[0] ?? fieldNameOf(place),
    message,
  }));
}
