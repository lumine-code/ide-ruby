const { describe, before, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { resolveLiveRuntime } = require("../../spec/helpers/live-runtime");
const { LiveLspClient } = require("../../spec/helpers/live-lsp-client");
const {
  createProject,
  prepareProject,
  removeProject,
  position,
} = require("../../spec/helpers/project");
const {
  exerciseIntelligence,
  exerciseDiagnosticEdits,
  exerciseUnicodeRename,
} = require("../../spec/helpers/exercise-server");
describe("ide-ruby real Ruby LSP protocol", () => {
  let runtime, fixture, client, registration;
  before(
    async () => {
      runtime = await resolveLiveRuntime();
    },
    { timeout: 45000 },
  );
  beforeEach(
    async () => {
      if (!runtime) return;

      fixture = createProject();
      const main = (await lumine.packages.activatePackage("ide-ruby")).mainModule;
      lumine.config.set("ide-ruby.rubyPath", runtime);
      if (process.env.RUBY_LSP_SERVER_PATH)
        lumine.config.set("ide-ruby.serverPath", process.env.RUBY_LSP_SERVER_PATH);
      lumine.config.set("ide-ruby.inlayHints", { implicitRescue: true, implicitHashValue: true });
      await prepareProject(fixture, runtime, process.env.RUBY_LSP_GEM_HOME);
      registration = main.consumeIde({
        registerAdapter(adapter) {
          client = new LiveLspClient(adapter, fixture.rootPath);
          return { dispose() {} };
        },
        reportMissingServer() {
          throw new Error("Real Ruby LSP missing");
        },
      });
      const result = await client.start();
      if (process.env.RUBY_LSP_VERSION)
        assert.equal(result.serverInfo.version, process.env.RUBY_LSP_VERSION);
      assert.equal(result.capabilities.codeLensProvider, undefined);
      assert.equal(result.capabilities.callHierarchyProvider, undefined);
    },
    { timeout: 180000 },
  );
  afterEach(
    async () => {
      if (!fixture) return;
      await client?.stop();
      registration?.dispose();
      for (const key of ["rubyPath", "serverPath", "inlayHints"])
        lumine.config.unset(`ide-ruby.${key}`);
      await lumine.packages.deactivatePackage("ide-ruby");
      removeProject(fixture.rootPath);
    },
    { timeout: 30000 },
  );
  it(
    "serves real language features and indexes a project-local bundled gem",
    { timeout: 90000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      const covered = await exerciseIntelligence(client, fixture);
      assert.ok(covered.includes("project bundle dependency indexing"));
      assert.ok(covered.includes("supertypes"));
    },
  );
  it(
    "updates syntax and RuboCop diagnostics and applies a resolved fix",
    { timeout: 90000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      assert.ok(
        (await exerciseDiagnosticEdits(client, fixture)).includes("diagnostics after edits"),
      );
    },
  );
  it(
    "uses UTF-16 positions for constant references and rename after emoji",
    { timeout: 90000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      const covered = await exerciseUnicodeRename(client, fixture);
      assert.ok(covered.includes("UTF-16 rename edits"));
      assert.ok(covered.includes("unchanged ASCII ranges"));
      assert.ok(covered.includes("closed-file UTF-16 references and edits"));
    },
  );
  it(
    "leaves Prism byte columns unchanged when a separate client negotiates UTF-8",
    { timeout: 90000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      await client.stop();
      client.positionEncodings = ["utf-8"];
      const result = await client.start();
      assert.equal(result.capabilities.positionEncoding, "utf-8");
      client.open(fixture.uri, "ruby", fixture.text);
      await client.waitFor(
        async () => (await client.request("workspace/symbol", { query: "Calculator" })).length > 1,
        "UTF-8 Ruby indexing",
      );
      const start = position(fixture.text, "Calculator.add(4, 5)");
      const line = fixture.text.split("\n")[start.line];
      const character = Buffer.byteLength(line.slice(0, start.character), "utf8");
      const prepared = await client.request("textDocument/prepareRename", {
        textDocument: { uri: fixture.uri },
        position: { line: start.line, character: character + 1 },
      });
      assert.equal(prepared.start.character, character);
      assert.equal(prepared.end.character, character + 10);
    },
  );
  it(
    "installs verified gems into fresh staging and launches the actual managed copy",
    {
      timeout: 600000,
      skip:
        !process.env.REQUIRE_RUBY_MANAGED_INSTALL &&
        process.env.LUMINE_TEST_MANAGED_INSTALL !== "1" &&
        "Set LUMINE_TEST_MANAGED_INSTALL=1 to download and install the Ruby LSP gems.",
    },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      await client.stop();
      const managed = createProject();
      try {
        await lumine.packages.activatePackage("ide");
        const service = lumine.packages.getActivePackage("ide").mainModule.provideIde();
        await service.uninstallServer("ide-ruby");
        const installed = await service.installServer("ide-ruby", {
          version: process.env.RUBY_LSP_VERSION || "0.26.11",
        });
        assert.equal(installed.version, process.env.RUBY_LSP_VERSION || "0.26.11");
        const managedServer = service.managedServer("ide-ruby");
        assert.ok(managedServer.modulePath);
        lumine.config.set("ide-ruby.serverPath", "");
        await client.start(managedServer);
        client.open(fixture.uri, "ruby", fixture.text);
        const symbols = await client.request("textDocument/documentSymbol", {
          textDocument: { uri: fixture.uri },
        });
        assert.equal(
          symbols.some(({ name }) => name === "Calculator"),
          true,
        );
      } finally {
        await client.stop();
        const service = lumine.packages.getActivePackage("ide")?.mainModule.provideIde();
        await service?.uninstallServer("ide-ruby");
        await lumine.packages.deactivatePackage("ide");
        removeProject(managed.rootPath);
      }
    },
  );
});
