const {test} = require('node:test');
const assert = require('node:assert/strict');
const {meanLocation, takeoffComparison, lookup} = require('./geoid');

test('averages coordinates across longitude wrap and rejects missing positions', () => {
  const mean = meanLocation([{lat: 0, lon: 179}, {lat: 0, lon: -179}]);
  assert.ok(Math.abs(Math.abs(mean.lon) - 180) < 0.01);
  assert.throws(() => meanLocation([]), /No usable/);
});

test('uses paired heights, unique GCP coordinates, signed geoid and explicit units', () => {
  const records = [{altitude: 100, relativeAltitude: 10}, {altitude: 102, relativeAltitude: 12}, {altitude: 100}];
  const controls = [{observations: [{x:1,y:2,z:100}, {x:1,y:2,z:100}, {x:2,y:3,z:102}]}];
  const result = takeoffComparison(records, controls, -10, 'm', 1);
  assert.deepEqual(result, {estimate:100, low:100, high:102, difference:0, warning:false, images:2, points:2});
  assert.equal(takeoffComparison(records, controls, -10, '', 1), null);
  assert.ok(takeoffComparison(records, controls, -10, 'usft', 1).warning);
  assert.equal(takeoffComparison([], controls, -10, 'm', 1), null);
});

test('lookup inverts signed NOAA height and rejects bad responses', async () => {
  const original = global.fetch;
  try {
    global.fetch = async () => ({ok:true, json:async () => ({model:'GEOID18', geoidHeight:-21.055})});
    assert.equal((await lookup({lat:35,lon:-106})).offset, 21.055);
    global.fetch = async () => ({ok:true, json:async () => ({model:'other', geoidHeight:-21})});
    await assert.rejects(lookup({lat:35,lon:-106}), /invalid response/);
    global.fetch = async () => ({ok:false, status:404, json:async () => {throw new SyntaxError('HTML');}});
    await assert.rejects(lookup({lat:35,lon:-106}), /Fully restart WebODM/);
    global.fetch = async () => ({ok:true, redirected:true, status:200, json:async () => {throw new SyntaxError('HTML');}});
    await assert.rejects(lookup({lat:35,lon:-106}), /Sign in again/);
  } finally { global.fetch = original; }
});
