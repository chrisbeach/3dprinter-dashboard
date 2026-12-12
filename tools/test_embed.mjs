// The embedding API's message rule (web/boot.js embedCommand): `node tools/test_embed.mjs`.
import assert from 'node:assert/strict';
import { embedCommand } from '../web/boot.js';

assert.equal(embedCommand({ dashboard: 'standby' }), 'standby');
assert.equal(embedCommand({ dashboard: 'wake' }), 'wake');
for (const d of [null, undefined, 'standby', {}, { dashboard: 'off' }, { type: 'standby' }]) assert.equal(embedCommand(d), null);
console.log('embed OK');
