const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const fs = require("node:fs");

describe("Ruby metadata request lifetime", () => {
  let server, controller;
  const version = "0.26.8",
    metadata = { version, sha: "a".repeat(64) };
  const response = (data) => ({ ok: true, json: async () => data });
  function deferred() {
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-ruby");
    server = require("../../lib/server");
    controller = new AbortController();
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-ruby");
    await lumine.packages.deactivatePackage("ide");
  });
  it("does not fetch for an already cancelled API", async (t) => {
    const fetch = t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )(response(metadata)),
    );
    controller.abort(new Error("cancelled lookup"));
    await assert.rejects(server.latestServerVersion({ signal: controller.signal }), {
      message: "cancelled lookup",
    });
    assert.equal(fetch.mock.callCount(), 0);
  });
  it("rejects a fetch completing after cancellation", async (t) => {
    const held = deferred();
    t.mock.method(
      global,
      "fetch",
      (
        (value) => () =>
          value
      )(held.promise),
    );
    const pending = server.latestServerVersion({ signal: controller.signal });
    controller.abort(new Error("cancelled fetch"));
    held.resolve(response(metadata));
    await assert.rejects(pending, { message: "cancelled fetch" });
  });
  it("rejects a JSON body completing after cancellation", async (t) => {
    const held = deferred();
    let reading = false;
    t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )({
        ok: true,
        json() {
          reading = true;
          return held.promise;
        },
      }),
    );
    const pending = server.latestServerVersion({ signal: controller.signal });
    await conditionPromise(() => reading);
    controller.abort(new Error("cancelled body"));
    held.resolve(metadata);
    await assert.rejects(pending, { message: "cancelled body" });
  });
  it("keeps the 30-second deadline through body parsing", async (t) => {
    const timeout = new AbortController(),
      held = deferred();
    let reading = false;
    const deadline = t.mock.method(
      AbortSignal,
      "timeout",
      (
        (value) => () =>
          value
      )(timeout.signal),
    );
    t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )({
        ok: true,
        json() {
          reading = true;
          return held.promise;
        },
      }),
    );
    const pending = server.latestServerVersion({ signal: controller.signal });
    await conditionPromise(() => reading);
    timeout.abort(new Error("metadata deadline"));
    held.resolve(metadata);
    await assert.rejects(pending, { message: "metadata deadline" });
    assert.deepEqual(
      deadline.mock.calls.map((call) => call.arguments),
      [[30000]],
    );
  });
  it("preserves current HTTP/network and digest validation errors", async (t) => {
    const fetch = t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )({ ok: false, status: 503 }),
    );
    await assert.rejects(server.latestServerVersion({ signal: controller.signal }), {
      message: /HTTP 503/,
    });
    fetch.mock.mockImplementation(
      ((error) => async () => {
        throw error;
      })(new Error("network offline")),
    );
    await assert.rejects(server.latestServerVersion({ signal: controller.signal }), {
      message: "network offline",
    });
    fetch.mock.mockImplementation(
      (
        (value) => async () =>
          value
      )(response({ version, sha: "bad" })),
    );
    await assert.rejects(server.latestServerVersion({ signal: controller.signal }), {
      message: /invalid/,
    });
  });
  it("does not write staging or call transfers after gem metadata cancellation", async (t) => {
    const held = deferred();
    let reading = false;
    t.mock.method(
      server,
      "resolveRuby",
      (
        (value) => async () =>
          value
      )({
        data: {
          command: process.execPath,
          version: "3.3.0",
          gemPaths: [],
          bindir: "unused",
          abi: "3.3.0",
          platform: "fixture",
        },
      }),
    );
    t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )({
        ok: true,
        json() {
          reading = true;
          return held.promise;
        },
      }),
    );
    const mkdir = t.mock.method(fs.promises, "mkdir", async () => {});
    const status = mock.fn(() => {
      if (controller.signal.aborted) throw new Error("expired API invoked");
    });
    const api = {
      signal: controller.signal,
      resolver: {},
      setServerInstallationStatus: status,
      downloadFile: mock.fn(async () => {}),
    };
    const pending = server.installServer({
      version,
      api,
      storagePath: path.join(lumine.getConfigDirPath(), "unused-ruby-stage"),
    });
    await conditionPromise(() => reading);
    controller.abort(new Error("cancelled gem metadata"));
    held.resolve(metadata);
    await assert.rejects(pending, { message: "cancelled gem metadata" });
    assert.equal(mkdir.mock.callCount(), 0);
    assert.equal(api.downloadFile.mock.callCount(), 0);
    assert.ok(
      !status.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["downloading"])),
    );
  });
  for (const mode of ["caller cancellation", "adapter withdrawal"]) {
    it(`cancels real ManagedServers transport on ${mode}`, async (t) => {
      await lumine.packages.deactivatePackage("ide-ruby");
      const ide = (await lumine.packages.activatePackage("ide")).mainModule;
      await lumine.packages.activatePackage("ide-ruby");
      const managed = ide.ensureManagedServers(),
        held = deferred();
      let signal;
      t.mock.method(global, "fetch", (_url, options) => {
        signal = options.signal;
        return held.promise;
      });
      const pending = managed.latestVersion(managed.adapterFor("ide-ruby"), {
        force: true,
        signal: controller.signal,
      });
      await conditionPromise(() => signal);
      if (mode === "caller cancellation") controller.abort();
      else await lumine.packages.deactivatePackage("ide-ruby");
      await assert.rejects(pending);
      assert.equal(signal.aborted, true);
      held.resolve(response(metadata));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      assert.equal(managed.latest.has("ide-ruby"), false);
    });
  }
});
