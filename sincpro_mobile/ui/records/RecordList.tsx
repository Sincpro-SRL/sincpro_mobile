import type { RecordKey } from "@sincpro/mobile/records";
import { Feedback } from "@sincpro/mobile-ui/Feedback";
import { ListViewV2 } from "@sincpro/mobile-ui/views/ListViewV2";
import type { ReactNode } from "react";

import type { ListedRows } from "./hooks";

export interface RecordListProps<T extends object, K extends RecordKey> {
  name: string;
  listing: ListedRows<T, K>;
  searchQuery?: string;
  onSearch?: (query: string) => void;
  onBack?: () => void;
  onOpen: (id: K, trail: readonly K[]) => void;
  actions?: ReactNode;
  footer?: ReactNode;
  children: (
    row: T,
    controls: { open: () => void; toggle: () => void; selected: boolean },
  ) => ReactNode;
}

export function RecordList<T extends object, K extends RecordKey>({
  name,
  listing,
  onOpen,
  onBack,
  searchQuery,
  onSearch,
  actions,
  footer,
  children,
}: RecordListProps<T, K>) {
  const { trail, rows, selected, status, selection } = listing;
  const loading = status === "idle" || status === "loading";
  const failed = status === "failed";
  const items = rows.map((row, index) => ({
    row,
    id: `${typeof trail[index]}:${trail[index]}`,
    key: trail[index],
  }));
  return (
    <ListViewV2.Root
      errorMessage={listing.why ?? "No se pudo cargar la lista."}
      hasError={failed && !items.length}
      hasMore={listing.hasMore && !failed}
      items={items}
      loadingMore={status === "loadingMore"}
      name={name}
      onBack={onBack}
      onLoadMore={listing.more}
      onRefresh={listing.reload}
      onRetry={listing.reload}
      onSearch={onSearch}
    >
      <ListViewV2.Header actions={actions}>
        {onSearch ? <ListViewV2.Header.Search searchQuery={searchQuery} /> : null}
        {listing.dropped.length ? (
          <Feedback.Banner
            message="Algunos filtros no se aplicaron. Revisa los resultados."
            tone="warning"
          />
        ) : null}
      </ListViewV2.Header>
      {loading && !items.length ? (
        <Feedback.SkeletonLayout variant="list" />
      ) : (
        <ListViewV2.Content<(typeof items)[number]> tuning={{ extraData: selected }}>
          {({ row, key }) =>
            children(row, {
              open: () => onOpen(key, trail),
              toggle: () => selection.toggle(key),
              selected: selected.has(key),
            })
          }
        </ListViewV2.Content>
      )}
      {failed && items.length ? (
        <Feedback.Error
          message={listing.why ?? "No se pudo completar la lectura."}
          onRetry={listing.hasMore ? listing.more : listing.reload}
        />
      ) : null}
      {footer ? <ListViewV2.Footer>{footer}</ListViewV2.Footer> : null}
    </ListViewV2.Root>
  );
}
