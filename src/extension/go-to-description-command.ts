import * as path from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { resolveDescriptionAt, type RemarkHit } from "./annotation-client.js";
import { EXPRESSSUITE_COMMANDS } from "../shared/commands.js";
import { descriptionBlocksFor, type DescriptionBlock } from "../shared/go-to-description.js";

const TITLE = "Go to Description";

/**
 * "Go to Description": from a name in the EXPRESS to the source text of its
 * description block after `END_SCHEMA;`, the reverse of Go to Definition in a
 * description block. Show Description renders the same block; this command
 * opens it for editing.
 */
export function registerGoToDescriptionCommand(context: vscode.ExtensionContext, client: LanguageClient): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(EXPRESSSUITE_COMMANDS.goToDescription, async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "express") {
        void vscode.window.showInformationMessage("Place the cursor in an EXPRESS file first.");
        return;
      }
      const position = editor.selection.active;
      const wordRange = editor.document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
      if (!wordRange) {
        void vscode.window.showInformationMessage(`${TITLE}: place the cursor on a name.`);
        return;
      }
      const word = editor.document.getText(wordRange);
      const found = await blocksAt(editor.document, position, word, client);
      if (found.blocks.length === 0) {
        void vscode.window.showInformationMessage(
          `No description block found for "${found.path ?? word}". Describe Declaration writes one.`,
        );
        return;
      }
      const block = found.blocks.length === 1 ? found.blocks[0] : await pickBlock(found.blocks);
      if (block) await reveal(block);
    }),
  );
}

/**
 * The blocks of the declaration the word at `position` denotes. The language
 * server's answer keeps the file of each block; the resolution of Show
 * Description (the active file's blocks, then any file's, by name) stands in
 * while the server is not ready or binds the word to nothing.
 */
async function blocksAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  word: string,
  client: LanguageClient,
): Promise<{ path?: string; blocks: DescriptionBlock[] }> {
  try {
    const at = await client.sendRequest<{ path: string; annotations: RemarkHit[] } | null>("express/findAnnotationsAt", {
      uri: document.uri.toString(),
      position: { line: position.line, character: position.character },
    });
    if (at && typeof at.path === "string" && Array.isArray(at.annotations)) {
      const blocks = descriptionBlocksFor(
        at.path,
        at.annotations.map((hit) => ({ tag: hit.annotation.tag, uri: hit.uri, startOffset: hit.annotation.startOffset })),
      );
      if (blocks.length > 0) return { path: at.path, blocks };
    }
  } catch {
    /* server not ready; fall through */
  }
  const resolved = await resolveDescriptionAt(document, position, word, client);
  if (!resolved) return { blocks: [] };
  const uri = resolved.sourceUri.toString();
  return {
    path: resolved.path,
    blocks: descriptionBlocksFor(
      resolved.path,
      resolved.annotations.map((annotation) => ({ tag: annotation.tag, uri, startOffset: annotation.startOffset })),
    ),
  };
}

async function pickBlock(blocks: readonly DescriptionBlock[]): Promise<DescriptionBlock | undefined> {
  const picked = await vscode.window.showQuickPick(
    blocks.map((block) => {
      const uri = vscode.Uri.parse(block.uri);
      return { label: block.tag, description: `${path.basename(uri.fsPath)} (${vscode.workspace.asRelativePath(uri)})`, block };
    }),
    { title: TITLE, placeHolder: "Which description block?" },
  );
  return picked?.block;
}

/** Opens the block's file in the editor and puts the cursor on the key line. */
async function reveal(block: DescriptionBlock): Promise<void> {
  const target = await vscode.workspace.openTextDocument(vscode.Uri.parse(block.uri));
  const start = target.positionAt(block.startOffset);
  const range = new vscode.Range(start, start);
  const editor = await vscode.window.showTextDocument(target, { selection: range });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
}
