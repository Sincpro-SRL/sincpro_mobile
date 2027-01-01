import { BoundedContext, Command, Feature, Query } from "@sincpro/client-framework";
import { type Criteria, criteria, fromRows, type Page, resource } from "@sincpro/criteria";
import { StaleAggregate } from "@sincpro/mobile/exceptions";
import { installWebCrypto } from "@sincpro/mobile/infrastructure/web_crypto";
import { defineRecords, RecordSession } from "@sincpro/mobile/records";
import { RecordList, RecordScreen, useListing } from "@sincpro/mobile/ui/records";
import { Form } from "@sincpro/mobile-ui/Form";
import { Pressable } from "@sincpro/mobile-ui/primitives/Pressable";
import { Typography } from "@sincpro/mobile-ui/Typography";
import type { Meta, StoryObj } from "@storybook/react-native";
import { useState } from "react";
import { View } from "react-native";

installWebCrypto();

type Draft = { name: string; note: string; active: boolean };
type Item = Draft & { id: number; version: number };
class GetItem extends Query<Item> {
  constructor(readonly id: number) {
    super();
  }
}
class SearchItems extends Query<Page<Item>> {
  constructor(readonly asked: Criteria<Item>) {
    super();
  }
}
class SaveItem extends Command<Item> {
  constructor(
    readonly original: Item,
    readonly draft: Readonly<Draft>,
  ) {
    super();
  }
}

function catalog(simulateConflict: boolean) {
  const rows: Item[] = Array.from({ length: 32 }, (_, id) => ({
    id,
    version: 1,
    name: "Equipo " + (id + 1),
    note: "",
    active: id % 4 !== 0,
  }));
  const catalogBoundedContext = new BoundedContext("catalog");
  catalogBoundedContext.feature(GetItem)(
    class ReadItem extends Feature<GetItem, Item> {
      async execute({ id }: GetItem) {
        return rows[id];
      }
    },
  );
  catalogBoundedContext.feature(SearchItems)(
    class ListItems extends Feature<SearchItems, Page<Item>> {
      async execute({ asked }: SearchItems) {
        return resource(fromRows(rows, { identity: "id" })).page(asked);
      }
    },
  );
  catalogBoundedContext.feature(SaveItem)(
    class UpdateItem extends Feature<SaveItem, Item> {
      async execute({ original, draft }: SaveItem) {
        const { id, version } = original;
        if (simulateConflict && version === 1)
          rows[id] = { ...rows[id], note: "Actualizado en otro dispositivo", version: 2 };
        if (rows[id].version !== version) throw new StaleAggregate("El equipo cambió");
        rows[id] = { id, version: version + 1, ...draft, name: draft.name.trim() };
        return rows[id];
      }
    },
  );
  const records = defineRecords<Item, number, Draft>({
    bus: catalogBoundedContext,
    key: (row) => row.id,
    get: (id) => new GetItem(id),
    search: (asked) => new SearchItems(asked),
    draft: ({ name, note, active }) => ({ name, note, active }),
    validate: ({ name, note, active }) => [
      ...(!name.trim()
        ? [{ id: "name", label: "Nombre", message: "Escribe un nombre." }]
        : []),
      ...(!active && !note.trim()
        ? [{ id: "note", label: "Motivo", message: "Indica por qué está inactivo." }]
        : []),
    ],
    save: (row, draft) => new SaveItem(row, draft),
  });
  return { records, source: records.list() };
}

function CatalogScreen({ conflict = false }: { conflict?: boolean }) {
  const [{ records, source }] = useState(() => catalog(conflict));
  const [editor, setEditor] = useState<RecordSession<Item, number, Draft>>();
  const [search, setSearch] = useState("");
  const asked = criteria<Item>().order("id").limit(12);
  const listing = useListing(
    source,
    records.key,
    search ? asked.selection(["name", "like", search]) : asked,
  );
  if (editor)
    return (
      <RecordScreen
        sections={[
          {
            id: "details",
            title: "Datos",
            fields: ["name"],
            render: ({ draft, disabled, change, error }) => (
              <>
                <Form.Input
                  editable={!disabled}
                  error={error("name")}
                  label="Nombre"
                  onChangeText={(name) => change({ name })}
                  value={draft.name}
                />
                <Form.Switch
                  disabled={disabled}
                  label="Activo"
                  onValueChange={(active) => change({ active })}
                  value={draft.active}
                />
              </>
            ),
          },
          {
            id: "notes",
            title: "Observaciones",
            fields: ["note"],
            render: ({ draft, disabled, change, error }) => (
              <Form.Input
                editable={!disabled}
                error={error("note")}
                label={draft.active ? "Nota" : "Motivo de inactividad"}
                multiline
                onChangeText={(note) => change({ note })}
                value={draft.note}
              />
            ),
          },
        ]}
        session={editor}
        title="Equipo"
      />
    );
  return (
    <RecordList
      footer={
        listing.selected.size ? (
          <Typography.Text>Seleccionados · {listing.selected.size}</Typography.Text>
        ) : undefined
      }
      listing={listing}
      name="Equipos"
      onOpen={(id, trail) => {
        const session = new RecordSession(records, trail, () => {
          setEditor(undefined);
          void listing.reload();
        });
        setEditor(session);
        void session.open(id);
      }}
      onSearch={setSearch}
      searchQuery={search}
    >
      {(row, { open, selected, toggle }) => (
        <View className="flex-row items-center gap-2 px-4">
          <Pressable accessibilityRole="button" className="flex-1 py-3" onPress={open}>
            <Typography.Text semibold>{row.name}</Typography.Text>
            <Typography.Text variant="bodySmall">
              {row.active ? "Activo" : "Inactivo"} · Versión {row.version}
            </Typography.Text>
          </Pressable>
          <Form.Checkbox
            accessibilityLabel={`Seleccionar ${row.name}`}
            isChecked={selected}
            onCheck={toggle}
          />
        </View>
      )}
    </RecordList>
  );
}

const meta = {
  title: "Framework/Registros",
  parameters: { layout: "fullscreen", ownsScroll: true, ownsTopInset: true },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Edicion: Story = { render: () => <CatalogScreen /> };
export const Conflicto: Story = { render: () => <CatalogScreen conflict /> };
