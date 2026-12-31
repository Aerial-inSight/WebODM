const IMAGE = /\.(jpe?g|tiff?|png)$/i;
const VIDEO = /\.(mp4|mov|avi|mkv|m4v)$/i;
const CONTROL = /\.txt$/i;

function nameOf(file) { return String(file.name || ''); }
function uploadName(file) { return String(file.upload && file.upload.filename || file.name || ''); }
function classify(files) {
  const images = [], videos = [], controls = [], sidecars = [], other = [];
  files.forEach(file => {
    const name = nameOf(file);
    if (IMAGE.test(name) || String(file.type || '').startsWith('image/')) images.push(file);
    else if (VIDEO.test(name) || String(file.type || '').startsWith('video/')) videos.push(file);
    else if (['geo.txt', 'image_groups.txt'].includes(uploadName(file).toLowerCase())) sidecars.push(file);
    else if (CONTROL.test(name) || String(file.type || '').startsWith('text/')) controls.push(file);
    else other.push(file);
  });
  return {images, videos, controls, sidecars, other};
}

function validCrs(crs) {
  return /^EPSG:\d+(?:\s|$)/i.test(crs) || /^\+proj\s*=/i.test(crs) || /^WGS84(?:\s|$)/i.test(crs);
}

function validateControl(text, images, dimensions = new Map()) {
  const issues = [], observations = [], points = new Map(), pairs = new Set();
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const headerIndex = lines.findIndex(line => line.trim() && !line.trim().startsWith('#'));
  if (headerIndex < 0) return {crs: '', issues: ['Control file is empty.'], observations, points};
  const crs = lines[headerIndex].trim();
  if (!validCrs(crs)) issues.push('CRS header is unrecognized; verify the coordinate reference definition.');
  const byExact = new Map(), byCase = new Map();
  images.forEach(image => {
    const name = uploadName(image);
    byExact.set(name, (byExact.get(name) || 0) + 1);
    const lower = name.toLowerCase(); byCase.set(lower, (byCase.get(lower) || 0) + 1);
  });
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i].trim(); if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/), nums = parts.slice(0, 5).map(Number);
    if (parts.length < 6 || nums.length !== 5 || !nums.every(Number.isFinite) || nums[3] < 0 || nums[4] < 0) {
      issues.push(`Line ${i + 1}: expected finite X Y Z pixel-X pixel-Y and an image name; pixel coordinates must be nonnegative.`); continue;
    }
    const [x, y, z, px, py] = nums, filename = parts[5], id = parts[6] || null;
    const coord = JSON.stringify([x, y, z]), pointKey = id ? `id:${id}` : `xyz:${coord}`;
    const old = points.get(pointKey);
    if (old && old.coord !== coord) issues.push(`Line ${i + 1}: point ${id} has inconsistent coordinates.`);
    if (!old) points.set(pointKey, {id, coord, count: 0});
    points.get(pointKey).count++;
    const pair = JSON.stringify([pointKey, filename]);
    if (pairs.has(pair)) issues.push(`Line ${i + 1}: duplicate observation for ${id || 'the same coordinates'} in ${filename}.`);
    pairs.add(pair);
    const exact = byExact.get(filename) || 0;
    if (exact > 1) issues.push(`Line ${i + 1}: image name ${filename} is ambiguous among selected upload names.`);
    else if (!exact) issues.push(`Line ${i + 1}: image ${filename} ${byCase.has(filename.toLowerCase()) ? 'matches only with different capitalization; verify the upload name' : 'is not among selected upload names'}.`);
    const size = dimensions.get(filename);
    if (size && (px >= size.width || py >= size.height)) issues.push(`Line ${i + 1}: pixel coordinates are outside ${filename} (${size.width} × ${size.height}).`);
    observations.push({x, y, z, px, py, filename, id});
  }
  if (!observations.length) issues.push('No valid control observations were found.');
  return {crs, issues, observations, points};
}

function dimensionsFromHeader(bytes) {
  const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const u16 = i => (a[i] << 8) | a[i + 1];
  const u32 = i => ((a[i] * 0x1000000) + (a[i + 1] << 16) + (a[i + 2] << 8) + a[i + 3]) >>> 0;
  if (a.length >= 24 && [137,80,78,71,13,10,26,10].every((v, i) => a[i] === v)) return {width: u32(16), height: u32(20)};
  if (a.length < 4 || a[0] !== 0xff || a[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < a.length) {
    if (a[i] !== 0xff) break;
    while (a[i] === 0xff) i++;
    const marker = a[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= a.length) break;
    const len = u16(i);
    if (len < 2 || i + len > a.length) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && len >= 7) return {width: u16(i + 5), height: u16(i + 3)};
    i += len;
  }
  return null;
}

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value); return Number.isFinite(n) ? n : null;
}
function metadataSummary(meta) {
  meta = meta || {};
  const lat = finite(meta.latitude), lon = finite(meta.longitude);
  const gps = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? {lat, lon} : null;
  const width = finite(meta.ExifImageWidth ?? meta.ImageWidth ?? meta.PixelXDimension);
  const height = finite(meta.ExifImageHeight ?? meta.ImageHeight ?? meta.PixelYDimension);
  const rawAltitude = finite(meta.GPSAltitude), altitude = rawAltitude !== null && finite(meta.GPSAltitudeRef) === 1 ? -Math.abs(rawAltitude) : rawAltitude;
  return {gps, altitude, relativeAltitude: finite(meta.RelativeAltitude),
    heading: finite(meta.FlightYawDegree ?? meta.GimbalYawDegree ?? meta.GPSImgDirection),
    make: String(meta.Make || '').trim(), model: String(meta.Model || '').trim(),
    captured: meta.DateTimeOriginal || null, width: width > 0 ? width : null, height: height > 0 ? height : null};
}

function distance(a, b) {
  const rad = Math.PI / 180, dlat = (b.lat - a.lat) * rad, dlon = (b.lon - a.lon) * rad;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dlon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function outliers(records) {
  const withGps = records.filter(r => r.gps);
  if (withGps.length < 4) return [];
  const median = values => { values.sort((a,b) => a-b); const i = Math.floor(values.length / 2); return values.length % 2 ? values[i] : (values[i-1] + values[i]) / 2; };
  const center = {lat: median(withGps.map(r => r.gps.lat)), lon: median(withGps.map(r => r.gps.lon))};
  const distances = withGps.map(r => distance(center, r.gps));
  const limit = Math.max(1000, median([...distances]) * 10);
  return withGps.filter((r, i) => distances[i] > limit);
}

function gpsJumps(records) {
  const dated = records.filter(r => r.gps && r.captured && Number.isFinite(new Date(r.captured).getTime()))
    .slice().sort((a, b) => new Date(a.captured) - new Date(b.captured));
  if (dated.length < 4) return [];
  const distances = dated.slice(1).map((r, i) => distance(dated[i].gps, r.gps));
  const sorted = distances.slice().sort((a,b) => a-b), mid = Math.floor(sorted.length / 2);
  const typical = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const limit = Math.max(100, typical * 8);
  return distances.map((meters, i) => ({from: dated[i], to: dated[i + 1], meters})).filter(item => item.meters > limit);
}

module.exports = {classify, nameOf, uploadName, validCrs, validateControl, dimensionsFromHeader, metadataSummary, outliers, gpsJumps};
