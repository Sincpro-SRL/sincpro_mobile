import {
  type Collection,
  type ListSelection,
  useSummaryOf,
} from "@sincpro/client-framework/react";
import { nameOf } from "@sincpro/criteria";
import { Display } from "@sincpro/mobile-ui/Display";

import { useCollectionListing } from "./hooks";
import { RecordList, type RecordListProps } from "./RecordList";

export interface CollectionListProps<T extends object> extends Pick<
  RecordListProps<T, string>,
  "onBack" | "actions" | "footer"
> {
  /** What it draws, with everything that can be asked of it: `useCollection(…, { paging: "more" })`. */
  collection: Collection<T>;
  /** What is chosen in it: `useSelection(collection)`. Without it, nothing is. */
  selection?: ListSelection<T>;
  /** What it is called. Without it, its structure's own name. */
  title?: string;
  /** A row was pressed: the record, and the keys of the ones it was among. Without it, a list is only
   *  read. */
  onOpen?: (row: T, trail: readonly string[]) => void;
  /** `false` offers no search. By default, one whose structure says what is looked for in it does. */
  search?: false;
  /** How one is drawn. Without it, its name and its description, by what its structure says. */
  children?: RecordListProps<T, string>["children"];
}

/**
 * Many data, drawn on a phone. It is handed a collection of client-framework — the very one a screen of
 * the web is handed —, and does not know who has the rows: the tables of this phone, a service, a file,
 * or the screen itself.
 *
 *     // what the use cases of the phone answer, each by its name
 *     const tickets = useCollection(ticketCollection, { paging: "more", pageSize: 20 });
 *     <CollectionList collection={tickets} onOpen={(ticket) => open(ticket.uuid)} />
 *
 *     // rows the screen already has, drawn its own way
 *     <CollectionList collection={useCollection(order.lines, { paging: "more" })} title="Líneas">
 *       {(line) => <OrderLine line={line} />}
 *     </CollectionList>
 */
export function CollectionList<T extends object>({
  collection,
  selection,
  title,
  onOpen,
  search,
  children,
  ...list
}: CollectionListProps<T>) {
  const { definition, meta, text, locale } = collection;
  const listing = useCollectionListing(collection, selection);
  const summarize = useSummaryOf(definition);
  const isSearched = search !== false && (meta?.search ?? null) !== null;
  return (
    <RecordList<T, string>
      {...list}
      listing={listing}
      name={title ?? nameOf(meta, locale)}
      onOpen={(key, trail) => {
        const row = listing.rows[trail.indexOf(key)];
        if (row !== undefined) onOpen?.(row, trail);
      }}
      onSearch={isSearched ? collection.search : undefined}
      searchQuery={text}
    >
      {children ??
        ((row, { open }) => {
          const { name, description } = summarize(row, meta);
          return (
            <Display.ListItem
              chevron={onOpen !== undefined}
              onPress={onOpen === undefined ? undefined : open}
              subtitle={description ?? undefined}
              title={name}
            />
          );
        })}
    </RecordList>
  );
}
