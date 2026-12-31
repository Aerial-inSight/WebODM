const exifrModule = require('exifr');
const exifr = exifrModule.default || exifrModule;
const {classify, nameOf, uploadName, validateControl, dimensionsFromHeader, metadataSummary, outliers, gpsJumps} = require('./core');

const MAX_HEADER = 2 * 1024 * 1024;
const MAX_CONTROL = 20 * 1024 * 1024;
const MAX_HASH = 128 * 1024 * 1024;

async function readMetadata(file) {
  const options = {gps: true, tiff: true, exif: true, xmp: true, translateValues: false};
  if (typeof file.parseExif === 'function') return file.parseExif(options);
  return exifr.parse(file, options);
}
async function digest(file) {
  if (!globalThis.crypto || !globalThis.crypto.subtle || typeof file.arrayBuffer !== 'function' || file.size > MAX_HASH) return null;
  const value = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
}
function add(warnings, category, message) {
  if (!warnings[category]) warnings[category] = [];
  warnings[category].push(message);
}

async function scanFiles(files, options = {}) {
  const cancelled = options.cancelled || (() => false), progress = options.progress || (() => {});
  const check = () => { if (cancelled()) throw new Error('Preflight cancelled or selected files changed.'); };
  const parts = classify(files), warnings = {}, records = [], dimensions = new Map(), hashes = new Map();
  const effectiveNames = new Map();
  for (const file of files) {
    const name = uploadName(file), key = name.toLowerCase();
    effectiveNames.set(key, (effectiveNames.get(key) || 0) + 1);
    if (name !== nameOf(file)) add(warnings, 'Upload names', `${nameOf(file)} will be uploaded as ${name}; check control-file references.`);
  }
  for (const [name, count] of effectiveNames) if (count > 1) add(warnings, 'Upload names', `${name}: ${count} selected files have the same upload name ignoring case.`);
  if (!parts.images.length && !parts.videos.length) add(warnings, 'Inputs', 'No supported image or video files were detected.');
  if (parts.videos.length) add(warnings, 'Inputs', `${parts.videos.length} video file(s) selected; video frames and their metadata are not inspected by this check.`);
  if (parts.sidecars.length) add(warnings, 'Inputs', `External positioning/grouping files detected: ${parts.sidecars.map(nameOf).join(', ')}. Their contents are not checked.`);
  if (!parts.controls.length) add(warnings, 'Control files', 'No GCP control file was detected. This may be intentional when using image GPS or external geolocation.');
  if (parts.controls.length > 1) add(warnings, 'Control files', 'More than one possible control file was selected; verify which file WebODM will use.');

  let hashSkipped = 0;
  for (let i = 0; i < parts.images.length; i++) {
    check(); const file = parts.images[i], name = uploadName(file);
    progress({done: i, total: parts.images.length, text: `Checking image ${i + 1} of ${parts.images.length}: ${name}`});
    let metadata = null, size = null;
    try { metadata = await readMetadata(file); } catch (_) { add(warnings, 'Metadata', `${name}: metadata could not be read; the file may have no supported metadata or may be damaged.`); }
    check();
    const summary = metadataSummary(metadata);
    if (typeof file.slice === 'function') {
      try { size = dimensionsFromHeader(await file.slice(0, MAX_HEADER).arrayBuffer()); } catch (_) { add(warnings, 'Image headers', `${name}: could not read the image header.`); }
    }
    check();
    if (!size && summary.width && summary.height) size = {width: summary.width, height: summary.height};
    if (size && size.width > 0 && size.height > 0) dimensions.set(name, size);
    else add(warnings, 'Image headers', `${name}: dimensions were not available from the header or metadata; verify the image if needed.`);
    if (!summary.gps) add(warnings, 'GPS', `${name}: no valid GPS location in image metadata.`);
    if (options.hash) {
      try {
        const hash = await digest(file); check();
        if (hash) { if (hashes.has(hash)) add(warnings, 'Exact duplicates', `${name} matches ${hashes.get(hash)} byte-for-byte.`); else hashes.set(hash, name); }
        else hashSkipped++;
      } catch (error) { check(); hashSkipped++; }
    }
    records.push({name, originalName: nameOf(file), file, ...summary, dimensions: size});
  }
  if (hashSkipped) add(warnings, 'Exact duplicates', `${hashSkipped} image(s) could not be hashed (unavailable browser crypto, unsupported file access, or larger than 128 MiB).`);
  for (const record of outliers(records)) add(warnings, 'Possible GPS outliers', `${record.name}: location is unusually far from the median image location; verify if the flight covers multiple areas.`);
  for (const jump of gpsJumps(records)) add(warnings, 'Possible flight-path gaps', `${jump.from.name} → ${jump.to.name}: approximately ${Math.round(jump.meters)} m between consecutive timestamped image locations. This can be intentional and does not establish missing image coverage.`);
  const controls = [];
  for (const file of parts.controls) {
    check(); progress({done: records.length, total: records.length, text: `Checking control file: ${nameOf(file)}`});
    if (file.size > MAX_CONTROL || typeof file.text !== 'function') { add(warnings, 'Control files', `${nameOf(file)}: file cannot be read here or exceeds the 20 MiB limit.`); continue; }
    try {
      const result = validateControl(await file.text(), parts.images, dimensions); check();
      controls.push({name: nameOf(file), ...result});
      result.issues.forEach(message => add(warnings, 'Control files', `${nameOf(file)} — ${message}`));
      if (result.crs) add(warnings, 'Coordinate references', `${nameOf(file)}: ${result.crs}. CRS syntax is checked but the definition is not verified. Check horizontal units, vertical units and vertical datum independently; the header may not specify the elevation reference.`);
    } catch (error) { check(); add(warnings, 'Control files', `${nameOf(file)}: could not read or validate file (${error.message}).`); }
  }
  check();
  return {parts, records, controls, warnings, hashEnabled: !!options.hash};
}

module.exports = {scanFiles, MAX_HASH};
