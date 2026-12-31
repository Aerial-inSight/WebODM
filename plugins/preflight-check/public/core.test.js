const {test} = require('node:test');
const assert = require('node:assert/strict');
const {classify, uploadName, validateControl, dimensionsFromHeader, metadataSummary, outliers, gpsJumps} = require('./core');

test('classifies sidecars separately and uses effective upload names', () => {
  const image = {name: 'photo.JPG', type: '', upload: {filename: 'photo_1.JPG'}};
  const files = [image, {name:'geo.txt'}, {name:'image_groups.txt'}, {name:'gcp.txt'}, {name:'video.MOV'}];
  const result = classify(files);
  assert.equal(uploadName(image), 'photo_1.JPG');
  assert.equal(result.images.length, 1); assert.equal(result.videos.length, 1);
  assert.equal(result.sidecars.length, 2); assert.equal(result.controls.length, 1);
  const renamedSidecar = {name:'geo.txt', upload:{filename:'geo_1.txt'}};
  assert.equal(classify([renamedSidecar]).sidecars.length, 0);
  assert.equal(classify([renamedSidecar]).controls.length, 1);
});

test('accepts optional point names and extra fields without changing coordinates', () => {
  const source = '+proj=tmerc +units=us-ft\n1520625.622 1567821.162 1665.3952 23.5 10 a.jpg A extra\n1520625.622 1567821.162 1665.3952 24 11 b.jpg A extra';
  const result = validateControl(source, [{name:'a.jpg'}, {name:'b.jpg'}]);
  assert.deepEqual(result.issues, []); assert.equal(result.points.get('id:A').count, 2);
  assert.equal(result.crs, '+proj=tmerc +units=us-ft'); assert.equal(result.observations[0].z, 1665.3952);
  assert.equal(validateControl('EPSG:4326\n-106 35 1 4 5 a.jpg', [{name:'a.jpg'}]).points.size, 1);
});

test('reports invalid Z, duplicates, renamed and out-of-bounds image observations', () => {
  const images = [{name:'a.jpg', upload:{filename:'a_1.jpg'}}];
  const source = 'EPSG:4326\n-106 35 bad 4 5 a.jpg A\n-106 35 1 40 50 a_1.jpg A\n-106 35 1 40 50 a_1.jpg A\n-106 35 1 4 5 a.jpg A';
  const result = validateControl(source, images, new Map([['a_1.jpg', {width:30,height:30}]]));
  assert.ok(result.issues.some(issue => issue.includes('finite X Y Z')));
  assert.ok(result.issues.some(issue => issue.includes('duplicate observation')));
  assert.ok(result.issues.some(issue => issue.includes('outside')));
  assert.ok(result.issues.some(issue => issue.includes('not among selected upload names')));
  assert.ok(validateControl('EPSG:4326\n1 2 Infinity 3 4 a.jpg', images).issues.length);
});

test('flags same GCP name with different coordinates and capitalization mismatches', () => {
  const result = validateControl('EPSG:4326\n1 2 3 4 5 A.JPG P\n1 2 4 4 5 a.jpg P', [{name:'A.JPG'}]);
  assert.ok(result.issues.some(issue => issue.includes('inconsistent coordinates')));
  assert.ok(result.issues.some(issue => issue.includes('different capitalization')));
});

test('reads PNG and JPEG dimensions without full image decoding', () => {
  const png = Uint8Array.from([137,80,78,71,13,10,26,10, 0,0,0,13,73,72,68,82, 0,0,4,0,0,0,3,0]);
  assert.deepEqual(dimensionsFromHeader(png), {width:1024, height:768});
  const jpeg = Uint8Array.from([255,216,255,192,0,7,8,0,100,0,200,255,217]);
  assert.deepEqual(dimensionsFromHeader(jpeg), {width:200, height:100});
  assert.equal(dimensionsFromHeader(Uint8Array.from([1,2,3])), null);
});

test('accepts GPS zero and distinguishes invalid and missing metadata', () => {
  assert.deepEqual(metadataSummary({latitude:0, longitude:0}).gps, {lat:0,lon:0});
  assert.equal(metadataSummary({latitude:91, longitude:0}).gps, null);
  assert.equal(metadataSummary({}).relativeAltitude, null);
  assert.equal(metadataSummary({RelativeAltitude:'121.5', FlightYawDegree:'-90'}).heading, -90);
  assert.equal(metadataSummary({GPSAltitude: 12, GPSAltitudeRef: 1}).altitude, -12);
});

test('geographic outlier is advisory and does not remove any records', () => {
  const entries = [0, .0001, .0002, .1].map((lat,i) => ({name:String(i), gps:{lat,lon:0}}));
  assert.deepEqual(outliers(entries).map(item => item.name), ['3']);
  assert.equal(entries.length, 4);
});

test('GPS jumps need timestamps and are only candidate coverage gaps', () => {
  const records = [0, .0001, .0002, .01].map((lat,i) => ({name:String(i), gps:{lat,lon:0}, captured:`2026-01-01T00:00:0${i}Z`}));
  assert.deepEqual(gpsJumps(records).map(item => [item.from.name, item.to.name]), [['2','3']]);
  assert.deepEqual(gpsJumps(records.map(item => ({...item,captured:null}))), []);
});
