// Stands in for an engine that spawns but dies before it can speak GTP -- a
// missing shared library, or KataGo invoked without its `gtp` subcommand, as in
// SabakiHQ/Sabaki#1083.
const {closeSync} = require('fs')

console.error('failingEngine: simulated startup failure')

// An engine's output closes before its exit is noticed. This makes the gap long
// enough to matter, except on Windows, where Node doesn't close these streams.
closeSync(1)
setTimeout(() => process.exit(3), 100)
