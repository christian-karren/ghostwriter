import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import {
  appendStarleeContext, CONTEXT_LIMIT, formatStarleeArticleContext, starleeContextName,
} from "../app/voice/_lib/starleeContext.mjs";
import { createProxy } from "../server/proxy.mjs";
import { createStarleeMcpClient } from "../server/starleeMcp.mjs";

const hit = {
  id: "a", title: "Transit notes", url: "https://example.test/transit", site: "Example",
  author: "A. Writer", captured_at: "2026-10-02T18:00:00Z", snippet: "Trains.",
};
const body = "The train runs at noon.\n\nA later paragraph.";
const save = {
  id: "a", title: hit.title, url: hit.url, site: hit.site, author: hit.author,
  savedAt: hit.captured_at, summary: hit.snippet,
};
const { summary, ...metadata } = save;
const article = { ...metadata, text: body };
const nodeStub = `
  import { createInterface } from "node:readline";
  import assert from "node:assert/strict";
  const mode = process.argv[1];
  const hit = ${JSON.stringify(hit)};
  const body = ${JSON.stringify(body)};
  const cloudHit = { ...hit, canonical_url: hit.url, url: undefined, summary: hit.snippet };
  let initialized = false;
  for await (const line of createInterface({input: process.stdin})) {
    const {id, method, params, jsonrpc} = JSON.parse(line);
    assert.equal(jsonrpc, "2.0");
    const reply = (payload) => console.log(JSON.stringify({jsonrpc, id, ...payload}));
    const result = (value) => reply({result:{content:[{type:"text",text:JSON.stringify(value)}]}});
    if (method === "initialize") {
      if (mode === "hang") continue;
      if (mode === "exit") process.exit(0);
      assert.equal(params.protocolVersion, "2025-11-25");
      initialized = true;
      reply({result:{serverInfo:{name:mode === "cloud" ? "starlee-cloud" : "starlee"}}});
      continue;
    }
    assert.ok(initialized);
    assert.equal(method, "tools/call");
    const {name, arguments: args} = params;
    switch (name) {
      case "recent":
        assert.equal(args.k, mode === "empty" ? 20 : 2);
        result(mode === "cloud" ? {result:"ready",items:[cloudHit]} : mode === "empty" ? [] : [hit]);
        break;
      case "timeline":
      case "enumerate": {
        assert.equal(name, mode === "cloud" ? "enumerate" : "timeline");
        if (name === "timeline") {
          assert.equal(args.date_field, "captured");
          assert.equal(args.k, 2);
        }
        const from = args.start_date ?? args.captured_from;
        const to = args.end_date ?? args.captured_to;
        assert.match(from, /^\\d{4}-\\d{2}-\\d{2}$/);
        assert.match(to, /^\\d{4}-\\d{2}-\\d{2}$/);
        const span = (Date.parse(to) - Date.parse(from)) / 86400000;
        if (name === "timeline") {
          assert.equal(span, 2);
          result([hit]);
        } else {
          assert.ok(span >= 2 && span <= 3);
          result({items:[{...cloudHit,captured_at:new Date().toISOString()}, cloudHit]});
        }
        break;
      }
      case "get":
        if (args.id === "unavailable") reply({error:{code:-32000,message:"Open the signed-in Starlee.app."}});
        else if (args.id === "missing") result(null);
        else if (args.id === "empty") result({item:{...cloudHit,body:""}});
        else if (args.id === "tool-error") reply({result:{isError:true,content:[{type:"text",text:"Could not read save."}]}});
        else if (args.id === "invalid") reply({result:{content:[{type:"text",text:"bad JSON"}]}});
        else {
          assert.equal(args.id, "a");
          result(mode === "cloud" ? {result:"ready",item:{...cloudHit,body}} : {source:"own",record:{metadata:hit,body}});
        }
        break;
      default: assert.fail(name);
    }
  }
`;
const stub = (mode, timeoutMs) => createStarleeMcpClient({
  command: process.execPath, args: JSON.stringify(["--input-type=module", "-e", nodeStub, mode]), timeoutMs,
});

test("stdio client reads the current Starlee local and signed-in cloud MCP shapes", async () => {
  await Promise.all(["local", "cloud"].map(async (mode) => {
    const client = stub(mode);
    assert.deepEqual(await client.listRecent({ limit: 2 }), { items: [save] });
    const { items } = await client.listRecent({ days: 3, limit: 2 });
    if (mode === "cloud") {
      assert.equal(items.length, 1);
      assert.ok(Date.now() - Date.parse(items[0].savedAt) < 10_000);
      assert.deepEqual({ ...items[0], savedAt: save.savedAt }, save);
    } else {
      assert.deepEqual(items, [save]);
    }
    assert.deepEqual(await client.getArticle("a"), article);
  }));
  assert.deepEqual(await stub("empty").listRecent(), { items: [] });
});

test("stdio client distinguishes missing saves, no text, bad responses and offline Starlee", async () => {
  const client = stub("local");
  await Promise.all([
    assert.rejects(client.getArticle("unavailable"), /Open the signed-in Starlee/),
    assert.rejects(client.getArticle("missing"), /could not be found/),
    assert.rejects(client.getArticle("empty"), /no saved text/),
    assert.rejects(client.getArticle("tool-error"), /Could not read save/),
    assert.rejects(client.getArticle("invalid"), /unreadable response/),
    assert.rejects(stub("exit").listRecent(), /stopped responding/),
    assert.rejects(stub("hang", 100).listRecent(), /timed out/),
    assert.rejects(createStarleeMcpClient({ command: "/nonexistent/starlee", args: "mcp --read-only" }).listRecent(), /Could not start Starlee/),
    assert.rejects(createStarleeMcpClient({ args: "[null]" }).listRecent(), /STARLEE_MCP_ARGS/),
  ]);
});

test("local proxy validates Starlee requests and serves them without drafting charges", async (t) => {
  const proxy = createProxy({
    budget: { reserve: () => assert.fail("Starlee must not charge budget") },
    generate: () => assert.fail("Starlee must not call OpenAI"),
    starlee: {
      listRecent: async ({ days, limit }) => {
        assert.equal(limit, days ? 2 : undefined);
        return { items: days ? [save] : [] };
      },
      getArticle: async (id) => {
        if (id === "a") return article;
        throw new Error("Open Starlee and retry.");
      },
    },
  });
  proxy.listen(0, "127.0.0.1");
  t.after(() => proxy.close());
  await once(proxy, "listening");
  const post = (route, payload, header = {}, method = "POST") => fetch(
    `http://127.0.0.1:${proxy.address().port}/starlee/${route}`,
    { method, headers: { "Content-Type": "application/json", Origin: "http://localhost:3000", ...header }, body: payload === undefined ? undefined : JSON.stringify(payload) },
  );
  const recent = await post("recent", { days: 3, limit: 2 });
  assert.equal(recent.status, 200);
  assert.equal(recent.headers.get("cache-control"), "no-store");
  assert.equal(recent.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.deepEqual(await recent.json(), { items: [save] });
  assert.deepEqual(await (await post("recent", {})).json(), { items: [] });
  assert.deepEqual(await (await post("article", { id: " a " })).json(), article);
  const unavailable = await post("article", { id: "unavailable" });
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { error: "Open Starlee and retry." });
  assert.equal((await post("article", { id: 4 })).status, 400);
  assert.equal((await post("recent", { days: -1 })).status, 400);
  assert.equal((await post("recent", {}, { Origin: "https://untrusted.test" })).status, 403);
  assert.equal((await post("recent", {}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post("recent", undefined, {}, "OPTIONS")).status, 204);
});

test("article attachments are named, formatted, deduplicated and kept within the shared context cap", () => {
  assert.equal(starleeContextName(article), "Starlee: Transit notes");
  assert.equal(formatStarleeArticleContext(article),
    `# Transit notes\n\nBy A. Writer · Example · Saved 2026-10-02 · https://example.test/transit\n\n${body}`);
  const sparse = { title: " ", site: null, author: null, savedAt: null, url: null, text: "  " };
  assert.equal(formatStarleeArticleContext(sparse), "# Untitled article");
  assert.deepEqual(appendStarleeContext([], []), []);
  const attachments = appendStarleeContext([], [article, article]);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].id, "starlee:a");
  assert.deepEqual(appendStarleeContext(attachments, [article]), attachments);
  const existing = [{ id: "file", name: "Report", text: "x".repeat(CONTEXT_LIMIT) }];
  assert.throws(() => appendStarleeContext(existing, [article]), /80,000/);
  assert.equal(existing.length, 1);
  assert.throws(() => appendStarleeContext([], [{ ...article, text: "" }]), /no saved text/);
});
