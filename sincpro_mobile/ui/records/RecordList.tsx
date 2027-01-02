import type { RecordKey } from "@sincpro/mobile/records";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { Feedback } from "@sincpro/mobile-ui/Feedback";
import { Typography } from "@sincpro/mobile-ui/Typography";
import { FormViewV2 } from "@sincpro/mobile-ui/views/FormViewV2";
import { ListViewV2 } from "@sincpro/mobile-ui/views/ListViewV2";
import type { ReactNode } from "react";
import { View } from "react-native";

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

/** What tells a row from the others: a key that is a number is not the same text. */
const reactKeyOf = (key: RecordKey) => `${typeof key}:${key}`;

/** Nobody could answer part of what was asked: what is on screen is wider. */
function DroppedNotice({ listing }: { listing: Pick<ListedRows<never, never>, "dropped"> }) {
  if (listing.dropped.length === 0) return null;
  return (
    <Feedback.Banner
      message="Algunos filtros no se aplicaron. Revisa los resultados."
      tone="warning"
    />
  );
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
    id: reactKeyOf(trail[index]),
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
        <DroppedNotice listing={listing} />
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

export interface RecordRowsProps<T extends object, K extends RecordKey> extends Pick<
  RecordListProps<T, K>,
  "listing" | "children"
> {
  /** What heads them. Without it, nothing does: the screen around already said what they are. */
  title?: string;
  onOpen?: (id: K, trail: readonly K[]) => void;
  /** Opens all of them, when there are more than these. Without it, the next ones are brought here. */
  onSeeAll?: () => void;
  /** What is said when there is none. */
  emptyLabel?: string;
}

/**
 * The same rows, drawn inside another screen: the lines of an order in its form. They stand one after the
 * other, with no bar and no search, and the next ones are brought when they are asked for: what is inside
 * something that scrolls does not grow by itself. The margin around them is the screen's.
 */
export function RecordRows<T extends object, K extends RecordKey>({
  listing,
  title,
  onOpen,
  onSeeAll,
  emptyLabel = "Sin registros",
  children,
}: RecordRowsProps<T, K>) {
  const { rows, trail, selected, selection, status, hasMore, why, more, reload } = listing;
  const drawn = (
    <View className="gap-2">
      <DroppedNotice listing={listing} />
      {rows.length > 0 ? (
        <View>
          {rows.map((row, index) => {
            const key = trail[index];
            return (
              <View key={reactKeyOf(key)}>
                {children(row, {
                  open: () => onOpen?.(key, trail),
                  toggle: () => selection.toggle(key),
                  selected: selected.has(key),
                })}
              </View>
            );
          })}
        </View>
      ) : status === "failed" ? null : status === "ready" ? (
        <View className="px-4">
          <Typography.Text>{emptyLabel}</Typography.Text>
        </View>
      ) : (
        <Feedback.SkeletonLayout variant="list" />
      )}
      {status === "failed" ? (
        <Feedback.Error
          message={why ?? "No se pudo completar la lectura."}
          onRetry={rows.length > 0 && hasMore ? more : reload}
        />
      ) : hasMore ? (
        <View className="px-4">
          <Actions.Button
            loading={status === "loadingMore"}
            onPress={onSeeAll ?? more}
            title={onSeeAll ? "Ver todos" : "Ver más"}
            variant="link"
          />
        </View>
      ) : null}
    </View>
  );
  return title === undefined ? (
    drawn
  ) : (
    <View>
      <FormViewV2.Content.Group
        padding="none"
        title={title}
        variant="plain"
        withMargin={false}
      >
        {drawn}
      </FormViewV2.Content.Group>
    </View>
  );
}
