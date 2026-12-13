import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/walkover-return.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { walkoverReturnPath, walkoverReturnNotice } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("an email failure returns to fixtures and confirms the award was saved", () => {
  const url = new URL(walkoverReturnPath(3, { failed: 2 }), "https://example.test");
  assert.equal(url.pathname, "/outstanding-fixtures");
  assert.equal(walkoverReturnNotice(url.searchParams), "Walkover saved: 3–0. 2 emails could not be sent.");
});

test("snooker follows the same return path and reports delivered-to-provider counts accurately", () => {
  const url = new URL(walkoverReturnPath(1, { accepted: 1, noEmail: 1 }), "https://example.test");
  assert.equal(walkoverReturnNotice(url.searchParams), "Walkover saved: 1–0. 1 of 2 emails accepted by Resend. 1 player has no email address on file.");
  assert.equal(walkoverReturnNotice(new URLSearchParams()), null);
});
