import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { buildPath, desktopConfigPath, mergeDesktopConfig, parseArgs } from "../scripts/setup.js";

test("setup parseArgs: flags, inline values and bad input", () => {
  assert.deepEqual(parseArgs(["--codex", "/a/codex", "--client=code", "--yes"]), {
    codex: "/a/codex",
    output: null,
    client: "code",
    name: "pixmith",
    yes: true,
    dryRun: false,
  });
  assert.throws(() => parseArgs(["--client", "cursor"]), /--client must be/);
  assert.throws(() => parseArgs(["--nope"]), /Unknown option/);
  assert.throws(() => parseArgs(["--name", "a b"]), /--name/);
});

test("setup buildPath: Codex's folder, then Node's, then the system's, without repeats", () => {
  const p = buildPath(
    "/Users/me/.nvm/versions/node/v22.1.0/bin/codex",
    "/Users/me/.nvm/versions/node/v22.1.0/bin/node",
    "darwin",
  );
  assert.equal(
    p,
    "/Users/me/.nvm/versions/node/v22.1.0/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  );
  assert.ok(buildPath("/opt/x/codex", "/opt/n/node", "linux").startsWith("/opt/x:/opt/n:"));
});

test("setup mergeDesktopConfig: adds the server and keeps everything else", () => {
  const server = { command: "node", args: ["x"], env: {} };
  const before = JSON.stringify({
    theme: "dark",
    mcpServers: { other: { command: "o" }, pixmith: { command: "old" } },
  });
  assert.deepEqual(JSON.parse(mergeDesktopConfig(before, "pixmith", server)), {
    theme: "dark",
    mcpServers: { other: { command: "o" }, pixmith: server },
  });
  assert.deepEqual(JSON.parse(mergeDesktopConfig(null, "pixmith", server)), { mcpServers: { pixmith: server } });
  assert.deepEqual(JSON.parse(mergeDesktopConfig("  ", "pixmith", server)), { mcpServers: { pixmith: server } });
  assert.throws(() => mergeDesktopConfig("{ broken", "pixmith", server));
  assert.throws(() => mergeDesktopConfig("[]", "pixmith", server), /not a JSON object/);
});

test("setup desktopConfigPath: per platform", () => {
  assert.equal(
    desktopConfigPath("darwin", "/Users/me", {}),
    path.join("/Users/me", "Library", "Application Support", "Claude", "claude_desktop_config.json"),
  );
  assert.equal(
    desktopConfigPath("linux", "/home/me", {}),
    path.join("/home/me", ".config", "Claude", "claude_desktop_config.json"),
  );
});
