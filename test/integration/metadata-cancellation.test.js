const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const { holdBody, verifyMetadataCancellation } = require(
  path.join(lumine.packages.resolvePackagePath("ide"), "spec", "helpers", "metadata-requests"),
);

describe("Ruby metadata request lifetime", () => {
  let server, controller;
  const version = "0.26.8",
    metadata = { version, sha: "a".repeat(64) };
  const response = (data) => ({ ok: true, json: async () => data });
  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-ruby");
    server = require("../../lib/server");
    controller = new AbortController();
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-ruby");
    await lumine.packages.deactivatePackage("ide");
  });

  verifyMetadataCancellation({
    packageName: "ide-ruby",
    lookup: (signal) => server.latestServerVersion({ signal }),
    reader: "json",
    body: metadata,
  });

  it("preserves current HTTP/network and digest validation errors", async (t) => {
    const fetch = t.mock.method(
      global,
      "fetch",
      globalThis.mockResult.async({ ok: false, status: 503 }),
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
    fetch.mock.mockImplementation(globalThis.mockResult.async(response({ version, sha: "bad" })));
    await assert.rejects(server.latestServerVersion({ signal: controller.signal }), {
      message: /invalid/,
    });
  });

  it("does not write staging or call transfers after gem metadata cancellation", async (t) => {
    const held = holdBody("json");
    t.mock.method(
      server,
      "resolveRuby",
      globalThis.mockResult.async({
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
    t.mock.method(global, "fetch", async () => held.response);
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
    await held.reading;
    controller.abort(new Error("cancelled gem metadata"));
    held.resolve(metadata);
    await assert.rejects(pending, { message: "cancelled gem metadata" });
    assert.equal(mkdir.mock.callCount(), 0);
    assert.equal(api.downloadFile.mock.callCount(), 0);
    assert.ok(
      !status.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["downloading"])),
    );
  });
});
