const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const childProcess = require("node:child_process");
const { resolveLiveRuntime } = require("../../spec/helpers/live-runtime");

describe("ide-ruby live test prerequisites", () => {
  it("does not probe or load a live server without explicit integration opt-in", async (t) => {
    const execute = t.mock.method(childProcess, "execFileSync", () => {});
    assert.equal(await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby" }), null);
    assert.equal(execute.mock.callCount(), 0);
  });

  it("does not treat a Ruby executable without language tools as a live environment", async (t) => {
    t.mock.method(childProcess, "execFileSync", () => {
      throw Object.assign(new Error("cannot load such file -- ruby-lsp"), { status: 20 });
    });
    assert.equal(
      await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
      null,
    );
    await assert.rejects(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", REQUIRE_RUBY_LSP: "1" }),
      { message: /CI requires Ruby, Bundler, Ruby LSP/ },
    );
  });

  it("requires a working Bundler command before starting the live fixtures", async (t) => {
    t.mock.method(childProcess, "execFileSync", (_command, args) => {
      if (args[0] === "-S")
        throw Object.assign(new Error("bundle command missing"), {
          status: 1,
          stderr: "ruby: No such file or directory -- bundle (LoadError)",
        });
      return JSON.stringify({ gemPaths: ["default-gems"], bindir: "ruby-bin" });
    });
    assert.equal(
      await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
      null,
    );
    await assert.rejects(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", REQUIRE_RUBY_MANAGED_INSTALL: "1" }),
      { message: /CI requires Ruby, Bundler, Ruby LSP/ },
    );
  });

  it("keeps required integration runs strict when Ruby is absent", async () => {
    assert.equal(await resolveLiveRuntime({ PATH: "" }), null);
    await assert.rejects(resolveLiveRuntime({ PATH: "", REQUIRE_RUBY_LSP: "1" }), {
      message: /CI requires Ruby, Bundler, Ruby LSP/,
    });
  });

  it("surfaces unexpected probe failures and timeouts instead of skipping live tests", async (t) => {
    const execute = t.mock.method(childProcess, "execFileSync", () => {});
    for (const error of [new Error("unexpected Ruby failure"), { code: "ETIMEDOUT" }]) {
      execute.mock.mockImplementation(() => {
        throw error;
      });
      await assert.rejects(
        resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
        (actual) => isDeepStrictEqual(actual, error),
      );
    }
    execute.mock.mockImplementation(() => "invalid JSON");
    await assert.rejects(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
      SyntaxError,
    );
  });

  it("checks Bundler in the same private gem environment used by the fixtures", async (t) => {
    const execute = t.mock.method(
      childProcess,
      "execFileSync",
      (
        (value) => () =>
          value
      )(JSON.stringify({ gemPaths: ["default-gems"], bindir: "ruby-bin" })),
    );
    assert.equal(
      await resolveLiveRuntime({
        RUBY_LSP_RUBY_PATH: "ruby",
        RUBY_LSP_GEM_HOME: "private-gems",
        REQUIRE_RUBY_LSP: "1",
      }),
      "ruby",
    );
    const options = execute.mock.calls[1].arguments[2];
    assert.equal(options.env.GEM_HOME, "private-gems");
    assert.deepEqual(options.env.GEM_PATH.split(require("node:path").delimiter), [
      "private-gems",
      "default-gems",
    ]);
  });
});
