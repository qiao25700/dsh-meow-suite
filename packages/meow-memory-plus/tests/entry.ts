// Test entry: re-exports the pure (DSH-independent) modules so a plain Node
// process can assert on storage and ranking behaviour without a DSH host.
export { MemoryDb, LEVELS, PROJECT_SUBCATEGORIES } from '../src/db.js';
export { tokenize, search, findSimilar, keywordHitScore, recencyWeight, decayWeight } from '../src/bm25.js';
export * from '../src/session-index.js';
