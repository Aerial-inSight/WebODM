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

function imageHeading(data) {
  for (const value of [data && data.FlightYawDegree, data && data.GimbalYawDegree]) {
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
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

// A profile identifies a particular surveyed location, not merely a target
// style. Refuse automatic reuse if the coordinate system or location changes.
function compareProfile(profile, crs, points) {
  if (!profile || profile.version !== 1 || typeof profile.source !== 'string' || !Array.isArray(profile.references)) throw new Error('Invalid or unsupported reference profile.');
  const old = parsePoints(profile.source);
  const sameCrs = old.crs.replace(/\s+/g, ' ') === crs.replace(/\s+/g, ' ');
  const oldPoints = new Map(old.points.map(point => [point.id, point]));
  const statuses = new Map(points.map(point => {
    const previous = oldPoints.get(point.id);
    return [point.id, !previous ? 'new' : !sameCrs ? 'crs-changed' : ['x', 'y', 'z'].some(k => Number(point[k]) !== Number(previous[k])) ? 'moved' : 'unchanged'];
  }));
  return {statuses, missing: old.points.filter(point => !statuses.has(point.id)).map(point => point.id), sameCrs};
}

// A site profile contains original pixels and survey coordinates; it is not a
// trained neural network. Validate its structure before using it for matching.
function parseSiteProfile(value) {
  if (!value || value.kind !== 'webodm-gcp-site-profile' || value.version !== 1 || typeof value.source !== 'string' || !Array.isArray(value.images) || !Array.isArray(value.references) || !value.images.length || !value.references.length || value.images.length > 1000 || value.references.length > 3000) throw new Error('Invalid or unsupported site profile.');
  const {crs, points} = parsePoints(value.source), ids = new Set(points.map(p => p.id)), images = new Map();
  for (const image of value.images) {
    if (!image || typeof image.id !== 'string' || !image.id || images.has(image.id) || typeof image.name !== 'string' || !image.name || /[\\/\s]/.test(image.name) || !['image/jpeg', 'image/png'].includes(image.type) || !Number.isSafeInteger(image.size) || image.size <= 0 || image.size > 64 * 1024 * 1024 || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1024 || image.height < 1024 || image.width > 50000 || image.height > 50000 || !(image.heading === null || Number.isFinite(image.heading)) || typeof image.data !== 'string') throw new Error('The profile contains invalid image metadata.');
    const prefix = `data:${image.type};base64,`;
    if (!image.data.startsWith(prefix)) throw new Error('The profile contains invalid image data.');
    const encoded = image.data.slice(prefix.length);
    if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0) !== image.size) throw new Error('The profile contains invalid image data.');
    images.set(image.id, image);
  }
  const references = new Map(), pairs = new Set();
  for (const ref of value.references) {
    const image = ref && images.get(ref.imageId);
    if (!ref || !ids.has(ref.id) || !image || !Number.isFinite(ref.x) || !Number.isFinite(ref.y) || ref.x < 0 || ref.y < 0 || ref.x >= image.width || ref.y >= image.height) throw new Error('The profile contains an invalid reference pick.');
    const pair = JSON.stringify([ref.id, ref.imageId]);
    if (pairs.has(pair)) throw new Error('The profile contains duplicate reference picks.');
    pairs.add(pair);
    if (!references.has(ref.id)) references.set(ref.id, []);
    references.get(ref.id).push({id: ref.id, imageId: ref.imageId, x: ref.x, y: ref.y});
  }
  return {kind: value.kind, version: 1, source: value.source, crs, points, images, references};
}

function matchCrop(width, height, point, size = 1024) {
  if (![width, height, point && point.x, point && point.y, size].every(Number.isFinite) || width < size || height < size || size <= 0 || point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) return null;
  const x = Math.max(0, Math.min(width - size, point.x - size / 2));
  const y = Math.max(0, Math.min(height - size, point.y - size / 2));
  return {x, y, size, pointX: point.x - x, pointY: point.y - y};
}

function rotationGeometry(width, height, degrees) {
  const radians = degrees * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  return {width: Math.abs(width * cos) + Math.abs(height * sin), height: Math.abs(width * sin) + Math.abs(height * cos), sourceWidth: width, sourceHeight: height, cos, sin};
}

function inverseRotation(geometry, x, y) {
  const dx = x - geometry.width / 2, dy = y - geometry.height / 2;
  return {x: geometry.cos * dx + geometry.sin * dy + geometry.sourceWidth / 2, y: -geometry.sin * dx + geometry.cos * dy + geometry.sourceHeight / 2};
}

function rotationCandidates(reference, candidate, thorough) {
  const angles = [], add = n => { const angle = ((Math.round(n * 10) / 10) % 360 + 360) % 360; if (!angles.some(x => Math.abs(x - angle) < 1 || Math.abs(x - angle) > 359)) angles.push(angle); };
  if (Number.isFinite(reference) && Number.isFinite(candidate)) {
    const delta = candidate - reference;
    add(delta); add(-delta); add(delta + 180); add(-delta + 180);
  }
  add(0); add(180);
  if (thorough) for (let angle = 15; angle < 360; angle += 15) add(angle);
  return angles;
}

// Fit a local affine transform using consensus rather than trusting individual
// neural-network correspondences. An unsupported location must be skipped.
function projectMatches(from, to, point, width, height, radius = 120) {
  if (!Array.isArray(from) || !Array.isArray(to) || from.length !== to.length || from.length < 6) return null;
  const valid = from.map((p, i) => ({p, q: to[i]})).filter(({p, q}) =>
    Array.isArray(p) && Array.isArray(q) && [...p, ...q].every(Number.isFinite));
  if (valid.length < 6) return null;
  function fit(a, b, c) {
    const det = (b.p[0] - a.p[0]) * (c.p[1] - a.p[1]) - (c.p[0] - a.p[0]) * (b.p[1] - a.p[1]);
    if (Math.abs(det) < 4) return null;
    return p => {
      const u = ((p[0] - a.p[0]) * (c.p[1] - a.p[1]) - (p[1] - a.p[1]) * (c.p[0] - a.p[0])) / det;
      const v = ((b.p[0] - a.p[0]) * (p[1] - a.p[1]) - (b.p[1] - a.p[1]) * (p[0] - a.p[0])) / det;
      return [a.q[0] + u * (b.q[0] - a.q[0]) + v * (c.q[0] - a.q[0]), a.q[1] + u * (b.q[1] - a.q[1]) + v * (c.q[1] - a.q[1])];
    };
  }
  let seed = 9173, best = null;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % valid.length; };
  for (let i = 0; i < 350; i++) {
    const f = fit(valid[random()], valid[random()], valid[random()]); if (!f) continue;
    const inliers = valid.filter(({p, q}) => { const out = f(p); return Math.hypot(out[0] - q[0], out[1] - q[1]) <= 3; });
    if (!best || inliers.length > best.length) best = inliers;
  }
  if (!best || best.length < 8 || best.length / valid.length < 0.2) return null;
  const local = best.filter(({p}) => Math.hypot(p[0] - point[0], p[1] - point[1]) <= radius);
  if (local.length < 6) return null;
  // Fit least-squares affine map on local inliers with a centered covariance.
  const mean = axis => local.reduce((sum, v) => sum + v[axis][0], 0) / local.length;
  const px = mean('p'), qx = mean('q');
  const py = local.reduce((sum, v) => sum + v.p[1], 0) / local.length;
  const qy = local.reduce((sum, v) => sum + v.q[1], 0) / local.length;
  let xx = 0, xy = 0, yy = 0, ux = 0, uy = 0, vx = 0, vy = 0;
  for (const {p, q} of local) { const x = p[0] - px, y = p[1] - py, u = q[0] - qx, v = q[1] - qy; xx += x*x; xy += x*y; yy += y*y; ux += u*x; uy += u*y; vx += v*x; vy += v*y; }
  const det = xx*yy - xy*xy; if (det < 100) return null;
  const a = (ux*yy - uy*xy)/det, b = (uy*xx - ux*xy)/det, c = (vx*yy - vy*xy)/det, d = (vy*xx - vx*xy)/det;
  const x = qx + a*(point[0]-px) + b*(point[1]-py), y = qy + c*(point[0]-px) + d*(point[1]-py);
  const scale = a*d-b*c;
  if (!Number.isFinite(x) || !Number.isFinite(y) || scale < 0.25 || scale > 4 || x < 0 || y < 0 || x >= width || y >= height) return null;
  // Avoid extrapolating far beyond the support of the local matches.
  if (Math.hypot(point[0]-px, point[1]-py) > radius * 0.65) return null;
  return {x, y, inliers: local.length};
}

module.exports = {distance, reviewCropGeometry, cameraMetadata, imageHeading, candidateEstimate, rankCandidates, parsePoints, exportPicks, parseObservations, parseSession, compareProfile, parseSiteProfile, matchCrop, rotationGeometry, inverseRotation, rotationCandidates, projectMatches};
