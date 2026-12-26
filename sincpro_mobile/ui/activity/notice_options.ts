import { textOf } from "@sincpro/mobile/domain/events/label";
import type { ActivityFact } from "@sincpro/mobile/infrastructure/ui/activity";
import type { ToastOptions } from "@sincpro/mobile-ui/Feedback";

/** A failure stays long enough to read the reason and reach its buttons. */
const FAILURE_DURATION_MS = 8000;

export function noticeOptions(
  notice: ActivityFact,
  locale: string | null,
  onAction?: (intent: string) => void,
): ToastOptions {
  const variant = notice.variant ?? "info";
  const actions = onAction
    ? (notice.actions ?? []).map(({ label, intent }) => ({
        label,
        onPress: () => onAction(intent),
      }))
    : [];
  return {
    id: notice.key,
    render: undefined,
    title: textOf(notice.label, locale),
    message: textOf(notice.detail ?? notice.label, locale),
    variant,
    duration: variant === "danger" ? FAILURE_DURATION_MS : undefined,
    ...(actions.length > 1 ? { actions } : { action: actions[0] }),
  };
}
