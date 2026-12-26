import { useCommon } from "@sincpro/mobile/entrypoints/ui/common_provider";
import { useToast } from "@sincpro/mobile-ui/Feedback";
import { useEffect, useRef } from "react";

import { noticeOptions } from "./notice_options";
import { useActivity } from "./useActivity";

/** Shows device notices as toasts; a notice's buttons call `onAction(intent)`. */
export function DeviceNotices({ onAction }: { onAction?: (intent: string) => void }) {
  const { notices } = useActivity();
  const { locale } = useCommon();
  const toast = useToast();
  const shownRef = useRef(new Set<string>());

  useEffect(() => {
    for (const notice of notices) {
      if (shownRef.current.has(notice.id)) continue;
      shownRef.current.add(notice.id);
      toast.show(noticeOptions(notice, locale, onAction));
    }
  }, [locale, notices, onAction, toast]);

  return null;
}
