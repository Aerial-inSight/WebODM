const {test} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const {parsePoints} = require('./core');

test('thumbnail acceptance, batch undo and correction refresh preserve reviewed picks', {timeout: 90000}, async () => {
  const fixture = path.resolve('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt');
  const photo = fs.readFileSync(path.resolve('../../../testing/DJI_20260502124237_0030_V.JPG'));
  const source = fs.readFileSync(fixture, 'utf8');
  const {crs, points} = parsePoints(source), point = points.find(item => item.id === '6_T1');
  const executablePath = process.env.GCP_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browser = await chromium.launch({headless: true, executablePath});
  try {
    const page = await browser.newPage({viewport: {width: 1600, height: 1000}});
    await page.addInitScript(() => {
      window.__jobs = []; window.__fakeDelay = 80;
      window.Worker = class {
        constructor() { this.dead = false; }
        terminate() { this.dead = true; }
        postMessage(job) {
          const number = window.__jobs.length + 1;
          window.__jobs.push({reference: job.reference.name, names: job.candidates.map(item => item.name), turns: job.candidates.map(item => item.startTurn || 0), pick: job.pick});
          const send = data => { if (!this.dead && this.onmessage) { if (data.type === 'done') window.__jobs[number - 1].completed = true; this.onmessage({data}); } };
          send({type: 'backend', text: 'Test backend'});
          job.candidates.forEach((item, index) => {
            setTimeout(() => {
              send({type: 'candidate-start', name: item.name});
              send({type: 'orientation', name: item.name, turn: item.startTurn || 0, total: 3, angle: 0});
              if (window.__fakeVerify) send({type: 'verification', text: 'Verifying this orientation on the CPU.'});
            }, window.__fakeDelay * index);
            setTimeout(() => {
              send({type: 'suggestion', name: item.name, x: 1000 + number * 100 + index * 10, y: 1200});
              send({type: 'candidate-complete', name: item.name});
            }, window.__fakeDelay * (index + 1));
          });
          setTimeout(() => send({type: 'done', found: job.candidates.length, skipped: 0}), window.__fakeDelay * (job.candidates.length + 1));
        }
      };
    });
    await page.route('**/*', route => route.abort());
    await page.route('http://picker.test/', route => route.fulfill({body: '<div id="gcp-picker-root"></div><script src="/picker.js"></script>', contentType: 'text/html'}));
    await page.route('http://picker.test/picker.js', route => route.fulfill({path: path.resolve('build/picker.js'), contentType: 'application/javascript'}));
    page.on('dialog', dialog => dialog.accept());
    await page.goto('http://picker.test/');
    await page.locator('#gcp-file').setInputFiles(fixture);
    await page.getByText('Loaded 17 control points', {exact: false}).waitFor();
    await page.locator('#images').setInputFiles(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map(name => ({name, mimeType: 'image/jpeg', buffer: photo})));
    await page.getByText('Loaded 4 images', {exact: false}).waitFor();
    const observation = `${crs}\n${point.x}\t${point.y}\t${point.z}\t3323\t875.5\ta.jpg\t${point.id}\n`;
    await page.locator('#import-picks').setInputFiles({name: 'pick.txt', mimeType: 'text/plain', buffer: Buffer.from(observation)});
    await page.getByText('Imported 1 observations', {exact: false}).waitFor();
    const selected = await page.locator('#points option').evaluateAll(options => options.find(option => option.textContent.startsWith('6_T1')).value);
    await page.locator('#points').selectOption(selected);
    await page.locator('.image-thumbnail[data-index="0"]').click();
    await page.locator('#auto-model').setInputFiles({name:'test.onnx', mimeType:'application/octet-stream', buffer:Buffer.from('test')});
    await page.locator('#auto-start').click();
    await page.waitForFunction(() => /Finished: 3 suggestions/.test(document.querySelector('#auto-status').textContent));
    assert.equal(await page.locator('.thumbnail-accept').count(), 3);
    await page.evaluate(() => { window.__fakeDelay = 300; });
    await page.locator('#auto-start').click();
    await page.locator('.thumbnail-accept[aria-label="Accept suggestion for b.jpg"]').click();
    assert.equal(await page.locator('#image-title').textContent(), 'a.jpg', 'thumbnail accept must not open the image');
    assert.match(await page.locator('#accepted-count').textContent(), /^2 accepted/);
    await page.waitForFunction(() => /Finished: 3 suggestions/.test(document.querySelector('#auto-status').textContent));
    await page.locator('.image-thumbnail[data-index="1"]').click();
    assert.match(await page.locator('#pick-info').textContent(), /^Accepted: 1100\.00,/, 'a late result must not replace a pick accepted during matching');
    await page.locator('#radius').fill('1');
    assert.equal(await page.locator('.image-thumbnail').count(), 0);
    await page.locator('#accept-all-suggestions').click();
    assert.match(await page.locator('#accepted-count').textContent(), /^4 accepted/, 'bulk accepts suggestions hidden by filters');
    await page.locator('#undo').click();
    assert.match(await page.locator('#accepted-count').textContent(), /^2 accepted/);
    await page.locator('#radius').fill('');
    assert.equal(await page.locator('.thumbnail-accept').count(), 2, 'undo restores both unreviewed suggestions');
    await page.locator('#suggested-only').check();
    await page.locator('.image-thumbnail[data-index="2"]').click();
    await page.locator('#image').evaluate(async image => {
      await image.decode(); const rect = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + rect.width * .4, clientY:rect.top + rect.height * .4}));
    });
    assert.match(await page.locator('#accepted-count').textContent(), /^3 accepted/);
    assert.equal(await page.locator('.thumbnail-accept[aria-label="Accept suggestion for d.jpg"]').isDisabled(), true, 'old suggestion is marked stale while refreshing');
    await page.waitForFunction(() => window.__jobs.length === 3);
    const jobs = await page.evaluate(() => window.__jobs);
    assert.equal(jobs[2].reference, 'c.jpg');
    assert.deepEqual(jobs[2].names, ['d.jpg'], 'refresh excludes accepted and corrected picks');
    await page.waitForFunction(() => /Refresh finished: 1 suggestions/.test(document.querySelector('#auto-status').textContent));
    assert.equal(await page.locator('.thumbnail-accept[aria-label="Accept suggestion for d.jpg"]').isEnabled(), true);
    await page.locator('.thumbnail-accept[aria-label="Accept suggestion for d.jpg"]').click();
    assert.match(await page.locator('#accepted-count').textContent(), /^4 accepted/);
    await page.locator('#undo').click();
    await page.locator('#refresh-suggestions').click();
    await page.waitForFunction(() => window.__jobs.length === 4);
    await page.locator('.image-thumbnail[data-index="3"]').click();
    await page.locator('#reject-suggestion').click();
    await page.waitForFunction(() => /Refresh finished: 1 suggestions/.test(document.querySelector('#auto-status').textContent));
    assert.equal(await page.locator('.thumbnail-accept').count(), 0, 'a late result must not recreate a rejected suggestion');
    assert.match(await page.locator('#accepted-count').textContent(), /^3 accepted/);
    await page.locator('#suggested-only').uncheck();
    await page.locator('.image-thumbnail[data-index="0"]').click();
    await page.evaluate(() => { window.__fakeDelay = 700; });
    await page.locator('#auto-start').click();
    await page.waitForFunction(() => window.__jobs.length === 5);
    await page.locator('#image').evaluate(image => {
      const rect = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + rect.width * .5, clientY:rect.top + rect.height * .5}));
    });
    await page.waitForFunction(() => window.__jobs.length === 6);
    const restarted = await page.evaluate(() => window.__jobs);
    assert.deepEqual(restarted[5].names, ['d.jpg'], 'correcting the reference preserves unfinished candidates');
    await page.waitForFunction(() => /Refresh finished: 1 suggestions/.test(document.querySelector('#auto-status').textContent));
    await page.locator('.image-thumbnail[data-index="2"]').click();
    await page.locator('#remove').click();
    await page.locator('.image-thumbnail[data-index="0"]').click();
    await page.evaluate(() => { window.__fakeDelay = 100; });
    await page.locator('#auto-start').click();
    await page.waitForFunction(() => /Finished: 2 suggestions/.test(document.querySelector('#auto-status').textContent));
    await page.locator('.image-thumbnail[data-index="2"]').click();
    await page.locator('#image').evaluate(image => {
      const rect = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + rect.width * .45, clientY:rect.top + rect.height * .45}));
    });
    await page.locator('#auto-cancel').click();
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.__jobs.length), 7, 'cancelling the scheduled refresh prevents another worker');
    assert.equal(await page.locator('.thumbnail-accept[aria-label="Accept suggestion for d.jpg"]').isDisabled(), true);
    await page.locator('#refresh-suggestions').click();
    await page.waitForFunction(() => window.__jobs.length === 8);
    await page.waitForFunction(() => /Refresh finished: 1 suggestions/.test(document.querySelector('#auto-status').textContent));
    await page.locator('#undo').click();
    assert.match(await page.locator('#status').textContent(), /Remaining suggestions need refresh/);
    assert.equal(await page.locator('.thumbnail-accept[aria-label="Accept suggestion for d.jpg"]').isDisabled(), true, 'undo of a correction cannot silently approve stale predictions');
    const other = await page.locator('#points option').evaluateAll(options => options.find(option => option.textContent.startsWith('4_T1')).value);
    await page.locator('#points').selectOption(other);
    await page.locator('.image-thumbnail[data-index="0"]').click();
    await page.locator('#image').evaluate(image => {
      const rect = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + rect.width * .4, clientY:rect.top + rect.height * .4}));
    });
    await page.evaluate(() => { window.__fakeDelay = 500; });
    await page.locator('#auto-start').click();
    await page.waitForFunction(() => window.__jobs.length === 9);
    await page.locator('#points').selectOption(selected);
    await page.locator('.image-thumbnail[data-index="2"]').click();
    await page.locator('#image').evaluate(image => {
      const rect = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + rect.width * .3, clientY:rect.top + rect.height * .3}));
    });
    assert.match(await page.locator('#auto-status').textContent(), /queued after the current search/);
    await page.waitForFunction(() => window.__jobs.length === 10);
    const queued = await page.evaluate(() => window.__jobs);
    assert.equal(queued[8].completed, true, 'refresh for another GCP must not cancel the current search');
    assert.equal(queued[9].reference, 'c.jpg');
    assert.deepEqual(queued[9].names, ['d.jpg']);
    await page.waitForFunction(() => /Refresh finished: 1 suggestions/.test(document.querySelector('#auto-status').textContent));
    await page.evaluate(() => { window.__fakeDelay = 1000; window.__fakeVerify = true; });
    await page.locator('#auto-start').click();
    await page.waitForFunction(() => window.__jobs.length === 11 && !document.querySelector('#auto-skip').disabled);
    assert.match(await page.locator('#auto-status').textContent(), /Verifying this orientation on the CPU/);
    await page.locator('#auto-skip').click();
    await page.waitForFunction(() => window.__jobs.length === 12 && !document.querySelector('#auto-skip').disabled);
    let skipped = await page.evaluate(() => window.__jobs);
    assert.deepEqual(skipped[11].names, ['d.jpg']);
    assert.deepEqual(skipped[11].turns, [1], 'restart resumes at the next orientation');
    assert.match(await page.locator('#auto-skip-note').textContent(), /Skipped orientation 1 of 3 for d.jpg/);
    await page.locator('#auto-skip').click();
    await page.waitForFunction(() => window.__jobs.length === 13 && !document.querySelector('#auto-skip').disabled);
    skipped = await page.evaluate(() => window.__jobs);
    assert.deepEqual(skipped[12].turns, [2]);
    await page.locator('#auto-skip').click();
    assert.match(await page.locator('#auto-status').textContent(), /No remaining orientations or images/);
    assert.equal(await page.evaluate(() => window.__jobs.length), 13);
    assert.match(await page.locator('#accepted-count').textContent(), /^4 accepted/, 'skipping must preserve accepted picks across GCPs');
  } finally { await browser.close(); }
});
