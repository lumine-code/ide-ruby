const { describe, beforeEach, mock, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { resolutionContext, findOnPath } = require("../../spec/helpers/server-resolution");
const fs = require("node:fs");
const path = require("node:path");
const { createProject, removeProject } = require("../../spec/helpers/project");

describe("ide-ruby adapter registration and configuration", () => {
  let main, adapter, registration, cleanup;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("ide-ruby")).mainModule;
    cleanup = mock.fn();
    registration = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose: cleanup };
      },
      reportMissingServer() {},
    });
  });
  afterEach(async () => {
    registration.dispose();
    for (const key of ["rubyPath", "serverPath", "formatter", "linters", "inlayHints"])
      lumine.config.unset(`ide-ruby.${key}`);
    await lumine.packages.deactivatePackage("ide-ruby");
  });
  it("returns the service's disposable and registers one project-root Ruby adapter", () => {
    assert.equal(adapter.id, "ide-ruby");
    assert.deepEqual(adapter.grammarScopes, ["source.ruby"]);
    assert.equal(adapter.languageId, "ruby");
    assert.equal(adapter.sessionScope, "project-root");
    registration.dispose();
    assert.notEqual(cleanup.mock.callCount(), 0);
  });
  it("matches Ruby LSP defaults and suppresses unsupported editor-command lenses", () => {
    const options = adapter.getInitializationOptions();
    assert.equal(options.formatter, "auto");
    assert.equal(options.linters, undefined);
    assert.deepEqual(options.featuresConfiguration.inlayHint, {
      implicitRescue: false,
      implicitHashValue: false,
    });
    assert.equal(options.enabledFeatures.codeLens, false);
    assert.deepEqual(
      adapter.transformServerCapabilities({ codeLensProvider: {}, hoverProvider: true }),
      { codeLensProvider: false, hoverProvider: true },
    );
    const features = require("../../package.json").configSchema.features.properties;
    assert.equal(features.codeLens, undefined);
    assert.equal(features.callHierarchy, undefined);
  });
  it("reads formatter, linter and inlay options at restart preparation time", () => {
    lumine.config.set("ide-ruby.formatter", "syntax_tree");
    lumine.config.set("ide-ruby.linters", ["rubocop_internal"]);
    lumine.config.set("ide-ruby.inlayHints.implicitRescue", true);
    const options = adapter.getInitializationOptions();
    assert.equal(options.formatter, "syntax_tree");
    assert.deepEqual(options.linters, ["rubocop_internal"]);
    assert.equal(options.featuresConfiguration.inlayHint.implicitRescue, true);
  });
  it("reports a missing server through the hub", async (t) => {
    const server = require("../../lib/server"),
      reportMissingServer = mock.fn();
    t.mock.method(server, "resolveServer", async () => null);
    const disposable = main.consumeIde({
      registerAdapter(value) {
        adapter = value;
        return { dispose() {} };
      },
      reportMissingServer,
    });
    assert.equal(await adapter.resolveServer({ rootPath: process.cwd() }), null);
    assert.notEqual(reportMissingServer.mock.callCount(), 0);
    disposable.dispose();
  });
  it("provides a manifest-named tip describing the project bundle", () => {
    const provider = main.provideBackgroundTips();
    assert.equal(provider.packageName, "ide-ruby");
    assert.equal(provider.tips.length, 1);
    assert.ok(provider.tips[0].includes("Gemfile.lock"));
  });
});

describe("ide-ruby runtime and gem environment", () => {
  let fixture, server;
  beforeEach(async () => {
    fixture = createProject();
    await lumine.packages.activatePackage("ide-ruby");
    server = require("../../lib/server");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("ide-ruby");
    removeProject(fixture.rootPath);
  });
  it("skips directories on PATH", async () => {
    fs.mkdirSync(path.join(fixture.rootPath, "ruby"));
    assert.equal(await findOnPath("ruby", { PATH: fixture.rootPath }), null);
  });
  it("rejects invalid explicit paths", async () => {
    await assert.rejects(server.resolveRuby(resolutionContext({}), fixture.rootPath), {
      message: /file/,
    });
    await assert.rejects(
      server.resolveRuby(resolutionContext({}), path.join(fixture.rootPath, "missing")),
    );
  });
  it("tries later Ruby runtimes after a discovered runtime fails its project validation", async (t) => {
    const folders = ["old-ruby", "project-ruby"].map((name) => path.join(fixture.rootPath, name));
    const native = process.platform === "win32" ? "ruby.exe" : "ruby";
    for (const folder of folders) {
      fs.mkdirSync(folder);
      fs.copyFileSync(process.execPath, path.join(folder, native));
      fs.chmodSync(path.join(folder, native), 0o755);
    }
    t.mock.method(server, "probeRuby", async (command) => {
      if (command.startsWith(folders[0])) throw new Error("Project requires Ruby 3.4");
      return { command, version: "3.4.11" };
    });
    const env = { PATH: folders.join(path.delimiter) };
    const context = resolutionContext({ rootPath: fixture.rootPath });
    assert.equal((await server.resolveRuby(context, "", env)).path, path.join(folders[1], native));
    await assert.rejects(server.resolveRuby(context, path.join(folders[0], native)), {
      message: /Project requires Ruby/,
    });
  });
  it("prepends private gems and runtime bins while preserving all dependency paths", () => {
    const env = {
        PATH: "project-bin",
        GEM_PATH: "project-gems",
        GEM_HOME: "user-gems",
        BUNDLE_PATH: "vendor/bundle",
      },
      snapshot = { ...env };
    const overrides = server.gemEnvironment(
      { bindir: "ruby-bin", gemPaths: ["user-gems", "default-gems"] },
      "managed",
      env,
    );
    assert.equal(overrides.GEM_HOME, "managed");
    assert.deepEqual(overrides.GEM_PATH.split(path.delimiter), [
      "managed",
      "project-gems",
      "user-gems",
      "default-gems",
    ]);
    assert.deepEqual(overrides.PATH.split(path.delimiter), [
      "ruby-bin",
      path.join("managed", "bin"),
      "project-bin",
    ]);
    assert.deepEqual(env, snapshot);
    assert.equal(overrides.BUNDLE_PATH, undefined);
  });
  it("retains user gem environment when using an explicit or discovered server", () => {
    assert.deepEqual(
      server.gemEnvironment({ bindir: "ruby-bin", gemPaths: ["user-gems"] }, "", { PATH: "bin" }),
      { PATH: `ruby-bin${path.delimiter}bin` },
    );
  });
  it("returns no launch when Ruby is missing", async (t) => {
    t.mock.method(server, "resolveRuby", async () => null);
    assert.equal(
      await server.resolveServer(resolutionContext({ rootPath: fixture.rootPath }), {}),
      null,
    );
  });
  if (process.env.RUBY_LSP_RUBY_PATH)
    it(
      "validates the real runtime against a numeric project Ruby version",
      { timeout: 30000 },
      async () => {
        const ruby =
          (
            await server.resolveRuby(
              resolutionContext({ rootPath: fixture.rootPath }),
              process.env.RUBY_LSP_RUBY_PATH,
            )
          )?.data ?? null;
        assert.match(ruby.version, /^\d+\.\d+\.\d+/);
        fs.writeFileSync(path.join(fixture.rootPath, ".ruby-version"), ruby.version);
        assert.equal(
          (
            (
              await server.resolveRuby(
                resolutionContext({ rootPath: fixture.rootPath }),
                process.env.RUBY_LSP_RUBY_PATH,
              )
            )?.data ?? null
          ).abi,
          ruby.abi,
        );
        fs.writeFileSync(path.join(fixture.rootPath, ".ruby-version"), "99.0.0");
        await assert.rejects(
          server.resolveRuby(
            resolutionContext({ rootPath: fixture.rootPath }),
            process.env.RUBY_LSP_RUBY_PATH,
          ),
          { message: /project requires Ruby 99/ },
        );
      },
    );
  it("refuses native gems built for a different Ruby ABI", async (t) => {
    const gemHome = path.join(fixture.rootPath, "managed");
    fs.mkdirSync(path.join(gemHome, "bin"), { recursive: true });
    fs.writeFileSync(path.join(gemHome, "bin", "ruby-lsp"), "# managed script\n");
    fs.writeFileSync(
      path.join(gemHome, "ruby-runtime.json"),
      JSON.stringify({ abi: "3.3.0", platform: "x64-mingw-ucrt" }),
    );
    t.mock.method(
      server,
      "resolveRuby",
      (
        (value) => async () =>
          value
      )({
        path: process.execPath,
        kind: "executable",
        data: {
          command: process.execPath,
          abi: "3.4.0",
          platform: "x64-mingw-ucrt",
          version: "3.4.11",
        },
      }),
    );
    await assert.rejects(
      server.resolveServer(
        resolutionContext({
          rootPath: fixture.rootPath,
          managedServer: { modulePath: path.join(gemHome, "bin", "ruby-lsp") },
        }),
        {},
      ),
      { message: /Reinstall/ },
    );
  });
  it("uses an explicit script without reading a corrupt managed installation", async (t) => {
    const script = path.join(fixture.rootPath, "ruby-lsp");
    fs.writeFileSync(script, "# configured Ruby script\n");
    const getManagedServer = mock.fn(() => {
      throw new Error("Corrupt managed record");
    });
    const resolver = resolutionContext().resolver;
    const select = resolver.select;
    t.mock.method(resolver, "select", async (options) => {
      const selected = await select(options);
      assert.equal(selected.source, "configured");
      assert.equal(selected.data.gemHome, "");
      throw new Error("Selected configured script");
    });
    t.mock.method(
      server,
      "resolveRuby",
      (
        (value) => async () =>
          value
      )({
        path: process.execPath,
        kind: "executable",
        data: {},
      }),
    );
    const context = resolutionContext({ ...fixture, getManagedServer, resolver });
    await assert.rejects(server.resolveServer(context, { serverPath: script }), {
      message: "Selected configured script",
    });
    assert.equal(getManagedServer.mock.callCount(), 0);
    await assert.rejects(server.resolveServer(context), { message: "Corrupt managed record" });
  });
});
