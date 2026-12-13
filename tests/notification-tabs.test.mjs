import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/notification-tabs.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
} });
const { addDismissedNotifications, notificationsInTab, notificationTabs } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

const items = [
  "fixture-deadline-decision:m1", "result:r1", "table_booking:b1:pending", "reschedule:s1:approved",
  "fixture-deadline:m2:final_warning", "result-auto-approved:r2", "claim:c1", "open_competition:c2",
].map((key) => ({ key }));

test("the categories partition notifications once, with All preserving the feed order", () => {
  assert.equal(notificationsInTab(items, "all"), items);
  assert.deepEqual(notificationsInTab(items, "fixtures"), [items[0], items[4]]);
  assert.deepEqual(notificationsInTab(items, "results"), [items[1], items[5]]);
  assert.deepEqual(notificationsInTab(items, "reschedules"), [items[3]]);
  assert.deepEqual(notificationsInTab(items, "other"), [items[2], items[6], items[7]]);
  assert.equal(notificationTabs.slice(1).flatMap(({ id }) => notificationsInTab(items, id)).length, items.length);
});

test("clearing a tab preserves prior dismissals and leaves other tabs untouched", () => {
  const dismissed = new Set(["previously-cleared"]);
  const next = addDismissedNotifications(dismissed, notificationsInTab(items, "fixtures"));
  assert.deepEqual([...next], ["previously-cleared", items[0].key, items[4].key]);
  assert.deepEqual([...dismissed], ["previously-cleared"]);
  assert.ok(!next.has(items[1].key));
  assert.ok(!next.has(items[3].key));
});
