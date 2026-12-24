// Preact 10.24.3 and htm 3.1.1, unmodified apart from import paths. Both files are small enough to read and need no build step.
import { h } from './preact.js';
import htm from './htm.js';
export * from './preact.js';
export * from './hooks.js';
export const html = htm.bind(h);
