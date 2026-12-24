const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {distance, reviewCropGeometry, cameraMetadata, candidateEstimate, rankCandidates, parsePoints, exportPicks, parseObservations, parseSession} = require('./core');
const path = require('node:path');
const webpack = require('webpack');
const exifr = require('exifr');

test('preserves mixed-unit sample coordinates through export', () => {
  const fixture = readFileSync('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt', 'utf8');
  const {crs, points} = parsePoints(fixture);
  const p = points.find(x => x.id === '6_T1');
  assert.equal(points.length, 17);
  assert.ok(Math.abs(distance(p, {lat: 35.30824905555555, lon: -106.65120944444445}) - 41.15) < 0.2);
  const picks = new Map([[JSON.stringify([p.id, 'DJI_20260502124237_0030_V.JPG']), {x: 3323, y: 875.5}]]);
  assert.equal(exportPicks(crs, points, picks).split('\n')[1], '1520625.622\t1567821.162\t1665.3952\t3323.00\t875.50\tDJI_20260502124237_0030_V.JPG\t6_T1');
});

test('rejects duplicate and malformed points', () => {
  assert.throws(() => parsePoints('EPSG:4326\nA 1 2 3\nA 4 5 6'), /unique/);
  assert.throws(() => parsePoints('EPSG:4326\nA 1 x 3'), /Invalid point/);
});

test('review crops are tightly zoomed and keep edge picks centered', () => {
  assert.deepEqual(reviewCropGeometry(100, 100, {x: 50, y: 50}), {sx: 34, sy: 34, sw: 32, sh: 32, dx: 0, dy: 0, dw: 160, dh: 160});
  assert.deepEqual(reviewCropGeometry(100, 100, {x: 1, y: 2}), {sx: 0, sy: 0, sw: 17, sh: 18, dx: 75, dy: 70, dw: 85, dh: 90});
  assert.equal(reviewCropGeometry(100, 100, {x: 100, y: 2}), null);
  assert.equal(reviewCropGeometry(100, 100, {x: -1, y: 2}), null);
});

test('camera ranking estimates nadir coverage and falls back safely', async () => {
  const sample = readFileSync('../../../testing/DJI_20260502124237_0030_V.JPG');
  const data = await exifr.parse(sample, {gps: true, tiff: true, exif: true, xmp: true, translateValues: false});
  const camera = cameraMetadata(data);
  assert.ok(camera && camera.altitude > 121 && camera.focal35 === 24 && camera.pitch === -90);
  const {points} = parsePoints(readFileSync('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt', 'utf8'));
  const point = points.find(p => p.id === '6_T1');
  const near = candidateEstimate(point, {gps: {lat: data.latitude, lon: data.longitude}, camera});
  assert.equal(near.group, 0);
  assert.ok(Math.abs(near.distance - 41.15) < 0.2);
  assert.equal(candidateEstimate(point, {gps: {lat: point.lat + .01, lon: point.lon}, camera}).group, 2);
  assert.equal(candidateEstimate(point, {gps: {lat: point.lat, lon: point.lon}, camera: null}).group, 1);
  assert.equal(candidateEstimate(point, {gps: null, camera}).group, 3);
  assert.equal(cameraMetadata({...data, GimbalPitchDegree: -45}), null, 'oblique images use distance only');
  assert.equal(cameraMetadata({...data, RelativeAltitude: null}), null, 'missing height must not be interpreted as zero');
  assert.equal(cameraMetadata({...data, FocalLengthIn35mmFormat: 0}), null);
});

test('ranking keeps uncertain and outside images and supports distance-only ordering', () => {
  const point = {lat: 35, lon: -106}, camera = {altitude: 120, focal35: 24, pitch: -90};
  const images = [
    {file: {name: 'outside'}, gps: {lat: 35.003, lon: -106}, camera},
    {file: {name: 'near'}, gps: {lat: 35.001, lon: -106}, camera},
    {file: {name: 'unknown'}, gps: {lat: 35.0001, lon: -106}, camera: null},
    {file: {name: 'no-gps'}, gps: null, camera}
  ];
  const names = mode => rankCandidates(point, images, mode).map(item => item.img.file.name);
  assert.deepEqual(names('coverage'), ['near', 'unknown', 'outside', 'no-gps']);
  assert.deepEqual(names('distance'), ['unknown', 'near', 'outside', 'no-gps']);
});

test('imports existing observations by name while retaining original survey coordinates', () => {
  const {crs, points} = parsePoints(readFileSync('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt', 'utf8'));
  const result = parseObservations(readFileSync('../../../testing/gcp_file_1796014259516_vunit-m.txt', 'utf8'), crs, points);
  assert.ok(result.differences.includes('3_T2'));
  assert.deepEqual(result.picks.get(JSON.stringify(['6_T1', 'DJI_20260502124237_0030_V.JPG'])), {x: 3323, y: 875.5});
  assert.match(exportPicks(crs, points, result.picks), /1520625\.622\t1567821\.162\t1665\.3952\t3323\.00\t875\.50/);
  assert.throws(() => parseObservations('EPSG:4326\n1 2 3 4 5 image.jpg 6_T1', crs, points), /CRS/);
  assert.throws(() => parseObservations(`${crs}\n1 2 3 4 5 image.jpg unknown`, crs, points), /Unknown GCP/);
  assert.throws(() => parseObservations(`${crs}\n1 2 3 -4 5 image.jpg 6_T1`, crs, points), /Invalid observation/);
  assert.throws(() => parseObservations(`${crs}\n1 2 3 4 5 image.jpg 6_T1\n1 2 3 6 7 image.jpg 6_T1`, crs, points), /Duplicate/);
});

test('validates and restores session observations and image identity metadata', () => {
  const source = readFileSync('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt', 'utf8');
  const value = {version: 1, source, observations: [{id: '6_T1', filename: 'a.jpg', x: 23.5, y: 7}], images: [{name: 'a.jpg', size: 30, lastModified: 42}], selectedPoint: '6_T1'};
  const result = parseSession(value);
  assert.equal(result.accepted.get(JSON.stringify(['6_T1', 'a.jpg'])).x, 23.5);
  assert.equal(result.images.get('a.jpg').lastModified, 42);
  assert.throws(() => parseSession({...value, observations: [{id: 'bad', filename: 'a.jpg', x: 1, y: 2}]}), /invalid observation/);
  assert.throws(() => parseSession({...value, observations: [...value.observations, ...value.observations]}), /duplicate/);
});

test('the webpack bundle transforms the sample CRS', async () => {
  const outputPath = path.resolve(__dirname, 'build-test');
  await new Promise((resolve, reject) => webpack({
    mode: 'development', target: 'node', entry: path.resolve(__dirname, 'core.js'),
    output: {path: outputPath, filename: 'core.cjs', library: {type: 'commonjs2'}}
  }, (error, stats) => error || stats.hasErrors() ? reject(error || new Error(stats.toString())) : resolve()));
  const bundled = require(path.join(outputPath, 'core.cjs'));
  const input = readFileSync(path.resolve(__dirname, '../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt'), 'utf8');
  const points = bundled.parsePoints(input).points;
  assert.equal(points.length, 17);
  assert.ok(Math.abs(points.find(p => p.id === '6_T1').lat - 35.3085186) < 0.00001);
});
