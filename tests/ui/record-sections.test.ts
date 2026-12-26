import assert from "node:assert/strict";
import test from "node:test";

import { noticeOptions } from "@sincpro/mobile/ui/activity/notice_options";
import { sectionsWithIssues } from "@sincpro/mobile/ui/records/sections";

test("field issues reach a declared section, with a visible fallback for global failures", () => {
  const fields = [
    { id: "main", title: "Datos" },
    { id: "lines", title: "Detalle", fields: ["lines"] },
  ];
  const issues = [
    { id: "lines.4.qty", label: "Cantidad", message: "Obligatoria" },
    { id: "other", label: "General", message: "Revisar" },
  ];
  const sections = sectionsWithIssues(fields, issues);
  assert.equal(sections[1].errors?.[0], issues[0]);
  assert.equal(sections[0].errors?.[0], issues[1]);
  assert.throws(() => sectionsWithIssues([], issues), /section/);
});
test("notice intents stay with the host, preserving the toast id when actions change", () => {
  const seen: string[] = [];
  const notice = {
    id: "1",
    key: "sync",
    name: "test",
    label: "Aviso",
    channel: "device",
    status: "failed",
    ui: true,
    actions: [
      { label: "Reintentar", intent: "retry" },
      { label: "Abrir", intent: "open" },
    ],
  } as const;
  const many = noticeOptions(notice, "es", (intent) => seen.push(intent));
  assert.equal(many.id, "sync");
  many.actions?.[1].onPress();
  assert.deepEqual(seen, ["open"]);
  const one = noticeOptions(
    { ...notice, actions: notice.actions.slice(0, 1) },
    "es",
    (intent) => seen.push(intent),
  );
  assert.equal(one.action?.label, "Reintentar");
  assert.equal("actions" in one, false);
  const none = noticeOptions(notice, "es");
  assert.equal("action" in none, true);
  assert.equal(none.action, undefined);
});
