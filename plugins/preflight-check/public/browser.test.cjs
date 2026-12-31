const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const defaultDir = 'L:/WebODM/resources/app/apps/WebODM/build/static/app/bundles';
const defaultBundle = fs.existsSync(defaultDir) && fs.readdirSync(defaultDir).find(name => /^main-.*\.js$/.test(name));
const appBundle = process.env.WEBODM_MAIN_BUNDLE || (defaultBundle && path.join(defaultDir, defaultBundle));

test('preflight registers in WebODM, checks files and invalidates stale results', {timeout:60000, skip: !appBundle || !fs.existsSync(appBundle)}, async () => {
  let chromium;
  try { ({chromium} = require('playwright-core')); } catch (_) { ({chromium} = require('../../gcp-picker/public/node_modules/playwright-core')); }
  const browser = await chromium.launch({headless:true, executablePath:process.env.PREFLIGHT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {window.gettext = text => text; window.interpolate = text => text; window.get_format = () => '';});
    await page.route('**/*', route => route.abort());
    await page.route('http://picker.test/', route => route.fulfill({contentType:'text/html; charset=utf-8', body:'<meta charset="utf-8"><div id="root"></div><script src="/jquery.js"></script><script src="/system.js"></script><script src="/main.js"></script><script src="/preflight.js"></script>'}));
    await page.route('http://picker.test/jquery.js', route => route.fulfill({contentType:'text/javascript',path:path.resolve('../../../app/static/app/js/vendor/jquery-1.11.2.min.js')}));
    await page.route('http://picker.test/system.js', route => route.fulfill({contentType:'text/javascript',path:path.resolve('../../../app/static/app/js/vendor/system.js')}));
    await page.route('http://picker.test/main.js', route => route.fulfill({contentType:'text/javascript',path:appBundle}));
    await page.route('http://picker.test/preflight.js', route => route.fulfill({contentType:'text/javascript',path:path.resolve('build/preflight.js')}));
    await page.route('http://picker.test/plugins/preflight-check/geoid/**', route => route.fulfill({contentType:'application/json', body:JSON.stringify({model:'GEOID18',geoidHeight:-21.055})}));
    await page.goto('http://picker.test/');
    await page.waitForFunction(() => window.React && window.ReactDOM && window.PluginsAPI);
    await page.evaluate(() => new Promise(resolve => window.PluginsAPI.Dashboard.triggerAddNewTaskPanelItem({}, component => {
      const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,4,0,0,0,3,0]);
      const image = new File([png], 'a.png', {type:'image/png'});
      image.parseExif = () => Promise.resolve({latitude:35,longitude:-106,Make:'DJI',Model:'Camera',GPSAltitude:1100,RelativeAltitude:120});
      window.__files = [image, new File(['EPSG:4326\n-106 35 1000 4 5 a.png A'], 'gcp.txt', {type:'text/plain'})];
      window.__render = () => window.ReactDOM.render(window.React.createElement(component, {getFiles:() => window.__files, filesCount:window.__files.length, taskInfo:{}}), document.getElementById('root'));
      window.__render(); resolve();
    })));
    await page.getByText('Run preflight',{exact:true}).click();
    await page.getByText('Preflight complete.',{exact:false}).waitFor();
    const content = await page.locator('#root').innerText();
    assert.match(content, /1 image\(s\) checked; 1 with usable image GPS/);
    assert.match(content, /1024 × 768/);
    assert.match(content, /1 valid observation/);
    await page.getByText('Look up NOAA geoid height',{exact:true}).click();
    await page.getByText(/suggested gps-z-offset 21.055 m/).waitFor();
    await page.locator('select').selectOption('m');
    await page.getByText(/I have verified that camera heights/).locator('input').check();
    await page.getByText(/Estimated takeoff elevation/).waitFor();
    await page.evaluate(() => new Promise(resolve => {
      const target = document.createElement('div'); target.id = 'option-test'; document.body.appendChild(target);
      const options = {'gps-z-offset': {getValue:() => undefined, setValue:value => {window.__offset = value;}}};
      window.PluginsAPI.Dashboard.triggerPresetDialogOptionsReady({getExifData:() => [{gps:{latitude:35,longitude:-106}}], options}, result => {
        window.ReactDOM.render(result.controls['gps-z-offset'], target); resolve();
      });
    }));
    await page.getByText('Calculate offset from NOAA GEOID18',{exact:true}).click();
    await page.getByText(/I verified the source and target/).locator('input').check();
    await page.getByText('Apply offset',{exact:true}).click();
    assert.equal(await page.evaluate(() => window.__offset), '21.055');
    await page.getByText('Inspect image metadata',{exact:false}).click();
    await page.getByText('Inspect image',{exact:true}).click();
    assert.equal(await page.locator('.preflight-image-preview img').count(), 1);
    await page.getByText('Close image',{exact:true}).click();
    assert.equal(await page.getByText('Show camera map',{exact:true}).count(), 0);
    await page.evaluate(() => {window.__files = [new File(['x'], 'other.jpg', {type:'image/jpeg'})]; window.__render();});
    await page.getByText('Selected files changed. Run preflight again.',{exact:true}).waitFor();
    assert.equal(await page.getByText('Preflight complete.',{exact:false}).count(), 0);
    await page.evaluate(() => {
      const image = new File(['x'], 'slow.jpg', {type:'image/jpeg'});
      image.parseExif = () => new Promise(resolve => {window.__finishExif = resolve;});
      window.__files = [image]; window.__render();
    });
    await page.getByText('Run preflight',{exact:true}).click();
    await page.waitForFunction(() => typeof window.__finishExif === 'function');
    await page.getByText('Cancel',{exact:true}).click();
    await page.evaluate(() => window.__finishExif({}));
    await page.getByText('Preflight cancelled.',{exact:true}).waitFor();
    assert.equal(await page.getByText('Preflight complete.',{exact:false}).count(), 0);
  } finally { await browser.close(); }
});
