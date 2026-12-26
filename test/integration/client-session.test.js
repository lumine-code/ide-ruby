const { describe, before, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createProject,
  prepareProject,
  removeProject,
  position,
} = require("../../spec/helpers/project");
const { resolveLiveRuntime } = require("../../spec/helpers/live-runtime");
const until = async (check, label) => {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${label} timed out`);
};

describe("ide-ruby actual editor service routing", () => {
  let runtime, fixture, editor, paths, service;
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
      paths = lumine.project.getPaths();
      await prepareProject(fixture, runtime, process.env.RUBY_LSP_GEM_HOME);
      lumine.config.set("ide-ruby.rubyPath", runtime);
      if (process.env.RUBY_LSP_SERVER_PATH)
        lumine.config.set("ide-ruby.serverPath", process.env.RUBY_LSP_SERVER_PATH);
      for (const name of ["language-ruby", "ide", "ide-ruby"])
        await lumine.packages.activatePackage(name);
      service = lumine.packages.getActivePackage("ide").mainModule.provideIde();
      lumine.project.setPaths([fixture.rootPath]);
      editor = await lumine.workspace.open(fixture.filePath);
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.ruby"));
    },
    { timeout: 180000 },
  );
  afterEach(
    async () => {
      if (!fixture) return;
      editor?.destroy();
      for (const name of ["ide-ruby", "ide", "language-ruby"])
        await lumine.packages.deactivatePackage(name);
      for (const key of ["rubyPath", "serverPath", "features.format"])
        lumine.config.unset(`ide-ruby.${key}`);
      lumine.project.setPaths(paths);
      await lumine.fileWatchClient.settlePendingTeardown();
      removeProject(fixture.rootPath);
    },
    { timeout: 30000 },
  );
  const sessionFor = () =>
    until(
      async () =>
        (await service.activeSessionsForEditor(editor)).find(
          ({ adapter }) => adapter.id === "ide-ruby",
        ),
      "Ruby session",
    );
  it(
    "auto-registers, routes real completions and formatting, and honors feature switches",
    { timeout: 180000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      const session = await sessionFor(),
        main = lumine.packages.getActivePackage("ide").mainModule;
      assert.equal(
        service.adaptersForEditor(editor).filter(({ id }) => id === "ide-ruby").length,
        1,
      );
      assert.equal(session.supports("textDocument/codeLens", editor), false);
      assert.equal(session.supports("textDocument/prepareCallHierarchy", editor), false);
      await until(
        async () => (await session.request("workspace/symbol", { query: "Calculator" })).length > 1,
        "Ruby indexing",
      );
      const point = position(fixture.text, "Calculator.add(1, 2)", 13);
      const suggestions = await main.provideAutocomplete().getSuggestions({
        editor,
        bufferPosition: new (require("lumine").Point)(point.line, point.character),
        prefix: "ad",
        activatedManually: true,
      });
      assert.equal(
        suggestions.some((item) =>
          (item.displayText || item.text || item.snippet || "").startsWith("add"),
        ),
        true,
      );
      const formatter = main.provideCodeFormatFile();
      assert.ok((await formatter.formatEntireFile(editor)).length > 0);
      lumine.config.set("ide-ruby.features.format", false);
      assert.equal(
        await service.activeSessionForFeature(editor, "textDocument/formatting", "format"),
        null,
      );
      assert.equal(await formatter.formatEntireFile(editor), null);
      lumine.config.set("ide-ruby.features.format", true);
      assert.equal(
        await service.activeSessionForFeature(editor, "textDocument/formatting", "format"),
        session,
      );
    },
  );
  it(
    "stops an unloaded generation and acquires a fresh module and process",
    { timeout: 180000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      const previous = await sessionFor(),
        oldPackage = lumine.packages.getActivePackage("ide-ruby"),
        oldMain = oldPackage.mainModule,
        packagePath = oldPackage.path;
      await lumine.packages.deactivatePackage("ide-ruby");
      await until(() => previous.state === "stopped", "Ruby teardown");
      await lumine.packages.unloadPackage("ide-ruby");
      await lumine.packages.loadPackage(packagePath);
      const main = (await lumine.packages.activatePackage("ide-ruby")).mainModule;
      assert.notEqual(main, oldMain);
      const renewed = await sessionFor();
      assert.notEqual(renewed, previous);
      const hovered = await until(
        () =>
          renewed.request("textDocument/hover", {
            textDocument: { uri: fixture.uri },
            position: position(fixture.text, "Calculator.add(1, 2)", 12),
          }),
        "reloaded Ruby hover",
      );
      assert.ok(JSON.stringify(hovered).includes("Add two values"));
    },
  );
  it(
    "applies actual server rename edits after emoji to editor buffers and a closed file",
    { timeout: 180000 },
    async (t) => {
      if (!runtime) return t.skip("The Ruby LSP prerequisites are not available or enabled.");
      const session = await sessionFor();
      await until(
        async () => (await session.request("workspace/symbol", { query: "Calculator" })).length > 1,
        "Ruby indexing before rename",
      );
      const rename = await session.request("textDocument/rename", {
        textDocument: { uri: fixture.uri },
        position: position(fixture.text, "Calculator.add(4, 5)", 1),
        newName: "Arithmetic",
      });
      const result = await service.applyWorkspaceEdit(rename, "Rename Ruby constant");
      assert.equal(result, true);
      assert.ok(editor.getText().includes('unicode = "😀"; result = Arithmetic.add(4, 5)'));
      const linked = await lumine.workspace.open(fixture.linkedPath);
      assert.ok(linked.getText().includes('marker = "😀"; object = Arithmetic'));
      linked.destroy();
    },
  );
});
