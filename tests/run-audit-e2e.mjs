// Kept for compatibility: see run-e2e.mjs
process.argv[2] = 'audit';
await import('./run-e2e.mjs');
