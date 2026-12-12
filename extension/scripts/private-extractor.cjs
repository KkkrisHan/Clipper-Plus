// Defuddle logs page fragments, JSON and URLs on parse errors. Strip only
// its bundled console calls, preserving the application's own diagnostics.
const { transformSync } = require('esbuild');

module.exports = source => transformSync(source, { drop: ['console'], legalComments: 'inline' }).code;
