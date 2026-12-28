import { test } from "node:test";
import assert from "node:assert/strict";

import { sandboxFlags } from "../src/codex.js";
import { config } from "../src/config.js";

test("the default sandbox is read-only", () => {
  if (!process.env.PIXMITH_SANDBOX) assert.equal(config.sandbox, "read-only");
});

test("sandboxFlags: the output folder is made writable only for a sandbox that allows writing", () => {
  assert.deepEqual(sandboxFlags({ bypassSandbox: false, sandbox: "read-only" }, "/out"), ["-s", "read-only"]);
  assert.deepEqual(sandboxFlags({ bypassSandbox: false, sandbox: "workspace-write" }, "/out"), [
    "-s",
    "workspace-write",
    "--add-dir",
    "/out",
  ]);
  assert.deepEqual(sandboxFlags({ bypassSandbox: true, sandbox: "read-only" }, "/out"), [
    "--dangerously-bypass-approvals-and-sandbox",
  ]);
});
