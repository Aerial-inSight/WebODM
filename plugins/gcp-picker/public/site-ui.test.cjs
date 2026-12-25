const {test} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
const fs = require('node:fs');
const path = require('node:path');
const {parsePoints} = require('./core');

test('portable site profile makes review-only suggestions and blocks moved GCPs', {timeout: 120000}, async () => {
  const raw = fs.readFileSync(path.resolve('../../../testing/WebODM_POSM_GCPi_EPSG_6529_meters.txt'), 'utf8');
  const parsed = parsePoints(raw), a = parsed.points.find(p => p.id === '6_T1'), b = parsed.points.find(p => p.id === '1_T1');
  const source = [parsed.crs, [a.id,a.x,a.y,a.z].join(' '), [b.id,b.x,b.y,b.z].join(' ')].join('\n') + '\n';
  const photo = fs.readFileSync(path.resolve('../../../testing/DJI_20260502124237_0030_V.JPG'));
  const browser = await chromium.launch({headless:true,executablePath:process.env.GCP_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    const page = await browser.newPage({viewport:{width:1600,height:1000},acceptDownloads:true});
    await page.addInitScript(() => {
      window.__siteJobs = [];
      window.Worker = class {
        constructor(){this.dead=false;}
        terminate(){this.dead=true;}
        postMessage(job){
          window.__siteJobs.push({reference:job.reference.name,names:job.candidates.map(c=>c.name),pick:job.pick});
          const send=data=>{if(!this.dead&&this.onmessage)this.onmessage({data});};
          send({type:'backend',text:'Test backend'});
          job.candidates.forEach((item,i)=>setTimeout(()=>{send({type:'suggestion',name:item.name,x:1200+i*10,y:1300});send({type:'candidate-complete',name:item.name});},20*(i+1)));
          setTimeout(()=>send({type:'done',found:job.candidates.length,skipped:0}),20*(job.candidates.length+1));
        }
      };
    });
    await page.route('**/*',route=>route.abort());
    await page.route('http://picker.test/',route=>route.fulfill({body:'<div id="gcp-picker-root"></div><script src="/picker.js"></script>',contentType:'text/html'}));
    await page.route('http://picker.test/picker.js',route=>route.fulfill({path:path.resolve('build/picker.js'),contentType:'application/javascript'}));
    page.on('dialog',dialog=>dialog.accept());
    await page.goto('http://picker.test/');
    const survey = text=>({name:'survey.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
    await page.locator('#gcp-file').setInputFiles(survey(source));await page.getByText('Loaded 2 control points',{exact:false}).waitFor();
    const files = names=>names.map(name=>({name,mimeType:'image/jpeg',buffer:photo}));
    await page.locator('#images').setInputFiles(files(['old-a.jpg','old-b.jpg']));await page.getByText('Loaded 2 images',{exact:false}).waitFor();
    const observations = `${parsed.crs}\n${a.x} ${a.y} ${a.z} 3323 875.5 old-a.jpg ${a.id}\n${b.x} ${b.y} ${b.z} 1000 1000 old-b.jpg ${b.id}\n`;
    await page.locator('#import-picks').setInputFiles({name:'picks.txt',mimeType:'text/plain',buffer:Buffer.from(observations)});await page.getByText('Imported 2 observations',{exact:false}).waitFor();
    const downloadPromise=page.waitForEvent('download');await page.locator('#site-save').click();const download=await downloadPromise;
    const profileData=fs.readFileSync(await download.path());const profile=JSON.parse(profileData);
    assert.equal(profile.source,source);assert.equal(profile.references.length,2);assert.equal(profile.images.length,2);
    assert.equal(profile.references.find(ref=>ref.id===a.id).x,3323);
    await page.locator('#new-session').click();
    await page.locator('#gcp-file').setInputFiles(survey(source));await page.getByText('Loaded 2 control points',{exact:false}).waitFor();
    await page.locator('#images').setInputFiles(files(['new-a.jpg','new-b.jpg']));await page.getByText('Loaded 2 images',{exact:false}).waitFor();
    await page.locator('#site-load').setInputFiles({name:'site.json',mimeType:'application/json',buffer:profileData});
    await page.getByText('Profile: 2 compatible GCP(s) with references.',{exact:false}).waitFor();
    await page.locator('#auto-model').setInputFiles({name:'model.onnx',mimeType:'application/octet-stream',buffer:Buffer.from('test')});
    await page.locator('#site-run-selected').click();
    await page.getByText('Profile matching finished.',{exact:true}).first().waitFor();
    assert.match(await page.locator('#accepted-count').textContent(),/^0 accepted/);
    assert.equal(await page.locator('.thumbnail-accept').count(),2);
    await page.locator('.thumbnail-accept[aria-label="Accept suggestion for new-a.jpg"]').click();
    await page.locator('#site-run-all').click();
    await page.waitForFunction(()=>window.__siteJobs.length===2 && /Profile matching finished/.test(document.querySelector('#site-status').textContent));
    assert.match(await page.locator('#accepted-count').textContent(),/^1 accepted/,'profile suggestions must never become accepted automatically');
    const jobs=await page.evaluate(()=>window.__siteJobs);
    assert.deepEqual(jobs.map(job=>job.reference),['old-a.jpg','old-b.jpg']);
    const moved = [parsed.crs, [a.id,String(Number(a.x)+1),a.y,a.z].join(' '), [b.id,b.x,b.y,b.z].join(' ')].join('\n')+'\n';
    await page.locator('#gcp-file').setInputFiles(survey(moved));
    await page.getByText('Changed coordinates or CRS (manual reference required): 6_T1.',{exact:false}).waitFor();
    await page.locator('#site-run-all').click();
    await page.waitForFunction(()=>window.__siteJobs.length===3 && /Profile matching finished/.test(document.querySelector('#site-status').textContent));
    assert.equal((await page.evaluate(()=>window.__siteJobs))[2].reference,'old-b.jpg','moved GCP cannot use its old reference');
    assert.match(await page.locator('#accepted-count').textContent(),/^0 accepted/);
    const movedPick = `${parsed.crs}\n${Number(a.x)+1} ${a.y} ${a.z} 1400 1600 new-a.jpg ${a.id}\n`;
    await page.locator('#import-picks').setInputFiles({name:'updated-picks.txt',mimeType:'text/plain',buffer:Buffer.from(movedPick)});
    await page.getByText('Imported 1 observation',{exact:false}).waitFor();
    const updatedDownload = page.waitForEvent('download'); await page.locator('#site-save').click();
    const updated = JSON.parse(fs.readFileSync(await (await updatedDownload).path()));
    assert.equal(updated.source,moved);
    assert.equal(updated.references.length,2,'unchanged GCP reference is retained when updating a moved target');
    const byId = Object.fromEntries(updated.references.map(ref=>[ref.id,updated.images.find(image=>image.id===ref.imageId).name]));
    assert.deepEqual(byId,{[a.id]:'new-a.jpg',[b.id]:'old-b.jpg'});
  } finally { await browser.close(); }
});
