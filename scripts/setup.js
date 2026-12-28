#!/usr/bin/env node
// One-command setup: finds the Codex CLI (or takes the path you give), checks
// that it runs and is signed in, and registers Pixmith with Claude.
//
//   npm run setup                                  find Codex, ask before writing
//   npm run setup -- --codex /path/to/codex        say where Codex is
//   npm run setup -- --client code                 Claude Code instead of Claude Desktop
//   npm run setup -- --client print                only print the config
//
// It never reads Codex's credentials and never signs in for you.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const ENTRY = path.join(ROOT, "src", "index.js");
const HOME = os.homedir();
const WIN = process.platform === "win32";

const USAGE = `Usage: npm run setup -- [options]

  --codex <path>     the Codex binary (default: found automatically, or asked for)
  --output <dir>     where images are saved (default: ~/Pictures/Pixmith)
  --client <name>    desktop (default) | code | both | print
  --name <name>      the server's name in the client (default: pixmith)
  --yes              do not ask before writing
  --dry-run          show what would be written, change nothing
  --help`;

export function parseArgs(argv) {
  const opts = { codex: null, output: null, client: "desktop", name: "pixmith", yes: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    const value = () => inline ?? argv[(i += 1)];
    if (flag === "--codex") opts.codex = value();
    else if (flag === "--output") opts.output = value();
    else if (flag === "--client") opts.client = value();
    else if (flag === "--name") opts.name = value();
    else if (flag === "--yes" || flag === "-y") opts.yes = true;
    else if (flag === "--dry-run") opts.dryRun = true;
    else if (flag === "--help" || flag === "-h") opts.help = true;
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if (!["desktop", "code", "both", "print"].includes(opts.client)) {
    throw new Error(`--client must be desktop, code, both or print (got "${opts.client}")`);
  }
  if (!/^[\w.-]+$/.test(opts.name ?? "")) throw new Error("--name may only use letters, digits, '.', '_' and '-'");
  return opts;
}

const expandHome = (p) => (p === "~" ? HOME : /^~[/\\]/.test(p) ? path.join(HOME, p.slice(2)) : p);
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** The folders a spawned Codex needs on PATH: its own, Node's (npm's Codex is a Node script) and the system's. */
export function buildPath(codexBin, nodeBin = process.execPath, platform = process.platform) {
  const system =
    platform === "win32"
      ? (process.env.PATH ?? "").split(path.delimiter)
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const dirs = [path.dirname(codexBin), path.dirname(nodeBin), ...system].filter(Boolean);
  return [...new Set(dirs)].join(platform === "win32" ? ";" : ":");
}

/** What the user's own shell calls `codex`: a terminal's PATH is the one they installed it into. */
function codexFromShell() {
  if (WIN) {
    const r = spawnSync("where", ["codex"], { encoding: "utf8" });
    return r.status === 0
      ? r.stdout
          .split(/\r?\n/)
          .find((l) => /\.(cmd|exe)$/i.test(l.trim()))
          ?.trim()
      : null;
  }
  const shell = process.env.SHELL || "/bin/sh";
  const r = spawnSync(shell, ["-lic", "command -v codex"], { encoding: "utf8", timeout: 10_000 });
  const line = (r.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => path.isAbsolute(l))
    .pop();
  return line && isFile(line) ? line : null;
}

async function findCodex(opts, ask) {
  const { config } = await import("../src/config.js");
  const tried = [];
  const check = (p, source) => {
    if (!p) return null;
    const abs = path.resolve(expandHome(p));
    tried.push(abs);
    return isFile(abs) ? { bin: abs, source } : null;
  };
  if (opts.codex) {
    const hit = check(opts.codex, "--codex");
    if (!hit) throw new Error(`--codex "${opts.codex}" is not a file.`);
    return hit;
  }
  let hit = check(process.env.CODEX_BIN, "CODEX_BIN") ?? check(codexFromShell(), "your shell's PATH");
  for (const c of config.codexCandidates) hit ??= path.isAbsolute(c) ? check(c, "a usual install location") : null;
  if (hit) return hit;
  if (!ask) {
    throw new Error(
      `Codex was not found. Install it (npm install -g @openai/codex) or pass --codex <path>.\nLooked in:\n  ${[...new Set(tried)].join("\n  ")}`,
    );
  }
  console.log("Codex was not found automatically. Run `which codex` in a terminal to get its path.");
  for (;;) {
    const answer = (await ask("Path to the Codex binary: ")).trim();
    if (!answer) throw new Error("No Codex path given.");
    hit = check(answer, "you");
    if (hit) return hit;
    console.log(`  "${answer}" is not a file.`);
  }
}

function runCodex(bin, args, env) {
  const r = spawnSync(bin, args, { encoding: "utf8", env, timeout: 20_000, shell: WIN && /\.cmd$/i.test(bin) });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), error: r.error?.code ?? null };
}

export function desktopConfigPath(platform = process.platform, home = HOME, env = process.env) {
  if (platform === "darwin")
    return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (platform === "win32")
    return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Claude", "claude_desktop_config.json");
}

/** Add or replace one server in a Claude Desktop config, leaving everything else as it was. */
export function mergeDesktopConfig(text, name, server) {
  let json = {};
  if (text != null && text.trim() !== "") {
    json = JSON.parse(text);
    if (json === null || typeof json !== "object" || Array.isArray(json))
      throw new Error("the config is not a JSON object");
  }
  const servers = json.mcpServers && typeof json.mcpServers === "object" ? json.mcpServers : {};
  return `${JSON.stringify({ ...json, mcpServers: { ...servers, [name]: server } }, null, 2)}\n`;
}

function writeDesktop(name, server, dryRun) {
  const file = desktopConfigPath();
  let before = null;
  try {
    before = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  let after;
  try {
    after = mergeDesktopConfig(before, name, server);
  } catch (err) {
    throw new Error(
      `${file} could not be read as JSON (${err.message}). Fix it, or use --client print and paste the entry yourself.`,
      { cause: err },
    );
  }
  if (dryRun) {
    console.log(`Would write ${file}`);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before != null) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.writeFileSync(backup, before);
    console.log(`Backup: ${backup}`);
  }
  fs.writeFileSync(file, after);
  console.log(`Updated ${file}\nQuit Claude Desktop completely and open it again to load the server.`);
}

function claudeCodeArgs(name, server) {
  const env = Object.entries(server.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return ["mcp", "add", name, "--scope", "user", ...env, "--", server.command, ...server.args];
}

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

function writeCode(name, server, dryRun) {
  const args = claudeCodeArgs(name, server);
  const line = `claude ${args.map(quote).join(" ")}`;
  if (dryRun) {
    console.log(`Would run:\n  ${line}`);
    return;
  }
  spawnSync("claude", ["mcp", "remove", name, "--scope", "user"], { stdio: "ignore", shell: WIN });
  const r = spawnSync("claude", args, { stdio: "inherit", shell: WIN });
  if (r.error || r.status !== 0) console.log(`Could not run the Claude Code CLI. Run this yourself:\n  ${line}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) throw new Error(`Node 18 or newer is needed (this is ${process.versions.node}).`);
  if (!fs.existsSync(path.join(ROOT, "node_modules", "@modelcontextprotocol"))) {
    throw new Error("Dependencies are missing. Run `npm install` in this folder first.");
  }

  const interactive = process.stdin.isTTY && !opts.yes;
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = rl ? (q) => rl.question(q) : null;
  try {
    // 1. Codex
    const { bin, source } = await findCodex(opts, ask);
    console.log(`Codex: ${bin} (from ${source})`);
    const PATH = buildPath(bin);
    const env = { ...process.env, PATH };
    const version = runCodex(bin, ["--version"], env);
    if (!version.ok)
      throw new Error(
        `"${bin} --version" failed${version.error ? ` (${version.error})` : ""}: ${version.out || "no output"}`,
      );
    console.log(`  ${version.out.split("\n")[0]}`);
    const login = runCodex(bin, ["login", "status"], env);
    console.log(`  sign-in: ${login.out.split("\n")[0] || "unknown"}`);
    if (!login.ok)
      console.log("  Codex does not look signed in. Run `codex login` with your ChatGPT account before generating.");
    else if (/api key/i.test(login.out))
      console.log("  Signed in with an API key: images are billed to the API, not to your ChatGPT plan.");

    // 2. Where images go
    const output = path.resolve(expandHome(opts.output ?? path.join(HOME, "Pictures", "Pixmith")));
    console.log(`Images: ${output}`);

    // 3. The server entry. Absolute paths throughout: an app started from the
    // Dock has neither your shell's PATH nor its Node version manager.
    const server = {
      command: process.execPath,
      args: [ENTRY],
      env: { CODEX_BIN: bin, PATH, PIXMITH_OUTPUT_DIR: output, PIXMITH_ALLOWED_DIRS: output },
    };
    const snippet = JSON.stringify({ mcpServers: { [opts.name]: server } }, null, 2);
    if (opts.client === "print") {
      console.log(`\nAdd this to your MCP client's config:\n${snippet}`);
      return;
    }
    console.log(`\nServer entry "${opts.name}":\n${JSON.stringify(server, null, 2)}\n`);
    if (ask && !opts.dryRun) {
      const target = { desktop: "Claude Desktop", code: "Claude Code", both: "Claude Desktop and Claude Code" }[
        opts.client
      ];
      const answer = (await ask(`Register it with ${target}? [Y/n] `)).trim().toLowerCase();
      if (answer && answer !== "y" && answer !== "yes") {
        console.log("Nothing was changed.");
        return;
      }
    }
    if (!opts.dryRun) fs.mkdirSync(output, { recursive: true });
    if (opts.client === "desktop" || opts.client === "both") writeDesktop(opts.name, server, opts.dryRun);
    if (opts.client === "code" || opts.client === "both") writeCode(opts.name, server, opts.dryRun);
    if (!opts.dryRun) console.log('\nDone. Then ask Claude: "check pixmith status", and "generate an image of ...".');
  } finally {
    rl?.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Setup failed: ${err.message}`);
    process.exit(1);
  });
}
