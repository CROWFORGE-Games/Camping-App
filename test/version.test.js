'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('Version in den Einstellungen entspricht package.json', () => {
  const { version } = require('../package.json');
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.includes(`>V${version}<`), `index.html zeigt nicht V${version}`);
});
