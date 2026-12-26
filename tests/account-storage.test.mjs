import test from "node:test";
import assert from "node:assert/strict";
import { accountStorage, setAccountScope } from "../app/voice/_lib/accountStorage.mjs";

test("a signed-in account never sees webview data saved before or by another account", () => {
  const values = new Map([["gw.studio.v1", "earlier drafts"]]);
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  try {
    setAccountScope("1");
    assert.equal(accountStorage.getItem("gw.studio.v1"), null);
    accountStorage.setItem("gw.studio.v1", "first");
    setAccountScope("2");
    assert.equal(accountStorage.getItem("gw.studio.v1"), null);
    accountStorage.removeItem("gw.studio.v1");
    assert.equal(values.get("gw.studio.v1"), "earlier drafts");
    assert.equal(values.get("gw.studio.v1:1"), "first");
    setAccountScope("");
    assert.equal(accountStorage.getItem("gw.studio.v1"), "earlier drafts");
  } finally {
    setAccountScope("");
    delete globalThis.localStorage;
  }
});
