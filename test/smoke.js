'use strict';

// End-to-end smoke test against the BUILT bundles in dist/.
//
// The unit suite (test/unit/*.test.ts) covers the pure pipeline. This file covers
// the things only a real build can be wrong about:
//
//   - the activation bundle actually loads and registers its providers
//   - `require('./render.js')` survived the bundler as a runtime require
//   - MathJax is NOT on the activation path
//   - a hover on real source produces an SVG data URI, not silence
//   - the inline decoration path sets a decoration
//   - nothing was swallowed into the output channel along the way
//
// Run:  node test/smoke.js
//
// It stubs the `vscode` module via Module._load, so it needs no VS Code install.

const path = require('path');
const fs = require('fs');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

let passed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push({ name, detail });
    console.log(`  FAIL ${name}${detail ? `\n         ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------- vscode stub
const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
const disposable = { dispose() {} };
const sub = () => disposable;

let config = {};
// VS Code raises onDidChangeConfiguration for every settings change, and the
// extension caches its settings until it hears one, so every change the tests
// make goes through setConfig (or the stubbed update()) to raise it too.
const configListeners = [];
function setConfig(next) {
  config = next;
  const event = { affectsConfiguration: (section) => section === 'mathViewer' || section.startsWith('mathViewer.') };
  for (const listener of configListeners) listener(event);
}
const outputLines = [];
const decorationCalls = [];

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}
class MarkdownString {
  constructor() {
    this.value = '';
    this.isTrusted = false;
    this.supportHtml = false;
  }
  appendMarkdown(s) {
    this.value += s;
    return this;
  }
  appendCodeblock(s, lang) {
    this.value += '```' + (lang || '') + '\n' + s + '\n```';
    return this;
  }
}
class Hover {
  constructor(contents) {
    this.contents = contents;
  }
}

const registered = { hovers: [], commands: {} };

const vscodeStub = {
  ColorThemeKind,
  DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1 },
  Position,
  Range,
  MarkdownString,
  Hover,
  Uri: {
    parse(s) {
      return { toString: () => s, _raw: s };
    },
    file(p) {
      return { fsPath: p, toString: () => 'file://' + p };
    },
  },
  workspace: {
    getConfiguration() {
      return {
        get(key, dflt) {
          return key in config ? config[key] : dflt;
        },
        update(key, val) {
          setConfig({ ...config, [key]: val });
          return Promise.resolve();
        },
      };
    },
    onDidChangeConfiguration(listener) {
      configListeners.push(listener);
      return disposable;
    },
    onDidChangeTextDocument: sub,
  },
  window: {
    activeColorTheme: { kind: ColorThemeKind.Dark },
    activeTextEditor: undefined,
    createTextEditorDecorationType(opts) {
      return { _opts: opts, dispose() {} };
    },
    createOutputChannel(name) {
      return {
        name,
        appendLine(s) {
          outputLines.push(s);
        },
        append(s) {
          outputLines.push(s);
        },
        show() {},
        clear() {},
        dispose() {},
      };
    },
    onDidChangeTextEditorSelection: sub,
    onDidChangeActiveTextEditor: sub,
    onDidChangeVisibleTextEditors: sub,
    onDidChangeTextEditorVisibleRanges: sub,
    onDidChangeActiveColorTheme: sub,
    showErrorMessage(...a) {
      outputLines.push('[showErrorMessage] ' + a.join(' '));
    },
  },
  languages: {
    registerHoverProvider(sel, provider) {
      registered.hovers.push({ sel, provider });
      return disposable;
    },
  },
  commands: {
    registerCommand(id, fn) {
      registered.commands[id] = fn;
      return disposable;
    },
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  return origLoad.apply(this, arguments);
};

// The idle-release timer (minutes long) is held here, to be run by hand;
// every shorter timer (the debounce) is a real one.
const idleTimers = [];
const realSetTimeout = global.setTimeout;
global.setTimeout = function (fn, ms, ...rest) {
  if (ms >= 60 * 1000) {
    const handle = { fn, unrefd: false, unref() { handle.unrefd = true; return handle; }, ref() { handle.unrefd = false; return handle; } };
    idleTimers.push(handle);
    return handle;
  }
  return realSetTimeout(fn, ms, ...rest);
};

// ---------------------------------------------------------------- fixture
const LINES = [
  '#include <cmath>',
  '',
  'int main() {',
  '    double a = 2.0;',
  '    double b = 3.0;',
  '    double x = 1.0;',
  '    double r = 5.0;',
  '',
  '    double y = a * b + sin(x) / pow(r, 2);',
  '',
  '    // a * b + sin(x) / pow(r, 2)',
  '    return 0;',
  '}',
];
const EXPR_LINE = 8;

function makeDoc(languageId, lines) {
  return {
    languageId,
    lineCount: lines.length,
    lineAt(n) {
      const i = typeof n === 'number' ? n : n.line;
      const text = lines[i] !== undefined ? lines[i] : '';
      return {
        text,
        range: { start: new Position(i, 0), end: new Position(i, text.length) },
      };
    },
  };
}

const liveToken = { isCancellationRequested: false };

// ---------------------------------------------------------------- tests
async function main() {
  console.log('smoke: built bundles in dist/\n');

  // --- static properties of the build --------------------------------------
  const extPath = path.join(DIST, 'extension.js');
  const renderPath = path.join(DIST, 'render.js');

  check('dist/extension.js exists', fs.existsSync(extPath));
  check('dist/render.js exists', fs.existsSync(renderPath));
  if (!fs.existsSync(extPath) || !fs.existsSync(renderPath)) {
    return finish();
  }

  const extSrc = fs.readFileSync(extPath, 'utf8');
  const extBytes = Buffer.byteLength(extSrc);

  check(
    'activation bundle stays small (< 32 KB)',
    extBytes < 32 * 1024,
    `${(extBytes / 1024).toFixed(1)} KB`
  );
  // The syntax tables ship as dist/dialects/<id>.json and are read on first
  // use; only the language-id manifest belongs in the activation bundle, and
  // nothing of the tables in the engine either. HLSL's "groupshared" is a
  // declaration word that appears nowhere but the tables, so it must be in
  // the JSON and in neither bundle.
  const SENTINEL = 'groupshared';
  const engineSrc = fs.existsSync(path.join(DIST, 'engine.js')) ? fs.readFileSync(path.join(DIST, 'engine.js'), 'utf8') : '';
  const tableSrc = fs.existsSync(path.join(DIST, 'dialects'))
    ? fs.readdirSync(path.join(DIST, 'dialects')).map((f) => fs.readFileSync(path.join(DIST, 'dialects', f), 'utf8')).join('\n')
    : '';
  check('the sentinel is in the syntax tables', tableSrc.includes(SENTINEL), `no ${SENTINEL} in dist/dialects/`);
  check(
    'no syntax table in the activation bundle',
    !extSrc.includes(SENTINEL),
    'a syntax table was bundled into dist/extension.js'
  );
  check(
    'no syntax table in the engine bundle',
    engineSrc !== '' && !engineSrc.includes(SENTINEL),
    'a syntax table was bundled into dist/engine.js'
  );
  // Document math is its own chunk: "filecontents" is one of the scanner's
  // verbatim environments and appears nowhere else.
  const texPath = path.join(DIST, 'docs.js');
  check('dist/docs.js exists', fs.existsSync(texPath));
  check(
    'the document scanner is NOT on the activation path',
    !extSrc.includes('filecontents') && /require\(\s*["']\.\/docs["']\s*\)/.test(extSrc),
    'dist/extension.js holds the scanner, or does not require ./docs'
  );
  check(
    'MathJax is NOT on the activation path',
    !/mathjax/i.test(extSrc),
    'activation bundle mentions mathjax'
  );
  // The renderer loads only the two TeX packages it enables, base and ams.
  // Importing AllPackages pulled in the other ~30 (mhchem, bussproofs,
  // physics, ...), about 160 KB that was parsed and registered on every
  // first render. The packages that define macros or draw unknown ones must
  // not be there at all (see test/render-state.js).
  const renderSrc = fs.readFileSync(renderPath, 'utf8');
  check(
    'renderer bundle carries no unused TeX packages',
    !/mhchem|bussproofs|BussproofsConfiguration|PhysicsConfiguration|NewcommandConfiguration|ConfigMacrosConfiguration|NoUndefinedConfiguration/.test(renderSrc),
    'an unused TeX package was bundled into dist/render.js'
  );
  // A plain `require`, not `import()`: a module loaded through the ESM
  // loader stays in its cache for good, so the renderer could never be
  // released when idle.
  check(
    "the renderer is loaded by a runtime require of './render.js'",
    /require\(\s*["']\.\/render\.js["']\s*\)/.test(extSrc) && !/import\(\s*["']\.\/render\.js["']\s*\)/.test(extSrc),
    'no runtime require of ./render.js found'
  );

  // --- activation -----------------------------------------------------------
  // Every read of a dialect table goes through here, so the tests below can
  // see when tables are read, and make one read fail on purpose.
  const DIALECT_DIR = path.join(DIST, 'dialects');
  const readFileSync = fs.readFileSync;
  const dialectReads = [];
  let failDialectRead = null;
  let corruptDialectRead = null;
  fs.readFileSync = function (file, ...rest) {
    if (typeof file === 'string' && path.dirname(path.resolve(file)) === DIALECT_DIR) {
      dialectReads.push(path.basename(file));
      if (path.basename(file) === failDialectRead) throw new Error(`injected read failure: ${file}`);
      if (path.basename(file) === corruptDialectRead) {
        // Valid JSON, right id, wrong shape: the lexer cannot iterate a number.
        const table = JSON.parse(readFileSync.call(this, file, ...rest));
        return JSON.stringify({ ...table, lineComment: 5 });
      }
    }
    return readFileSync.call(this, file, ...rest);
  };
  const consoleErrors = [];
  const consoleError = console.error;
  console.error = (...a) => consoleErrors.push(a.map(String).join(' '));

  // Activation with the extension switched off and the inline preview on,
  // with a C++ editor already open: nothing may be read or painted.
  setConfig({ enable: false, inlinePreview: true, debounceMs: 0 });
  const openAtStart = [];
  vscodeStub.window.activeTextEditor = {
    document: makeDoc('cpp', LINES),
    selection: { active: new Position(EXPR_LINE, 12) },
    visibleRanges: [new Range(new Position(0, 0), new Position(LINES.length - 1, 0))],
    setDecorations(_type, ranges) {
      openAtStart.push(ranges);
    },
  };
  const ext = require(extPath);
  const ctx = { subscriptions: [] };
  ext.activate(ctx);
  check('activate() reads no dialect table', dialectReads.length === 0, dialectReads.join(', '));
  await new Promise((r) => setTimeout(r, 100));
  check(
    'with enable=false, the editor open at activation reads no table and is not painted',
    dialectReads.length === 0 && openAtStart.length === 0,
    `reads ${dialectReads.join(', ')}; ${openAtStart.length} paints`
  );
  vscodeStub.window.activeTextEditor = undefined;
  setConfig({});

  // One registration whose selector lists every language id: one adapter,
  // one RPC and one hover-registry entry in the workbench instead of one per id.
  check(
    'one hover registration covers every language',
    registered.hovers.length === 1 && Array.isArray(registered.hovers[0].sel),
    `${registered.hovers.length} registrations`
  );
  const selectorOf = (h) => (Array.isArray(h.sel) ? h.sel : [h.sel]);
  const langs = registered.hovers.flatMap(selectorOf);
  for (const lang of [
    'c',
    'cpp',
    'cuda',
    'cuda-cpp',
    'python',
    'rust',
    'java',
    'csharp',
    'javascript',
    'typescript',
    'hpppl'
  ]) {
    check(`hover provider registered for ${lang}`, langs.includes(lang));
  }

  // A language claimed by a dialect but missing from activationEvents would
  // never see a hover at all, because the extension would not be started.
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const activated = new Set(
    manifest.activationEvents
      .filter((e) => e.startsWith('onLanguage:'))
      .map((e) => e.slice('onLanguage:'.length))
  );
  const unactivated = langs.filter((l) => !activated.has(l));
  check(
    'every dialect language has an activation event',
    unactivated.length === 0,
    `missing onLanguage for: ${unactivated.join(', ')}`
  );
  // In Restricted Mode a workspace must not raise what the extension costs:
  // turn it or the inline preview on, widen the inline scope, draw more or
  // longer formulas, read comments, or redraw sooner (security review,
  // finding 3). Every setting the extension contributes can do one of
  // these, so every one takes the user's settings only. A new setting fails
  // this check until it is listed. VS Code applies restrictedConfigurations
  // only when supported is "limited", which needs a description.
  const untrusted = (manifest.capabilities || {}).untrustedWorkspaces || {};
  const restricted = Array.isArray(untrusted.restrictedConfigurations) ? untrusted.restrictedConfigurations : [];
  const properties = manifest.contributes.configuration.properties;
  const unrestricted = Object.keys(properties).filter((id) => !restricted.includes(id));
  check(
    'every setting of the extension takes only user settings in Restricted Mode',
    untrusted.supported === 'limited' &&
      typeof untrusted.description === 'string' &&
      untrusted.description.length > 0 &&
      Object.keys(properties).length > 0 &&
      unrestricted.length === 0 &&
      restricted.every((id) => Object.prototype.hasOwnProperty.call(properties, id)),
    `not restricted: ${unrestricted.join(', ')}`
  );
  // LaTeX and Markdown documents have no dialect: their math is TeX already,
  // found by the document chunk (dist/docs.js).
  const DOC_LANGS = ['latex', 'markdown'];
  check('hover provider registered for the document languages', DOC_LANGS.every((l) => langs.includes(l)));
  check(
    'Jupyter notebooks activate the extension',
    manifest.activationEvents.includes('onNotebook:jupyter-notebook')
  );
  // Every registered code language must be claimed by exactly one dialect
  // file, and every dialect file must claim only registered languages.
  const dialectFiles = fs.existsSync(DIALECT_DIR) ? fs.readdirSync(DIALECT_DIR).sort() : [];
  check('dist/dialects/ holds one JSON table per dialect', dialectFiles.length > 0 && dialectFiles.every((f) => f.endsWith('.json')), dialectFiles.join(', '));
  const claimedBy = new Map();
  let badFile = '';
  for (const file of dialectFiles) {
    let dialect;
    try {
      dialect = JSON.parse(readFileSync(path.join(DIALECT_DIR, file), 'utf8'));
    } catch (e) {
      badFile = `${file}: ${e.message}`;
      continue;
    }
    if (dialect.id + '.json' !== file || !Array.isArray(dialect.languages)) badFile = `${file}: id or languages wrong`;
    for (const l of dialect.languages || []) claimedBy.set(l, [...(claimedBy.get(l) || []), file]);
  }
  check('every dialect file parses and is named after its id', badFile === '', badFile);
  const unclaimed = langs.filter((l) => !DOC_LANGS.includes(l) && (claimedBy.get(l) || []).length !== 1);
  const unregistered = [...claimedBy.keys()].filter((l) => !langs.includes(l));
  check(
    'every registered language has exactly one dialect file, and no file claims more',
    dialectFiles.length > 0 && unclaimed.length === 0 && unregistered.length === 0,
    `unclaimed or doubly claimed: ${unclaimed.join(', ')}; not registered: ${unregistered.join(', ')}`
  );
  check(
    'toggleInlinePreview command registered',
    typeof registered.commands['mathViewer.toggleInlinePreview'] === 'function'
  );

  const cppProvider = registered.hovers.find((h) => selectorOf(h).includes('cpp'));
  if (!cppProvider) return finish();
  const provider = cppProvider.provider;
  const doc = makeDoc('cpp', LINES);

  // --- the headline behaviour ----------------------------------------------
  const text = LINES[EXPR_LINE];
  async function hoverAt(col) {
    return provider.provideHover(doc, new Position(EXPR_LINE, col), liveToken);
  }
  function imageUri(hover) {
    if (!hover || !hover.contents) return null;
    const m = /!\[formula\]\((data:image\/svg\+xml;base64,[^)]+)\)/.exec(hover.contents.value);
    return m ? m[1] : null;
  }

  const onSin = await hoverAt(text.indexOf('sin'));
  check('hover on sin(x) returns a hover', !!onSin);
  check('the first C++ hover reads the C table once', dialectReads.join(',') === 'c.json', dialectReads.join(', ') || 'no reads');
  await hoverAt(text.indexOf('sin'));
  check('a second hover reads no table again', dialectReads.length === 1, dialectReads.join(', '));
  const sinUri = imageUri(onSin);
  check('hover on sin(x) renders an SVG data URI', !!sinUri, onSin ? onSin.contents.value.slice(0, 120) : 'no hover');

  const onPow = await hoverAt(text.indexOf('pow'));
  check('hover on pow(r, 2) renders an SVG data URI', !!imageUri(onPow));

  // The whole point of the extension, and what the shipped build could never
  // do even before the crash: hovering the expression itself, not just a call.
  for (const [label, col] of [
    ['assigned name y', text.indexOf('y =')],
    ['operand a', text.indexOf('a *')],
    ['operand b', text.indexOf('b +')],
    ['the operator region', text.indexOf('+ sin')],
    ['operand r', text.indexOf('r, 2')],
  ]) {
    const hover = await hoverAt(col);
    check(`hover on ${label} renders the whole formula`, !!imageUri(hover));
  }

  // Lines that are not formulas must stay silent.
  const noise = [
    ['include directive', 0, 0],
    ['function header', 2, 4],
    ['cout with string literals', 9, 8],
    ['return statement', 11, 4],
  ];
  const noiseLines = [
    '#include <cmath>',
    '',
    'int main() {',
    '    double a = 2.0;',
    '    double b = 3.0;',
    '    double x = 1.0;',
    '    double r = 5.0;',
    '',
    '    double y = a * b + sin(x) / pow(r, 2);',
    '    std::cout << "y = " << y << std::endl;',
    '    // a * b + sin(x) / pow(r, 2)',
    '    return 0;',
    '}',
  ];
  const noiseDoc = makeDoc('cpp', noiseLines);
  for (const [label, lineNo, col] of noise) {
    const hover = await provider.provideHover(noiseDoc, new Position(lineNo, col), liveToken);
    check(`no hover on ${label}`, hover === undefined, hover ? String(hover.contents.value).slice(0, 80) : '');
  }

  // The regression that shipped: every render threw and was swallowed, so the
  // hover fell back to a latex code block - or to nothing at all.
  check(
    'hover is not the latex-codeblock fallback',
    !!onSin && !/```latex/.test(onSin.contents.value),
    'renderer failed and the hover degraded to raw latex'
  );

  check('MarkdownString.isTrusted stays false', !onSin || onSin.contents.isTrusted === false);
  check('MarkdownString.supportHtml stays false', !onSin || onSin.contents.supportHtml === false);

  // --- the rendered SVG itself ---------------------------------------------
  if (sinUri) {
    const svg = Buffer.from(sinUri.split(',')[1], 'base64').toString('utf8');
    check('SVG is well formed', svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'));

    // Chromium parses data: SVGs as strict XML: one duplicated attribute on
    // the root tag and every hover and decoration shows a broken-image icon.
    const rootTag = (svg.match(/<svg\b[^>]*>/) || [''])[0];
    const attrNames = [...rootTag.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"/g)].map((m) => m[1]);
    const dupes = attrNames.filter((n, i) => attrNames.indexOf(n) !== i);
    check(
      'root svg tag has no duplicate attributes',
      dupes.length === 0,
      `duplicated: ${dupes.join(', ')}`
    );

    let xmlError = null;
    try {
      const sax = require(path.join(ROOT, 'node_modules', 'sax'));
      const parser = sax.parser(true);
      parser.onerror = (e) => {
        if (!xmlError) xmlError = e.message.split('\n')[0];
      };
      parser.write(svg).close();
    } catch (e) {
      if (!xmlError) xmlError = e.message;
    }
    check('rendered SVG parses as strict XML', xmlError === null, xmlError || '');

    // Decoration icons are drawn via `content: url(...)`, which refuses an
    // SVG with no intrinsic size; ex units would scale with the host font.
    check(
      'root svg has an intrinsic pixel size',
      /\swidth="[0-9.]+"/.test(rootTag) && /\sheight="[0-9.]+"/.test(rootTag),
      rootTag
    );
    check(
      'intrinsic ex-unit width was stripped from the root tag',
      !/<svg[^>]*\swidth="[^"]*ex"/.test(svg),
      'MathJax ex-unit sizing survived onto the root tag'
    );
    // The shipped build wrapped every formula in \[...\], which convert()
    // treats as two undefined control sequences and paints in red beside the
    // maths. Any error node here means the delimiters are back.
    check(
      'formula rendered without TeX errors',
      !/merror|data-mjx-error/i.test(svg),
      'MathJax emitted an error node - check what wrapDisplay is producing'
    );
    check('no <script> in rendered SVG', !/<script/i.test(svg));
    check('no <foreignObject> in rendered SVG', !/<foreignObject/i.test(svg));
    check('no external URL in rendered SVG', !/https?:\/\/(?!www\.w3\.org)/i.test(svg));
    check('theme colour applied', /color="#cccccc"/.test(svg));
  }

  // --- cancellation ---------------------------------------------------------
  const cancelled = await provider.provideHover(
    doc,
    new Position(EXPR_LINE, text.indexOf('sin')),
    { isCancellationRequested: true }
  );
  check('cancelled token yields no hover', cancelled === undefined);

  // --- comment gating -------------------------------------------------------
  const commentLine = 10;
  const commentCol = LINES[commentLine].indexOf('sin');
  setConfig({});
  const inComment = await provider.provideHover(doc, new Position(commentLine, commentCol), liveToken);
  check('expression in a comment is skipped by default', inComment === undefined);

  setConfig({ previewInComments: true });
  const inCommentOn = await provider.provideHover(doc, new Position(commentLine, commentCol), liveToken);
  check('previewInComments=true renders inside comments', !!inCommentOn);
  setConfig({});
  // --- disabled -------------------------------------------------------------
  setConfig({ enable: false });
  const disabled = await hoverAt(text.indexOf('sin'));
  check('enable=false suppresses the hover', disabled === undefined);
  // A language whose table has not been read yet: neither a hover nor
  // turning the inline preview on reads it while the extension is off.
  const goLines = ['    y := math.Sqrt(a*a + b*b)'];
  const goDoc = makeDoc('go', goLines);
  const goHover = await provider.provideHover(goDoc, new Position(0, goLines[0].indexOf('Sqrt')), liveToken);
  const goPaints = [];
  setConfig({ enable: false, inlinePreview: false, debounceMs: 0 });
  vscodeStub.window.activeTextEditor = {
    document: goDoc,
    selection: { active: new Position(0, 8) },
    visibleRanges: [new Range(new Position(0, 0), new Position(0, 0))],
    setDecorations(_type, ranges) {
      goPaints.push(ranges);
    },
  };
  await registered.commands['mathViewer.toggleInlinePreview']();
  await new Promise((r) => setTimeout(r, 100));
  check(
    'enable=false reads no table for a hover or an inline pass',
    goHover === undefined && goPaints.length === 0 && !dialectReads.includes('go.json'),
    `hover ${!!goHover}; ${goPaints.length} paints; reads ${dialectReads.join(', ')}`
  );
  vscodeStub.window.activeTextEditor = undefined;
  setConfig({});
  // --- inline decoration path ----------------------------------------------
  const editorDecorations = [];
  const editor = {
    document: doc,
    selection: { active: new Position(EXPR_LINE, text.indexOf('sin')) },
    setDecorations(type, ranges) {
      editorDecorations.push(ranges);
    },
  };
  // Start with the preview OFF so the toggle command turns it ON. Setting it
  // to true here and then toggling would switch it straight back off.
  setConfig({ inlinePreview: false, debounceMs: 0 });
  vscodeStub.window.activeTextEditor = editor;

  const toggle = registered.commands['mathViewer.toggleInlinePreview'];
  if (typeof toggle === 'function') {
    await toggle();
    check('toggle turned inlinePreview on', config.inlinePreview === true);
    await new Promise((r) => setTimeout(r, 600));
  }
  const lastSet = editorDecorations[editorDecorations.length - 1];
  check(
    'inline preview sets a decoration with an icon',
    Array.isArray(lastSet) &&
      lastSet.length > 0 &&
      !!lastSet[0].renderOptions &&
      !!lastSet[0].renderOptions.after &&
      !!lastSet[0].renderOptions.after.contentIconPath,
    `decoration batches seen: ${editorDecorations.length}`
  );
  setConfig({});
  // --- viewport scope: every formula on screen, not just the caret's -------
  //
  // The headline behaviour of inlineScope=visibleRange. The caret stays on
  // line 0 throughout, so anything that renders here renders *because it is
  // on screen*, which is exactly what the cursor-line scope could not do.
  async function decorateVisible(extraConfig) {
    const batches = [];
    const wideEditor = {
      document: doc,
      selection: { active: new Position(0, 0) },
      visibleRanges: [new Range(new Position(0, 0), new Position(LINES.length - 1, 0))],
      setDecorations(_type, ranges) {
        batches.push(ranges);
      },
    };
    setConfig({ inlinePreview: false, debounceMs: 0, inlineScope: 'visibleRange', ...extraConfig });
    vscodeStub.window.activeTextEditor = wideEditor;
    await registered.commands['mathViewer.toggleInlinePreview']();
    await new Promise((r) => setTimeout(r, 800));
    return batches[batches.length - 1] || [];
  }

  const visible = await decorateVisible({});
  check(
    'visibleRange renders the formula with the cursor elsewhere',
    visible.length === 1,
    `decorations: ${visible.length}`
  );
  check(
    'visibleRange decoration is on the formula line, not the cursor line',
    visible.length === 1 && visible[0].range.start.line === EXPR_LINE,
    visible.length ? `line ${visible[0].range.start.line}` : 'none'
  );
  check(
    'visibleRange decorations carry a rendered icon',
    visible.every((d) => !!d.renderOptions?.after?.contentIconPath)
  );

  const withComments = await decorateVisible({ previewInComments: true });
  check(
    'previewInComments adds the commented-out formula as an overlay',
    withComments.length === 2,
    `decorations: ${withComments.length}`
  );
  check(
    'the comment overlay lands on the comment line',
    withComments.some((d) => d.range.start.line === 10),
    withComments.map((d) => d.range.start.line).join(',')
  );

  const capped = await decorateVisible({ previewInComments: true, maxInlineFormulas: 1 });
  check('maxInlineFormulas caps one pass', capped.length === 1, `decorations: ${capped.length}`);

  setConfig({});
  vscodeStub.window.activeTextEditor = undefined;

  // --- a dialect table that cannot be read renders nothing -----------------
  const provider0 = registered.hovers[0].provider;
  const rustLine = ['    let y = (a * a + b * b).sqrt();'];
  // A load failure is written to the extension's output channel, as one
  // failure: a header line and a context line naming the dialect.
  const injectedLines = [];
  const linesBeforeRust = outputLines.length;
  failDialectRead = 'rust.json';
  let rustHover;
  let rustThrew = null;
  try {
    rustHover = await provider0.provideHover(makeDoc('rust', rustLine), new Position(0, rustLine[0].indexOf('sqrt')), liveToken);
    rustHover = rustHover || (await provider0.provideHover(makeDoc('rust', rustLine), new Position(0, rustLine[0].indexOf('sqrt')), liveToken));
  } catch (e) {
    rustThrew = e.message;
  }
  failDialectRead = null;
  check('an unreadable dialect table gives no hover and no throw', rustHover === undefined && rustThrew === null, rustThrew || 'a hover was produced');
  const rustLog = outputLines.slice(linesBeforeRust);
  check(
    'an unreadable dialect table is tried once and logged once',
    dialectReads.filter((f) => f === 'rust.json').length === 1 && rustLog.length === 2 && rustLog.join(' ').includes('rust'),
    `reads ${dialectReads.join(', ')}; channel ${rustLog.join(' | ')}`
  );
  check('a dialect load failure goes to the output channel, not the console', consoleErrors.length === 0, consoleErrors.join(' | '));
  const rustAgain = await provider0.provideHover(makeDoc('rust', rustLine), new Position(0, rustLine[0].indexOf('sqrt')), liveToken);
  check('the failed dialect stays silent afterwards', rustAgain === undefined);
  injectedLines.push(...outputLines.slice(linesBeforeRust));

  // --- a dialect table of the wrong shape is refused when it is read -------
  const luaLine = ['local y = math.sqrt(a * a + b * b)'];
  const luaAt = new Position(0, luaLine[0].indexOf('sqrt'));
  corruptDialectRead = 'lua.json';
  const linesBeforeLua = outputLines.length;
  const luaResults = [];
  for (let i = 0; i < 3; i++) {
    try {
      luaResults.push(await provider0.provideHover(makeDoc('lua', luaLine), luaAt, liveToken));
    } catch (e) {
      luaResults.push(`threw: ${e.message}`);
    }
  }
  corruptDialectRead = null;
  check(
    'a malformed dialect table gives no hover and no throw, on every hover',
    luaResults.every((r) => r === undefined),
    luaResults.map(String).join(' | ')
  );
  check(
    'a malformed dialect table is read once and logged once',
    dialectReads.filter((f) => f === 'lua.json').length === 1 &&
      outputLines.length === linesBeforeLua + 2 &&
      outputLines.slice(linesBeforeLua).join(' ').includes('lineComment'),
    `reads ${dialectReads.join(', ')}; channel ${outputLines.slice(linesBeforeLua).join(' | ')}`
  );
  injectedLines.push(...outputLines.slice(linesBeforeLua));

  // --- document math ----------------------------------------------------
  // Code hovers never load the scanner; the first Markdown or LaTeX hover
  // does, and draws with the same renderer.
  check('code hovers do not load the document scanner', !require.cache[texPath]);
  const mdDoc = makeDoc('markdown', ['# Norms', '', 'Let $\\sqrt{a^2 + b^2}$ be the norm.']);
  const mdHover = await provider0.provideHover(mdDoc, new Position(2, 8), liveToken);
  check('a Markdown hover renders its math', !!imageUri(mdHover), mdHover ? String(mdHover.contents.value).slice(0, 80) : 'no hover');
  check('the first Markdown hover loads the document scanner', !!require.cache[texPath]);
  check('no hover on Markdown prose', (await provider0.provideHover(mdDoc, new Position(2, 1), liveToken)) === undefined);
  const texDoc = makeDoc('latex', ['\\newcommand{\\R}{\\mathbb{R}}', 'Take $x \\in \\R^n$.']);
  const texHover = await provider0.provideHover(texDoc, new Position(1, 7), liveToken);
  check('a LaTeX hover renders, with the document macro expanded', !!imageUri(texHover), texHover ? String(texHover.contents.value).slice(0, 80) : 'no hover');

  // --- rendered size --------------------------------------------------------
  // A formula drawn wider or taller than 4096 px is refused, like any formula
  // that cannot be drawn (security review, finding 4): `\hspace{1000000em}x`
  // came out 15,837,113 px wide.
  const renderer = require(renderPath);
  const E21 = '1' + '0'.repeat(21);
  const sizeOf = async (latex) => {
    try {
      const { dataUri } = await renderer.renderToDataUri(latex, '#cccccc');
      const head = Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64').toString('utf8').match(/<svg[^>]*>/)[0];
      return `${(head.match(/\swidth="([^"]*)"/) || [])[1]} x ${(head.match(/\sheight="([^"]*)"/) || [])[1]}`;
    } catch (e) {
      return `error: ${e && e.message}`;
    }
  };
  for (const [what, latex] of [
    ['a wide space', '\\hspace{1000000em}x'],
    ['a tall line gap', 'x\\\\[1000000em]y'],
    ['a tall rule', '\\rule{1em}{10000em}'],
    ['a raised box', '\\raise 100000em x'],
    ['a matrix of 400 rows', '\\begin{matrix}' + Array(400).fill('x').join('\\\\') + '\\end{matrix}'],
    ['a space of 300 em', '\\hspace{300em}x'],
    // With \tag the drawing is 100% wide, and its own width is a min-width.
    ['a wide space with a tag', '\\hspace{1000000em}x \\tag{1}'],
    // From 1e21 on, MathJax writes a size in exponent form
    // (`2.262443438914027e+21ex`). A size that is not a plain number of ex
    // is refused, on either axis, whatever writes it.
    ...[
      ['a space', `\\hspace{${E21}em}x`],
      ['a kern', `\\kern${E21}em x`],
      ['a rule', `\\rule{${E21}em}{1em}`],
      ['a space with a tag', `\\hspace{${E21}em}x \\tag{1}`],
    ].map(([what, latex]) => [`${what} 1e21 em wide`, latex]),
    ...[
      ['a rule', `\\rule{1em}{${E21}em}`],
      ['a line gap', `x\\\\[${E21}em]y`],
      ['a raised box', `\\raise ${E21}em x`],
      ['a lowered box', `\\lower ${E21}em x`],
    ].map(([what, latex]) => [`${what} 1e21 em tall`, latex]),
  ]) {
    const got = await sizeOf(latex);
    check(`the renderer refuses ${what}, over 4096 px`, /^error: .*4096 px/.test(got), got);
  }
  // An em is about 15.8 px in the drawing, so 250 em is about 3,970 px.
  const under = await sizeOf('\\hspace{250em}x');
  check('the renderer draws a space of 250 em, under 4096 px', /^[0-9.]+ x [0-9.]+$/.test(under) && parseFloat(under) < 4096, under);
  const tagged = await sizeOf('x = 1 \\tag{7}');
  check('the renderer draws a formula with a tag', tagged.startsWith('100% x '), tagged);
  // What the extension shows for a formula it cannot draw: nothing for
  // document math, the LaTeX as text for code.
  const linesBeforeSize = outputLines.length;
  const wideMd = makeDoc('markdown', ['Far $\\hspace{1000000em}x$ apart.']);
  check('a Markdown formula over 4096 px gives no hover', (await provider0.provideHover(wideMd, new Position(0, 6), liveToken)) === undefined);
  setConfig({ maxExpressionLength: 2000 });
  const wideCode = `double y = ${Array.from({ length: 199 }, (_, i) => `vel${'abcdefgh'[i % 8]}`).join(' + ')};`;
  const wideHover = await provider0.provideHover(makeDoc('c', [wideCode]), new Position(0, 12), liveToken);
  setConfig({});
  check(
    'a code formula over 4096 px shows its LaTeX as text, as for any formula that cannot be drawn',
    !!wideHover && !imageUri(wideHover) && /```latex/.test(wideHover.contents.value),
    wideHover ? String(wideHover.contents.value).slice(0, 80) : 'no hover'
  );
  check('a refused formula is logged', outputLines.slice(linesBeforeSize).join(' ').includes('4096 px'), outputLines.slice(linesBeforeSize).join(' | '));
  injectedLines.push(...outputLines.slice(linesBeforeSize));

  // --- every language loads its table, and renders from it -----------------
  const SAMPLE = {
    python: '    y = math.sqrt(a * a + b * b)',
    java: '    double y = Math.sqrt(a * a + b * b);',
    csharp: '    double y = Math.Sqrt(a * a + b * b);',
    javascript: '    const y = Math.sqrt(a * a + b * b);',
    hpppl: '  Y:=SQRT(A*A+B*B);',
    lean4: 'theorem hyp (a b : ℝ) : √(a * a + b * b) ≥ 0 := by',
  };
  // Lean's term chunk is loaded by the first Lean document, and by nothing else.
  const termsFile = path.join(DIST, 'terms.js');
  check('dist/terms.js exists', fs.existsSync(termsFile));
  check('hovers in other languages do not load the term chunk', !require.cache[termsFile]);
  const linesBefore = outputLines.length;
  for (const lang of langs) {
    if (lang === 'lean4') check('every language before Lean leaves the term chunk unloaded', !require.cache[termsFile]);
    const line = SAMPLE[lang] || '    double y = sqrt(a * a + b * b);';
    const col = Math.max(0, line.toLowerCase().indexOf('sqrt'));
    const h = await provider0.provideHover(makeDoc(lang, [line]), new Position(0, col), liveToken);
    if (lang in SAMPLE) check(`a ${lang} hover renders from its JSON table`, !!imageUri(h));
  }
  check('a Lean hover loads the term chunk', !!require.cache[termsFile]);
  const readOnce = dialectFiles.every((f) => dialectReads.filter((r) => r === f).length === 1);
  check(
    'every dialect table is read exactly once across all languages',
    dialectFiles.length > 0 && readOnce && dialectReads.length === dialectFiles.length,
    `reads: ${dialectReads.join(', ')}`
  );
  check(
    'no dialect failed to load',
    outputLines.length === linesBefore && consoleErrors.length === 0,
    [...outputLines.slice(linesBefore), ...consoleErrors].join(' | ')
  );
  // Every language resolves through the JSON path: a check that wrongly
  // refused a shipped table would show up here, and nowhere in the corpus or
  // unit runs, which use the TypeScript tables. Lua and Rust were broken on
  // purpose above.
  // --- idle release ---------------------------------------------------------
  // After minutes with no render the renderer and the engine are dropped
  // from memory. What was already computed stays free: a repeat hover loads
  // neither again. Something new reloads both.
  const renderFile = path.join(DIST, 'render.js');
  const engineFile = path.join(DIST, 'engine.js');
  const idleDoc = makeDoc('cpp', [
    '    double y = id_a * id_b + sin(id_x);',
    '    double w = id_e - id_f;',
    '    double z = id_c / (id_d + 1);',
  ]);
  const idleBatches = [];
  const idleEditor = {
    document: idleDoc,
    selection: { active: new Position(0, 0) },
    visibleRanges: [new Range(new Position(0, 0), new Position(1, 0))],
    setDecorations(_type, ranges) {
      idleBatches.push(ranges);
    },
  };
  const idleRedraw = async () => {
    setConfig({ inlinePreview: true, debounceMs: 0, inlineScope: 'visibleRange' });
    await new Promise((r) => setTimeout(r, 300));
    return idleBatches.length ? idleBatches[idleBatches.length - 1].length : -1;
  };
  vscodeStub.window.activeTextEditor = idleEditor;
  const idleDrawn = await idleRedraw();
  const idleFirst = await provider.provideHover(idleDoc, new Position(0, 22), liveToken);
  const idleMd = makeDoc('markdown', ['Let $id_m^2 + 1$ be.']);
  const idleMdFirst = await provider.provideHover(idleMd, new Position(0, 6), liveToken);
  check('the renderer and the engine are loaded after a render', !!require.cache[renderFile] && !!require.cache[engineFile]);
  check('the idle-release timer is armed and does not hold the process open', idleTimers.length === 1 && idleTimers[0].unrefd);
  for (let n = 0; n < 3 && idleTimers.length > 0 && require.cache[renderFile]; n++) idleTimers.shift().fn();
  check(
    'an idle release drops the renderer, the engine, the term chunk and the document scanner',
    !require.cache[renderFile] && !require.cache[engineFile] && !require.cache[termsFile] && !require.cache[path.join(DIST, 'docs.js')]
  );
  check('nothing re-arms the timer until the next use', idleTimers.length === 0);
  const readsBeforeRepeat = dialectReads.length;
  const idleRepeat = await provider.provideHover(idleDoc, new Position(0, 22), liveToken);
  check(
    'a repeat hover after an idle release loads neither again',
    imageUri(idleRepeat) === imageUri(idleFirst) && !!imageUri(idleFirst) &&
      !require.cache[renderFile] && !require.cache[engineFile] && dialectReads.length === readsBeforeRepeat,
    `reads ${dialectReads.slice(readsBeforeRepeat).join(', ')}`
  );
  const idleMdRepeat = await provider.provideHover(idleMd, new Position(0, 6), liveToken);
  check(
    'a repeat Markdown hover after an idle release loads no chunk again',
    !!imageUri(idleMdFirst) && imageUri(idleMdRepeat) === imageUri(idleMdFirst) &&
      !require.cache[path.join(DIST, 'docs.js')] && !require.cache[renderFile] && !require.cache[engineFile]
  );
  // Turning the preview off clears it, so the redraw below has to send the
  // decorations again rather than skip an identical screen.
  setConfig({ inlinePreview: false, debounceMs: 0, inlineScope: 'visibleRange' });
  await new Promise((r) => setTimeout(r, 50));
  idleBatches.length = 0;
  const idleRedrawn = await idleRedraw();
  check(
    'a redraw of the same screen after an idle release loads neither again',
    idleDrawn === 2 && idleRedrawn === 2 && !require.cache[renderFile] && !require.cache[engineFile] &&
      dialectReads.length === readsBeforeRepeat,
    `drawn ${idleDrawn} then ${idleRedrawn}; reads ${dialectReads.slice(readsBeforeRepeat).join(', ')}`
  );
  setConfig({});
  vscodeStub.window.activeTextEditor = undefined;
  const idleNew = await provider.provideHover(idleDoc, new Position(2, 18), liveToken);
  check(
    'a new formula after an idle release reloads both and renders',
    !!imageUri(idleNew) && !!require.cache[renderFile] && !!require.cache[engineFile] &&
      dialectReads.slice(readsBeforeRepeat).join(',') === 'c.json',
    `reads ${dialectReads.slice(readsBeforeRepeat).join(', ')}`
  );
  check('the reload re-arms the timer', idleTimers.length === 1);

  const builtEngine = require(path.join(DIST, 'engine.js'));
  const unresolved = langs.filter((l) => !['lua', 'rust', ...DOC_LANGS].includes(l) && !builtEngine.dialectFor(l));
  check('every other language id has a dialect from its JSON table', unresolved.length === 0, unresolved.join(', '));
  console.error = consoleError;
  fs.readFileSync = readFileSync;

  // --- nothing was silently swallowed --------------------------------------
  const realErrors = outputLines.filter((l) => !injectedLines.includes(l) && !/previewInComments|enable=false/.test(l));
  check(
    'no errors written to the output channel',
    realErrors.length === 0,
    realErrors.slice(0, 5).join(' | ')
  );

  // --- deactivate is clean --------------------------------------------------
  let deactivateThrew = null;
  try {
    ext.deactivate();
  } catch (e) {
    deactivateThrew = e.message;
  }
  check('deactivate() does not throw', deactivateThrew === null, deactivateThrew || '');

  finish();
}

function finish() {
  console.log('');
  if (failures.length) {
    console.log(`smoke: ${passed} passed, ${failures.length} FAILED`);
    for (const f of failures) console.log(`  - ${f.name}${f.detail ? ` :: ${f.detail}` : ''}`);
    process.exit(1);
  }
  console.log(`smoke: ${passed} passed, 0 failed`);
  process.exit(0);
}

main().catch((e) => {
  console.error('smoke harness crashed:', e);
  process.exit(1);
});
