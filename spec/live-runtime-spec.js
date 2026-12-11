const childProcess = require("node:child_process");
const { resolveLiveRuntime } = require("./helpers/live-runtime");

describe("ide-ruby live test prerequisites", () => {
  it("does not probe or load a live server without explicit integration opt-in", async () => {
    const execute = spyOn(childProcess, "execFileSync");
    expect(await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby" })).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it("does not treat a Ruby executable without language tools as a live environment", async () => {
    spyOn(childProcess, "execFileSync").and.callFake(() => {
      throw Object.assign(new Error("cannot load such file -- ruby-lsp"), { status: 20 });
    });
    expect(
      await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
    ).toBeNull();
    await expectAsync(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", REQUIRE_RUBY_LSP: "1" }),
    ).toBeRejectedWithError(/CI requires Ruby, Bundler, Ruby LSP/);
  });

  it("requires a working Bundler command before starting the live fixtures", async () => {
    spyOn(childProcess, "execFileSync").and.callFake((_command, args) => {
      if (args[0] === "-S")
        throw Object.assign(new Error("bundle command missing"), {
          status: 1,
          stderr: "ruby: No such file or directory -- bundle (LoadError)",
        });
      return JSON.stringify({ gemPaths: ["default-gems"], bindir: "ruby-bin" });
    });
    expect(
      await resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
    ).toBeNull();
    await expectAsync(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", REQUIRE_RUBY_MANAGED_INSTALL: "1" }),
    ).toBeRejectedWithError(/CI requires Ruby, Bundler, Ruby LSP/);
  });

  it("keeps required integration runs strict when Ruby is absent", async () => {
    expect(await resolveLiveRuntime({ PATH: "" })).toBeNull();
    await expectAsync(
      resolveLiveRuntime({ PATH: "", REQUIRE_RUBY_LSP: "1" }),
    ).toBeRejectedWithError(/CI requires Ruby, Bundler, Ruby LSP/);
  });

  it("surfaces unexpected probe failures and timeouts instead of skipping live tests", async () => {
    const execute = spyOn(childProcess, "execFileSync");
    for (const error of [new Error("unexpected Ruby failure"), { code: "ETIMEDOUT" }]) {
      execute.and.callFake(() => {
        throw error;
      });
      await expectAsync(
        resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
      ).toBeRejectedWith(error);
    }
    execute.and.returnValue("invalid JSON");
    await expectAsync(
      resolveLiveRuntime({ RUBY_LSP_RUBY_PATH: "ruby", LUMINE_TEST_LIVE_RUBY: "true" }),
    ).toBeRejectedWithError(SyntaxError);
  });

  it("checks Bundler in the same private gem environment used by the fixtures", async () => {
    const execute = spyOn(childProcess, "execFileSync").and.returnValue(
      JSON.stringify({ gemPaths: ["default-gems"], bindir: "ruby-bin" }),
    );
    expect(
      await resolveLiveRuntime({
        RUBY_LSP_RUBY_PATH: "ruby",
        RUBY_LSP_GEM_HOME: "private-gems",
        REQUIRE_RUBY_LSP: "1",
      }),
    ).toBe("ruby");
    const options = execute.calls.argsFor(1)[2];
    expect(options.env.GEM_HOME).toBe("private-gems");
    expect(options.env.GEM_PATH.split(require("node:path").delimiter)).toEqual([
      "private-gems",
      "default-gems",
    ]);
  });
});
