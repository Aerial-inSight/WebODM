const proj4Module = require('proj4');
const proj4 = proj4Module.default || proj4Module;

function distance(a, b) {
  const rad = Math.PI / 180;
  const dlat = (b.lat - a.lat) * rad, dlon = (b.lon - a.lon) * rad;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dlon / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function reviewCropGeometry(width, height, pick) {
  if (!pick || !Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(pick.x) || !Number.isFinite(pick.y) || width <= 0 || height <= 0 || pick.x < 0 || pick.y < 0 || pick.x >= width || pick.y >= height) return null;
  const half = 16, scale = 160 / (half * 2);
  const left = pick.x - half, top = pick.y - half;
  const sx = Math.max(0, left), sy = Math.max(0, top);
  const right = Math.min(width, pick.x + half), bottom = Math.min(height, pick.y + half);
  return {sx, sy, sw: right - sx, sh: bottom - sy, dx: (sx - left) * scale, dy: (sy - top) * scale, dw: (right - sx) * scale, dh: (bottom - sy) * scale};
}

// DJI's relative altitude is measured from the takeoff reference, not the
// terrain at this GCP. Use it only for a deliberately loose nadir estimate.
function cameraMetadata(data) {
  const number = value => value === null || value === undefined || value === '' ? null : Number(value);
  const altitude = number(data && data.RelativeAltitude);
  const focal35 = number(data && data.FocalLengthIn35mmFormat);
  const pitch = number(data && data.GimbalPitchDegree);
  if (![altitude, focal35, pitch].every(Number.isFinite) || altitude < 5 || altitude > 1000 || focal35 < 8 || focal35 > 300 || pitch < -100 || pitch > -80) return null;
  return {altitude, focal35, pitch};
}

function candidateEstimate(point, image) {
  if (!point || !image.gps) return {distance: null, group: 3, label: point ? 'GPS unavailable' : 'Select a GCP'};
  const d = distance(point, image.gps);
  if (!image.camera) return {distance: d, group: 1, label: 'Distance only'};
  // 43.27 mm is the diagonal of a 36 x 24 mm full-frame sensor. Inflate the
  // radius to tolerate unknown elevation, tilt, calibration and GPS errors.
  const radius = image.camera.altitude * Math.hypot(36, 24) / (2 * image.camera.focal35);
  const limit = radius * 1.5 + 20;
  return d <= limit
    ? {distance: d, group: 0, label: 'Near estimated footprint'}
    : {distance: d, group: 2, label: 'Outside estimated footprint'};
}

function rankCandidates(point, images, mode) {
  return images.map(img => ({img, estimate: candidateEstimate(point, img)})).sort((a, b) =>
    (mode === 'coverage' ? a.estimate.group - b.estimate.group : 0)
    || (a.estimate.distance === null ? Infinity : a.estimate.distance) - (b.estimate.distance === null ? Infinity : b.estimate.distance)
    || a.img.file.name.localeCompare(b.img.file.name));
}

function parsePoints(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  if (lines.length < 2) throw new Error('The file must contain a CRS line and at least one point.');
  const crs = lines.shift();
  const seen = new Set();
  const points = lines.map((line, index) => {
    const parts = line.includes(',') ? line.split(',').map(s => s.trim()) : line.split(/\s+/);
    if (parts.length !== 4 || !parts[0] || !parts.slice(1).every(v => v !== '' && Number.isFinite(Number(v)))) throw new Error(`Invalid point on data line ${index + 1}: expected name, X, Y, Z.`);
    if (/\s/.test(parts[0]) || seen.has(parts[0])) throw new Error(`Point names must be unique and contain no whitespace: ${parts[0]}`);
    seen.add(parts[0]);
    const [lon, lat] = proj4(crs, 'EPSG:4326', [Number(parts[1]), Number(parts[2])]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error(`Cannot transform coordinates for ${parts[0]}.`);
    return {id: parts[0], x: parts[1], y: parts[2], z: parts[3], lat, lon};
  });
  return {crs, points};
}

function exportPicks(crs, points, accepted) {
  const lines = [crs];
  accepted.forEach((pick, pair) => {
    const [id, filename] = JSON.parse(pair), p = points.find(point => point.id === id);
    if (!p) throw new Error(`Unknown control point: ${id}`);
    lines.push([p.x, p.y, p.z, pick.x.toFixed(2), pick.y.toFixed(2), filename, p.id].join('\t'));
  });
  return lines.join('\n') + '\n';
}

function parseObservations(text, crs, points) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  if (lines.length < 2) throw new Error('Observation file has no observations.');
  if (lines.shift().replace(/\s+/g, ' ') !== crs.replace(/\s+/g, ' ')) throw new Error('The observation CRS does not match the survey file.');
  const byId = new Map(points.map(p => [p.id, p]));
  const picks = new Map(), differences = new Set();
  lines.forEach((line, index) => {
    const parts = line.split(/\s+/);
    if (parts.length !== 7 || !parts.slice(0, 5).every(v => v !== '' && Number.isFinite(Number(v))) || Number(parts[3]) < 0 || Number(parts[4]) < 0) throw new Error(`Invalid observation on line ${index + 2}; expected X Y Z pixel-X pixel-Y filename GCP-name.`);
    const point = byId.get(parts[6]);
    if (!point) throw new Error(`Unknown GCP ${parts[6]} on line ${index + 2}.`);
    const pair = JSON.stringify([point.id, parts[5]]);
    if (picks.has(pair)) throw new Error(`Duplicate observation for ${point.id} and ${parts[5]}.`);
    if ([point.x, point.y, point.z].some((v, i) => Number(v) !== Number(parts[i]))) differences.add(point.id);
    picks.set(pair, {x: Number(parts[3]), y: Number(parts[4])});
  });
  return {picks, differences: Array.from(differences)};
}

function parseSession(value) {
  if (!value || value.version !== 1 || typeof value.source !== 'string' || !Array.isArray(value.observations) || !Array.isArray(value.images)) throw new Error('Invalid or unsupported session file.');
  const {crs, points} = parsePoints(value.source);
  const ids = new Set(points.map(point => point.id));
  const accepted = new Map();
  for (const item of value.observations) {
    if (!item || !ids.has(item.id) || typeof item.filename !== 'string' || !item.filename || /\s/.test(item.filename) || !Number.isFinite(item.x) || !Number.isFinite(item.y) || item.x < 0 || item.y < 0) throw new Error('The session contains an invalid observation.');
    const key = JSON.stringify([item.id, item.filename]);
    if (accepted.has(key)) throw new Error('The session contains duplicate observations.');
    accepted.set(key, {x: item.x, y: item.y});
  }
  const images = new Map();
  for (const image of value.images) {
    if (!image || typeof image.name !== 'string' || !image.name || /\s/.test(image.name) || !Number.isSafeInteger(image.size) || image.size < 0 || !Number.isFinite(image.lastModified) || images.has(image.name.toLowerCase())) throw new Error('The session contains invalid image metadata.');
    images.set(image.name.toLowerCase(), {name: image.name, size: image.size, lastModified: image.lastModified});
  }
  return {source: value.source, crs, points, accepted, images, selectedPoint: typeof value.selectedPoint === 'string' ? value.selectedPoint : null, selectedImage: typeof value.selectedImage === 'string' ? value.selectedImage : null};
}
module.exports = {distance, reviewCropGeometry, cameraMetadata, candidateEstimate, rankCandidates, parsePoints, exportPicks, parseObservations, parseSession};
