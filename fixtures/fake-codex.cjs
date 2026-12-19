#!/usr/bin/env node
// A stand-in for the Codex CLI, used by test/generate.test.js. Kept outside test/ so older
// Node test runners, which execute every file under that folder, skip it. It mimics the
// parts of `codex exec` that Pixmith relies on; FAKE_MODE picks the behaviour.
const fs = require("node:fs");
const path = require("node:path");

const SESSION = "0a0b0c0d-1111-2222-3333-444455556666";
// FAKE_COLOR_TYPE sets the PNG's colour type: 6 (RGBA) has an alpha channel, 0 (default) does not.
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 4, 0, 0, 0, 3, 0]), // 1024 x 768
  Buffer.from([8, Number(process.env.FAKE_COLOR_TYPE || 0)]), // bit depth, colour type
  Buffer.alloc(62, 0),
]);

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "ok";
const home = process.env.CODEX_HOME;
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
// A real PNG ends with the IEND chunk; "ok" mode leaves it off so Pixmith's
// early exit stays out of the way and the full event sequence is exercised.
const IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const writePng = ({ complete = false } = {}) => {
  const dir = path.join(home, "generated_images", SESSION);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "exec-1.png"), complete ? Buffer.concat([PNG, IEND]) : PNG);
};

// Short commands answer at once, as the real CLI does.
if (args[0] === "--version") {
  process.stdout.write("codex-cli 0.99.0-fake\n");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  // FAKE_LOGIN: chatgpt (default), apikey, out, or unsupported.
  const login = process.env.FAKE_LOGIN || "chatgpt";
  if (login === "unsupported") {
    process.stderr.write("error: unrecognized subcommand 'status'\n");
    process.exit(2);
  }
  const say = {
    chatgpt: "Logged in using ChatGPT",
    apikey: "Logged in using an API key - sk-proj-***ABCD",
    out: "Not logged in",
  }[login];
  process.stderr.write(`${say}\n`);
  process.exit(login === "out" ? 1 : 0);
}

let stdin = "";
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  // The fast path hands the image prompt over in a file; capture what it held.
  const promptFile = stdin.match(/cat '([^']+)'/)?.[1] ?? null;
  const promptFileText = promptFile && fs.existsSync(promptFile) ? fs.readFileSync(promptFile, "utf8") : null;
  fs.writeFileSync(path.join(home, "last-call.json"), JSON.stringify({ args, stdin, promptFile, promptFileText }));
  const lastMsg = args[args.indexOf("--output-last-message") + 1];

  if (mode === "nojson") {
    if (args.includes("--json")) {
      process.stderr.write("error: unexpected argument '--json' found\n");
      process.exit(2);
    }
    process.stderr.write(`OpenAI Codex\nsession id: ${SESSION}\n`);
    writePng();
    fs.writeFileSync(lastMsg, "DONE");
    process.stdout.write("DONE\n");
    return;
  }

  if (mode === "anon") {
    // Neither JSON events nor a banner: Pixmith gets no session id to go on.
    writePng();
    fs.writeFileSync(lastMsg, "DONE");
    process.stdout.write("DONE\n");
    return;
  }

  emit({ type: "thread.started", thread_id: SESSION });
  emit({ type: "turn.started" });
  if (mode === "early") {
    // The image lands on disk, then the agent's closing turn never completes.
    writePng({ complete: true });
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "hang") {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "launcher") {
    // Like npm's codex launcher: the real program runs as a child that shares
    // this process's output, and a SIGKILL sent to the launcher alone never
    // reaches it.
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    fs.writeFileSync(path.join(home, "grandchild.pid"), String(child.pid));
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "limit") {
    emit({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 2 hours." } });
    process.exit(1);
  }
  emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Generating one image." } });
  if (mode === "refuse-split") {
    // The refusal arrives with a multi-byte character cut across two stdout chunks.
    const line = Buffer.from(
      `${JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "ERROR: refusé — 内容" } })}\n`,
    );
    const cut = line.indexOf(Buffer.from("é")) + 1;
    process.stdout.write(line.subarray(0, cut));
    setTimeout(() => process.stdout.write(line.subarray(cut)), 100);
    return;
  }
  if (mode === "no-image-tool") {
    // A session without the image tool, as recorded from a real run: the fast
    // path's script fails, then the agent reports it in its own words.
    emit({
      type: "item.completed",
      item: {
        id: "item_1",
        type: "custom_tool_call",
        output: "Script failed\nScript error:\nTypeError: tools.image_gen__imagegen is not a function",
      },
    });
    const said = "ERROR: The built-in image generation tool is unavailable.";
    emit({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: said } });
    fs.writeFileSync(lastMsg, said);
    return;
  }
  if (mode === "refuse") {
    // Like the fast path's `cat` of the prompt file: the prompt travels in the event stream.
    emit({ type: "item.completed", item: { id: "item_0", type: "command_execution", aggregated_output: stdin } });
    emit({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "ERROR: content policy" } });
    fs.writeFileSync(lastMsg, "ERROR: content policy");
    return;
  }
  writePng();
  emit({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "DONE" } });
  emit({ type: "turn.completed", usage: {} });
  fs.writeFileSync(lastMsg, "DONE");
});
