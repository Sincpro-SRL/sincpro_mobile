import {
  createMobileComposer,
  createRuntime,
  defineScreen,
  defineState,
  extensionPoint,
} from "@sincpro/mobile/composer";
import { memoryRouter } from "@sincpro/mobile/testing";
import {
  ComposerProvider,
  RuntimeProvider,
  ScreenOutlet,
  useRuntimeState,
} from "@sincpro/mobile/ui/composer";

const selected = defineState<string[]>("tickets.selected", () => []);
const ticket = defineScreen<{ id: number }, string>("tickets.print");
const fields = extensionPoint<{ field: string }>("ticket");
const runtime = createRuntime();
const composer = createMobileComposer({
  runtime,
  router: memoryRouter(),
  modules: [
    {
      id: "tickets",
      contributions: [fields.add({ id: "price", field: "total" })],
      screens: [
        ticket.bind(({ params, finish }) => {
          finish(String(params.id));
          // @ts-expect-error picker result must be a string
          finish(params.id);
          return null;
        }),
      ],
    },
  ],
});
const fieldsForTicket: string = composer.collect(fields)[0].field;
const pending: Promise<string | undefined> = composer.pick(ticket, { id: 0 });
// @ts-expect-error invalid parameters
composer.open(ticket, { id: "0" });
// @ts-expect-error wrong state
runtime.set(selected, [0]);
// @ts-expect-error wrong view props
ticket.bind(({ params }: { params: { id: string } }) => params.id);
const visit = composer.open(ticket, { id: 0 });
// @ts-expect-error wrong finish type
visit.props(ticket).finish(1);
function Selected() {
  const keys: string[] = useRuntimeState(selected);
  return <ScreenOutlet fallback={keys.length} visit={visit} />;
}
export function Example() {
  return (
    <RuntimeProvider runtime={runtime}>
      <ComposerProvider composer={composer}>
        <Selected />
      </ComposerProvider>
    </RuntimeProvider>
  );
}
void fieldsForTicket;
void pending;
