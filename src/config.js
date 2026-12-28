import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Central configuration for Pixmith, resolved from environment variables with
 * sensible defaults. Nothing here reads or exposes any Codex auth tokens.
 *
 * Everything here is cross-platform (macOS, Windows, Linux): paths are derived
 * with the `path`/`url` modules and the Codex binary is auto-located across the
 * common per-OS install locations, falling back to whatever `codex` is on PATH.
 */

/**
 * An environment variable's trimmed value, or null when it is unset, empty, or
 * an unfilled placeholder: a Claude Desktop bundle passes an optional setting
 * the user left blank as the literal "${user_config.name}".
 */
export function readEnv(name, env = process.env) {
  const raw = env[name];
  if (raw == null) return null;
  const v = raw.trim();
  return v === "" || /^\$\{[^}]*\}$/.test(v) ? null : v;
}

function envInt(name, fallback) {
  const raw = readEnv(name);
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function envStr(name, fallback) {
  return readEnv(name) ?? fallback;
}

/** Settings that were present but unusable; index.js reports them at startup. */
export const configWarnings = [];

/**
 * A string setting that is passed to the Codex command line. It is ignored —
 * with a startup warning — unless it matches `pattern`.
 */
function envPattern(name, pattern) {
  const v = envStr(name, null);
  if (!v) return null;
  if (pattern.test(v)) return v;
  configWarnings.push(`${name}="${v}" is not a valid value and was ignored; Codex's own default is used instead.`);
  return null;
}

/** One of a fixed set of words (case-insensitive); anything else falls back, with a startup warning. */
function envChoice(name, choices, fallback) {
  const v = envStr(name, null);
  if (!v) return fallback;
  if (choices.includes(v.toLowerCase())) return v.toLowerCase();
  configWarnings.push(`${name}="${v}" is not one of ${choices.join(", ")}; using "${fallback}".`);
  return fallback;
}

function envBool(name, fallback) {
  const raw = readEnv(name);
  if (raw == null || raw.trim() === "") return fallback;
  return raw.trim().toLowerCase() === "true";
}

/**
 * PIXMITH_ALLOWED_DIRS: folders output_dir may point into, separated like PATH
 * (":" on macOS/Linux, ";" on Windows). Returns null when unset (any absolute
 * folder is allowed), else the resolved absolute folders, possibly none.
 * A leading "~" means the home folder, as in PIXMITH_OUTPUT_DIR. Relative
 * entries are ignored with a warning: they would depend on the server's
 * working directory.
 */
export function parseAllowedDirs(raw, warnings = configWarnings, delimiter = path.delimiter, home = HOME) {
  if (raw == null || raw.trim() === "") return null;
  const dirs = [];
  const entries = raw
    .split(delimiter)
    .map((e) => e.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const dir = expandHome(entry, home);
    if (path.isAbsolute(dir)) dirs.push(path.resolve(dir));
    else warnings.push(`PIXMITH_ALLOWED_DIRS entry "${entry}" is not an absolute path and was ignored.`);
  }
  return dirs;
}

const HOME = os.homedir();
const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * Where images and Pixmith's own state go by default. A git checkout keeps
 * both in the project folder (images/, .pixmith/). Installed from npm or as a
 * Claude Desktop bundle, the code lives in a cache or app folder the user
 * never opens, so images go to Pictures/Pixmith and state to the usual
 * per-user application folder instead.
 */
export function defaultDirs({
  root = PROJECT_ROOT,
  home = HOME,
  platform = process.platform,
  env = process.env,
  exists = fssync.existsSync,
} = {}) {
  if (exists(path.join(root, ".git"))) {
    return { images: path.join(root, "images"), state: path.join(root, ".pixmith"), installed: false };
  }
  const pictures = path.join(home, "Pictures");
  const images = exists(pictures) ? path.join(pictures, "Pixmith") : path.join(home, "Pixmith");
  let state;
  if (platform === "win32") state = path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Pixmith");
  else if (platform === "darwin") state = path.join(home, "Library", "Application Support", "Pixmith");
  else state = path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "pixmith");
  return { images, state, installed: true };
}

const DEFAULT_DIRS = defaultDirs();

/** Expand a leading "~" (alone, or followed by a slash or backslash) to the home directory. */
export function expandHome(p, home = HOME) {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

/**
 * A directory setting. Supports a leading "~" (so a plugin manifest can say
 * "~/Pictures/Pixmith" on every OS) and resolves relative paths against the
 * project root. A value that still contains "${" was never substituted by the
 * MCP client, so it is ignored with a startup warning rather than creating a
 * folder literally named "${CLAUDE_PLUGIN_DATA}".
 */
function envPath(name, fallback) {
  const v = envStr(name, null);
  if (v && v.includes("${")) {
    configWarnings.push(`${name}="${v}" contains an unexpanded variable and was ignored; using "${fallback}".`);
    return path.resolve(PROJECT_ROOT, fallback);
  }
  return path.resolve(PROJECT_ROOT, expandHome(v ?? fallback));
}

/** Read the version from package.json so the server never drifts from it. */
function readPackageVersion() {
  try {
    const pkg = JSON.parse(fssync.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * Candidate Codex binary locations per platform, tried in order. The first that
 * exists wins; otherwise we fall back to the bare command name `codex` and let
 * the OS resolve it on PATH (so a globally-installed CLI just works).
 */
function codexCandidates() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
    const appData = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    return [
      path.join(localAppData, "Programs", "codex", "codex.exe"),
      path.join(localAppData, "Programs", "Codex", "codex.exe"),
      path.join(localAppData, "Programs", "@openai", "codex", "codex.exe"),
      path.join(programFiles, "Codex", "codex.exe"),
      path.join(appData, "npm", "codex.cmd"),
      "codex.exe",
    ];
  }
  if (process.platform === "darwin") {
    return [
      "/Applications/Codex.app/Contents/Resources/codex",
      path.join(HOME, "Applications/Codex.app/Contents/Resources/codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      // The standalone installer's location. It must be listed explicitly: apps
      // launched from the Dock (e.g. Claude Desktop) do not inherit the shell's
      // PATH, so a bare `codex` would not resolve there.
      path.join(HOME, ".local/bin/codex"),
      path.join(HOME, "bin/codex"),
      ...versionManagerCandidates(),
    ];
  }
  // linux and others
  return [
    "/usr/local/bin/codex",
    "/usr/bin/codex",
    path.join(HOME, ".local/bin/codex"),
    path.join(HOME, "bin/codex"),
    ...versionManagerCandidates(),
  ];
}

/**
 * Codex installed with `npm install -g @openai/codex` under a Node version
 * manager lives in that manager's own folder, which no fixed list can name and
 * which an app launched from the Dock does not have on PATH. Newest Node first.
 */
export function versionManagerCandidates(home = HOME, env = process.env, readdir = fssync.readdirSync) {
  const exe = process.platform === "win32" ? "codex.cmd" : "codex";
  const newestFirst = (a, b) => b.localeCompare(a, undefined, { numeric: true });
  const out = [];
  const scan = (root, sub) => {
    let names;
    try {
      names = readdir(root);
    } catch {
      return;
    }
    for (const name of names.sort(newestFirst)) out.push(path.join(root, name, ...sub, exe));
  };
  scan(path.join(env.NVM_DIR || path.join(home, ".nvm"), "versions", "node"), ["bin"]);
  scan(path.join(home, ".local", "share", "fnm", "node-versions"), ["installation", "bin"]);
  scan(path.join(home, "Library", "Application Support", "fnm", "node-versions"), ["installation", "bin"]);
  out.push(path.join(home, ".volta", "bin", exe), path.join(home, ".npm-global", "bin", exe));
  return out;
}

const looksLikePath = (p) => path.isAbsolute(p) || p.includes("/") || p.includes("\\");

/**
 * Resolve the Codex binary: explicit override, else first existing candidate,
 * else the bare command on PATH. Returns { bin, note }.
 *
 * A CODEX_BIN that points at a file which no longer exists (Codex was moved or
 * reinstalled after the MCP client was configured) does not fail every job:
 * when auto-detection finds a working binary it is used instead, and `note`
 * says so, so the stale setting can be cleaned up.
 */
export function resolveCodexBin(override, candidates, exists = fssync.existsSync) {
  const found = candidates.find((c) => {
    try {
      return path.isAbsolute(c) && exists(c);
    } catch {
      return false;
    }
  });
  if (override) {
    if (!looksLikePath(override) || exists(override)) return { bin: override, note: null };
    if (found) {
      return {
        bin: found,
        note: `CODEX_BIN is set to "${override}", which does not exist. Pixmith used the auto-detected "${found}" instead — update or remove CODEX_BIN in your MCP client's config.`,
      };
    }
    return { bin: override, note: null }; // nothing better; the error will name this path
  }
  return { bin: found ?? "codex", note: null }; // bare name: rely on PATH
}

const codex = resolveCodexBin(envStr("CODEX_BIN", null), codexCandidates());

export const config = {
  version: readPackageVersion(),

  // Path to the Codex binary, or a bare command resolved on PATH.
  codexBin: codex.bin,
  // Set when a stale CODEX_BIN override was replaced by auto-detection.
  codexBinNote: codex.note,
  // Every candidate we considered — used to build a helpful "not found" error.
  codexCandidates: codexCandidates(),

  // Sandbox policy passed to `codex exec` (when the OS sandbox is in use).
  sandbox: envChoice("PIXMITH_SANDBOX", ["read-only", "workspace-write", "danger-full-access"], "workspace-write"),

  // Bypass Codex's OS sandbox entirely. Codex sandboxing is implemented with
  // macOS Seatbelt / Linux Landlock and has no Windows equivalent, so on Windows
  // the sandboxed file-save is blocked. Default: bypass on Windows, sandbox
  // elsewhere. Override with PIXMITH_BYPASS_SANDBOX=true|false.
  bypassSandbox: envBool("PIXMITH_BYPASS_SANDBOX", process.platform === "win32"),

  // Where images land by default when the caller does not pass output_dir.
  // Resolved against the project root so a relative override still works.
  // PIXMITH_DEFAULT_OUTPUT_DIR is what an installer (the Claude Code plugin)
  // sets; the user's own PIXMITH_OUTPUT_DIR, inherited from their environment,
  // always wins over it. A leading "~" means the home folder.
  defaultOutputDir: envPath("PIXMITH_OUTPUT_DIR", envPath("PIXMITH_DEFAULT_OUTPUT_DIR", DEFAULT_DIRS.images)),

  // Folders output_dir may point into (see parseAllowedDirs); null = any.
  // defaultOutputDir is always allowed.
  allowedDirs: parseAllowedDirs(readEnv("PIXMITH_ALLOWED_DIRS")),

  // Stop Codex as soon as the finished PNG is on disk instead of waiting for
  // the agent's closing "DONE" turn (which re-uploads the image to the model).
  earlyExit: envBool("PIXMITH_EARLY_EXIT", true),

  // Give the agent the image prompt in a file instead of making it retype the
  // text into its tool call (the slowest part of the agent wrapper for long
  // prompts). Relies on a POSIX `cat`, so it is off on Windows by default.
  fastPrompt: envBool("PIXMITH_FAST_PROMPT", process.platform !== "win32"),

  // Optional model / reasoning effort for the agent that wraps the image_gen
  // call. Unset = whatever ~/.codex/config.toml says. The image model itself
  // (gpt-image-2) is not affected.
  codexModel: envPattern("PIXMITH_CODEX_MODEL", /^[\w.:-]+$/),
  codexEffort: envPattern("PIXMITH_CODEX_EFFORT", /^[a-z]+$/),

  // CODEX_HOME holds generated_images/<session>/ig_*.png and sessions/**.jsonl.
  codexHome: envPath("CODEX_HOME", path.join(HOME, ".codex")),

  // Hard timeout for a single generation, in milliseconds.
  timeoutMs: envInt("PIXMITH_TIMEOUT_MS", 5 * 60 * 1000),

  // How many Codex generations may run at once. Each one is a full agent
  // session against the user's ChatGPT quota, so keep this small. Extra
  // requests queue and are reported as status "queued".
  maxConcurrent: envInt("PIXMITH_MAX_CONCURRENT", 1),

  // How long any single tool call may wait for a job before answering
  // "still running". A typical generation (~30-40s) fits inside the default, so
  // most images come back from the very first call. Must stay under the
  // client's per-request timeout (commonly 60s) — lower it for stricter clients.
  pollWaitMs: Math.min(55_000, Math.max(2_000, envInt("PIXMITH_POLL_WAIT_MS", 45_000))),

  // Extra time a call may wait past pollWaitMs when the job is already in its
  // final stage (Codex done, image being collected). Capped so that no call
  // ever exceeds 58s in total.
  get finishGraceMs() {
    return Math.max(0, Math.min(8_000, 58_000 - this.pollWaitMs));
  },

  // Plan usage reporting. Codex records the ChatGPT plan's limits in its session
  // logs; Pixmith adds them to each result and warns past this percentage.
  showUsage: envBool("PIXMITH_SHOW_USAGE", true),
  usageWarnPercent: Math.min(100, envInt("PIXMITH_USAGE_WARN_PERCENT", 80)),

  // What to do once the plan's limit is used up and a job would run on paid
  // credits: "ask" (refuse until the caller passes use_credits: true),
  // "always" (just run), or "never" (always refuse).
  creditsPolicy: envChoice("PIXMITH_USE_CREDITS", ["ask", "always", "never"], "ask"),

  // Where Pixmith keeps its own small state (recent job durations, used to
  // estimate how long a generation will take). Git-ignored.
  stateDir: envPath("PIXMITH_STATE_DIR", DEFAULT_DIRS.state),

  // Whether to return the image inline as MCP image content (base64), and the
  // byte budget for it. Clients cap tool results — Claude Desktop rejects more
  // than 1 MB — so the default leaves room for base64's 4/3 growth plus the
  // text: 680 KB of image is ~930 KB on the wire. A PNG over the budget is sent
  // as a JPEG preview; the full PNG always stays on disk.
  returnImage: envBool("PIXMITH_RETURN_IMAGE", true),

  // Declare an outputSchema on every tool and return structuredContent (status,
  // path, job_id, usage...) next to the text. Turn off for a client that
  // mishandles structured tool results.
  structuredOutput: envBool("PIXMITH_STRUCTURED_OUTPUT", true),

  // Codex keeps its own copy of every image under CODEX_HOME/generated_images.
  // "remove" deletes it once Pixmith's copy is saved; "keep" (default) leaves
  // Codex's folder alone, since the Codex app may show those files.
  // A Claude Desktop bundle's checkbox sends "true"/"false", which mean remove/keep.
  codexCopies:
    { true: "remove", false: "keep" }[readEnv("PIXMITH_CODEX_COPIES")?.toLowerCase()] ??
    envChoice("PIXMITH_CODEX_COPIES", ["keep", "remove"], "keep"),

  // Write <image>.json beside every PNG: the prompt, sizes, source and
  // reference images, Codex session and a SHA-256 of the image.
  writeMetadata: envBool("PIXMITH_METADATA", true),
  maxInlineBytes: envInt("PIXMITH_MAX_INLINE_BYTES", 680 * 1024),
};

/**
 * gpt-image-2 size constraints (from the imagegen skill): `auto`, or
 * WIDTHxHEIGHT where each edge is a multiple of 16, the longest edge is at most
 * 3840px, the long:short ratio is at most 3:1, and the pixel count lies between
 * 655,360 and 8,294,400.
 */
export const SIZE_LIMITS = Object.freeze({
  step: 16,
  maxEdge: 3840,
  maxRatio: 3,
  minPixels: 655_360,
  maxPixels: 8_294_400,
});

const SIZE_SHORTCUTS = Object.freeze({
  "1k": "1024x1024",
  "2k": "2048x2048",
  "4k": "3840x2160",
});

/**
 * Normalize a requested size into something the imagegen skill accepts.
 * Accepts: "auto", "1K"/"2K"/"4K" shortcuts, or explicit "WIDTHxHEIGHT".
 *
 * Returns { value, note, error }:
 *  - value: the string to feed Codex, or null when the request is invalid.
 *  - note:  explains any coercion (edges are rounded to a multiple of 16).
 *  - error: a human-readable reason when the size cannot be honoured. Callers
 *           should reject the request up front rather than run a generation
 *           that gpt-image-2 will refuse after a full agent session.
 */
export function normalizeSize(size) {
  if (size == null || String(size).trim() === "") {
    return { value: "1024x1024", note: "", error: null };
  }
  const s = String(size).trim().toLowerCase();

  if (s === "auto") return { value: "auto", note: "", error: null };
  if (SIZE_SHORTCUTS[s]) return { value: SIZE_SHORTCUTS[s], note: "", error: null };

  const m = s.match(/^(\d{2,4})\s*[x×*]\s*(\d{2,4})$/);
  if (!m) {
    return {
      value: null,
      note: "",
      error: `could not parse size "${size}". Use "auto", "1K"/"2K"/"4K", or "WIDTHxHEIGHT" (e.g. "1536x1024").`,
    };
  }

  const { step, maxEdge, maxRatio, minPixels, maxPixels } = SIZE_LIMITS;
  const reqW = Number(m[1]);
  const reqH = Number(m[2]);
  const w = Math.max(step, Math.round(reqW / step) * step);
  const h = Math.max(step, Math.round(reqH / step) * step);
  const note =
    w !== reqW || h !== reqH ? `rounded ${reqW}x${reqH} to ${w}x${h} (each edge must be a multiple of ${step})` : "";

  const problems = [];
  if (w > maxEdge || h > maxEdge) problems.push(`the longest edge may be at most ${maxEdge}px`);
  const ratio = Math.max(w, h) / Math.min(w, h);
  if (ratio > maxRatio) problems.push(`the aspect ratio may be at most ${maxRatio}:1 (got ${ratio.toFixed(2)}:1)`);
  const pixels = w * h;
  if (pixels < minPixels) {
    problems.push(
      `too few pixels (${pixels.toLocaleString("en-US")} < ${minPixels.toLocaleString("en-US")}; try 1024x1024 or larger)`,
    );
  }
  if (pixels > maxPixels) {
    problems.push(
      `too many pixels (${pixels.toLocaleString("en-US")} > ${maxPixels.toLocaleString("en-US")}; 3840x2160 is the largest)`,
    );
  }

  if (problems.length) {
    return {
      value: null,
      note,
      error: `size ${w}x${h} is not supported by gpt-image-2: ${problems.join("; ")}.`,
    };
  }
  return { value: `${w}x${h}`, note, error: null };
}
