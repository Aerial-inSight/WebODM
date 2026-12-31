function median(values) {
  const sorted = values.slice().sort((a, b) => a - b), i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

// Average positions as unit vectors, avoiding longitude wraparound.
function meanLocation(positions) {
  const valid = positions.filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
  if (!valid.length) throw new Error('No usable image GPS positions are available.');
  const rad = Math.PI / 180;
  const sum = valid.reduce((a, p) => {
    const lat = p.lat * rad, lon = p.lon * rad;
    return [a[0] + Math.cos(lat) * Math.cos(lon), a[1] + Math.cos(lat) * Math.sin(lon), a[2] + Math.sin(lat)];
  }, [0, 0, 0]);
  if (Math.hypot(...sum) / valid.length < 0.5) throw new Error('Image locations are too widely dispersed for one offset.');
  const center = {lat: Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) / rad, lon: Math.atan2(sum[1], sum[0]) / rad, count: valid.length};
  center.radiusMeters = valid.reduce((max, p) => {
    const dlat = (p.lat - center.lat) * rad, dlon = (p.lon - center.lon) * rad;
    const a = Math.sin(dlat / 2) ** 2 + Math.cos(center.lat * rad) * Math.cos(p.lat * rad) * Math.sin(dlon / 2) ** 2;
    return Math.max(max, 12742000 * Math.asin(Math.min(1, Math.sqrt(a))));
  }, 0);
  return center;
}

function takeoffComparison(records, controls, height, unit, tolerance) {
  if (!Number.isFinite(height)) return null;
  const factor = {m: 1, ft: 0.3048, usft: 1200 / 3937}[unit];
  const paired = records.filter(r => Number.isFinite(r.altitude) && Number.isFinite(r.relativeAltitude));
  const points = new Map();
  for (const control of controls) for (const point of control.observations || []) {
    if (Number.isFinite(point.z)) points.set(JSON.stringify([point.x, point.y, point.z]), point.z);
  }
  if (!factor || !paired.length || !points.size) return null;
  const estimate = median(paired.map(r => r.altitude - r.relativeAltitude - height));
  const elevations = [...points.values()].map(z => z * factor), low = Math.min(...elevations), high = Math.max(...elevations);
  const difference = estimate < low ? low - estimate : estimate > high ? estimate - high : 0;
  return {estimate, low, high, difference, warning: difference > tolerance, images: paired.length, points: points.size};
}

async function lookup(location) {
  const query = new URLSearchParams({lat: String(location.lat), lon: String(location.lon)});
  let response;
  try {
    response = await fetch('/plugins/preflight-check/geoid/?' + query, {credentials: 'same-origin'});
  } catch (_) {
    throw new Error('Could not reach WebODM. Check your connection and try again.');
  }
  let data;
  try {
    data = await response.json();
  } catch (_) {
    if (response.redirected) throw new Error('WebODM returned a sign-in page. Sign in again and retry the lookup.');
    if (response.status === 404) throw new Error('The NOAA lookup endpoint is unavailable. Fully restart WebODM after installing the plugin, then retry.');
    throw new Error(`WebODM returned an unexpected response (HTTP ${response.status}). Restart WebODM and try again.`);
  }
  if (!response.ok || data.model !== 'GEOID18' || !Number.isFinite(data.geoidHeight)) throw new Error(data.error || 'NOAA returned an invalid response.');
  return {...data, offset: -data.geoidHeight, location};
}

module.exports = {meanLocation, takeoffComparison, lookup};
