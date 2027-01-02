import {
  type Collection,
  type ListSelection,
  useSummaryOf,
} from "@sincpro/client-framework/react";
import { nameOf } from "@sincpro/criteria";
import { Display } from "@sincpro/mobile-ui/Display";

import { useCollectionListing } from "./hooks";
import {
  RecordList,
  type RecordListProps,
  RecordRows,
  type RecordRowsProps,
} from "./RecordList";

interface DrawnCollection<T extends object> {
  /** What it draws, with everything that can be asked of it: `useCollection(…, { paging: "more" })`. */
  collection: Collection<T>;
  /** What is chosen in it: `useSelection(collection)`. Without it, nothing is. */
  selection?: ListSelection<T>;
  /** What it is called. Without it, a screen is called as its structure, and a part of one has no
   *  heading. */
  title?: string;
  /** A row was pressed: the record, and the keys of the ones it was among. Without it, a list is only
   *  read. */
  onOpen?: (row: T, trail: readonly string[]) => void;
  /** How one is drawn. Without it, its name and its description, by what its structure says. */
  children?: RecordListProps<T, string>["children"];
}

/** Many data that are a screen: it has a bar, a way back and a search. What is only of a part does not
 *  compile here, where it would do nothing. */
interface CollectionAsScreen<T extends object>
  extends
    DrawnCollection<T>,
    Pick<RecordListProps<T, string>, "onBack" | "actions" | "footer">,
    Partial<Record<"onSeeAll" | "emptyLabel", never>> {
  embedded?: false;
  /** `false` offers no search. By default, one whose structure says what is looked for in it does. */
  search?: false;
}

/** Many data inside another screen: a part of it. */
interface CollectionAsPart<T extends object>
  extends DrawnCollection<T>, Pick<RecordRowsProps<T, string>, "onSeeAll" | "emptyLabel"> {
  /** It is a part of the screen it is written in: no bar, no way back and no search of its own. */
  embedded: true;
}

export type CollectionListProps<T extends object> =
  CollectionAsPart<T> | CollectionAsScreen<T>;

/**
 * Many data, drawn on a phone. It is handed a collection of client-framework — the very one a screen of
 * the web is handed —, and does not know who has the rows: the tables of this phone, a service, a file,
 * or the screen itself.
 *
 *     // what the use cases of the phone answer, each by its name
 *     const tickets = useCollection(ticketCollection, { paging: "more", pageSize: 20 });
 *     <CollectionList collection={tickets} onOpen={(ticket) => open(ticket.uuid)} />
 *
 *     // rows the screen already has, drawn its own way, as a part of it
 *     <CollectionList collection={useCollection(order.lines, { paging: "more" })} embedded>
 *       {(line) => <OrderLine line={line} />}
 *     </CollectionList>
 */
export function CollectionList<T extends object>(props: CollectionListProps<T>) {
  const { collection, selection, title, onOpen, children } = props;
  const { definition, meta, text, locale } = collection;
  const listing = useCollectionListing(collection, selection);
  const summarize = useSummaryOf(definition);
  const open = (key: string, trail: readonly string[]) => {
    const row = listing.rows[trail.indexOf(key)];
    if (row !== undefined) onOpen?.(row, trail);
  };
  const drawn: typeof children =
    children ??
    ((row, controls) => {
      const { name, description } = summarize(row, meta);
      return (
        <Display.ListItem
          chevron={onOpen !== undefined}
          onPress={onOpen === undefined ? undefined : controls.open}
          subtitle={description ?? undefined}
          title={name}
        />
      );
    });
  if (props.embedded)
    return (
      <RecordRows<T, string>
        emptyLabel={props.emptyLabel}
        listing={listing}
        onOpen={open}
        onSeeAll={props.onSeeAll}
        title={title}
      >
        {drawn}
      </RecordRows>
    );
  const isSearched = props.search !== false && (meta?.search ?? null) !== null;
  return (
    <RecordList<T, string>
      actions={props.actions}
      footer={props.footer}
      listing={listing}
      name={title ?? nameOf(meta, locale)}
      onBack={props.onBack}
      onOpen={open}
      onSearch={isSearched ? collection.search : undefined}
      searchQuery={text}
    >
      {drawn}
    </RecordList>
  );
}
