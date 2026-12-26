const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");

describe("Ruby installation process retirement", () => {
  let server, directory, child, complete;
  beforeEach(async (t) => {
    await lumine.packages.deactivatePackage("ide-ruby");
    if (lumine.packages.isPackageLoaded("ide-ruby"))
      await lumine.packages.unloadPackage("ide-ruby");
    child = new EventEmitter();
    t.mock.method(childProcess, "execFile", (_command, _args, _options, callback) => {
      complete = callback;
      return child;
    });
    t.mock.method(
      global,
      "fetch",
      (
        (value) => async () =>
          value
      )({
        ok: true,
        json: async () => ({ version: "0.26.11", sha: "a".repeat(64) }),
      }),
    );
    await lumine.packages.activatePackage("ide-ruby");
    server = require("../../lib/server");
    t.mock.method(
      server,
      "resolveRuby",
      (
        (value) => async () =>
          value
      )({
        data: {
          command: "controlled-ruby",
          gemPaths: [],
          abi: "3.4.0",
          platform: "controlled-platform",
          version: "3.4.1",
        },
      }),
    );
    directory = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "ruby-install-close-")),
    );
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-ruby");
    const relative = path.relative(fs.realpathSync.native(os.tmpdir()), directory);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      throw new Error("Unsafe Ruby fixture cleanup");
    await fs.promises.rm(directory, { recursive: true, force: true });
  });
  function task(signal) {
    return {
      storagePath: directory,
      signal,
      api: {
        signal,
        resolver: {},
        setServerInstallationStatus() {},
        downloadFile: async (_url, target) =>
          fs.promises.writeFile(target, "Controlled gem payload"),
      },
    };
  }
  it("keeps the staging operation pending until a cancelled gem process closes", async () => {
    const controller = new AbortController();
    const reason = new Error("Ruby installation cancelled");
    let settled = false;
    const pending = server.installServer(task(controller.signal));
    const observed = pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await conditionPromise(() => childProcess.execFile.mock.callCount() > 0);
    controller.abort(reason);
    complete(reason, "", "");
    try {
      await new Promise(setImmediate);
      assert.equal(settled, false);
      assert.equal(fs.existsSync(path.join(directory, "ruby-lsp-0.26.11.gem")), true);
    } finally {
      child.emit("close", null, "SIGTERM");
      await observed;
    }
    await assert.rejects(pending, (error) => isDeepStrictEqual(error, reason));
  });
  it("publishes the current ABI record and retires the gem archive after a successful process", async () => {
    const pending = server.installServer(task(new AbortController().signal));
    await conditionPromise(() => childProcess.execFile.mock.callCount() > 0);
    complete(null, "", "");
    child.emit("close", 0, null);
    assert.deepEqual(await pending, { version: "0.26.11", module: path.join("bin", "ruby-lsp") });
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(directory, "ruby-runtime.json"), "utf8")),
      {
        abi: "3.4.0",
        platform: "controlled-platform",
        version: "3.4.1",
      },
    );
    assert.equal(fs.existsSync(path.join(directory, "ruby-lsp-0.26.11.gem")), false);
  });
});
