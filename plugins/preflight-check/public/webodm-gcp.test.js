const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('the WebODM GCP validator rejects invalid elevations', () => {
  const file = path.resolve(__dirname, '../../../app/static/app/js/classes/Gcp.js');
  const source = fs.readFileSync(file, 'utf8')
    .replace("import { _, interpolate } from './gettext';", "const _ = x => x; const interpolate = x => x;")
    .replace('export default Gcp;', 'module.exports = Gcp;');
  const sandbox = {module:{exports:{}}, console};
  vm.runInNewContext(source, sandbox);
  const Gcp = sandbox.module.exports;
  assert.equal(new Gcp('EPSG:4326\n1 2 invalid 3 4 image.jpg').valid(), false);
  assert.equal(new Gcp('EPSG:4326\n1 2 Infinity 3 4 image.jpg').valid(), false);
  assert.equal(new Gcp('EPSG:4326\n1 2 3 4 5 image.jpg A').valid(), true);
});
