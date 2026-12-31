import { Actions } from "@sincpro/mobile-ui/Actions";
import { type ComponentProps, useLayoutEffect, useRef } from "react";

import { useRunning } from "./hooks";

export type ServiceButtonProps<R> = Omit<
  ComponentProps<typeof Actions.Button>,
  "onPress" | "loading"
> & {
  run: () => Promise<R>;
  onDone?: (answer: R) => void;
  onError: (error: unknown) => void;
};

export function ServiceButton<R>({
  run,
  onDone,
  onError,
  disabled,
  ...props
}: ServiceButtonProps<R>) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const action = useRunning(async () => {
    let response: R;
    try {
      response = await run();
    } catch (error) {
      if (mounted.current) onError(error);
      return;
    }
    if (mounted.current) onDone?.(response);
  });
  return (
    <Actions.Button
      {...props}
      disabled={disabled || action.busy}
      loading={action.busy}
      onPress={() => void action.run()}
    />
  );
}
