/**
 * The term chunk (`src/terms/`, `dist/terms.js` in the production build),
 * loaded the first time a language with a term grammar needs it. Every
 * other language never loads it. The chunk takes the sanitizer and the
 * shared vocabulary from here, so they exist once.
 */

import { calleeTex, emitCall, isDrawableName, latexIdent } from './emit';
import { isSourceError } from './lexer';
import { squash } from './names';
import type { TermEngine } from './terms/index';
import { notation, templateAt } from './vocab';

let loaded: TermEngine | undefined;

export function termEngine(): TermEngine {
  if (!loaded) {
    // A plain runtime require: `./terms` is external in the production engine
    // bundle and resolves to dist/terms.js; elsewhere it is src/terms/.
    const mod = require('./terms') as typeof import('./terms/index');
    loaded = mod.create({ latexIdent, calleeTex, isDrawableName, emitCall, notation, templateAt, squash, isSourceError });
  }
  return loaded;
}
