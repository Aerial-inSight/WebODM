import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import exifr from 'exifr';
import {cameraMetadata, imageHeading, rankCandidates, reviewCropGeometry, parsePoints, exportPicks, parseObservations, parseSession} from './core';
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
  <fieldset class="auto-pick"><legend>Experimental auto-pick</legend>
    <p>Pick the selected GCP manually in the open image first. The matcher searches the images currently shown in the grid, using a locally selected model. Suggestions may be wrong and must be reviewed. They are not included in exports until accepted and are not saved across sessions.</p>
    <label>EfficientLoFTR outdoor ONNX model <input id="auto-model" type="file" accept=".onnx"></label>
    <label>Processing device <select id="auto-device"><option value="auto">Automatic: GPU preferred</option><option value="cpu">CPU only</option></select></label>
    <label><input id="auto-thorough" type="checkbox"> Search additional orientations (much slower)</label>
    <label><input id="auto-refresh" type="checkbox" checked> Refresh remaining suggestions after correcting a pick</label>
    <button id="auto-start" type="button">Suggest picks for shown images</button> <button id="auto-skip" type="button" disabled>Skip current orientation</button> <button id="auto-cancel" type="button" disabled>Cancel matching</button>
    <span id="auto-backend" role="status"></span> <span id="auto-status" role="status"></span>
    <div id="auto-skip-note" role="status"></div>
  </fieldset>
  <div class="workspace"><div><h3>Control points</h3><div id="map"></div><div class="gcp-legend"><span class="legend-dot unpicked"></span> No accepted picks <span class="legend-dot picked"></span> Has accepted picks <span class="legend-dot selected"></span> Selected outline</div><select id="points" size="10" aria-label="Control points"></select></div>
  <div><h3>Images</h3><label>Rank images <select id="ranking"><option value="coverage">Estimated coverage, then distance</option><option value="distance">Distance only</option></select></label><p class="ranking-help">Coverage is a rough nadir estimate using camera metadata and takeoff-relative altitude, not proof of visibility. All images remain available unless filtered.</p><label><input id="picked-only" type="checkbox"> Show only images with picks for this GCP</label><br><label><input id="hide-picked" type="checkbox"> Hide images already picked for this GCP</label><br><label><input id="suggested-only" type="checkbox"> Show only suggestions for this GCP</label><br><label class="thumbnail-size-control">Thumbnail size <input id="thumbnail-size" type="range" min="80" max="220" step="10" value="100"> <output id="thumbnail-size-value">100 px</output></label><div class="suggestion-actions"><button id="accept-all-suggestions" type="button" disabled>Accept all suggestions for this GCP</button> <button id="refresh-suggestions" type="button" disabled>Refresh suggestions</button><span id="suggestion-count"></span></div><div id="image-count" aria-live="polite"></div><div id="image-list" aria-label="Ranked images"></div></div>
  <div><h3 id="image-title">Select an image</h3><p>Click the target to save or replace its pick. Use the left and right arrow keys to move between shown images. Coordinates are measured in original image pixels.</p>
    <div class="zoom-controls"><button id="zoom-out" type="button" aria-label="Zoom out">−</button> <button id="zoom-in" type="button" aria-label="Zoom in">+</button> <button id="zoom-reset" type="button">Fit</button> Scroll to zoom; drag to pan; click to pick</div>
    <div id="image-scroll" tabindex="0" aria-label="Image picker"><div id="image-view"><img id="image" draggable="false" alt="Selected aerial image"><span id="crosshair" aria-hidden="true">+</span></div></div>
    <div id="pick-info">No pick for this point and image</div>
    <button id="accept-suggestion" type="button" disabled>Accept suggestion</button> <button id="reject-suggestion" type="button" disabled>Reject suggestion</button>
    <button id="remove" type="button" disabled>Remove accepted pick</button>
    <button id="undo" type="button" disabled>Undo</button> <button id="redo" type="button" disabled>Redo</button></div></div>
  <p class="shortcut-help">Shortcuts: ← / → image · [ / ] GCP · Delete remove pick · G thumbnail grid · Ctrl+Z / Ctrl+Y undo/redo</p><p id="accepted-count"></p></section>`;
const el = id => document.getElementById(id);
const state = {source: '', crs: '', points: [], images: [], inventory: new Map(), point: null, image: null, savedImage: null, accepted: new Map(), suggestions: new Map(), suggestionRevisions: new Map(), suggestionEpochs: new Map(), objectUrl: null, generation: 0, zoom: 1};
let autoWorker = null, autoJob = null, refreshTimer = null, pendingRefresh = null;
const queuedRefreshes = new Map();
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
let thumbnailObserver = null;

function clearHistory() { history.undo = []; history.redo = []; updateHistory(); }
function updateHistory() { el('undo').disabled = !history.undo.length; el('redo').disabled = !history.redo.length; }
function applyChanges(changes, forward) {
  changes.forEach(change => {
    state.suggestionEpochs.set(change.pair, (state.suggestionEpochs.get(change.pair) || 0) + 1);
    const value = forward ? change.after : change.before;
    if (value) { state.suggestions.delete(change.pair); state.accepted.set(change.pair, {...value}); } else state.accepted.delete(change.pair);
    if (!forward && change.suggestionBefore && !value) {
      const [id] = JSON.parse(change.pair), revision = state.suggestionRevisions.get(id) || 0;
      const old = change.suggestionBefore;
      const referenceChanged = old.referencePair && JSON.stringify(state.accepted.get(old.referencePair)) !== old.referencePick;
      state.suggestions.set(change.pair, {...old, stale: !!old.stale || (old.revision || 0) !== revision || !!referenceChanged});
    }
  });
  const changedPairs = new Set(changes.map(change => change.pair)), stalePoints = new Set();
  state.suggestions.forEach((suggestion, pair) => {
    if (suggestion.referencePair && changedPairs.has(suggestion.referencePair) && JSON.stringify(state.accepted.get(suggestion.referencePair)) !== suggestion.referencePick) {
      suggestion.stale = true; stalePoints.add(JSON.parse(pair)[0]);
    }
  });
  stalePoints.forEach(id => state.suggestionRevisions.set(id, (state.suggestionRevisions.get(id) || 0) + 1));
  if (autoJob && changedPairs.has(autoJob.pair) && !changes.some(change => change.pair === autoJob.pair && change.refreshOnChange)) {
    finishAuto('Matching stopped because the reference pick changed.');
  }
  updatePick(); updatePoints(); updateImages(); updateHistory(); autosave();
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
  const correction = changes.find(change => change.refreshOnChange);
  if (correction) {
    const [id] = JSON.parse(correction.pair);
    if ((autoJob && autoJob.pointId === id) || (pendingRefresh && pendingRefresh.point.id === id)) finishAuto('Matching stopped because a reference correction was undone or redone.');
    state.suggestionRevisions.set(id, (state.suggestionRevisions.get(id) || 0) + 1);
    suggestionsFor(id).forEach(({suggestion}) => { suggestion.stale = true; });
    updateImages(); updatePick();
  }
  const target = changes.length === 1 ? ` for ${JSON.parse(changes[0].pair).join(' / ')}` : '';
  status(`${forward ? 'Redid' : 'Undid'} ${changes.length} pick ${changes.length === 1 ? 'change' : 'changes'}${target}.${correction ? ' Remaining suggestions need refresh.' : ''}`);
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
  stopAuto('Matching stopped because the images changed.'); state.suggestions.clear(); state.suggestionRevisions.clear(); state.suggestionEpochs.clear();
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
  updatePoints(); updateImages(true); updatePick();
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
  state.point = state.points[index]; updatePoints(); updateImages(true);
  openFirstCandidate(); updatePick(); autosave();
}
function suggestionsFor(id) {
  return Array.from(state.suggestions, ([pair, suggestion]) => ({pair, suggestion}))
    .filter(({pair}) => JSON.parse(pair)[0] === id);
}
function updateSuggestionActions() {
  const items = state.point ? suggestionsFor(state.point.id) : [];
  const ready = items.filter(({suggestion}) => !suggestion.stale).length;
  const stale = items.length - ready;
  el('accept-all-suggestions').disabled = ready === 0;
  el('accept-all-suggestions').textContent = `Accept all ${ready} ready suggestions for this GCP`;
  el('refresh-suggestions').disabled = items.length === 0 || !!autoWorker || !!refreshTimer;
  el('suggestion-count').textContent = items.length ? `${ready} ready${stale ? ` · ${stale} need refresh` : ''} · Includes suggestions hidden by filters` : '';
}
function acceptSuggestions(pairs) {
  const changes = [];
  for (const pair of pairs) {
    const suggestion = state.suggestions.get(pair);
    if (!suggestion || suggestion.stale || state.accepted.has(pair)) continue;
    changes.push({pair, before: null, after: {x: suggestion.x, y: suggestion.y}, suggestionBefore: {...suggestion}});
  }
  recordChanges(changes);
  if (changes.length) status(`Accepted ${changes.length} ${changes.length === 1 ? 'suggestion' : 'suggestions'}.`);
}
function openFirstCandidate() {
  const first = el('image-list').querySelector('.image-thumbnail:not(:disabled)');
  if (first) { selectImage(Number(first.dataset.index)); return; }
  state.image = null; state.savedImage = null;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = null; el('image').removeAttribute('src'); el('image-title').textContent = 'No matching images';
  updatePick();
}
function updateImages(resetScroll = false) {
  const radius = el('radius').value === '' ? Infinity : Number(el('radius').value);
  const missing = [];
  if (el('picked-only').checked && state.point) {
    const loaded = new Set(state.images.map(image => image.file.name));
    state.accepted.forEach((pick, pair) => {
      const [id, filename] = JSON.parse(pair);
      if (id === state.point.id && !loaded.has(filename)) missing.push({file: {name: filename}, gps: null, camera: null, missing: true});
    });
  }
  const ranked = rankCandidates(state.point, state.images.concat(missing), el('ranking').value);
  const visible = ranked.filter(({img, estimate}) => {
    const d = estimate.distance;
    const distanceMatches = d === null ? el('unknown').checked || !state.point : d <= radius;
    const picked = state.point && state.accepted.has(JSON.stringify([state.point.id, img.file.name]));
    const suggested = state.point && state.suggestions.has(JSON.stringify([state.point.id, img.file.name]));
    const pickMatches = (!el('picked-only').checked || picked) && (!el('hide-picked').checked || !picked) && (!el('suggested-only').checked || suggested);
    return distanceMatches && pickMatches;
  });
  const grid = el('image-list');
  const previousScroll = grid.scrollTop;
  const fragment = document.createDocumentFragment();
  if (thumbnailObserver) thumbnailObserver.disconnect();
  const pendingCrops = new Map();
  visible.forEach(({img, estimate}) => {
    const d = estimate.distance;
    const pair = state.point && JSON.stringify([state.point.id, img.file.name]);
    const accepted = state.accepted.get(pair), suggestion = state.suggestions.get(pair);
    const pick = accepted || suggestion;
    const picked = !!accepted;
    const distanceLabel = img.missing ? 'Image not loaded' : (d === null ? estimate.label : `${Math.round(d)} m · ${estimate.label}`);
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'image-thumbnail';
    if (img.missing) button.disabled = true; else button.dataset.index = String(state.images.indexOf(img));
    if (picked) button.classList.add('has-pick');
    else if (suggestion) button.classList.add('has-suggestion');
    if (suggestion && suggestion.stale) button.classList.add('stale-suggestion');
    button.setAttribute('aria-pressed', String(img === state.image));
    button.setAttribute('aria-label', `${img.file.name}, ${distanceLabel}${picked ? ', accepted pick' : suggestion ? suggestion.stale ? ', suggestion needs refresh' : ', unreviewed suggestion' : ''}`);
    button.title = `${img.file.name} — ${distanceLabel}${picked ? ' · Pick accepted' : ''}`;
    const preview = document.createElement('span'); preview.className = 'thumbnail-preview';
    if (pick) {
      const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 160; canvas.hidden = true;
      const message = document.createElement('span'); message.className = 'thumbnail-placeholder'; message.textContent = img.missing ? 'Reselect image to review' : 'Loading pick…';
      const crosshair = document.createElement('span'); crosshair.className = 'thumbnail-crosshair'; crosshair.textContent = '+'; crosshair.hidden = true;
      preview.append(canvas, message, crosshair);
      if (!img.missing) pendingCrops.set(button, {image: img, pick});
    } else {
      const photo = document.createElement('img');
      photo.src = img.thumbnailUrl; photo.alt = ''; photo.loading = 'lazy'; photo.decoding = 'async';
      preview.appendChild(photo);
    }
    const name = document.createElement('span'); name.className = 'thumbnail-name'; name.textContent = img.file.name;
    const info = document.createElement('span'); info.className = 'thumbnail-info'; info.textContent = `${distanceLabel}${picked ? ' · Pick accepted' : suggestion ? suggestion.stale ? ' · Needs refresh' : ' · Review suggestion' : ''}`;
    button.append(preview, name, info);
    const card = document.createElement('div'); card.className = 'image-card'; card.appendChild(button);
    if (suggestion && !picked) {
      const accept = document.createElement('button'); accept.type = 'button'; accept.className = 'thumbnail-accept';
      accept.textContent = 'Accept'; accept.disabled = !!suggestion.stale;
      accept.setAttribute('aria-label', `Accept suggestion for ${img.file.name}`);
      accept.title = suggestion.stale ? 'Refresh or correct this suggestion before accepting it' : 'Accept this suggestion';
      accept.dataset.pair = pair; card.appendChild(accept);
    }
    fragment.appendChild(card);
  });
  grid.replaceChildren(fragment);
  updateSuggestionActions();
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const crop = pendingCrops.get(entry.target);
      if (crop) { pendingCrops.delete(entry.target); observer.unobserve(entry.target); renderPickedCrop(entry.target, crop.image, crop.pick); }
    }), {root: grid, rootMargin: '100px'});
    thumbnailObserver = observer;
    pendingCrops.forEach((value, card) => observer.observe(card));
  } else pendingCrops.forEach((crop, card) => renderPickedCrop(card, crop.image, crop.pick));
  const selectedHidden = state.image && !visible.some(({img}) => img === state.image);
  el('image-count').textContent = `${visible.length} of ${state.images.length + missing.length} images shown${missing.length ? ` · ${missing.length} picked image(s) not loaded` : ''}${selectedHidden ? ' · Current image is outside the filters' : ''}`;
  grid.scrollTop = resetScroll === true ? 0 : previousScroll;
  if (resetScroll === true) {
    requestAnimationFrame(() => { grid.scrollTop = 0; });
  }
}
function selectImage(index) {
  state.image = state.images[index];
  state.savedImage = state.image.file.name;
  el('image-list').querySelectorAll('.image-thumbnail').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.index) === index)));
  state.zoom = 1; el('image-view').style.width = '100%';
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(state.image.file);
  el('image').src = state.objectUrl; el('image-title').textContent = state.image.file.name;
  updatePick(); autosave();
}
function updatePick() {
  const accepted = state.accepted.get(key());
  const suggestion = !accepted && state.suggestions.get(key());
  const pick = accepted || suggestion;
  el('pick-info').textContent = pick ? `${accepted ? 'Accepted' : suggestion.stale ? 'Suggestion needs refresh' : 'Unreviewed suggestion'}: ${pick.x.toFixed(2)}, ${pick.y.toFixed(2)} pixels` : 'No pick for this point and image';
  el('accept-suggestion').disabled = !suggestion || !!suggestion.stale; el('reject-suggestion').disabled = !suggestion;
  el('crosshair').classList.toggle('suggestion', !!suggestion);
  el('remove').disabled = !accepted;
  el('crosshair').style.display = pick ? 'block' : 'none';
  if (pick && el('image').naturalWidth) {
    el('crosshair').style.left = `${pick.x / el('image').naturalWidth * 100}%`;
    el('crosshair').style.top = `${pick.y / el('image').naturalHeight * 100}%`;
  }
  el('accepted-count').textContent = `${state.accepted.size} accepted observations`;
}
function renderPickedCrop(card, image, pick) {
  const canvas = card.querySelector('canvas'), message = card.querySelector('.thumbnail-placeholder');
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
    canvas.hidden = false; message.hidden = true; card.querySelector('.thumbnail-crosshair').hidden = false;
  };
  preview.onerror = () => { if (card.isConnected) message.textContent = 'Image preview unavailable'; };
  preview.src = image.thumbnailUrl;
}
el('gcp-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  if (state.accepted.size && !window.confirm('Loading another GCP file will discard accepted picks. Continue?')) { event.target.value = ''; return; }
  try {
    const source = await file.text();
    const parsed = parsePoints(source);
    if (autosaveBlocked && !window.confirm('A previous session could not be restored. Loading this GCP file may replace it. Continue?')) return;
    autosaveBlocked = false;
    stopAuto('Matching stopped because the GCP file changed.'); state.suggestions.clear(); state.suggestionRevisions.clear(); state.suggestionEpochs.clear();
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
  stopAuto('Matching stopped because the images changed.'); state.suggestions.clear(); state.suggestionRevisions.clear(); state.suggestionEpochs.clear();
  state.images.forEach(img => URL.revokeObjectURL(img.thumbnailUrl));
  state.image = null; state.images = [];
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl); state.objectUrl = null;
  el('image').removeAttribute('src'); el('image-title').textContent = 'Select an image'; updatePick(); updateImages();
  for (const file of files) {
    if (generation !== state.generation) return;
    let gps = null, orientation = 1, camera = null, heading = null;
    try {
      let data;
      try { data = await exifr.parse(file, {gps: true, tiff: true, exif: true, xmp: true, translateValues: false}); }
      catch (_) { data = await exifr.parse(file, {gps: true, tiff: true}); }
      if (data && Number.isFinite(data.latitude) && Number.isFinite(data.longitude) && Math.abs(data.latitude) <= 90 && Math.abs(data.longitude) <= 180) gps = {lat: data.latitude, lon: data.longitude};
      if (data && data.Orientation) orientation = data.Orientation;
      camera = cameraMetadata(data);
      heading = imageHeading(data);
    } catch (_) { /* Keep images with missing or unreadable metadata available. */ }
    if (generation !== state.generation) return;
    state.inventory.set(file.name.toLowerCase(), {name: file.name, size: file.size, lastModified: file.lastModified});
    state.images.push({file, gps, orientation, camera, heading, thumbnailUrl: URL.createObjectURL(file)});
    status(`Reading image metadata: ${state.images.length} / ${files.length}`);
  }
  updateImages();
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
  updatePoints(); updateImages(true); updatePick();
  el('session-status').textContent = 'Started a new session.';
});
el('points').addEventListener('change', e => selectPoint(Number(e.target.value)));
el('image-list').addEventListener('click', event => {
  const accept = event.target.closest('.thumbnail-accept');
  if (accept) { acceptSuggestions([accept.dataset.pair]); return; }
  const button = event.target.closest('.image-thumbnail');
  if (button) selectImage(Number(button.dataset.index));
});
el('accept-all-suggestions').addEventListener('click', () => {
  if (state.point) acceptSuggestions(suggestionsFor(state.point.id).map(item => item.pair));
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
      const button = grid.querySelector('.image-thumbnail[aria-pressed="true"]:not(:disabled)') || grid.querySelector('.image-thumbnail:not(:disabled)');
      if (button) { event.preventDefault(); button.focus(); }
      return;
    }
  }
  if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !state.image) return;
  if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable], .leaflet-container')) return;
  const grid = el('image-list');
  const buttons = Array.from(grid.querySelectorAll('.image-thumbnail:not(:disabled)'));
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
  if (!state.image && state.point && el('image-list').querySelector('.image-thumbnail:not(:disabled)')) openFirstCandidate();
}
el('radius').addEventListener('input', () => refreshFilters()); el('unknown').addEventListener('change', () => refreshFilters());
el('ranking').addEventListener('change', () => refreshFilters(true));
el('picked-only').addEventListener('change', () => { if (el('picked-only').checked) { el('hide-picked').checked = false; el('suggested-only').checked = false; } refreshFilters(true); });
el('hide-picked').addEventListener('change', () => { if (el('hide-picked').checked) { el('picked-only').checked = false; el('suggested-only').checked = false; } refreshFilters(true); });
el('suggested-only').addEventListener('change', () => { if (el('suggested-only').checked) { el('picked-only').checked = false; el('hide-picked').checked = false; } refreshFilters(true); });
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
  const pair = key(), before = state.accepted.get(pair) || null, suggestion = state.suggestions.get(pair);
  const changed = !before || before.x !== pick.x || before.y !== pick.y;
  const refresh = changed && !!(before || suggestion) && el('auto-refresh').checked && hasRefreshTargets(state.point.id, pair);
  el('image-scroll').focus({preventScroll: true});
  recordChanges([{pair, before, after: pick, suggestionBefore: suggestion ? {...suggestion} : null, refreshOnChange: refresh}]);
  if (refresh) queueRefresh(state.point, state.image);
});
el('remove').addEventListener('click', removeCurrentPick);
function stopAuto(message, preserveQueue = false) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null; pendingRefresh = null;
  if (autoWorker) autoWorker.terminate();
  autoWorker = null; autoJob = null;
  if (!preserveQueue) queuedRefreshes.clear();
  el('auto-start').disabled = false; el('auto-skip').disabled = true; el('auto-cancel').disabled = true;
  if (message) el('auto-status').textContent = message;
  updateSuggestionActions();
}
function finishAuto(message) {
  stopAuto(message, true);
  const next = queuedRefreshes.entries().next();
  if (!next.done) { const [id, request] = next.value; queuedRefreshes.delete(id); queueRefresh(request.point, request.reference); }
}
el('auto-cancel').addEventListener('click', () => stopAuto('Matching and queued refreshes cancelled. Suggestions that need a refresh remain marked.'));
function selectedReference() {
  const model = el('auto-model').files[0], reference = state.image, point = state.point, pair = key(), pick = state.accepted.get(pair);
  if (!model || !reference || !point || !pick) { el('auto-status').textContent = 'Select a model and open an image with an accepted pick for the selected GCP.'; return; }
  if (reference.orientation !== 1 && reference.orientation !== 'Horizontal (normal)') { el('auto-status').textContent = 'The reference image has a rotated EXIF orientation.'; return; }
  return {model, reference, point, pair, pick: {...pick}};
}
function hasRefreshTargets(id, excludePair) {
  if (suggestionsFor(id).some(item => item.pair !== excludePair)) return true;
  if (autoJob && autoJob.pointId === id && autoJob.remaining.size) return true;
  if (pendingRefresh && pendingRefresh.point.id === id && pendingRefresh.names.size) return true;
  return queuedRefreshes.has(id);
}
function queueRefresh(point, reference) {
  const pair = JSON.stringify([point.id, reference.file.name]), pick = state.accepted.get(pair);
  const names = new Set(suggestionsFor(point.id).map(item => JSON.parse(item.pair)[1]));
  if (autoJob && autoJob.pointId === point.id) autoJob.remaining.forEach(name => {
    const target = JSON.stringify([point.id, name]);
    if ((state.suggestionEpochs.get(target) || 0) === autoJob.epochs.get(target)) names.add(name);
  });
  if (pendingRefresh && pendingRefresh.point.id === point.id) pendingRefresh.names.forEach(name => names.add(name));
  names.delete(reference.file.name);
  if (!pick || !names.size) return;
  const anotherSearch = (autoJob && autoJob.pointId !== point.id) || (pendingRefresh && pendingRefresh.point.id !== point.id);
  if (!anotherSearch) stopAuto('', true);
  const revision = (state.suggestionRevisions.get(point.id) || 0) + 1;
  state.suggestionRevisions.set(point.id, revision);
  suggestionsFor(point.id).forEach(({suggestion}) => { suggestion.stale = true; });
  const model = el('auto-model').files[0];
  if (!model) {
    el('auto-status').textContent = 'Select the model and refresh the remaining suggestions; they cannot be accepted until refreshed.';
    updateImages(); updatePick(); return;
  }
  if (anotherSearch) {
    queuedRefreshes.set(point.id, {point, reference});
    el('auto-status').textContent = `Refresh for ${point.id} queued after the current search.`;
    updateImages(); updatePick(); return;
  }
  pendingRefresh = {point, reference, pair, pick: {...pick}, names, model, revision, source: state.source, generation: state.generation};
  el('auto-start').disabled = true; el('auto-cancel').disabled = false;
  el('auto-status').textContent = `Refreshing suggestions for ${point.id} from the corrected pick…`;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const refresh = pendingRefresh; pendingRefresh = null;
    if (!refresh || state.generation !== refresh.generation || state.source !== refresh.source || JSON.stringify(state.accepted.get(refresh.pair)) !== JSON.stringify(refresh.pick)) {
      finishAuto('Refresh stopped because the reference or image set changed.'); return;
    }
    const candidates = rankCandidates(refresh.point, state.images.filter(image => refresh.names.has(image.file.name)), el('ranking').value)
      .map(({img}) => img).filter(image => !state.accepted.has(JSON.stringify([refresh.point.id, image.file.name])));
    if (!candidates.length) { finishAuto('No remaining images need a refreshed suggestion.'); return; }
    startMatching(refresh, candidates, true);
  }, 500);
  updateImages(); updatePick();
}
function startMatching(selection, images, refreshing = false, options = {}) {
  const {model, reference, point, pair, pick} = selection;
  const thorough = options.thorough === undefined ? el('auto-thorough').checked : options.thorough;
  const preference = options.preference === undefined ? el('auto-device').value : options.preference;
  const startTurns = options.startTurns || new Map();
  const candidates = images.map(image => ({name: image.file.name, file: image.file, heading: image.heading, startTurn: startTurns.get(image.file.name) || 0}));
  if (!candidates.length) { stopAuto('No unpicked, supported images are available.'); return; }
  const generation = state.generation, source = state.source, expected = JSON.stringify(pick);
  const revision = state.suggestionRevisions.get(point.id) || 0;
  const epochs = options.epochs || new Map(candidates.map(item => { const target = JSON.stringify([point.id, item.name]); return [target, state.suggestionEpochs.get(target) || 0]; }));
  const worker = new Worker('/plugins/gcp-picker/build/auto-worker.js'); autoWorker = worker;
  autoJob = {worker, pair, pointId: point.id, remaining: new Set(candidates.map(item => item.name)), selection, images, refreshing, thorough, preference, generation, source, expected, revision, epochs, current: null};
  el('auto-backend').textContent = 'Choosing processing device…';
  el('auto-status').textContent = `${refreshing ? 'Refreshing' : 'Starting matching'} for ${point.id}…`;
  el('auto-start').disabled = true; el('auto-cancel').disabled = false;
  updateSuggestionActions();
  worker.onmessage = event => {
    if (worker !== autoWorker) return;
    if (state.generation !== generation || state.source !== source) { stopAuto('Matching stopped because the image set changed.'); return; }
    if (JSON.stringify(state.accepted.get(pair)) !== expected || (state.suggestionRevisions.get(point.id) || 0) !== revision) { finishAuto('Matching stopped because the reference pick changed.'); return; }
    const result = event.data;
    if (result.type === 'backend') el('auto-backend').textContent = result.text;
    else if (result.type === 'progress' || result.type === 'warning' || result.type === 'verification') el('auto-status').textContent = `${refreshing ? 'Refreshing · ' : ''}${result.text}${queuedRefreshes.size ? ` · ${queuedRefreshes.size} refresh(es) queued` : ''}`;
    else if (result.type === 'candidate-start') { autoJob.current = null; el('auto-skip').disabled = true; }
    else if (result.type === 'orientation') { autoJob.current = {name: result.name, turn: result.turn, total: result.total}; el('auto-skip').disabled = false; }
    else if (result.type === 'candidate-complete') { autoJob.remaining.delete(result.name); autoJob.current = null; el('auto-skip').disabled = true; }
    else if (result.type === 'suggestion') {
      if (autoJob.current && autoJob.current.name === result.name) { autoJob.current = null; el('auto-skip').disabled = true; }
      const target = JSON.stringify([point.id, result.name]);
      if (!state.accepted.has(target) && (state.suggestionEpochs.get(target) || 0) === epochs.get(target)) state.suggestions.set(target, {x: result.x, y: result.y, revision, stale: false, referencePair: pair, referencePick: expected});
      updateImages(); updatePick();
    } else if (result.type === 'error') finishAuto(`Matching failed: ${result.text}`);
    else if (result.type === 'done') finishAuto(`${refreshing ? 'Refresh finished' : 'Finished'}: ${result.found} suggestions; ${result.skipped} images skipped.${result.lastSkip ? ` Last skip: ${result.lastSkip}.` : ''} Review each suggestion.`);
  };
  worker.onerror = event => { if (worker === autoWorker) finishAuto(`Matching failed: ${event.message || 'worker unavailable'}`); };
  worker.postMessage({model, reference: reference.file, referenceHeading: reference.heading, thorough, preference, pick: {...pick}, candidates});
}
el('auto-skip').addEventListener('click', () => {
  const job = autoJob, current = job && job.current;
  if (!job || !current || !job.remaining.has(current.name)) return;
  if (state.generation !== job.generation || state.source !== job.source || JSON.stringify(state.accepted.get(job.pair)) !== job.expected || (state.suggestionRevisions.get(job.pointId) || 0) !== job.revision) {
    finishAuto('Matching stopped because the reference or image set changed.'); return;
  }
  const remaining = new Set(job.remaining), startTurns = new Map();
  if (current.turn + 1 < current.total) startTurns.set(current.name, current.turn + 1);
  else remaining.delete(current.name);
  const images = job.images.filter(image => {
    const target = JSON.stringify([job.pointId, image.file.name]);
    return remaining.has(image.file.name) && !state.accepted.has(target) && (state.suggestionEpochs.get(target) || 0) === job.epochs.get(target);
  });
  const note = `Skipped orientation ${current.turn + 1} of ${current.total} for ${current.name}. Review skipped orientations manually if needed.`;
  stopAuto('', true); el('auto-skip-note').textContent = note;
  if (!images.length) { finishAuto('No remaining orientations or images to process.'); return; }
  startMatching(job.selection, images, job.refreshing, {thorough: job.thorough, preference: job.preference, startTurns, epochs: job.epochs});
});
el('auto-start').addEventListener('click', () => {
  if (autoWorker || refreshTimer) return;
  const selected = selectedReference(); if (!selected) return;
  const {reference, point} = selected;
  const candidates = Array.from(el('image-list').querySelectorAll('.image-thumbnail:not(:disabled)'))
    .map(button => state.images[Number(button.dataset.index)])
    .filter(image => image !== reference && !state.accepted.has(JSON.stringify([point.id, image.file.name])) && (image.orientation === 1 || image.orientation === 'Horizontal (normal)'));
  if (!candidates.length) { el('auto-status').textContent = 'No unpicked, supported images are currently shown in the grid.'; return; }
  el('auto-skip-note').textContent = '';
  startMatching(selected, candidates);
});
el('accept-suggestion').addEventListener('click', () => {
  acceptSuggestions([key()]);
});
el('reject-suggestion').addEventListener('click', () => { const pair = key(); state.suggestionEpochs.set(pair, (state.suggestionEpochs.get(pair) || 0) + 1); state.suggestions.delete(pair); updateImages(); updatePick(); });
el('refresh-suggestions').addEventListener('click', () => { const selected = selectedReference(); if (selected) queueRefresh(selected.point, selected.reference); });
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
