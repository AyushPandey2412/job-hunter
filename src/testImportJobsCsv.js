const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rows } = require('./scripts/importJobsCsv');

test('CSV importer preserves commas and escaped quotes inside values', () => {
  const parsed = rows('Role,Company,Why it fits\r\n"React Developer","Acme, Inc.","Uses ""React"", Node.js"');
  assert.deepEqual(parsed, [{
    Role: 'React Developer',
    Company: 'Acme, Inc.',
    'Why it fits': 'Uses "React", Node.js'
  }]);
});
