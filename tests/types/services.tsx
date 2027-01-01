import { Command, type CommandBus, Query } from "@sincpro/client-framework";
import {
  ServiceButton,
  useServiceCommand,
  useServiceQuery,
} from "@sincpro/mobile/ui/services";
import React from "react";

class Balance extends Query<number> {
  constructor(readonly account: string) {
    super();
  }
}
class Close extends Command<void> {
  constructor(readonly shift: string) {
    super();
  }
}
export function Screen({
  bus,
  onError,
}: {
  bus: CommandBus;
  onError: (error: unknown) => void;
}) {
  const balance = useServiceQuery(bus, new Balance("cash"));
  // @ts-expect-error A write must never run automatically on mount.
  useServiceQuery(bus, new Close("cash"));
  const close = useServiceCommand(bus, Close);
  const amount: number | undefined = balance.response;
  // @ts-expect-error The write hook only accepts a Close command.
  const invalid = () => close.execute(new Balance("cash"));
  void invalid;
  return (
    <ServiceButton
      onError={onError}
      run={() => bus.execute(new Close("today"))}
      title={String(amount)}
    />
  );
}
