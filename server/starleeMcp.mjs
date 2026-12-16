import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const MAC_COMMANDS = [
  "/Applications/Starlee.app/Contents/Resources/starlee",
  "/Applications/Starlee.app/Contents/MacOS/starlee",
];
const UNAVAILABLE = "Could not start Starlee. Install Starlee or set STARLEE_MCP_COMMAND, then retry.";
const DISCONNECTED = "Starlee stopped responding. Open Starlee and sign in, then retry.";
const INVALID = "Starlee returned an unreadable response.";

function start(command, args) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    child.once("spawn", () => resolve(child));
    child.once("error", reject);
  });
}

function dateLabel(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

function fields(item) {
  if (typeof item?.id !== "string" || !item.id) throw new Error(INVALID);
  return {
    id: item.id,
    title: asString(item.title) || "Untitled article",
    url: asString(item.url) ?? asString(item.canonical_url),
    site: asString(item.site),
    author: asString(item.author),
    savedAt: asString(item.captured_at) ?? asString(item.saved_at),
  };
}

function asString(value) {
  return typeof value === "string" ? value : null;
}

function toolValue(result) {
  const text = Array.isArray(result?.content)
    ? asString(result.content.find((entry) => entry?.type === "text")?.text) : null;
  if (result?.isError) throw new Error(text || "Starlee could not complete this request.");
  if (result?.structuredContent !== undefined) return result.structuredContent;
  try {
    if (text === null) throw new Error();
    return JSON.parse(text);
  } catch {
    throw new Error(INVALID);
  }
}

export function createStarleeMcpClient({
  command = process.env.STARLEE_MCP_COMMAND,
  args = process.env.STARLEE_MCP_ARGS,
  timeoutMs = 15_000,
} = {}) {
  async function withMcp(run) {
    let argv;
    try {
      const value = typeof args === "string" ? args.trim() : args;
      argv = !value ? ["mcp", "--cloud-read-only"] : typeof value !== "string" ? value
        : value.startsWith("[") ? JSON.parse(value) : value.split(/\s+/);
      if (!Array.isArray(argv) || !argv.every((arg) => typeof arg === "string")) throw new Error();
    } catch {
      throw new Error("Set STARLEE_MCP_ARGS to a JSON array of strings or space-separated arguments.");
    }
    let child;
    try {
      child = await start(command || "starlee", argv);
    } catch (error) {
      if (!command && process.platform === "darwin" && error.code === "ENOENT") {
        for (const candidate of MAC_COMMANDS) {
          child = await start(candidate, argv).catch(() => null);
          if (child) break;
        }
      }
      if (!child) throw new Error(UNAVAILABLE);
    }
    const lines = createInterface({ input: child.stdout });
    let closed = false;
    lines.once("close", () => { closed = true; });
    lines.on("error", () => lines.close());
    let nextId = 0;
    const deadline = Date.now() + timeoutMs;
    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const finish = (error, value) => {
        clearTimeout(timer);
        lines.off("line", receive);
        lines.off("close", disconnected);
        if (error) reject(error);
        else resolve(value);
      };
      const disconnected = () => finish(new Error(DISCONNECTED));
      const receive = (line) => {
        if (!line.trim()) return;
        let response;
        try { response = JSON.parse(line); } catch { finish(new Error(INVALID)); return; }
        if (response?.id !== id) return;
        if (response.jsonrpc !== "2.0") return finish(new Error(INVALID));
        if (response.error) return finish(new Error(asString(response.error.message) || "Starlee could not complete this request."));
        if (!Object.hasOwn(response, "result")) return finish(new Error(INVALID));
        finish(null, response.result);
      };
      const timer = setTimeout(() => finish(new Error("Starlee timed out. Make sure Starlee is open, then retry.")), Math.max(0, deadline - Date.now()));
      lines.on("line", receive);
      lines.once("close", disconnected);
      if (closed || child.exitCode !== null) return disconnected();
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    child.stdin.on("error", () => lines.close());
    try {
      const info = await rpc("initialize", {
        protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "ghostwriter", version: "1" },
      });
      return await run(
        async (name, args) => toolValue(await rpc("tools/call", { name, arguments: args })),
        info?.serverInfo?.name === "starlee-cloud",
      );
    } finally {
      lines.close();
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill("SIGKILL");
    }
  }

  return {
    async listRecent({ days, limit = 20 } = {}) {
      return withMcp(async (call, cloud) => {
        let result;
        if (days === undefined) {
          result = await call("recent", { k: limit });
        } else {
          const today = new Date();
          const start = new Date(today);
          start.setDate(start.getDate() - days + 1);
          if (cloud) {
            start.setHours(0, 0, 0, 0);
            const end = new Date(today);
            end.setHours(23, 59, 59, 999);
            result = await call("enumerate", {
              captured_from: start.toISOString().slice(0, 10),
              captured_to: end.toISOString().slice(0, 10),
            });
            if (Array.isArray(result?.items)) {
              result = result.items.filter(({ captured_at }) => {
                const captured = Date.parse(captured_at);
                return captured >= start.getTime() && captured <= end.getTime();
              });
            }
          } else {
            result = await call("timeline", {
              start_date: dateLabel(start), end_date: dateLabel(today), date_field: "captured", k: limit,
            });
          }
        }
        const items = Array.isArray(result) ? result : result?.items;
        if (!Array.isArray(items)) throw new Error(INVALID);
        return { items: items.slice(0, limit).map((item) => ({
          ...fields(item), summary: asString(item.summary) ?? asString(item.snippet),
        })) };
      });
    },
    async getArticle(id) {
      return withMcp(async (call) => {
        const result = await call("get", { id });
        const record = result?.record ?? result?.item;
        if (!record) throw new Error("That Starlee article could not be found.");
        if (typeof record.body !== "string" || !record.body.trim()) throw new Error("That Starlee article has no saved text.");
        return { ...fields(record.metadata ?? record), text: record.body };
      });
    },
  };
}
