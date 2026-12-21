// Kept for compatibility: see run-e2e.mjs
process.argv[2] = 'agent';
await import('./run-e2e.mjs');
