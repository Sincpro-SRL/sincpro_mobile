import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { TWebViewMessage } from "@sincpro/mobile/domain/webview";
import { routePrintMessage } from "@sincpro/mobile/entrypoints/webview/print_cycle";
import { PRINT_FAILURE_ACTIONS } from "@sincpro/mobile/services/printer/common";
import { printNoticeKey } from "@sincpro/mobile/services/printer/print_jobs/common";
import { noticeOptions } from "@sincpro/mobile/ui/activity/notice_options";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

test("every step of a page print carries its job id to the handlers", async () => {
  const jobs: (string | undefined)[] = [];
  const handlers = {
    started: (_title: string, jobId?: string) => void jobs.push(jobId),
    failed: (_title: string, _reason: string, jobId?: string) => void jobs.push(jobId),
    image: async (input: { jobId?: string }) => void jobs.push(input.jobId),
  };
  const route = (msg: object) => routePrintMessage(msg as TWebViewMessage, handlers);

  await route({ type: "PRINT_STARTED", title: "Ticket 7", jobId: "print-1" });
  await route({
    type: "PRINT_IMAGE",
    image: "abc",
    width: 1,
    height: 2,
    jobId: "print-1",
    metadata: { title: "Ticket 7" },
  });
  await route({ type: "PRINT_FAILED", title: "Ticket 8", reason: "x", jobId: "print-2" });

  assert.deepEqual(jobs, ["print-1", "print-1", "print-2"]);
  assert.equal(printNoticeKey("print-1"), "print:print-1");
});

test("the interceptor sends one job id in the start, the image and the failure", () => {
  const adapter = read("sincpro_mobile/adapters/webview.adapter.ts");
  const print = adapter.slice(adapter.indexOf("window.print = function"));
  assert.match(print, /var jobId = /);
  assert.equal(print.match(/jobId: jobId/g)?.length, 3);
});

test("a print is one notice that changes: preparing, printing, then printed or the reason", () => {
  const page = read("sincpro_mobile/services/printer/print_jobs/start_page_print.feature.ts");
  const started = page;
  assert.match(started, /key: printNoticeKey\(command\.jobId\)[\s\S]*?variant: "loading"/);
  const cycle = read("sincpro_mobile/entrypoints/webview/print_cycle.ts");
  assert.match(cycle, /watch\.start\(jobId,[\s\S]*?new CommandFailPagePrint\(/);
  assert.match(
    cycle,
    /watch\.settle\(jobId\);\s*await commonBoundedContext\.execute\(\s*new CommandQueuePrint\(/,
  );

  const feature = read("sincpro_mobile/services/printer/print_jobs/print_image.feature.ts");
  assert.match(feature, /printNoticeKey\(request\.jobId \|\| newEntityId\(\)\)/);
  const handler = read("sincpro_mobile/entrypoints/queue/print_image.handler.ts");
  assert.match(
    handler,
    /event\.jobId \|\| this\.execution\.causationId/,
    "the handler, which knows the message, keys a print stored without its job by the message",
  );
  assert.match(
    feature,
    /this\.notifier\.notify\(printingNotice\(key, title\)\);[\s\S]*?await this\.printer\.printImage\(image\);[\s\S]*?this\.notifier\.notify\(printFailedNotice\(key, title, error\)\);\s*throw error;[\s\S]*?this\.notifier\.notify\(printedNotice\(key, title\)\);/,
    "the use case notifies and prints itself, step by step",
  );
  const followed = read("sincpro_mobile/services/printer/print_jobs/common.ts");
  assert.match(followed, /title: "Imprimiendo",[\s\S]*?variant: "loading"/);
  for (const source of [feature, followed, page]) {
    assert.doesNotMatch(source, /infrastructure\/ui|infrastructure\/logger/);
  }

  const toast = noticeOptions(
    {
      id: "id",
      name: "print",
      channel: "device",
      ui: true,
      status: "running",
      key: "print-1",
      label: "Preparando",
    },
    "es",
  );
  assert.equal(toast.id, "print-1");
  assert.equal(toast.render, undefined);
});

test("the page's print cycle reaches the user: started, image and failure", async () => {
  const calls: string[] = [];
  const handlers = {
    started: (title: string) => void calls.push(`started:${title}`),
    failed: (title: string, reason: string) => void calls.push(`failed:${title}:${reason}`),
    image: async (input: { title: string }) => void calls.push(`image:${input.title}`),
  };
  const route = (msg: object) => routePrintMessage(msg as TWebViewMessage, handlers);

  assert.equal(await route({ type: "PRINT_STARTED", title: "Ticket 7" }), true);
  await route({
    type: "PRINT_FAILED",
    title: "Ticket 7",
    reason: "Failed to load html2canvas",
  });
  await route({
    type: "PRINT_IMAGE",
    image: "abc",
    width: 1,
    height: 2,
    metadata: { title: "Ticket 7" },
  });
  assert.equal(await route({ type: "PRINT_IMAGE", image: "", width: 1, height: 2 }), false);
  assert.equal(await routePrintMessage(null, handlers), false);

  assert.deepEqual(calls, [
    "started:Ticket 7",
    "failed:Ticket 7:Failed to load html2canvas",
    "image:Ticket 7",
  ]);
});

test("the interceptor reports start and failure instead of a silent native print()", () => {
  const adapter = read("sincpro_mobile/adapters/webview.adapter.ts");
  assert.match(adapter, /EWebViewMessageType\.PRINT_STARTED/);
  assert.match(adapter, /EWebViewMessageType\.PRINT_FAILED/);
  assert.doesNotMatch(adapter, /originalPrint/);
});

test("a failed print offers both the failed list and the printer", () => {
  const notices = read("sincpro_mobile/ui/activity/DeviceNotices.tsx");
  // The host frames the toast; a second Toast.Root drew a toast inside the toast.
  assert.doesNotMatch(notices, /<Toast\.Root>/);
  const received: string[] = [];
  const toast = noticeOptions(
    {
      id: "id",
      key: "print-1",
      name: "print",
      channel: "device",
      ui: true,
      status: "failed",
      label: "Error",
      actions: PRINT_FAILURE_ACTIONS,
    },
    "es",
    (intent) => received.push(intent),
  );
  assert.equal(toast.id, "print-1");
  for (const action of toast.actions ?? []) action.onPress();
  assert.deepEqual(received, ["failed-prints", "printer"]);
  assert.match(
    read("sincpro_mobile/entrypoints/ui/AppShell.tsx"),
    /<DeviceNotices onAction=\{config\.onNoticeAction\} \/>/,
  );
  const followed = read("sincpro_mobile/services/printer/print_jobs/common.ts");
  assert.match(
    followed,
    /name: "printer\.print_failed",[\s\S]*?actions: PRINT_FAILURE_ACTIONS,/,
  );
  assert.match(followed, /name: "printer\.printed"/);
  const service = read("sincpro_mobile/services/printer/common.ts");
  assert.match(service, /failed: \{ label: "Ver fallidas", intent: "failed-prints" \}/);
  assert.match(service, /printer: \{ label: "Impresora", intent: "printer" \}/);
});

test("a common.ts holds constants, types and pure rules — never a dependency", async () => {
  const { readdirSync } = await import("node:fs");
  const commons = readdirSync(path.join(root, "sincpro_mobile/services"), { recursive: true })
    .map(String)
    .filter((file) => path.basename(file) === "common.ts");
  assert.ok(commons.length > 0);
  for (const file of commons) {
    const source = read(path.join("sincpro_mobile/services", file));
    assert.doesNotMatch(
      source,
      /async function|\.notify\(|from "@sincpro\/mobile\/(adapters|infrastructure)\//,
      `${file}: what a use case does with its dependencies is written in the use case`,
    );
  }
});
