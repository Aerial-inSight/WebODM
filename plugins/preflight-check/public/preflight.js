const React = window.React;
require('./preflight.css');
const {scanFiles} = require('./scan');
const {uploadName} = require('./core');
const {meanLocation, takeoffComparison, lookup} = require('./geoid');
const h = React.createElement;

function range(records, key) {
  const values = records.map(r => r[key]).filter(Number.isFinite);
  if (!values.length) return 'unavailable';
  const bounds = values.reduce((a, value) => ({min: Math.min(a.min, value), max: Math.max(a.max, value)}), {min: Infinity, max: -Infinity});
  return `${bounds.min.toFixed(1)} to ${bounds.max.toFixed(1)} (${values.length}/${records.length} images)`;
}
function signature(files) { return files.map(file => ({file, name: uploadName(file), size: file.size, modified: file.lastModified})); }
function sameSelection(snapshot, files) {
  return snapshot.length === files.length && snapshot.every((item, i) => item.file === files[i] && item.name === uploadName(files[i]) && item.size === files[i].size && item.modified === files[i].lastModified);
}

class Preflight extends React.Component {
  constructor(props) {
    super(props);
    this.state = {running: false, result: null, progress: '', error: '', hash: false, imageQuery: '', preview: null, geoid: null, geoidBusy: false, geoidError: '', unit: '', tolerance: '10', compatible: false};
    this.runId = 0; this.snapshot = null; this.mounted = false;
  }
  componentDidMount() { this.mounted = true; }
  componentDidUpdate() {
    if (this.snapshot && !sameSelection(this.snapshot, this.files())) {
      this.revokePreview();
      this.runId++; this.snapshot = null;
      if (this.state.running || this.state.result) this.setState({running: false, result: null, preview: null, progress: '', geoid: null, geoidBusy: false, error: 'Selected files changed. Run preflight again.'});
    }
  }
  componentWillUnmount() { this.mounted = false; this.runId++; this.revokePreview(); }
  revokePreview() { if (this.state.preview) URL.revokeObjectURL(this.state.preview.url); }
  previewImage = record => {
    if (!(record.file instanceof Blob)) return;
    this.revokePreview();
    this.setState({preview: {name: record.name, url: URL.createObjectURL(record.file)}});
  };
  closePreview = () => { this.revokePreview(); this.setState({preview: null}); };
  files() { return this.props.getFiles ? Array.from(this.props.getFiles() || []) : []; }
  cancel = () => { this.runId++; this.snapshot = null; this.setState({running: false, progress: '', error: 'Preflight cancelled.'}); };
  run = async () => {
    const files = this.files();
    if (!files.length) { this.setState({error: 'Select images or other task files first.'}); return; }
    const id = ++this.runId, snapshot = signature(files); this.snapshot = snapshot;
    this.revokePreview();
    this.setState({running: true, result: null, preview: null, imageQuery: '', geoid: null, geoidBusy: false, geoidError: '', compatible: false, error: '', progress: 'Starting preflight…'});
    const cancelled = () => !this.mounted || this.runId !== id || !sameSelection(snapshot, this.files());
    try {
      const result = await scanFiles(files, {hash: this.state.hash, cancelled, progress: item => { if (!cancelled()) this.setState({progress: item.text}); }});
      if (!cancelled()) this.setState({running: false, result, progress: 'Preflight complete. Review findings before processing.'});
    } catch (error) {
      if (this.mounted && this.runId === id) { this.snapshot = null; this.setState({running: false, result: null, progress: '', error: error.message}); }
    }
  };
  lookupGeoid = async () => {
    const id = this.runId;
    this.setState({geoidBusy: true, geoid: null, geoidError: ''});
    try {
      const location = meanLocation(this.state.result.records.map(record => record.gps));
      const geoid = await lookup(location);
      if (this.mounted && id === this.runId && this.snapshot && sameSelection(this.snapshot, this.files())) this.setState({geoid, geoidBusy: false});
    } catch (error) {
      if (this.mounted && id === this.runId) this.setState({geoidBusy: false, geoidError: error.message});
    }
  };
  renderElevationCheck(result) {
    const {geoid, geoidBusy, geoidError, unit, tolerance, compatible} = this.state;
    const threshold = Number(tolerance);
    const validThreshold = tolerance !== '' && Number.isFinite(threshold) && threshold >= 0;
    const comparison = geoid && validThreshold && compatible ? takeoffComparison(result.records, result.controls, geoid.geoidHeight, unit, threshold) : null;
    return h('div', {className:'preflight-control'},
      h('strong', null, 'NOAA GEOID18 and elevation consistency'),
      h('p', null, 'Lookup sends the average image GPS position to NOAA. GEOID18 uses NAD83(2011) ellipsoid heights and supplies NAVD88 heights in the contiguous US; confirm that these references match your data. Other regions may use different vertical datums.'),
      h('button', {type:'button', disabled:geoidBusy, onClick:this.lookupGeoid}, geoidBusy ? 'Looking up NOAA…' : 'Look up NOAA geoid height'),
      geoidError ? h('p', {role:'alert'}, geoidError) : null,
      geoid ? h('div', null,
        h('p', null, `GEOID18 at ${geoid.location.lat.toFixed(6)}, ${geoid.location.lon.toFixed(6)} (${geoid.location.count} images): geoid height ${geoid.geoidHeight.toFixed(3)} m; suggested gps-z-offset ${geoid.offset.toFixed(3)} m. Review and apply it in Processing Options; GCP elevations are not changed.`),
        geoid.location.radiusMeters > 10000 ? h('p', {role:'alert'}, `Image positions extend ${(geoid.location.radiusMeters / 1000).toFixed(1)} km from the average location. One geoid offset may not represent the whole site; verify the variation.`) : null,
        h('label', null, 'GCP vertical units ', h('select', {value:unit, onChange:e => this.setState({unit:e.target.value})},
          h('option', {value:''}, 'Select units'), h('option', {value:'m'}, 'Meters'), h('option', {value:'ft'}, 'International feet'), h('option', {value:'usft'}, 'US survey feet'))),
        h('label', null, h('input', {type:'checkbox', checked:compatible, onChange:e => this.setState({compatible:e.target.checked})}), ' I have verified that camera heights are compatible NAD83(2011) ellipsoidal heights, relative altitudes are relative to takeoff, and GCP heights use the corresponding GEOID18 orthometric datum.'),
        h('label', null, 'Warning tolerance (meters) ', h('input', {type:'number', min:'0', step:'any', value:tolerance, onChange:e => this.setState({tolerance:e.target.value})})),
        !validThreshold ? h('p', {role:'alert'}, 'Enter a nonnegative tolerance.') : null,
        comparison ? h('p', {role:comparison.warning ? 'alert' : undefined}, `${comparison.warning ? 'Warning: ' : ''}Estimated takeoff elevation ${comparison.estimate.toFixed(2)} m (${comparison.images} images); GCP elevation range ${comparison.low.toFixed(2)}–${comparison.high.toFixed(2)} m (${comparison.points} unique coordinates); difference from range ${comparison.difference.toFixed(2)} m. This is advisory, not a survey accuracy test; takeoff and GCP terrain can differ.`)
          : h('p', null, 'Comparison unavailable until references and GCP units are confirmed and usable paired camera altitudes and GCP observations are present. Relative altitude is not terrain height beneath each image.')) : null);
  }
  renderResult(result) {
    const records = result.records, gps = records.filter(r => r.gps), groups = Object.entries(result.warnings);
    const filtered = records.filter(record => record.name.toLowerCase().includes(this.state.imageQuery.toLowerCase()));
    const cameras = Array.from(new Set(records.map(r => [r.make, r.model].filter(Boolean).join(' ')).filter(Boolean)));
    const sizes = Array.from(new Set(records.filter(r => r.dimensions).map(r => `${r.dimensions.width} × ${r.dimensions.height}`)));
    const dates = records.map(r => r.captured).filter(Boolean).map(value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date.toISOString(); }).filter(Boolean).sort();
    return h('div', {className: 'preflight-results'},
      h('p', null, `${records.length} image(s) checked; ${gps.length} with usable image GPS; ${result.parts.videos.length} video(s); ${result.controls.length} control file(s) inspected.`),
      h('p', null, `Image dimensions: ${sizes.length ? sizes.join(', ') : 'unavailable'}. Cameras: ${cameras.length ? cameras.join(', ') : 'unavailable'}.`),
      h('p', null, `GPS altitude (metadata, reference may vary): ${range(records, 'altitude')}. Relative altitude (takeoff reference): ${range(records, 'relativeAltitude')}. Heading: ${range(records, 'heading')} degrees.`),
      h('p', null, `Capture times: ${dates.length ? `${dates[0]} to ${dates[dates.length - 1]} (${dates.length}/${records.length} images)` : 'unavailable'}. Timestamps are shown as interpreted by the browser.`),
      h('p', null, 'Image checks read headers and metadata, not a full pixel decode. A location plot and metadata cannot establish image overlap, vertical datum, or survey accuracy. Missing image GPS may be intentional when using control or external geolocation.'),
      h('details', null, h('summary', null, `Inspect image metadata (${records.length})`),
        h('label', null, 'Filter by filename ', h('input', {type:'search', value:this.state.imageQuery, onChange:event => this.setState({imageQuery:event.target.value}), placeholder:'Image name'})),
        h('p', null, `Showing ${Math.min(filtered.length, 200)} of ${filtered.length} matching images; refine the filename filter to find others.`),
        h('ul', {className:'preflight-image-list'}, filtered.slice(0, 200).map((record, index) =>
          h('li', {key:index}, `${record.name} — GPS ${record.gps ? 'available' : 'unavailable'}; ${record.dimensions ? `${record.dimensions.width} × ${record.dimensions.height}` : 'dimensions unavailable'}; ${[record.make, record.model].filter(Boolean).join(' ') || 'camera unavailable'}; heading ${Number.isFinite(record.heading) ? `${record.heading}°` : 'unavailable'}. `,
            h('button', {type:'button', disabled:!(record.file instanceof Blob), onClick:() => this.previewImage(record)}, 'Inspect image'))))),
      this.state.preview ? h('div', {className:'preflight-image-preview'}, h('strong', null, this.state.preview.name), ' ', h('button', {type:'button', onClick:this.closePreview}, 'Close image'), h('img', {src:this.state.preview.url, alt:`Selected image ${this.state.preview.name}`})) : null,
      this.renderElevationCheck(result),
      result.controls.map(control => h('div', {key: control.name, className: 'preflight-control'},
        h('strong', null, `${control.name}: ${control.observations.length} valid observation(s), ${control.points.size} identifiable point(s).`),
        h('div', null, `CRS: ${control.crs || 'unavailable'}`),
        h('details', null, h('summary', null, 'Observations per point'), h('ul', null,
          Array.from(control.points.values()).map((point, index) => h('li', {key: index}, `${point.id || `Coordinates ${point.coord}`}: ${point.count} observation(s)`)))))),
      groups.length ? h('div', {className: 'preflight-warnings'},
        h('strong', null, `${groups.reduce((sum, [, items]) => sum + items.length, 0)} finding(s) to review`),
        groups.map(([name, items]) => h('details', {key: name}, h('summary', null, `${name} (${items.length})`),
          h('ul', null, items.map((item, index) => h('li', {key: index}, item))))))
        : h('p', null, 'No findings from the checks performed. This does not establish survey accuracy.'));
  }
  render() {
    return h('div', {className: 'preflight-panel col-sm-offset-2 col-sm-10'},
      h('strong', null, 'Preflight check'),
      h('p', null, 'Review selected inputs before processing. Checks are advisory and do not modify files, quality settings, or the task.'),
      h('label', null, h('input', {type: 'checkbox', checked: this.state.hash, disabled: this.state.running, onChange: event => this.setState({hash: event.target.checked})}), ' Check for exact duplicate image contents (slower; files over 128 MiB are skipped)'),
      h('div', {className: 'preflight-actions'},
        h('button', {type: 'button', className: 'btn btn-default btn-sm', onClick: this.run, disabled: this.state.running}, 'Run preflight'), ' ',
        this.state.running ? h('button', {type: 'button', className: 'btn btn-default btn-sm', onClick: this.cancel}, 'Cancel') : null),
      h('div', {role: 'status', 'aria-live': 'polite'}, this.state.error || this.state.progress),
      this.state.result ? this.renderResult(this.state.result) : null);
  }
}

class GeoidOption extends React.Component {
  constructor(props) {
    super(props);
    this.state = {busy:false, result:null, error:'', confirmed:false};
    this.active = true;
  }
  componentWillUnmount() { this.active = false; }
  calculate = async () => {
    this.setState({busy:true, result:null, error:'', confirmed:false});
    try {
      const exif = this.props.getExifData() || [];
      const location = meanLocation(exif.map(item => item.gps && ({lat:item.gps.latitude, lon:item.gps.longitude})));
      const result = await lookup(location);
      if (this.active) this.setState({busy:false, result});
    } catch (error) {
      if (this.active) this.setState({busy:false, error:error.message});
    }
  };
  apply = () => {
    const option = this.props.options['gps-z-offset'];
    if (!option || typeof option.setValue !== 'function') { this.setState({error:'The GPS offset control is unavailable. Enter the value manually.'}); return; }
    const current = option.getValue();
    if (current !== undefined && String(current) !== String(this.state.result.offset.toFixed(3)) && !window.confirm(`Replace the current gps-z-offset (${current}) with ${this.state.result.offset.toFixed(3)} m?`)) return;
    option.setValue(this.state.result.offset.toFixed(3));
    this.setState({error:'Offset applied to this options dialog. Save the options to keep it.'});
  };
  render() {
    const {busy, result, error, confirmed} = this.state;
    return h('div', {className:'preflight-geoid-option'},
      h('button', {type:'button', disabled:busy, onClick:this.calculate}, busy ? 'Looking up NOAA…' : 'Calculate offset from NOAA GEOID18'),
      h('p', null, 'Sends the average image GPS location to NOAA. GEOID18 is intended for compatible NAD83(2011) ellipsoid heights; confirm the output vertical datum for your region. A single offset is an approximation and may duplicate another vertical transformation.'),
      result ? h('div', null,
        h('p', null, `GEOID18 at ${result.location.lat.toFixed(6)}, ${result.location.lon.toFixed(6)} (${result.location.count} images): geoid height ${result.geoidHeight.toFixed(3)} m; suggested gps-z-offset ${result.offset.toFixed(3)} m.`),
        result.location.radiusMeters > 10000 ? h('p', {role:'alert'}, `Image positions extend ${(result.location.radiusMeters / 1000).toFixed(1)} km from the average. Verify geoid variation across the site before using one offset.`) : null,
        h('label', null, h('input', {type:'checkbox', checked:confirmed, onChange:e => this.setState({confirmed:e.target.checked})}), ' I verified the source and target height references and that no other transformation applies this offset.'),
        h('button', {type:'button', disabled:!confirmed, onClick:this.apply}, 'Apply offset')) : null,
      error ? h('p', {role:'status'}, error) : null);
  }
}

window.PluginsAPI.Dashboard.addNewTaskPanelItem(() => Preflight);
if (typeof window.PluginsAPI.Dashboard.presetDialogOptionsReady === 'function') {
  window.PluginsAPI.Dashboard.presetDialogOptionsReady(({getExifData, options}) => ({
    controls: {'gps-z-offset': h(GeoidOption, {getExifData, options})}
  }));
}
