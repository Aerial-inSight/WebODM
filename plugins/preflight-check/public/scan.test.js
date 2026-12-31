const {test} = require('node:test');
const assert = require('node:assert/strict');
const {scanFiles} = require('./scan');

const png = Uint8Array.from([137,80,78,71,13,10,26,10, 0,0,0,13,73,72,68,82, 0,0,4,0,0,0,3,0]);

test('scans inputs without modifying files and finds exact duplicates', async () => {
  const a = new File([png], 'a.png', {type:'image/png'}), b = new File([png], 'b.png', {type:'image/png'});
  const control = new File(['EPSG:4326\n-106 35 1000 5 10 a.png A'], 'gcp.txt', {type:'text/plain'});
  const geo = new File(['external location'], 'geo.txt', {type:'text/plain'});
  const files = [a, b, control, geo], before = files.map(file => file.name), progress = [];
  const result = await scanFiles(files, {hash:true, progress:event => progress.push(event)});
  assert.deepEqual(files.map(file => file.name), before);
  assert.equal(result.records.length, 2); assert.equal(result.controls.length, 1);
  assert.equal(result.controls[0].observations.length, 1);
  assert.equal(result.controls[0].issues.length, 0);
  assert.ok(result.warnings['Exact duplicates'].some(item => item.includes('b.png matches a.png')));
  assert.ok(result.warnings['Coordinate references'][0].includes('vertical units'));
  assert.ok(result.warnings.Inputs[0].includes('geo.txt'));
  assert.deepEqual(result.records[0].dimensions, {width:1024,height:768});
  assert.ok(progress.length >= 3);
});

test('cancellation stops the scan and does not alter the inputs', async () => {
  const files = [new File([png], 'a.png', {type:'image/png'}), new File([png], 'b.png', {type:'image/png'})];
  let cancelled = false;
  await assert.rejects(scanFiles(files, {cancelled: () => cancelled, progress: () => { cancelled = true; }}), /cancelled/);
  assert.equal(files.length, 2);
});
