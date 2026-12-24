import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import exifr from 'exifr';
import {cameraMetadata, rankCandidates, reviewCropGeometry, parsePoints, exportPicks, parseObservations, parseSession} from './core';
import './picker.css';

const root = document.getElementById('gcp-picker-root');
root.innerHTML = `<section class="gcp-picker">
  <h2>GCP Picker <small>Experimental</small></h2>
  <p>Session data is saved in this browser profile on this computer. Image files are not saved and must be reselected after reopening. Map tiles come from OpenStreetMap or Esri. Distances do not guarantee visibility.</p>
  <div class="inputs"><label>GCP file <input id="gcp-file" type="file" accept=".txt,.csv"></label>
    <label>Images <input id="images" type="file" accept="image/jpeg,image/png,image/tiff" multiple></label>
    <label>Import existing GCP picks <input id="import-picks" type="file" accept=".txt,.csv"></label>
    <label>Open session backup <input id="load-session" type="file" accept=".json,application/json"></label>
    <label>Distance filter (meters; blank shows all) <input id="radius" type="number" min="0" step="1" placeholder="All distances"></label>
    <label><input id="unknown" type="checkbox" checked> Include images without GPS</label>
    <button id="save-session" type="button">Download session backup</button>
    <button id="new-session" type="button">Start new session</button>
    <button id="export" type="button">Export accepted picks</button></div>
  <div id="session-status" role="status"></div><div id="gcp-status" role="status"></div><div id="status" role="status"></div>
  <div class="workspace"><div><h3>Control points</h3><div id="map"></div><div class="gcp-legend"><span class="legend-dot unpicked"></span> No accepted picks <span class="legend-dot picked"></span> Has accepted picks <span class="legend-dot selected"></span> Selected outline</div><select id="points" size="10" aria-label="Control points"></select></div>
  <div><h3>Images</h3><label>Rank images <select id="ranking"><option value="coverage">Estimated coverage, then distance</option><option value="distance">Distance only</option></select></label><p class="ranking-help">Coverage is a rough nadir estimate using camera metadata and takeoff-relative altitude, not proof of visibility. All images remain available unless filtered.</p><label><input id="picked-only" type="checkbox"> Show only images with picks for this GCP</label><br><label><input id="hide-picked" type="checkbox"> Hide images already picked for this GCP</label><br><label class="thumbnail-size-control">Thumbnail size <input id="thumbnail-size" type="range" min="80" max="220" step="10" value="100"> <output id="thumbnail-size-value">100 px</output></label><div id="image-count" aria-live="polite"></div><div id="image-list" aria-label="Ranked images"></div></div>
  <div><h3 id="image-title">Select an image</h3><p>Click the target to save or replace its pick. Use the left and right arrow keys to move between shown images. Coordinates are measured in original image pixels.</p>
    <div class="zoom-controls"><button id="zoom-out" type="button" aria-label="Zoom out">−</button> <button id="zoom-in" type="button" aria-label="Zoom in">+</button> <button id="zoom-reset" type="button">Fit</button> Scroll to zoom; drag to pan; click to pick</div>
    <div id="image-scroll" tabindex="0" aria-label="Image picker"><div id="image-view"><img id="image" draggable="false" alt="Selected aerial image"><span id="crosshair" aria-hidden="true">+</span></div></div>
    <div id="pick-info">No pick for this point and image</div>
    <button id="remove" type="button" disabled>Remove accepted pick</button>
    <button id="undo" type="button" disabled>Undo</button> <button id="redo" type="button" disabled>Redo</button></div></div>
  <p class="shortcut-help">Shortcuts: ← / → image · [ / ] GCP · Delete remove pick · G thumbnail grid · Ctrl+Z / Ctrl+Y undo/redo</p><p id="accepted-count"></p><section class="pick-review"><h3>Pick review <small id="review-heading"></small></h3>
  <p>Select a crop to open the image. Undo and redo apply to the latest pick changes across GCPs; history resets when a session is reopened.</p>
  <div id="review-empty" role="status"></div><div id="review-grid" aria-label="Picked images for the selected GCP"></div></section></section>`;
const el = id => document.getElementById(id);
const state = {source: '', crs: '', points: [], images: [], inventory: new Map(), point: null, image: null, savedImage: null, accepted: new Map(), objectUrl: null, generation: 0, zoom: 1};
const map = L.map('map').setView([0, 0], 2);
const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'}).addTo(map);
const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
});
L.control.layers({'Street': street, 'Satellite': satellite}, null, {collapsed: false}).addTo(map);
const markers = L.layerGroup().addTo(map);
const status = message => { el('status').textContent = message; };
const key = () => state.point && state.image ? JSON.stringify([state.point.id, state.image.file.name]) : null;
const sessionKey = 'webodm-gcp-picker-session-v1';
let autosaveBlocked = false;
const history = {undo: [], redo: []};
let reviewObserver = null;

function clearHistory() { history.undo = []; history.redo = []; updateHistory(); }
function updateHistory() { el('undo').disabled = !history.undo.length; el('redo').disabled = !history.redo.length; }
function applyChanges(changes, forward) {
  changes.forEach(change => {
    const value = forward ? change.after : change.before;
    if (value) state.accepted.set(change.pair, {...value}); else state.accepted.delete(change.pair);
  });
  updatePick(); updatePoints(); updateImages(); updateReview(); updateHistory(); autosave();
}
function recordChanges(changes) {
  const actual = changes.filter(change => JSON.stringify(change.before) !== JSON.stringify(change.after));
  if (!actual.length) return;
  history.undo.push(actual); if (history.undo.length > 100) history.undo.shift();
  history.redo = [];
  applyChanges(actual, true);
}
function stepHistory(forward) {
  const from = forward ? history.redo : history.undo, to = forward ? history.undo : history.redo;
  if (!from.length) return;
  const changes = from.pop(); to.push(changes); applyChanges(changes, forward);
  const target = changes.length === 1 ? ` for ${JSON.parse(changes[0].pair).join(' / ')}` : '';
  status(`${forward ? 'Redid' : 'Undid'} ${changes.length} pick ${changes.length === 1 ? 'change' : 'changes'}${target}.`);
}

function snapshot() {
  return {version: 1, source: state.source, observations: Array.from(state.accepted, ([pair, pick]) => {
    const [id, filename] = JSON.parse(pair); return {id, filename, x: pick.x, y: pick.y};
  }), images: Array.from(state.inventory.values()), selectedPoint: state.point ? state.point.id : null,
  selectedImage: state.image ? state.image.file.name : state.savedImage};
}
function autosave() {
  if (!state.source || autosaveBlocked) return;
  try {
    localStorage.setItem(sessionKey, JSON.stringify(snapshot()));
    el('session-status').textContent = 'Session saved in this browser. Download a backup for safekeeping.';
  } catch (error) {
    el('session-status').textContent = `Automatic session save failed: ${error.message}. Download a session backup now.`;
  }
}
function download(contents, name, type) {
  const url = URL.createObjectURL(new Blob([contents], {type}));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function clearImages() {
  ++state.generation;
  state.images.forEach(img => URL.revokeObjectURL(img.thumbnailUrl));
  state.images = []; state.image = null;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = null; el('image').removeAttribute('src'); el('image-title').textContent = 'Select an image';
  el('images').value = '';
}
function restoreSession(value) {
  const restored = parseSession(value);
  clearImages();
  state.source = restored.source; state.crs = restored.crs; state.points = restored.points;
  state.accepted = restored.accepted; state.inventory = restored.images; state.savedImage = restored.selectedImage;
  clearHistory();
  state.point = state.points.find(point => point.id === restored.selectedPoint) || state.points[0];
  updatePoints(); updateImages(true); updatePick(); updateReview(true);
  map.fitBounds(L.latLngBounds(state.points.map(p => [p.lat, p.lon])), {padding: [20, 20], maxZoom: 18});
  el('gcp-status').textContent = `Restored ${state.points.length} control points and ${state.accepted.size} picks. Reselect the original images; picks for missing images are retained.`;
}

function updatePoints() {
  el('points').replaceChildren(); markers.clearLayers();
  const counts = new Map();
  state.accepted.forEach((pick, pair) => {
    const [id] = JSON.parse(pair);
    counts.set(id, (counts.get(id) || 0) + 1);
  });
  state.points.forEach((p, index) => {
    const count = counts.get(p.id) || 0;
    const name = `${p.id} — ${count} accepted ${count === 1 ? 'pick' : 'picks'}`;
    const option = new Option(name, String(index)); el('points').add(option);
    const tooltip = document.createElement('span'); tooltip.textContent = name;
    L.circleMarker([p.lat, p.lon], {
      radius: 8, color: p === state.point ? '#c32929' : '#fff', weight: p === state.point ? 3 : 2,
      fillColor: count ? '#16803c' : '#1765a3', fillOpacity: 1
    }).bindTooltip(tooltip).on('click', () => selectPoint(index)).addTo(markers);
  });
  if (state.point) el('points').value = String(state.points.indexOf(state.point));
}
function selectPoint(index) {
  state.point = state.points[index]; updatePoints(); updateImages(true); updateReview(true);
  openFirstCandidate(); updatePick(); autosave();
}
function openFirstCandidate() {
  const first = el('image-list').querySelector('.image-thumbnail');
  if (first) { selectImage(Number(first.dataset.index)); return; }
  state.image = null; state.savedImage = null;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = null; el('image').removeAttribute('src'); el('image-title').textContent = 'No matching images';
  updatePick();
}
function updateImages(resetScroll = false) {
  const radius = el('radius').value === '' ? Infinity : Number(el('radius').value);
  const ranked = rankCandidates(state.point, state.images, el('ranking').value);
  const visible = ranked.filter(({img, estimate}) => {
    const d = estimate.distance;
    const distanceMatches = d === null ? el('unknown').checked || !state.point : d <= radius;
    const picked = state.point && state.accepted.has(JSON.stringify([state.point.id, img.file.name]));
    const pickMatches = (!el('picked-only').checked || picked) && (!el('hide-picked').checked || !picked);
    return distanceMatches && pickMatches;
  });
  const grid = el('image-list');
  const previousScroll = grid.scrollTop;
  const fragment = document.createDocumentFragment();
  visible.forEach(({img, estimate}) => {
    const d = estimate.distance;
    const picked = state.point && state.accepted.has(JSON.stringify([state.point.id, img.file.name]));
    const distanceLabel = d === null ? estimate.label : `${Math.round(d)} m · ${estimate.label}`;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'image-thumbnail'; button.dataset.index = String(state.images.indexOf(img));
    if (picked) button.classList.add('has-pick');
    button.setAttribute('aria-pressed', String(img === state.image));
    button.setAttribute('aria-label', `${img.file.name}, ${distanceLabel}${picked ? ', accepted pick' : ''}`);
    button.title = `${img.file.name} — ${distanceLabel}${picked ? ' · Pick accepted' : ''}`;
    const preview = document.createElement('img');
    preview.src = img.thumbnailUrl; preview.alt = ''; preview.loading = 'lazy'; preview.decoding = 'async';
    const name = document.createElement('span'); name.className = 'thumbnail-name'; name.textContent = img.file.name;
    const info = document.createElement('span'); info.className = 'thumbnail-info'; info.textContent = `${distanceLabel}${picked ? ' · Pick accepted' : ''}`;
    button.append(preview, name, info); fragment.appendChild(button);
  });
  grid.replaceChildren(fragment);
  const selectedHidden = state.image && !visible.some(({img}) => img === state.image);
  el('image-count').textContent = `${visible.length} of ${state.images.length} images shown${selectedHidden ? ' · Current image is outside the filters' : ''}`;
  grid.scrollTop = resetScroll === true ? 0 : previousScroll;
  if (resetScroll === true) {
    requestAnimationFrame(() => { grid.scrollTop = 0; });
  }
}
function selectImage(index) {
  state.image = state.images[index];
  state.savedImage = state.image.file.name;
  el('image-list').querySelectorAll('.image-thumbnail').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.index) === index)));
  el('review-grid').querySelectorAll('.review-card').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filename === state.image.file.name)));
  state.zoom = 1; el('image-view').style.width = '100%';
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(state.image.file);
  el('image').src = state.objectUrl; el('image-title').textContent = state.image.file.name;
  updatePick(); autosave();
}
function updatePick() {
  const accepted = state.accepted.get(key());
  const pick = accepted;
  el('pick-info').textContent = pick ? `Accepted: ${pick.x.toFixed(2)}, ${pick.y.toFixed(2)} pixels` : 'No pick for this point and image';
  el('remove').disabled = !accepted;
  el('crosshair').style.display = pick ? 'block' : 'none';
  if (pick && el('image').naturalWidth) {
    el('crosshair').style.left = `${pick.x / el('image').naturalWidth * 100}%`;
    el('crosshair').style.top = `${pick.y / el('image').naturalHeight * 100}%`;
  }
  el('accepted-count').textContent = `${state.accepted.size} accepted observations`;
}
function renderReviewCrop(card, image, pick) {
  const canvas = card.querySelector('canvas'), message = card.querySelector('.review-placeholder');
  if (image.orientation !== 1 && image.orientation !== 'Horizontal (normal)') {
    message.textContent = 'Rotated image: crop unavailable'; return;
  }
  const preview = new Image();
  preview.onload = () => {
    if (!card.isConnected) return;
    const width = preview.naturalWidth, height = preview.naturalHeight;
    const crop = reviewCropGeometry(width, height, pick);
    if (!crop) {
      message.textContent = 'Pick outside image bounds'; return;
    }
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, 160, 160);
    ctx.drawImage(preview, crop.sx, crop.sy, crop.sw, crop.sh, crop.dx, crop.dy, crop.dw, crop.dh);
    canvas.hidden = false; message.hidden = true; card.querySelector('.review-crosshair').hidden = false;
  };
  preview.onerror = () => { if (card.isConnected) message.textContent = 'Image preview unavailable'; };
  preview.src = image.thumbnailUrl;
}
function updateReview(resetScroll = false) {
  const grid = el('review-grid'), previousScroll = grid.scrollTop;
  if (reviewObserver) reviewObserver.disconnect();
  const pendingCrops = new Map();
  const rows = [];
  if (state.point) state.accepted.forEach((pick, pair) => {
    const [id, filename] = JSON.parse(pair);
    if (id === state.point.id) rows.push({filename, pick});
  });
  rows.sort((a, b) => a.filename.localeCompare(b.filename));
  el('review-heading').textContent = state.point ? `— ${state.point.id}` : '';
  el('review-empty').textContent = rows.length ? `${rows.length} ${rows.length === 1 ? 'observation' : 'observations'}` : (state.point ? 'No picks for this GCP yet.' : 'Select a GCP to review its picks.');
  const files = new Map(state.images.map((image, index) => [image.file.name, {image, index}]));
  const fragment = document.createDocumentFragment();
  rows.forEach(({filename, pick}) => {
    const match = files.get(filename);
    const card = document.createElement('button'); card.type = 'button'; card.className = 'review-card'; card.dataset.filename = filename;
    card.setAttribute('aria-pressed', String(!!state.image && state.image.file.name === filename));
    card.setAttribute('aria-label', `${filename}, pick ${pick.x.toFixed(2)}, ${pick.y.toFixed(2)}${match ? '' : ', image not loaded'}`);
    card.disabled = !match;
    const crop = document.createElement('span'); crop.className = 'review-crop';
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 160; canvas.hidden = true;
    const message = document.createElement('span'); message.className = 'review-placeholder'; message.textContent = match ? 'Loading crop…' : 'Reselect image to review';
    const crosshair = document.createElement('span'); crosshair.className = 'review-crosshair'; crosshair.textContent = '+'; crosshair.hidden = true;
    crop.append(canvas, message, crosshair);
    const name = document.createElement('span'); name.className = 'review-name'; name.textContent = filename;
    const coordinates = document.createElement('span'); coordinates.className = 'review-coordinates'; coordinates.textContent = `${pick.x.toFixed(2)}, ${pick.y.toFixed(2)} px`;
    card.append(crop, name, coordinates);
    if (match) { card.dataset.index = String(match.index); pendingCrops.set(card, {image: match.image, pick}); }
    fragment.appendChild(card);
  });
  grid.replaceChildren(fragment);
  grid.scrollTop = resetScroll ? 0 : previousScroll;
  if ('IntersectionObserver' in window) {
    reviewObserver = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const crop = pendingCrops.get(entry.target);
      if (crop) { pendingCrops.delete(entry.target); reviewObserver.unobserve(entry.target); renderReviewCrop(entry.target, crop.image, crop.pick); }
    }), {root: grid, rootMargin: '100px'});
    pendingCrops.forEach((value, card) => reviewObserver.observe(card));
  } else pendingCrops.forEach((crop, card) => renderReviewCrop(card, crop.image, crop.pick));
}
el('gcp-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  if (state.accepted.size && !window.confirm('Loading another GCP file will discard accepted picks. Continue?')) { event.target.value = ''; return; }
  try {
    const source = await file.text();
    const parsed = parsePoints(source);
    if (autosaveBlocked && !window.confirm('A previous session could not be restored. Loading this GCP file may replace it. Continue?')) return;
    autosaveBlocked = false;
    state.source = source; state.crs = parsed.crs; state.points = parsed.points; state.accepted.clear(); state.point = state.points[0]; clearHistory();
    selectPoint(0);
    map.fitBounds(L.latLngBounds(state.points.map(p => [p.lat, p.lon])), {padding: [20, 20], maxZoom: 18});
    el('gcp-status').textContent = `Loaded ${state.points.length} control points. Source X, Y and Z values will be preserved.`;
    autosave();
  } catch (error) { el('gcp-status').textContent = `Could not load GCP file: ${error.message}`; }
});
el('images').addEventListener('change', async event => {
  const files = Array.from(event.target.files); if (!files.length) return;
  if (state.images.length && !window.confirm('Replace the displayed image set? Existing picks will be kept, including picks for images not selected.')) { event.target.value = ''; return; }
  const names = new Set();
  for (const file of files) {
    const nameKey = file.name.toLowerCase();
    if (/\s/.test(file.name) || names.has(nameKey)) { status('Image filenames must be unique (ignoring case) and contain no whitespace for GCP export.'); event.target.value = ''; return; }
    const original = state.inventory.get(nameKey);
    if (original && (original.name !== file.name || original.size !== file.size || original.lastModified !== file.lastModified)) {
      status(`Image ${file.name} does not match the previously selected file (name, size or modified time). Picks were retained; reselect the original image.`);
      event.target.value = ''; return;
    }
    names.add(nameKey);
  }
  const generation = ++state.generation;
  state.images.forEach(img => URL.revokeObjectURL(img.thumbnailUrl));
  state.image = null; state.images = [];
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl); state.objectUrl = null;
  el('image').removeAttribute('src'); el('image-title').textContent = 'Select an image'; updatePick(); updateReview();
  for (const file of files) {
    if (generation !== state.generation) return;
    let gps = null, orientation = 1, camera = null;
    try {
      let data;
      try { data = await exifr.parse(file, {gps: true, tiff: true, exif: true, xmp: true, translateValues: false}); }
      catch (_) { data = await exifr.parse(file, {gps: true, tiff: true}); }
      if (data && Number.isFinite(data.latitude) && Number.isFinite(data.longitude) && Math.abs(data.latitude) <= 90 && Math.abs(data.longitude) <= 180) gps = {lat: data.latitude, lon: data.longitude};
      if (data && data.Orientation) orientation = data.Orientation;
      camera = cameraMetadata(data);
    } catch (_) { /* Keep images with missing or unreadable metadata available. */ }
    if (generation !== state.generation) return;
    state.inventory.set(file.name.toLowerCase(), {name: file.name, size: file.size, lastModified: file.lastModified});
    state.images.push({file, gps, orientation, camera, thumbnailUrl: URL.createObjectURL(file)});
    status(`Reading image metadata: ${state.images.length} / ${files.length}`);
  }
  updateImages(); updateReview();
  const selected = state.images.findIndex(img => img.file.name === state.savedImage);
  if (selected >= 0) selectImage(selected);
  else if (state.point) openFirstCandidate();
  const loaded = new Set(state.images.map(img => img.file.name));
  const missing = new Set(Array.from(state.accepted.keys(), pair => JSON.parse(pair)[1]).filter(name => !loaded.has(name)));
  status(`Loaded ${state.images.length} images. ${missing.size ? `Picks for ${missing.size} unselected images are retained and will be exported.` : 'Images without GPS remain available.'}`);
  autosave();
});
el('import-picks').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  if (!state.source) { status('Load the original survey GCP file before importing observations.'); event.target.value = ''; return; }
  try {
    const result = parseObservations(await file.text(), state.crs, state.points);
    const conflicts = Array.from(result.picks.keys()).filter(pair => state.accepted.has(pair)).length;
    const details = result.differences.length ? `\n${result.differences.length} GCP(s) have coordinates that differ from the survey file: ${result.differences.join(', ')}. The original survey coordinates will be used in the export.` : '';
    const collision = conflicts ? `\n${conflicts} existing pick(s) will be replaced.` : '';
    if (!window.confirm(`Import ${result.picks.size} observations by GCP name and image filename? Verify they belong to the original images.${details}${collision}`)) { event.target.value = ''; return; }
    const changes = Array.from(result.picks, ([pair, pick]) => ({pair, before: state.accepted.get(pair) || null, after: pick}));
    recordChanges(changes);
    const loaded = new Set(state.images.map(img => img.file.name));
    const missing = new Set(Array.from(result.picks.keys(), pair => JSON.parse(pair)[1]).filter(name => !loaded.has(name)));
    status(`Imported ${result.picks.size} observations. ${missing.size} referenced image(s) are not currently loaded; their picks are retained.`);
  } catch (error) { status(`Could not import observations: ${error.message}`); }
  event.target.value = '';
});
el('save-session').addEventListener('click', () => {
  if (!state.source) { status('Load a GCP file before downloading a session backup.'); return; }
  download(JSON.stringify(snapshot(), null, 2), 'gcp-picker-session.json', 'application/json');
});
el('load-session').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  try {
    const value = JSON.parse(await file.text());
    parseSession(value);
    if ((state.source || autosaveBlocked) && !window.confirm('Opening this backup replaces the current session. Download a backup first if needed. Continue?')) return;
    restoreSession(value); autosaveBlocked = false; autosave();
  } catch (error) { el('session-status').textContent = `Could not open session: ${error.message}`; }
  finally { event.target.value = ''; }
});
el('new-session').addEventListener('click', () => {
  if (!window.confirm('Start a new session and discard the locally saved session? Download a backup first if needed.')) return;
  try { localStorage.removeItem(sessionKey); } catch (error) { el('session-status').textContent = `Could not clear saved session: ${error.message}`; return; }
  clearImages(); state.source = ''; state.crs = ''; state.points = []; state.point = null; state.savedImage = null;
  state.inventory.clear(); state.accepted.clear(); autosaveBlocked = false; clearHistory();
  el('gcp-file').value = ''; el('gcp-status').textContent = ''; status('');
  updatePoints(); updateImages(true); updatePick(); updateReview(true);
  el('session-status').textContent = 'Started a new session.';
});
el('points').addEventListener('change', e => selectPoint(Number(e.target.value)));
el('image-list').addEventListener('click', event => {
  const button = event.target.closest('.image-thumbnail');
  if (button) selectImage(Number(button.dataset.index));
});
el('review-grid').addEventListener('click', event => {
  const card = event.target.closest('.review-card');
  if (card && !card.disabled) { selectImage(Number(card.dataset.index)); updateImages(); }
});
el('undo').addEventListener('click', () => stepHistory(false));
el('redo').addEventListener('click', () => stepHistory(true));
function removeCurrentPick() {
  const pair = key(), before = state.accepted.get(pair);
  if (before) recordChanges([{pair, before, after: null}]);
}
document.addEventListener('keydown', event => {
  const editable = event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]');
  if (!editable && !event.altKey && (event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
    const redo = event.key.toLowerCase() === 'y' || event.shiftKey;
    if ((redo ? history.redo : history.undo).length) { event.preventDefault(); stepHistory(redo); }
    return;
  }
  if (!editable && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !(event.target instanceof Element && event.target.closest('.leaflet-container'))) {
    if ((event.key === '[' || event.key === ']') && state.point) {
      const next = state.points.indexOf(state.point) + (event.key === ']' ? 1 : -1);
      event.preventDefault();
      if (next >= 0 && next < state.points.length) selectPoint(next);
      return;
    }
    if (event.key === 'Delete' && state.accepted.has(key())) { event.preventDefault(); removeCurrentPick(); return; }
    if (event.key.toLowerCase() === 'g') {
      const grid = el('image-list');
      const button = grid.querySelector('.image-thumbnail[aria-pressed="true"]') || grid.querySelector('.image-thumbnail');
      if (button) { event.preventDefault(); button.focus(); }
      return;
    }
  }
  if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !state.image) return;
  if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable], .leaflet-container')) return;
  const grid = el('image-list');
  const buttons = Array.from(grid.querySelectorAll('.image-thumbnail'));
  const ranked = rankCandidates(state.point, state.images, el('ranking').value);
  const current = ranked.findIndex(item => item.img === state.image);
  if (current < 0 || !buttons.length) return;
  const available = new Map(buttons.map(button => [state.images[Number(button.dataset.index)], button]));
  const direction = event.key === 'ArrowRight' ? 1 : -1;
  let target = null;
  for (let i = current + direction; i >= 0 && i < ranked.length; i += direction) {
    if (available.has(ranked[i].img)) { target = available.get(ranked[i].img); break; }
  }
  event.preventDefault();
  if (!target) return;
  const gridRect = grid.getBoundingClientRect(), targetRect = target.getBoundingClientRect();
  if (targetRect.top < gridRect.top) grid.scrollTop += targetRect.top - gridRect.top;
  else if (targetRect.bottom > gridRect.bottom) grid.scrollTop += targetRect.bottom - gridRect.bottom;
  if (grid.contains(document.activeElement)) target.focus({preventScroll: true});
  selectImage(Number(target.dataset.index));
});
function refreshFilters(resetScroll = false) {
  updateImages(resetScroll);
  if (!state.image && state.point && el('image-list').querySelector('.image-thumbnail')) openFirstCandidate();
}
el('radius').addEventListener('input', () => refreshFilters()); el('unknown').addEventListener('change', () => refreshFilters());
el('ranking').addEventListener('change', () => refreshFilters(true));
el('picked-only').addEventListener('change', () => { if (el('picked-only').checked) el('hide-picked').checked = false; refreshFilters(true); });
el('hide-picked').addEventListener('change', () => { if (el('hide-picked').checked) el('picked-only').checked = false; refreshFilters(true); });
el('thumbnail-size').addEventListener('input', event => {
  el('image-list').style.setProperty('--thumbnail-size', `${event.target.value}px`);
  el('thumbnail-size-value').textContent = `${event.target.value} px`;
});
el('image').addEventListener('load', updatePick);
function zoom(factor, clientX, clientY) {
  const scroll = el('image-scroll'), image = el('image');
  if (!state.image || !image.naturalWidth) return;
  const viewport = scroll.getBoundingClientRect();
  const x = clientX === undefined ? viewport.left + scroll.clientWidth / 2 : clientX;
  const y = clientY === undefined ? viewport.top + scroll.clientHeight / 2 : clientY;
  const before = image.getBoundingClientRect();
  const px = (x - before.left) / before.width, py = (y - before.top) / before.height;
  const next = Math.max(1, Math.min(32, state.zoom * factor));
  if (next === state.zoom) return;
  state.zoom = next;
  el('image-view').style.width = `${next * 100}%`;
  const after = image.getBoundingClientRect();
  scroll.scrollLeft += after.left + px * after.width - x;
  scroll.scrollTop += after.top + py * after.height - y;
}
el('zoom-in').addEventListener('click', () => zoom(1.5));
el('zoom-out').addEventListener('click', () => zoom(1 / 1.5));
el('zoom-reset').addEventListener('click', () => { zoom(1 / state.zoom); });
el('image-scroll').addEventListener('wheel', event => {
  if (!state.image || !el('image').naturalWidth) return;
  event.preventDefault();
  zoom(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.003), event.clientX, event.clientY);
}, {passive: false});
let drag = null, suppressClick = false;
el('image').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  suppressClick = false;
  drag = {id: event.pointerId, x: event.clientX, y: event.clientY, left: el('image-scroll').scrollLeft, top: el('image-scroll').scrollTop, moved: false};
  event.currentTarget.setPointerCapture(event.pointerId);
});
el('image').addEventListener('pointermove', event => {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  el('image-scroll').classList.add('dragging');
  el('image-scroll').scrollLeft = drag.left - dx;
  el('image-scroll').scrollTop = drag.top - dy;
});
function endDrag(event) {
  if (!drag || drag.id !== event.pointerId) return;
  suppressClick = drag.moved;
  drag = null;
  el('image-scroll').classList.remove('dragging');
}
el('image').addEventListener('pointerup', endDrag);
el('image').addEventListener('pointercancel', endDrag);
el('image').addEventListener('click', event => {
  if (suppressClick) { suppressClick = false; return; }
  if (!state.point || !state.image || !event.currentTarget.complete || !event.currentTarget.naturalWidth) return;
  if (state.image.orientation !== 1 && state.image.orientation !== 'Horizontal (normal)') { status('This image has a rotated EXIF orientation. Picking is disabled to avoid exporting incorrect pixel coordinates.'); return; }
  const rect = event.currentTarget.getBoundingClientRect();
  const pick = {x: (event.clientX - rect.left) / rect.width * event.currentTarget.naturalWidth, y: (event.clientY - rect.top) / rect.height * event.currentTarget.naturalHeight};
  const pair = key(), before = state.accepted.get(pair) || null;
  el('image-scroll').focus({preventScroll: true});
  recordChanges([{pair, before, after: pick}]);
});
el('remove').addEventListener('click', removeCurrentPick);
el('export').addEventListener('click', () => {
  if (!state.accepted.size) { status('Accept at least one pick before exporting.'); return; }
  download(exportPicks(state.crs, state.points, state.accepted), 'gcp_list.txt', 'text/plain');
});
window.addEventListener('storage', event => {
  if (event.key === sessionKey) {
    autosaveBlocked = true;
    el('session-status').textContent = 'The saved session changed in another window. Automatic saving is paused here to prevent overwriting it. Download a backup of this window before continuing.';
  }
});
try {
  const saved = localStorage.getItem(sessionKey);
  if (saved) { restoreSession(JSON.parse(saved)); el('session-status').textContent = 'Previous session restored from this browser. Reselect the original images.'; }
  else el('session-status').textContent = 'No saved session yet. Load a survey GCP file to begin.';
} catch (error) {
  autosaveBlocked = true;
  el('session-status').textContent = `Could not restore or access the saved session: ${error.message}. Automatic saving is paused; download a backup or start a new session.`;
}
