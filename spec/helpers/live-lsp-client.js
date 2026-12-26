const { resolutionContext } = require("./server-resolution");
const path = require("path");
const { pathToFileURL } = require("url");

const { LspTestClient } = require(
  path.join(lumine.packages.resolvePackagePath("ide"), "spec", "helpers", "live-lsp-client"),
);

class LiveLspClient extends LspTestClient {
  constructor(adapter, rootPath) {
    super(adapter, rootPath, { timeout: 30000 });
    this.documents = new Map();
  }

  async start(managedServer) {
    this.notifications = [];
    this.stderr = "";
    const launch = await this.adapter.resolveServer(
      resolutionContext({ rootPath: this.rootPath, managedServer }),
    );
    this.connect(launch);

    this.appliedEdits = [];
    this.connection.onRequest("workspace/applyEdit", ({ edit }) => {
      this.appliedEdits.push(edit);
      return { applied: true };
    });
    this.connection.onRequest("workspace/workspaceFolders", () => this.workspaceFolders);
    this.connection.onRequest("client/registerCapability", () => null);
    this.connection.onRequest("window/workDoneProgress/create", () => null);
    this.connection.listen();

    const rootUri = pathToFileURL(this.rootPath).href;
    this.workspaceFolders = [{ uri: rootUri, name: path.basename(this.rootPath) }];
    const result = await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "Lumine adapter integration specs", version: "1.0.0" },
      rootUri,
      initializationOptions: await this.adapter.getInitializationOptions?.({
        rootPath: this.rootPath,
        rootUri,
      }),
      workspaceFolders: this.workspaceFolders,
      capabilities: {
        workspace: { applyEdit: true, configuration: true, workspaceFolders: true },
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: true },
          publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
          completion: {
            dynamicRegistration: true,
            completionItem: {
              snippetSupport: true,
              documentationFormat: ["markdown", "plaintext"],
            },
          },
          hover: { dynamicRegistration: true, contentFormat: ["markdown", "plaintext"] },
          definition: { dynamicRegistration: true, linkSupport: true },
          references: { dynamicRegistration: true },
          documentSymbol: { dynamicRegistration: true, hierarchicalDocumentSymbolSupport: true },
          formatting: { dynamicRegistration: true },
          rename: { dynamicRegistration: true, prepareSupport: true },
          inlayHint: { dynamicRegistration: true },
          codeAction: {
            codeActionLiteralSupport: {
              codeActionKind: { valueSet: ["quickfix", "refactor", "source"] },
            },
            resolveSupport: { properties: ["edit"] },
          },
          semanticTokens: {
            requests: { full: true, range: true },
            tokenTypes: [
              "namespace",
              "type",
              "class",
              "struct",
              "function",
              "method",
              "parameter",
              "variable",
              "property",
              "enumMember",
              "macro",
              "keyword",
              "comment",
              "string",
              "number",
              "operator",
            ],
            tokenModifiers: [
              "declaration",
              "definition",
              "readonly",
              "static",
              "deprecated",
              "abstract",
              "async",
              "modification",
              "documentation",
              "defaultLibrary",
            ],
            formats: ["relative"],
            overlappingTokenSupport: false,
            multilineTokenSupport: false,
          },
          callHierarchy: { dynamicRegistration: false },
          typeHierarchy: { dynamicRegistration: false },
        },
        window: { workDoneProgress: true },
        general: { positionEncodings: this.positionEncodings || ["utf-16"] },
      },
    });
    this.connection.sendNotification("initialized", {});
    this.connection.sendNotification("workspace/didChangeConfiguration", {
      settings: (await this.adapter.getSettings?.(this.configurationContext())) ?? {},
    });
    return result;
  }

  open(uri, languageId, text) {
    this.documents.set(uri, text);
    this.connection.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
  }

  async change(uri, text, version = 2) {
    const previous = this.documents.get(uri);
    const lines = previous.split("\n");
    this.documents.set(uri, text);
    await this.connection.sendNotification("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: lines.length - 1, character: lines.at(-1).length },
          },
          text,
        },
      ],
    });
    // Ruby LSP parses a document on its reader thread before queued changes run.
    // A workspace request drains that queue without caching a stale document AST.
    await this.request("workspace/symbol", { query: "__lumine_sync_barrier__" });
  }
}

exports.LiveLspClient = LiveLspClient;
exports.fileUri = (filePath) => pathToFileURL(filePath).href;
