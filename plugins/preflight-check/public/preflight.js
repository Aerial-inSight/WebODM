const React = window.React;
require('./preflight.css');
const {scanFiles} = require('./scan');
const {uploadName} = require('./core');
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
    this.state = {running: false, result: null, progress: '', error: '', hash: false, imageQuery: '', preview: null};
    this.runId = 0; this.snapshot = null; this.mounted = false;
  }
  componentDidMount() { this.mounted = true; }
  componentDidUpdate() {
    if (this.snapshot && !sameSelection(this.snapshot, this.files())) {
      this.revokePreview();
      this.runId++; this.snapshot = null;
      if (this.state.running || this.state.result) this.setState({running: false, result: null, preview: null, progress: '', error: 'Selected files changed. Run preflight again.'});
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
    this.setState({running: true, result: null, preview: null, imageQuery: '', error: '', progress: 'Starting preflight…'});
    const cancelled = () => !this.mounted || this.runId !== id || !sameSelection(snapshot, this.files());
    try {
      const result = await scanFiles(files, {hash: this.state.hash, cancelled, progress: item => { if (!cancelled()) this.setState({progress: item.text}); }});
      if (!cancelled()) this.setState({running: false, result, progress: 'Preflight complete. Review findings before processing.'});
    } catch (error) {
      if (this.mounted && this.runId === id) { this.snapshot = null; this.setState({running: false, result: null, progress: '', error: error.message}); }
    }
  };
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

window.PluginsAPI.Dashboard.addNewTaskPanelItem(() => Preflight);
