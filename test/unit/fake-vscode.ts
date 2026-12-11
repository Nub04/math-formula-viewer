/**
 * A small fake `vscode` for tests that need a fresh activation of their own,
 * with settings and an open editor in place before `activate` runs. Each
 * test file is its own process, so each gets its own extension instance.
 */

import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

export class Position {
  constructor(public line: number, public character: number) {}
}
export class Range {
  constructor(public start: Position, public end: Position) {}
}

export const counts = { setDecorations: 0, renders: 0, lineAt: 0, decorationTypes: 0 };
export const settings: Record<string, unknown> = {};
/** What `activate` registered. */
export const registered: { hover?: any } = {};

const listeners: Record<string, Array<(e: unknown) => void>> = {};
const on = (name: string) => (listener: (e: unknown) => void) => {
  (listeners[name] ??= []).push(listener);
  return { dispose() {} };
};

/** Raise one of the events the extension subscribes to. */
export function fire(name: string, event: unknown): void {
  for (const listener of listeners[name] ?? []) listener(event);
}

const configListeners: Array<(e: unknown) => void> = [];

/**
 * Replace the settings and raise the change event VS Code would raise.
 * Every section reads the same settings here; `section` names the one the
 * event reports as changed.
 */
export function changeSettings(next: Record<string, unknown>, section = 'mathViewer'): void {
  for (const key of Object.keys(settings)) delete settings[key];
  Object.assign(settings, next);
  const event = { affectsConfiguration: (s: string) => s === section || s.startsWith(`${section}.`) || section.startsWith(`${s}.`) };
  for (const listener of configListeners) listener(event);
}

export const vscode: any = {
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  DecorationRangeBehavior: { ClosedClosed: 1 },
  Position,
  Range,
  MarkdownString: class {
    value = '';
    appendMarkdown(s: string) { this.value += s; }
    appendCodeblock(s: string) { this.value += s; }
  },
  Hover: class { constructor(public contents: unknown) {} },
  Uri: { parse: (s: string) => ({ raw: s }) },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => (key in settings ? settings[key] : fallback),
      update: () => Promise.resolve()
    }),
    onDidChangeConfiguration: (listener: (e: unknown) => void) => {
      configListeners.push(listener);
      return { dispose() {} };
    },
    onDidChangeTextDocument: on('document'),
    notebookDocuments: [] as Array<{ getCells(): Array<{ kind: number; document: unknown }> }>
  },
  window: {
    activeColorTheme: { kind: 2 },
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createTextEditorDecorationType: () => {
      counts.decorationTypes++;
      return { dispose() {} };
    },
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    onDidChangeTextEditorSelection: on('selection'),
    onDidChangeActiveTextEditor: on('active'),
    onDidChangeVisibleTextEditors: on('visibleEditors'),
    onDidChangeTextEditorVisibleRanges: on('visible'),
    onDidChangeActiveColorTheme: on('theme')
  },
  languages: {
    registerHoverProvider: (_selector: unknown, provider: unknown) => {
      registered.hover = provider;
      return { dispose() {} };
    }
  },
  commands: { registerCommand: () => ({ dispose() {} }) }
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, ...rest);
};

// The extension's real `require('./render.js')` is left to Node, so a
// stand-in is written next to the bundle (out/unit/, not tracked). It is the
// same file extension.test.ts writes, and test files run in parallel, so it
// is written only when it is not already there.
(globalThis as any).__fakeRenderer = {
  async renderToDataUri(latex: string) {
    counts.renders++;
    return { dataUri: `data:image/svg+xml;base64,${Buffer.from(latex).toString('base64')}`, bytes: latex.length };
  }
};
writeStub(path.join(__dirname, 'render.js'));

export function writeStub(file: string): void {
  const stub = 'globalThis.__rendererLoads = (globalThis.__rendererLoads || 0) + 1;\nexports.renderToDataUri = (...args) => globalThis.__fakeRenderer.renderToDataUri(...args);\n';
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== stub) fs.writeFileSync(file, stub);
}

/** A notebook of Markdown cells (kind 1), each a document from `makeEditor`; it replaces any earlier one. */
export function setNotebook(cells: unknown[]): void {
  vscode.workspace.notebookDocuments = [{ getCells: () => cells.map((document) => ({ kind: 1, document })) }];
}

export function makeEditor(lines: string[], languageId = 'cpp', scheme = 'file') {
  const editor = {
    decorations: [] as unknown[][],
    document: {
      languageId,
      uri: { scheme },
      version: 1,
      getText: () => lines.join('\n'),
      get lineCount() {
        return lines.length;
      },
      lineAt(n: number | Position) {
        counts.lineAt++;
        const i = typeof n === 'number' ? n : n.line;
        const text = lines[i] ?? '';
        return { text, range: { start: new Position(i, 0), end: new Position(i, text.length) } };
      }
    },
    selection: { active: new Position(0, 0) },
    visibleRanges: [new Range(new Position(0, 0), new Position(lines.length - 1, 0))],
    setDecorations(_type: unknown, decorations: unknown[]) {
      counts.setDecorations++;
      editor.decorations.push(decorations);
    }
  };
  return editor;
}

/**
 * Let a debounce timer fire and the pass it starts run to the end. A pass
 * yields to the event loop between renders, so it is given a turn for each.
 */
export const settle = async (): Promise<void> => {
  await new Promise<void>((r) => setTimeout(r, 20));
  for (let i = 0; i < 250; i++) await new Promise<void>((r) => setImmediate(r));
};

export const FORMULAS = [
  'int main() {',
  '    double y = a * b + sin(x) / pow(r, 2);',
  '    double d = sqrt(dx*dx + dy*dy);',
  '    return 0;',
  '}'
];
