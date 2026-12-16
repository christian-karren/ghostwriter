import assert from "node:assert/strict";
import test from "node:test";
import { scrubForFormat } from "../app/voice/_lib/styleGuard.ts";

test("email and post cleanup preserve link destinations while removing Markdown", () => {
  const source = "Use the **[reference](https://example.com/notes)** or [appendix](https://example.com/wiki/Notes_(2026)?tag=__draft__).";
  const plain = "Use the reference (https://example.com/notes) or appendix (https://example.com/wiki/Notes_(2026)?tag=__draft__).";
  assert.equal(scrubForFormat(source, "email"), plain);
  assert.equal(scrubForFormat(source, "tweet"), plain);
  assert.equal(scrubForFormat(source, "blog"), source);
});

test("plain-text links decode Markdown escapes without changing URL escapes", () => {
  const cases = [
    ["[guide](https://example.com/a\\(b\\)?tag=\\*draft\\*)", "guide (https://example.com/a(b)?tag=*draft*)"],
    ["[guide](https://example.com/a\\)b)", "guide (https://example.com/a)b)"],
    ["[guide](<https://example.com/a\\>b>)", "guide (https://example.com/a>b)"],
    ["[guide](https://example.com/a%28b%29?q=__draft__)", "guide (https://example.com/a%28b%29?q=__draft__)"],
    ["[guide](https://example.com/path\\ \"Guide\")", "guide (https://example.com/path\\)"],
    ["[guide](https://example.com/path\\ \"Reference guide\")", "guide (https://example.com/path\\)"],
    ["[guide](https://example.com/path\\\\ \"Reference guide\")", "guide (https://example.com/path\\)"],
  ];
  for (const [source, expected] of cases) {
    assert.equal(scrubForFormat(source, "email"), expected);
    assert.equal(scrubForFormat(source, "tweet"), expected);
    assert.equal(scrubForFormat(source, "blog"), source);
  }
});

test("link labels keep literal comparison signs after quote and heading cleanup", () => {
  const source = "[>99.9% uptime](https://example.com/status)";
  const expected = ">99.9% uptime (https://example.com/status)";
  for (const prefix of ["", "> ", "## "]) {
    assert.equal(scrubForFormat(prefix + source, "email"), expected);
    assert.equal(scrubForFormat(prefix + source, "tweet"), expected);
  }
});
