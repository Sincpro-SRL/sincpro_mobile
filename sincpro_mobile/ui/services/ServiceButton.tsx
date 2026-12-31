import { applicationSession } from "@sincpro/mobile/framework/service_session";
import { Actions } from "@sincpro/mobile-ui/Actions";
import { type ComponentProps, useLayoutEffect, useRef } from "react";

import { type ServiceScope, useRunning } from "./hooks";

export type ServiceButtonProps<R> = Omit<
  ComponentProps<typeof Actions.Button>,
  "onPress" | "loading"
> &
  ServiceScope & {
    run: () => Promise<R>;
    onDone?: (answer: R) => void;
    onError: (error: unknown) => void;
  };

export function ServiceButton<R>({
  run,
  onDone,
  onError,
  disabled,
  session = applicationSession,
  scope,
  ...props
}: ServiceButtonProps<R>) {
  const action = useRunning(run, { session, scope });
  const mounted = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    mounted.current = Symbol();
    return () => {
      mounted.current = null;
    };
  }, [session, scope]);
  function press() {
    const current = mounted.current;
    const generation = session.snapshot();
    const valid = () =>
      current !== null && mounted.current === current && generation === session.snapshot();
    void action.run().then(
      (answer) => {
        if (valid()) onDone?.(answer);
      },
      (error) => {
        if (valid()) onError(error);
      },
    );
  }
  return (
    <Actions.Button
      {...props}
      disabled={disabled || action.busy || !action.enabled}
      loading={action.busy}
      onPress={press}
    />
  );
}
