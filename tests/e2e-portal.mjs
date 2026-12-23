#!/usr/bin/env node
// End-to-end check of the Portal path in a real Chrome, with a simulated Portal
// (tests/fake-bluetooth.js) and a mock Meticulous (tests/mock-meticulous.mjs).
//
//   npm i -D playwright socket.io      # once; Chrome/Chromium must be installed
//   node tests/e2e-portal.mjs [--headed] [--chrome /path/to/chrome]
//
// What it proves: requestDevice is called with the 0x7400 service filter, the
// driver walks GATT → service → characteristics → notifications, 13-byte
// packets update the readouts and the connection check, a live shot from the
// mock machine is recorded with Portal samples, the analysis reaches status
// "ok" with high coverage, the show/hide-graph bytes are written, and the
// JPEG / PDF / zip exports produce files. The Portal here is simulated; the
// driver itself is also tested on a physical Portal by the author (issue #6).

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync, statSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const args = process.argv.slice(2);
const headed = args.includes('--headed');
const chromeArg = args.indexOf('--chrome') >= 0 ? args[args.indexOf('--chrome') + 1] : null;

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  // Fall back to a globally installed playwright (NODE_PATH or npm -g).
  try {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const candidates = [...(process.env.NODE_PATH || '').split(':').filter(Boolean).map((p) => join(p, 'playwright')), 'playwright'];
    let found = null;
    for (const c of candidates) {
      try {
        found = req.resolve(c);
        break;
      } catch {
        /* next */
      }
    }
    if (!found) throw new Error('not found');
    const mod = await import(found);
    chromium = mod.chromium || mod.default?.chromium;
  } catch {
    console.error('playwright is not installed: npm i -D playwright socket.io');
    process.exit(2);
  }
}

const APP_PORT = 8797;
const MOCK_PORT = 8098;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'pmb-e2e-data-')); // the server's data folder (Settings → Files and folders → server)
const server = spawn('node', [join(root, 'serve.mjs')], { env: { ...process.env, PORT: String(APP_PORT), DATA_DIR }, stdio: 'ignore' });
const onDisk = (dir = DATA_DIR, pre = '') => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(join(dir, e.name), `${pre}${e.name}/`) : [`${pre}${e.name}`])) : []);
const mock = spawn('node', [join(here, 'mock-meticulous.mjs')], { env: { ...process.env, PORT: String(MOCK_PORT), MOCK_HOLD_SHOT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }); // its shot starts when the page is ready for it
mock.stderr.on('data', (d) => process.stderr.write('[mock] ' + d));
process.env.PMB_E2E_DATA = DATA_DIR;
await new Promise((r) => setTimeout(r, 1200));

let failures = 0;
const check = (name, ok, detail = '') => {
  failures += ok ? 0 : 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

try {
  const launch = { headless: !headed, args: ['--no-sandbox'] };
  if (chromeArg) launch.executablePath = chromeArg;
  else if (existsSync('/usr/bin/google-chrome')) launch.executablePath = '/usr/bin/google-chrome';
  else launch.channel = 'chrome';
  const browser = await chromium.launch(launch);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  await context.addInitScript({ content: readFileSync(join(here, 'fake-bluetooth.js'), 'utf8') });
  await context.addInitScript({ content: readFileSync(join(here, 'fake-folder.js'), 'utf8') });
  const page = await context.newPage();
  const keep = process.env.E2E_OUT; // set to a folder to keep the exported files
  const dl = async (sel) => {
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(sel)]);
    const p = await d.path();
    if (keep) await d.saveAs(join(keep, d.suggestedFilename()));
    return { name: d.suggestedFilename(), bytes: statSync(p).size, path: p };
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(`http://localhost:${APP_PORT}/`, { waitUntil: 'networkidle' });
  check('page loads with default host 127.0.0.1', (await page.inputValue('#meticulous-host')) === '127.0.0.1');

  // Coffee context + machine
  await page.fill('#ctx-bean', 'E2E coffee');
  await page.dispatchEvent('#ctx-bean', 'change');
  await page.fill('#ctx-roaster', 'E2E roaster');
  await page.dispatchEvent('#ctx-roaster', 'change');
  await page.selectOption('#ctx-roast', 'light');
  await page.fill('#ctx-origin', 'Colombia, Huila');
  await page.dispatchEvent('#ctx-origin', 'change');
  await page.fill('#ctx-grinder', 'Zerno Z1');
  await page.dispatchEvent('#ctx-grinder', 'change');
  await page.fill('#ctx-grind', '420');
  await page.dispatchEvent('#ctx-grind', 'change');
  await page.fill('#ctx-dose', '18');
  await page.dispatchEvent('#ctx-dose', 'change');
  await page.waitForTimeout(300);
  const lists = await page.evaluate(() => Object.fromEntries(['bean', 'roaster', 'origin', 'grinder'].map((k) => [k, [...document.querySelectorAll(`#${k}-list option`)].map((o) => o.value)])));
  check('bean, roaster, origin and grinder pick-lists remember new entries', lists.bean.includes('E2E coffee') && lists.roaster.includes('E2E roaster') && lists.origin.includes('Colombia, Huila') && lists.grinder.includes('Zerno Z1'), JSON.stringify(lists));
  // Picking a previous bean fills roaster / origin
  await page.fill('#ctx-roaster', '');
  await page.fill('#ctx-origin', '');
  await page.fill('#ctx-bean', 'E2E coffee');
  await page.dispatchEvent('#ctx-bean', 'change');
  await page.waitForTimeout(300);
  check('picking a previous bean fills in its roaster and origin', (await page.inputValue('#ctx-roaster')) === 'E2E roaster' && (await page.inputValue('#ctx-origin')) === 'Colombia, Huila');
  // Settings sections fold (v0.20) and open compact by default. This run works in open sections; the choice is made
  // here without the save-bar flash or any waiting, because the mock machine starts its scripted shot three seconds
  // after it boots and every second spent before connecting is Portal coverage lost. The folding is checked further down.
  const layoutDefault = await page.evaluate(async () => {
    const was = window.__pb.settings.settingsLayout;
    window.__pb.settings.settingsLayout = 'detailed';
    await window.__pb.store.setSetting('settingsLayout', 'detailed');
    document.querySelector('#set-layout').value = 'detailed';
    return was;
  });
  check('Settings opens compact by default', layoutDefault === 'compact', layoutDefault);
  await page.click('.view-tab[data-view="settings"]');
  // Machine address lives under Settings; typing + Enter saves it and the rail follows.
  await page.click('#meticulous-host');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('10.9.8.7');
  check('save bar shows the pending change while typing', /Unsaved: machine address/.test(await page.textContent('#savebar-status')), (await page.textContent('#savebar-status')).trim());
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('Enter saves the address and the rail shows it', (await page.textContent('#meticulous-addr')) === '10.9.8.7' && /Saved 1 setting/.test(await page.textContent('#savebar-status')), `${await page.textContent('#meticulous-addr')} | ${(await page.textContent('#savebar-status')).trim()}`);
  await page.click('#meticulous-host');
  await page.keyboard.press('Control+A');
  await page.keyboard.type(`localhost:${MOCK_PORT}`);
  await page.fill('#settle-sec', '7');
  await page.click('#settings-save');
  await page.waitForTimeout(300);
  check('Save settings commits every edited field', (await page.textContent('#meticulous-addr')) === `localhost:${MOCK_PORT}` && (await page.evaluate(() => window.__pb.settings.settleSec)) === 7 && /Saved 2 settings/.test(await page.textContent('#savebar-status')), (await page.textContent('#savebar-status')).trim());
  // Rating settings (v0.18): on, 1–5, rated manually afterwards — switched to "when the shot completes" for the dialog test below
  const ratingDefaults = await page.evaluate(() => ({ on: document.querySelector('#set-ratings').checked, scale: document.querySelector('#set-rating-scale').value, when: document.querySelector('#set-rating-when').value, via: document.querySelector('#set-shot-files-via').value, exportsVia: document.querySelector('#set-exports-via').value, rail: !!document.querySelector('.rail #demo-load'), demoInSettings: !!document.querySelector('#view-settings #demo-load'), nav: !!document.querySelector('#view-shots .panel-tools #shot-prev') }));
  check('defaults: ratings on, 1–5 scale, rated manually; per-shot files and exports download; the rail has no Shots block, demo buttons live in Settings and ◀ ▶ by the shot title', ratingDefaults.on && ratingDefaults.scale === '5' && ratingDefaults.when === 'manual' && ratingDefaults.via === 'browser' && ratingDefaults.exportsVia === 'browser' && !ratingDefaults.rail && ratingDefaults.demoInSettings && ratingDefaults.nav, JSON.stringify(ratingDefaults));
  await page.selectOption('#set-rating-when', 'after');
  await page.waitForTimeout(200);
  await page.click('#meticulous-host');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('typo.local');
  check('Discard is enabled while a change is pending', !(await page.isDisabled('#settings-discard')));
  await page.click('#settings-discard');
  check('Discard changes restores the saved address', (await page.inputValue('#meticulous-host')) === `localhost:${MOCK_PORT}` && (await page.textContent('#meticulous-addr')) === `localhost:${MOCK_PORT}` && (await page.isDisabled('#settings-discard')));
  await page.fill('#settle-sec', '6');
  await page.dispatchEvent('#settle-sec', 'change');
  check('blur alone does not commit a typed field', (await page.evaluate(() => window.__pb.settings.settleSec)) === 7 && /Unsaved: settle window/.test(await page.textContent('#savebar-status')), (await page.textContent('#savebar-status')).trim());
  await page.keyboard.press('Control+S');
  await page.waitForTimeout(200);
  check('⌘/Ctrl+S saves pending fields', (await page.evaluate(() => window.__pb.settings.settleSec)) === 6, String(await page.evaluate(() => window.__pb.settings.settleSec)));
  await page.fill('#lag-sec', '2.5');
  await page.click('.view-tab[data-view="shots"]');
  await page.waitForTimeout(200);
  check('leaving Settings auto-saves pending fields', (await page.evaluate(() => window.__pb.settings.lagSec)) === 2.5, String(await page.evaluate(() => window.__pb.settings.lagSec)));
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#meticulous-test');
  await page.waitForFunction(() => /OK in|No answer/.test(document.querySelector('#meticulous-test-result').textContent), null, { timeout: 10000 });
  check('Settings → Test connection reaches the machine', /OK in \d+ ms/.test(await page.textContent('#meticulous-test-result')), (await page.textContent('#meticulous-test-result')).trim());
  // Turn the debug log on and point it at a (fake) folder
  await page.check('#log-enabled');
  await page.dispatchEvent('#log-enabled', 'change');
  const beforePick = await page.evaluate(() => ({ eff: window.__pb.files.effective, server: window.__pb.files.server?.dataDir, status: document.querySelector('#files-status').textContent }));
  check('the server advertises its data folder and "whatever is available" picks it while no folder is chosen', beforePick.eff === 'server' && beforePick.server === process.env.PMB_E2E_DATA && /Files are written to/.test(beforePick.status), JSON.stringify(beforePick));
  await page.click('#files-pick-folder');
  await page.waitForTimeout(300);
  check('a folder picked in Chrome is writable and wins over the server\'s data folder', /writable/.test(await page.textContent('#files-folder')) && (await page.evaluate(() => window.__pb.files.effective)) === 'folder', (await page.textContent('#files-folder')).trim());
  const layoutRows = await page.evaluate(() => [...document.querySelectorAll('#files-layout tr')].map((r) => r.children[1].textContent));
  check('the layout table shows one subfolder per kind under the chosen folder', layoutRows.length === 6 && layoutRows.every((t) => /^FakeFolder\/portal-met-bridge\/(shots|exports|reports|reviews|backups|logs)\/$/.test(t)), layoutRows.join(' | '));
  // Pick-list management: a second roaster, then remove it via its chip
  await page.click('.view-tab[data-view="shots"]');
  await page.fill('#ctx-roaster', 'Typo Roasters');
  await page.dispatchEvent('#ctx-roaster', 'change');
  await page.waitForTimeout(200);
  await page.fill('#ctx-roaster', 'E2E roaster');
  await page.dispatchEvent('#ctx-roaster', 'change');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="settings"]');
  const chipsBefore = await page.evaluate(() => [...document.querySelectorAll('#list-roaster .chip')].map((c) => c.firstChild.textContent.trim()));
  await page.click('#list-roaster .chip button[aria-label="Remove Typo Roasters"]');
  await page.waitForTimeout(300);
  const chipsAfter = await page.evaluate(() => [...document.querySelectorAll('#list-roaster .chip')].map((c) => c.firstChild.textContent.trim()));
  const roasterOpts = await page.evaluate(() => [...document.querySelectorAll('#roaster-list option')].map((o) => o.value));
  check('Settings → Pick-lists removes an entry from the roaster list', chipsBefore.includes('Typo Roasters') && !chipsAfter.includes('Typo Roasters') && !roasterOpts.includes('Typo Roasters') && roasterOpts.includes('E2E roaster'), `${chipsBefore.join('/')} → ${chipsAfter.join('/')}`);
  await page.click('.view-tab[data-view="shots"]');
  check('rail shows the configured address', (await page.textContent('#meticulous-addr')).includes(`localhost:${MOCK_PORT}`));
  await page.click('#meticulous-connect');

  // Portal: connect through the fake
  await page.click('#portal-connect');
  await page.waitForFunction(() => document.querySelector('#link-portal .dot')?.dataset.state === 'connected', null, { timeout: 8000 });
  const req = await page.evaluate(() => window.__fakePortalRequest);
  check('requestDevice filters on service 0x7400 with name fallbacks', JSON.stringify(req).includes('29696') && JSON.stringify(req).includes('PORTAL'), JSON.stringify(req));
  await page.waitForTimeout(1500);
  const steps = await page.evaluate(() => [...document.querySelectorAll('#portal-steps li')].map((li) => [li.dataset.step, li.dataset.ok]));
  check('connection check: all ten steps green', steps.every(([, ok]) => ok === 'true'), steps.map((s) => s.join(':')).join(' '));
  const summary = await page.textContent('#portal-check-summary');
  check('connection check summary says packets flowing', /packets flowing/.test(summary), summary.trim());
  const ec = await page.textContent('#ro-ec');
  check('live EC readout updating', /^\d+\.\d{3}$/.test(ec.trim()), ec.trim());

  // Let the mock machine's shot happen: it lasts 30 s and starts when asked, once the page hears the machine — however
  // long the browser took to get here, the whole shot is recorded
  await page.evaluate(() => {
    const el = document.querySelector('#rec-indicator');
    const obs = new MutationObserver(() => {
      if (el.dataset.state === 'recording' && !Number.isFinite(window.__fakePortalShotStart)) window.__fakePortalShotStart = performance.now();
    });
    obs.observe(el, { attributes: true });
    if (el.dataset.state === 'recording') window.__fakePortalShotStart = performance.now();
  });
  await page.waitForFunction(() => window.__pb.meticulous?.connected && window.__pb.meticulous.lastStatus, null, { timeout: 15000 });
  await fetch(`http://127.0.0.1:${MOCK_PORT}/mock/dial`, { method: 'POST', body: JSON.stringify({ startShot: true }) });
  await page.waitForFunction(() => document.querySelector('#rec-indicator')?.dataset.state === 'recording', null, { timeout: 30000 });
  check('recording started on the machine’s extracting flag', true);
  await page.waitForTimeout(2500);
  // The live shot is checkpointed to the database while it runs
  const ckpt = await page.evaluate(async () => {
    const live = window.__pb.recorder.shot;
    const rows = await window.__pb.store.listShots();
    const row = rows.find((r) => r.id === live?.id);
    return { liveId: live?.id, found: !!row, inProgress: !!row?.inProgress, portal: row?.portal?.length || 0, machine: row?.machine?.length || 0, target: live?.profileTargetG, sub: document.querySelector('#shot-sub').textContent, histRow: document.querySelector('#hist-rows tr.recording') ? document.querySelector('#hist-rows tr.recording').textContent : null };
  });
  check('live shot is checkpointed to IndexedDB while recording', ckpt.found && ckpt.inProgress && ckpt.machine > 3, JSON.stringify(ckpt).slice(0, 200));
  check('live shot picks up the profile\'s target weight from the machine\'s profile list at the start', ckpt.target === 38 && /target 38\.0 g/.test(ckpt.sub), JSON.stringify({ target: ckpt.target, sub: ckpt.sub }));
  // v0.22: Temperatures and power is on the Shots tab and follows the brew as it runs
  const tpLive = await page.evaluate(() => {
    const { tp, machinePanel } = window.__pb;
    const x = machinePanel.tempChart.data[0];
    return { mode: tp.mode, view: machinePanel.view.mode, onShots: !!document.querySelector('#view-shots #chart-temps') && !document.querySelector('#view-machine #chart-temps'), visible: document.querySelector('#chart-temps').offsetParent !== null, n: x.length, last: x[x.length - 1], marks: machinePanel.marks, live: document.querySelector('#tp-live').getAttribute('aria-pressed'), note: document.querySelector('#temps-note').textContent, series: machinePanel.tempChart.series.map((q) => q.label).join(','), status: machinePanel.tempChart.data[1].filter((v) => v != null).length };
  });
  check('Temperatures and power is on the Shots tab and draws live during the shot, counted from the start of the brew', tpLive.mode === 'live' && tpLive.view === 'live' && tpLive.onShots && tpLive.visible && tpLive.n > 10 && tpLive.status > 10 && tpLive.marks?.from === 0 && tpLive.marks.to > 1 && tpLive.last > 1 && tpLive.last < 28 && tpLive.live === 'true' && /^Live: the last 5 minutes/.test(tpLive.note) && tpLive.series === 'time,Status,Target,External 1,External 2,Bar up,Bar mid,Bar down,Tube,Motor', JSON.stringify(tpLive));
  const writes = await page.evaluate(() => window.__fakePortalWrites || []);
  const dbg = await page.evaluate(() => ({ autoGraph: window.__pb.settings.autoGraph, connected: window.__pb.portal.connected, cmd: !!window.__pb.portal.command, log: window.__pb.log.ring.filter((e) => /graph|command/i.test(e.msg)).map((e) => e.msg) }));
  check('show-graph command written at shot start (40 00 01 2D)', JSON.stringify(writes).includes('[64,0,1,45]'), JSON.stringify(writes) + ' ' + JSON.stringify(dbg));
  await page.waitForFunction(() => document.querySelector('#rec-indicator')?.dataset.state === 'idle' && window.__pb.state.shots.some((x) => !x.inProgress), null, { timeout: 90000 });
  await page.waitForTimeout(6000); // machine-record swap
  const writes2 = await page.evaluate(() => window.__fakePortalWrites || []);
  check('hide-graph command written at shot end (40 00 01 2E)', JSON.stringify(writes2).includes('[64,0,1,46]'));

  const sel = await page.evaluate(() => {
    const s = window.__pb.state.selected;
    const a = window.__pb.state.analysis;
    return { portal: s.portal.length, machine: s.machine.length, status: a.status, coverage: a.coverageRatio, meanEc: a.meanEcPerG, peak: a.mainPeakEc, machineRecord: !!s.machineShotId, target: s.profileTargetG, recordTarget: s.machineSource?.profile?.final_weight, scale: s.finalWeightG, sub: document.querySelector('#shot-sub').textContent };
  });
  check('shot has Portal samples at ~8 Hz', sel.portal > 150, `${sel.portal} samples`);
  check('machine record attached', sel.machineRecord);
  const targets = await page.evaluate(() => ({ byName: window.__pb.state.profileTargets.get('Blooming Espresso'), byId43: window.__pb.state.profileTargetsById.get('80c5ea87'), byId38: window.__pb.state.profileTargetsById.get('dup00002'), shotProfileId: window.__pb.state.selected?.profileId }));
  check('two profiles with one name and different targets are told apart by id (the variable-defined one too); the shot keeps the loaded profile\'s id', Number.isNaN(targets.byName) && targets.byId43 === 43 && targets.byId38 === 38 && targets.shotProfileId === 'demo0001', JSON.stringify(targets));
  check('profile target kept from the attached record; beverage defaults to it, not the scale', sel.target === 38 && sel.recordTarget === 38 && Math.abs(sel.scale - 40) < 0.3 && /38\.0 g out \(profile target; machine 40\.0 g\)/.test(sel.sub), JSON.stringify({ target: sel.target, recordTarget: sel.recordTarget, scale: sel.scale, sub: sel.sub }));
  check('analysis status ok with ≥ 85 % coverage', sel.status === 'ok' && sel.coverage >= 0.85, `${sel.status}, coverage ${(sel.coverage * 100).toFixed(0)} %`);
  check('mean EC and peak are plausible', sel.meanEc > 0.5 && sel.peak > sel.meanEc, `mean ${sel.meanEc.toFixed(3)} peak ${sel.peak.toFixed(3)}`);
  // v0.22: the brew's temperatures and power stay under the shot; Save to History keeps them.
  // (This page connected some seconds into the mock's scripted shot — about 4 s here, 12 s on a slow CI runner — so the record
  // starts mid-brew: no warm-up, no reading at the start. How late it starts is the rig's timing, not the app's.)
  const tpShot = await page.evaluate(() => {
    const { tp, machinePanel, state } = window.__pb;
    const r = tp.record;
    return { mode: tp.mode, view: machinePanel.view.mode, mine: r?.shotId === state.selected.id && r?.id === `tp-${state.selected.id}`, brewSec: r?.brewSec, dur: state.selected.durationSec, first: r?.cols.t[0], last: r?.cols.t[r.cols.t.length - 1], n: r?.n, brewing: r?.cols.brewing.filter(Boolean).length, target: r?.targetC, profile: r?.profile, coffee: r?.coffee, s: r?.summary, drawn: machinePanel.tempChart.data[0].length, marks: machinePanel.marks, kept: tp.list.length, note: document.querySelector('#temps-note').textContent, info: document.querySelector('#heat-brew-info').textContent, save: document.querySelector('#tp-save').textContent, saveOff: document.querySelector('#tp-save').disabled, brewBtn: document.querySelector('#tp-brew').getAttribute('aria-pressed'), windowHidden: document.querySelector('#tp-window-field').hidden };
  });
  check('after the brew its temperatures and power stay under the shot: time from the brew start, the brew marked, not kept until asked', tpShot.mode === 'brew' && tpShot.view === 'record' && tpShot.mine && Math.abs(tpShot.brewSec - tpShot.dur) < 0.01 && tpShot.first < 1 && tpShot.first > -600 && tpShot.last > tpShot.brewSec + 3 && tpShot.brewing > 30 && tpShot.drawn === tpShot.n && tpShot.marks.from === 0 && tpShot.marks.to === tpShot.brewSec && tpShot.kept === 0 && /E2E coffee · Blooming Espresso[^—]* — not kept yet$/.test(tpShot.note) && tpShot.save === 'Save to History' && !tpShot.saveOff && tpShot.brewBtn === 'true' && tpShot.windowHidden, JSON.stringify({ ...tpShot, s: undefined }));
  check('the record carries the profile, its target and the numbers of the brew', /^Blooming Espresso/.test(tpShot.profile) && tpShot.coffee === 'E2E coffee' && (tpShot.target === 92 || tpShot.target === 93) && tpShot.s.targetC === tpShot.target && tpShot.s.brewMeanC > 80 && tpShot.s.brewMinC <= tpShot.s.brewMaxC && tpShot.s.heaterBrewPct > 5 && tpShot.s.motorPowerMeanPct > 10 && tpShot.s.pistonTravel > 10 && /in the brew \d+\.\d °C on average, \d+\.\d–\d+\.\d °C · heater \d+ %/.test(tpShot.info), JSON.stringify({ s: tpShot.s, info: tpShot.info, target: tpShot.target }));
  await page.evaluate(() => document.querySelector('#tp-save').click()); // the rating dialog is open over the page at this point
  await page.waitForFunction(() => window.__pb.tp.list.length === 1, null, { timeout: 5000 });
  const tpKept = await page.evaluate(async () => ({ note: document.querySelector('#temps-note').textContent, save: document.querySelector('#tp-save').textContent, saveOff: document.querySelector('#tp-save').disabled, stored: (await window.__pb.store.listThermal()).map((r) => `${r.id}:${r.n}:${r.shotId === window.__pb.state.selected.id}`), count: document.querySelector('#tp-count').textContent, light: !('cols' in window.__pb.tp.list[0]), toast: document.querySelector('#toast').textContent }));
  check('Save to History keeps the record: it is in the database, listed, and the button says so', /kept in History$/.test(tpKept.note) && tpKept.save === 'Saved ✓' && tpKept.saveOff && tpKept.stored.length === 1 && /^tp-.*:\d+:true$/.test(tpKept.stored[0]) && tpKept.count === '(1)' && tpKept.light && /History → Temperatures and power/.test(tpKept.toast), JSON.stringify(tpKept));
  const finalRows = await page.evaluate(async () => (await window.__pb.store.listShots()).map((r) => ({ id: r.id, inProgress: !!r.inProgress, files: r.files?.json || null })));
  check('checkpoint replaced by the final record (no in-progress rows left)', finalRows.length === 1 && !finalRows[0].inProgress, JSON.stringify(finalRows));
  const shotFiles = await page.evaluate(() => Object.keys(window.__fakeFolderFiles || {}).filter((f) => /portal-met-bridge\/shots\//.test(f)));
  check('shot JSON and CSV written to the save folder automatically', shotFiles.some((f) => /\.json$/.test(f)) && shotFiles.some((f) => /\.csv$/.test(f)) && !!finalRows[0].files, shotFiles.join(', '));
  const autoJson = await page.evaluate(() => { const k = Object.keys(window.__fakeFolderFiles).find((f) => /shots\/.*\.json$/.test(f)); return JSON.parse(window.__fakeFolderFiles[k]); });
  check('auto-written JSON carries the machine record and the Portal samples', autoJson?.shot?.machineShotId && autoJson.shot.portal.length > 150 && autoJson.analysis?.meanEcPerG > 0, `machineShotId=${autoJson?.shot?.machineShotId} portal=${autoJson?.shot?.portal?.length}`);

  // ---- Rating and comment (v0.17): the app asks once the shot is saved; stars under the title re-rate in place
  await page.waitForSelector('#rating-dialog[open]', { timeout: 5000 });
  check('a rating dialog opens after the shot is saved, naming the shot', /^How was it\? — .*E2E coffee/.test(await page.textContent('#r-title')) && /Blooming Espresso/.test(await page.textContent('#r-sub')), `${(await page.textContent('#r-title')).trim()} | ${(await page.textContent('#r-sub')).trim()}`);
  await page.keyboard.press('4');
  check('pressing 4 lights four stars and offers "clear"', (await page.evaluate(() => document.querySelectorAll('#r-stars button.star.on').length)) === 4 && (await page.isVisible('#r-stars .star-clear')));
  await page.fill('#r-comment', 'sweet, a bit short');
  await page.click('#r-save');
  await page.waitForTimeout(400);
  const rated = await page.evaluate(() => ({ open: document.querySelector('#rating-dialog').open, rating: window.__pb.state.selected?.rating, comment: window.__pb.state.selected?.comment, header: document.querySelector('#shot-rating').textContent.replace(/\s+/g, ' ').trim(), on: document.querySelectorAll('#shot-rating button.star.on').length }));
  check('the rating and comment are saved with the shot and shown under its title', !rated.open && rated.rating === 4 && rated.comment === 'sweet, a bit short' && rated.on === 4 && /sweet, a bit short/.test(rated.header) && /Edit comment/.test(rated.header), JSON.stringify(rated));
  await page.click('#shot-rating button.star[data-star="5"]');
  await page.waitForTimeout(500);
  const rerated = await page.evaluate(() => { const k = Object.keys(window.__fakeFolderFiles).find((f) => /shots\/.*\.json$/.test(f)); return { rating: window.__pb.state.selected?.rating, on: document.querySelectorAll('#shot-rating button.star.on').length, json: JSON.parse(window.__fakeFolderFiles[k]).shot.rating, comment: JSON.parse(window.__fakeFolderFiles[k]).shot.comment }; });
  check('clicking a star under the shot title re-rates it in place and the auto-written JSON follows', rerated.rating === 5 && rerated.on === 5 && rerated.json === 5 && rerated.comment === 'sweet, a bit short', JSON.stringify(rerated));

  // History tab: list, search, filter, open, edit, delete
  await page.click('.view-tab[data-view="history"]');
  const histRows = await page.evaluate(() => [...document.querySelectorAll('#hist-rows tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ').trim()));
  check('History lists the shot with its coffee, EC/g and data tags', histRows.length === 1 && /E2E coffee/.test(histRows[0]) && /P \d+/.test(histRows[0]) && /M \d+/.test(histRows[0]), histRows.join(' | ').slice(0, 200));
  check('History has a Grind column (µm) before In → out', /420 µm.*18\.0 → 38\.0 g◎/.test(histRows[0]), histRows[0].slice(0, 160));
  check('History In → out shows the profile target with the ◎ mark and the ratio from it', /→ 38\.0 g◎\s*1 : 2\.11/.test(histRows[0]), histRows[0].slice(0, 160));
  const grindTh = await page.evaluate(() => [...document.querySelectorAll('#hist-table th')].map((th) => th.textContent.trim()));
  check('Grind header sits between Profile and In → out', grindTh.indexOf('Grind') === grindTh.indexOf('Profile') + 1 && grindTh.indexOf('In → out') === grindTh.indexOf('Grind') + 1, grindTh.join(' | '));
  check('History has a ★ column after TDS showing the rating and a comment mark', grindTh.indexOf('★') === grindTh.indexOf('TDS') + 1 && /★5💬/.test(histRows[0]) && /sweet, a bit short/.test(await page.getAttribute('#hist-rows tr td.rating button', 'title')), histRows[0].slice(0, 200));
  await page.click('#hist-table th[data-sort="rating"]');
  check('the ★ column is sortable', (await page.getAttribute('#hist-table th[data-sort="rating"]', 'aria-sort')) !== 'none');
  await page.click('#hist-table th[data-sort="startedAt"]');
  await page.fill('#hist-search', 'a bit short');
  check('History search matches the comment', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 1);
  await page.fill('#hist-search', '');
  await page.click('#hist-rows tr td.rating button[data-act="rate"]');
  await page.waitForSelector('#rating-dialog[open]');
  check('the ★ cell opens the rating dialog with the current rating and comment', /^Your rating/.test(await page.textContent('#r-title')) && (await page.evaluate(() => document.querySelectorAll('#r-stars button.star.on').length)) === 5 && (await page.inputValue('#r-comment')) === 'sweet, a bit short');
  await page.click('#r-later');
  await page.waitForTimeout(200);
  await page.click('#hist-table th[data-sort="grind"]');
  check('Grind column is sortable', (await page.getAttribute('#hist-table th[data-sort="grind"]', 'aria-sort')) !== 'none');
  await page.click('#hist-table th[data-sort="startedAt"]');
  await page.fill('#hist-search', '420');
  check('History search matches the grind size', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 1);
  await page.fill('#hist-search', '');
  await page.fill('#hist-search', 'zzz-nothing');
  check('History search filters rows', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 0);
  await page.fill('#hist-search', 'E2E');
  check('History search matches the bean', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 1);
  await page.fill('#hist-search', '');
  await page.selectOption('#hist-filter', 'reading');
  check('filter "with a refractometer reading" hides shots without one', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 0);
  await page.selectOption('#hist-filter', 'all');
  await page.click('#hist-rows tr button[data-act="edit"]');
  await page.waitForSelector('#shot-dialog[open]');
  check('the edit dialog shows the rating and comment', (await page.evaluate(() => document.querySelectorAll('#e-stars button.star.on').length)) === 5 && (await page.inputValue('#e-comment')) === 'sweet, a bit short');
  await page.click('#e-stars button.star[data-star="3"]');
  await page.fill('#e-comment', 'sweet, a bit short; edited later');
  await page.fill('#e-bean', 'E2E coffee (edited)');
  await page.fill('#e-dose', '18.5');
  await page.fill('#e-tds', '9.1');
  await page.fill('#e-bev', '41.5');
  await page.click('#shot-dialog-save');
  await page.waitForTimeout(400);
  const edited = await page.evaluate(() => ({ row: document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '), sel: window.__pb.state.selected?.context?.beanName, tds: window.__pb.state.selected?.refractometer?.tdsPct, dose: window.__pb.state.selected?.context?.doseG, open: document.querySelector('#shot-dialog').open, bev: window.__pb.state.selected?.beverageG, ey: window.__pb.state.selected?.refractometer?.eyPct, machineW: window.__pb.state.selected?.finalWeightG, sub: document.querySelector('#shot-sub').textContent }));
  check('History → Edit updates coffee, dose and reading', /E2E coffee \(edited\)/.test(edited.row) && /18\.5 →/.test(edited.row) && edited.sel === 'E2E coffee (edited)' && edited.tds === 9.1 && edited.dose === 18.5 && !edited.open, JSON.stringify(edited).slice(0, 200));
  check('History → Edit changes the rating and comment too', /★3💬/.test(edited.row) && (await page.evaluate(() => [window.__pb.state.selected?.rating, window.__pb.state.selected?.comment].join('|'))) === '3|sweet, a bit short; edited later', edited.row.slice(0, 200));
  check('beverage weighed is editable and replaces the machine weight for yield and EY', edited.bev === 41.5 && /→ 41\.5 g⚖/.test(edited.row) && Math.abs(edited.ey - (9.1 * 41.5) / 18.5) < 0.01 && /41\.5 g out \(weighed; machine/.test(edited.sub), JSON.stringify({ bev: edited.bev, ey: edited.ey, machineW: edited.machineW, sub: edited.sub }).slice(0, 220));
  // blanking the field returns to the machine's scale
  await page.click('#hist-rows tr button[data-act="edit"]');
  await page.waitForSelector('#shot-dialog[open]');
  check('edit dialog shows the weighed value, the profile target as placeholder and both values in the hint', (await page.inputValue('#e-bev')) === '41.5' && /^38\.0 \(profile target\)$/.test(await page.getAttribute('#e-bev', 'placeholder')) && /Profile target 38\.0 g · machine's scale 40\.0 g/.test(await page.textContent('#e-bev-hint')), `${await page.getAttribute('#e-bev', 'placeholder')} | ${(await page.textContent('#e-bev-hint')).trim()}`);
  await page.fill('#e-bev', '');
  await page.click('#shot-dialog-save');
  await page.waitForTimeout(400);
  const reverted = await page.evaluate(() => ({ bev: window.__pb.state.selected?.beverageG, row: document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '), machineW: window.__pb.state.selected?.finalWeightG, ey: window.__pb.state.selected?.refractometer?.eyPct, refBev: window.__pb.state.selected?.refractometer?.beverageG }));
  check('blank beverage weighed reverts to the profile target (the reading\'s EY follows)', reverted.bev === undefined && !/⚖/.test(reverted.row) && /→ 38\.0 g◎/.test(reverted.row) && Math.abs(reverted.ey - (9.1 * 38) / 18.5) < 0.01 && reverted.refBev === undefined && Math.abs(reverted.machineW - 40) < 0.3, JSON.stringify(reverted).slice(0, 200));
  check('History shows the brew ratio (dose : beverage) after In → out', /38\.0 g◎\s*1 : 2\.05/.test(reverted.row), reverted.row.slice(0, 160));
  // Settings → Recording → Beverage weight: back to the machine's scale, for every shot
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-beverage-default', 'scale');
  await page.waitForTimeout(300);
  check('beverage-weight setting saves on change', (await page.evaluate(() => window.__pb.settings.beverageDefault)) === 'scale' && /Saved 1 setting/.test(await page.textContent('#savebar-status')), (await page.textContent('#savebar-status')).trim());
  await page.click('.view-tab[data-view="history"]');
  const scaled = await page.evaluate(() => ({ row: document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '), sub: document.querySelector('#shot-sub').textContent }));
  check('with "machine\'s scale" chosen, History and the shot header use the scale weight without a mark', /→ 40\.0 g\s*1 : 2\.16/.test(scaled.row) && !/◎/.test(scaled.row) && /40\.0 g out · 1 : 2\.16/.test(scaled.sub), JSON.stringify(scaled).slice(0, 220));
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-beverage-default', 'profile');
  await page.waitForTimeout(300);
  await page.click('.view-tab[data-view="history"]');
  check('back to "profile target" restores the target everywhere', /→ 38\.0 g◎/.test(await page.evaluate(() => document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '))));
  await page.click('#hist-rows tr button[data-act="open"]');
  await page.waitForTimeout(200);
  const opened = await page.evaluate(() => ({ shotsVisible: !document.querySelector('#view-shots').hidden, histHidden: document.querySelector('#view-history').hidden, sub: document.querySelector('#shot-sub').textContent }));
  check('History → Open shows the shot on the Shots tab', opened.shotsVisible && opened.histHidden && /E2E coffee \(edited\)/.test(opened.sub), JSON.stringify(opened).slice(0, 160));
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#demo-load');
  await page.waitForTimeout(600);
  await page.click('.view-tab[data-view="history"]');
  const rowsWithDemo = await page.evaluate(() => [...document.querySelectorAll('#hist-rows tr')].map((tr) => ({ id: tr.dataset.id, demo: /demo/.test(tr.textContent) })));
  check('demo shot appears in History', rowsWithDemo.length === 2 && rowsWithDemo.some((r) => r.demo), JSON.stringify(rowsWithDemo));
  const demoId = rowsWithDemo.find((r) => r.demo).id;
  // Compare: tick both shots and overlay their graphs
  for (const r of rowsWithDemo) await page.check(`#hist-rows tr[data-id="${r.id}"] input[type="checkbox"]`);
  check('Compare selected is enabled with two ticked shots', /Compare selected \(2\)/.test(await page.textContent('#hist-compare')) && !(await page.isDisabled('#hist-compare')));
  // Export selected (v0.18): a zip of just the ticked shots, through the browser by default
  check('Export selected is enabled with the ticked shots', /Export selected \(2\)/.test(await page.textContent('#hist-export')) && !(await page.isDisabled('#hist-export')));
  const selZip = await dl('#hist-export');
  await page.waitForFunction(() => /2 shots exported/.test(document.querySelector('#dl-progress').textContent), null, { timeout: 60000 });
  check('Export selected downloads a zip named for the two shots', /portal-met-bridge-export-2-shots-.*\.zip$/.test(selZip.name) && selZip.bytes > 40000, `${selZip.name} ${selZip.bytes} B`);
  await page.click('.view-tab[data-view="history"]');
  await page.click('#hist-compare');
  await page.waitForTimeout(500);
  const cmp = await page.evaluate(() => ({ visible: !document.querySelector('#compare-panel').hidden, series: window.__pb.compareChart.u?.series.length, legendRows: document.querySelectorAll('#cmp-legend tbody tr').length, legendText: document.querySelector('#cmp-legend').textContent.replace(/\s+/g, ' ').slice(0, 300), xField: !document.querySelector('#cmp-x-field').hidden }));
  check('Compare overlays two shots on one EC-vs-mass chart with a legend', cmp.visible && cmp.series === 3 && cmp.legendRows === 2 && /E2E coffee/.test(cmp.legendText) && /1 : 2\.05/.test(cmp.legendText) && cmp.xField, JSON.stringify(cmp).slice(0, 260));
  await page.selectOption('#cmp-x', 'ratio');
  await page.waitForTimeout(300);
  const cmpRatio = await page.evaluate(() => ({ series: window.__pb.compareChart.u?.series.length, xmax: window.__pb.compareChart.u?.scales.x.max, excluded: document.querySelectorAll('#cmp-legend tr.excluded').length }));
  check('brew-ratio axis rescales both shots (x spans ~2.2 instead of ~40 g)', cmpRatio.series === 3 && cmpRatio.xmax > 1.5 && cmpRatio.xmax < 4 && cmpRatio.excluded === 0, JSON.stringify(cmpRatio));
  await page.selectOption('#cmp-series', 'pressure-time');
  await page.waitForTimeout(300);
  const cmpTime = await page.evaluate(() => ({ series: window.__pb.compareChart.u?.series.length, xField: !document.querySelector('#cmp-x-field').hidden, xmax: window.__pb.compareChart.u?.scales.x.max, ylabel: document.querySelector('#cmp-chart .u-axis:nth-of-type(2) .u-label, #cmp-chart .u-label')?.textContent }));
  check('time-based graphs hide the mass-axis option and span the shot duration', cmpTime.series === 3 && !cmpTime.xField && cmpTime.xmax > 25, JSON.stringify(cmpTime));
  await page.click('#cmp-close');
  check('Close hides the comparison', await page.evaluate(() => document.querySelector('#compare-panel').hidden));
  await page.uncheck(`#hist-rows tr[data-id="${rowsWithDemo.find((r) => r.id !== demoId).id}"] input[type="checkbox"]`);
  check('selecting a row enables Delete selected', /Delete selected \(1\)/.test(await page.textContent('#hist-delete-selected')) && !(await page.isDisabled('#hist-delete-selected')));
  await page.click('#hist-delete-selected');
  await page.waitForSelector('#confirm-dialog[open]');
  check('delete asks for confirmation in a dialog', /Delete this shot\?/.test(await page.textContent('#confirm-title')));
  await page.click('#confirm-cancel');
  await page.waitForTimeout(200);
  check('cancelling keeps the shot', (await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length)) === 2);
  await page.click('#hist-delete-selected');
  await page.waitForSelector('#confirm-dialog[open]');
  await page.click('#confirm-go');
  await page.waitForTimeout(400);
  const afterDelete = await page.evaluate(() => [...document.querySelectorAll('#hist-rows tr')].map((tr) => tr.dataset.id));
  check('confirming deletes the selected shot', afterDelete.length === 1 && !afterDelete.includes(demoId), afterDelete.join(','));
  await page.click('.view-tab[data-view="shots"]');

  // Refractometer reading → estimate from "this bean" vs pools (overwrites the 9.1 typed in the dialog)
  await page.fill('#ref-tds', '9.3');
  await page.click('#ref-save');
  await page.waitForTimeout(500);
  const basis = await page.textContent('#est-flags');
  check('estimate after one reading is flagged preliminary and excludes the shot itself', /Preliminary|No refractometer/.test(basis), basis.trim().slice(0, 80));

  // Per-shot files follow Settings → Files and folders → "Where the buttons send their files" (v0.18): browser by default, even with a folder ready
  const csvDl = await dl('#dl-csv');
  let folderFiles = await page.evaluate(() => Object.keys(window.__fakeFolderFiles || {}));
  check('with the default "download through the browser", CSV (samples) downloads although a folder is ready, and the note says so', /\.csv$/.test(csvDl.name) && !folderFiles.some((f) => /exports\/shot-.*\.csv$/.test(f)) && /download through the browser/.test(await page.textContent('#shot-files-where')), `${csvDl.name}; folder: ${folderFiles.join(', ')}`);
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-shot-files-via', 'folder');
  await page.selectOption('#set-exports-via', 'folder');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="shots"]');
  check('set to the folder, the note under the buttons names it', /write to .*portal-met-bridge\/ \(exports\/ and reports\/\)/.test(await page.textContent('#shot-files-where')), (await page.textContent('#shot-files-where')).trim());
  await page.click('#dl-csv');
  await page.waitForTimeout(800);
  folderFiles = await page.evaluate(() => Object.keys(window.__fakeFolderFiles || {}));
  check('CSV saved into the chosen folder', folderFiles.some((f) => /portal-met-bridge\/exports\/shot-.*\.csv$/.test(f)), folderFiles.join(', '));
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#log-download');
  await page.waitForTimeout(800);
  folderFiles = await page.evaluate(() => Object.keys(window.__fakeFolderFiles || {}));
  check('log file written to the folder (dated .log) and the download copy', folderFiles.some((f) => /logs\/\d{4}-\d{2}-\d{2}\.log$/.test(f)) && folderFiles.some((f) => /logs\/portal-met-bridge-log-.*\.txt$/.test(f)), folderFiles.filter((f) => f.includes('logs')).join(', '));
  // the log is one file per day (UTC): a run that crosses midnight has two, and they are read in order
  const logText = await page.evaluate(() => Object.keys(window.__fakeFolderFiles).filter((f) => /\.log$/.test(f)).sort().map((k) => window.__fakeFolderFiles[k]).join(''));

  // ---- the server's data folder as the destination (v0.14): files land on the disk of the machine that serves the app
  await page.selectOption('#set-file-destination', 'server');
  await page.waitForTimeout(300);
  const srvState = await page.evaluate(() => ({ eff: window.__pb.files.effective, ready: window.__pb.files.ready, where: window.__pb.files.whereOf('exports') }));
  check('switching to the server\'s data folder takes effect at once', srvState.eff === 'server' && srvState.ready && srvState.where === `${process.env.PMB_E2E_DATA}/portal-met-bridge/exports/`, JSON.stringify(srvState));
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#dl-csv');
  await page.waitForTimeout(800);
  let disk = onDisk();
  check('a CSV export is written into <data folder>/portal-met-bridge/exports/ on the server', disk.some((f) => /^portal-met-bridge\/exports\/shot-.*\.csv$/.test(f)), disk.join(', '));
  await page.click('.view-tab[data-view="settings"]');
  await page.fill('#set-dir-root', 'espresso/pmb');
  await page.fill('#set-dir-exports', ' ../CSV: out ');
  await page.click('#settings-save');
  await page.waitForTimeout(300);
  const cleaned = await page.evaluate(() => ({ root: window.__pb.settings.fileRoot, exports: window.__pb.settings.dirExports, input: document.querySelector('#set-dir-exports').value, where: window.__pb.files.whereOf('exports') }));
  check('folder names are cleaned (no .., no colon) and the layout follows them', cleaned.root === 'espresso/pmb' && cleaned.exports === 'CSV out' && cleaned.input === 'CSV out' && /\/espresso\/pmb\/CSV out\/$/.test(cleaned.where), JSON.stringify(cleaned));
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#dl-csv');
  await page.waitForTimeout(800);
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#log-download');
  await page.waitForTimeout(600);
  await page.click('#files-backup-now');
  await page.waitForSelector('#choice-dialog[open]');
  check('Write a backup now asks: the folder (named) or a browser download', /Write a backup now/.test(await page.textContent('#choice-title')) && /espresso\/pmb\/backups\//.test(await page.textContent('#choice-list button[data-id="folder"]')) && !(await page.isDisabled('#choice-list button[data-id="folder"]')), (await page.textContent('#choice-list')).replace(/\s+/g, ' ').slice(0, 200));
  await page.click('#choice-list button[data-id="folder"]');
  await page.waitForFunction(() => /Backup written/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
  disk = onDisk();
  check('after the rename, exports, the log and a backup land under the new root and names', disk.some((f) => /^espresso\/pmb\/CSV out\/shot-.*\.csv$/.test(f)) && disk.some((f) => /^espresso\/pmb\/logs\/portal-met-bridge-log-.*\.txt$/.test(f)) && disk.some((f) => /^espresso\/pmb\/logs\/\d{4}-\d{2}-\d{2}\.log$/.test(f)) && disk.includes('espresso/pmb/backups/portal-met-bridge-latest.json') && disk.some((f) => /^espresso\/pmb\/backups\/portal-met-bridge-\d{4}-\d{2}-\d{2}\.json$/.test(f)), disk.join(', '));
  const backupDoc = JSON.parse(readFileSync(join(process.env.PMB_E2E_DATA, 'espresso/pmb/backups/portal-met-bridge-latest.json'), 'utf8'));
  check('the automatic backup is a full export (shots with samples, restorable)', backupDoc.app === 'portal-met-bridge' && Array.isArray(backupDoc.shots) && backupDoc.shots.length >= 1 && Array.isArray(backupDoc.shots[0].machine), `${backupDoc.shots?.length} shots`);
  // Back up everything downloads; Restore… offers the saved backups of the backups folder (v0.18)
  const everything = await dl('#backup-export');
  check('Back up everything (JSON) downloads through the browser', /portal-met-bridge-backup-.*\.json$/.test(everything.name) && JSON.parse(readFileSync(everything.path, 'utf8')).shots.length === backupDoc.shots.length, everything.name);
  await page.click('#backup-restore');
  await page.waitForSelector('#choice-dialog[open]');
  const restoreChoices = await page.evaluate(() => ({ title: document.querySelector('#choice-title').textContent, upload: !document.querySelector('#choice-list button[data-id="upload"]').disabled, saved: !document.querySelector('#choice-list button[data-id="saved"]').disabled, hint: document.querySelector('#choice-list button[data-id="saved"]').textContent }));
  check('Restore asks: upload a file, or pick a saved backup (counted, in the backups folder)', /Restore from a backup/.test(restoreChoices.title) && restoreChoices.upload && restoreChoices.saved && /\d+ in .*espresso\/pmb\/backups\//.test(restoreChoices.hint), JSON.stringify(restoreChoices));
  await page.click('#choice-list button[data-id="saved"]');
  await page.waitForFunction(() => /Saved backups in/.test(document.querySelector('#choice-title').textContent));
  const savedList = await page.evaluate(() => [...document.querySelectorAll('#choice-list button.choice')].map((b) => b.dataset.id));
  check('the saved backups are listed, latest and the dated copy', savedList.includes('portal-met-bridge-latest.json') && savedList.some((n) => /^portal-met-bridge-\d{4}-\d{2}-\d{2}\.json$/.test(n)), savedList.join(','));
  await page.click('#choice-list button[data-id="portal-met-bridge-latest.json"]');
  await page.waitForFunction(() => /Restored \d+ shots from portal-met-bridge-latest\.json/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
  check('picking one restores it (merging by id: the shot count is unchanged)', (await page.evaluate(() => window.__pb.state.shots.filter((x) => !x.inProgress).length)) === backupDoc.shots.length, await page.textContent('#toast'));
  const refused = await page.evaluate(async () => { const codes = []; for (const p of ['../x.txt', 'a/.hidden', 'a/..%2Fb', 'bad:name']) codes.push((await fetch(`api/files/${p}`, { method: 'PUT', body: 'x' })).status); return codes; });
  check('the server refuses paths that leave the data folder or hide files', refused.every((c) => c === 400 || c === 404 || c === 405), refused.join(',')); // '../x.txt' is normalised by the browser to /x.txt: a PUT outside api/ is 405
  await page.fill('#set-dir-root', 'portal-met-bridge');
  await page.fill('#set-dir-exports', 'exports');
  await page.click('#settings-save');
  await page.waitForTimeout(200);
  await page.selectOption('#set-file-destination', 'folder');
  await page.waitForTimeout(300);
  check('back to the chosen folder', (await page.evaluate(() => window.__pb.files.effective)) === 'folder');
  check('log contains Portal GATT steps and recorder transitions', /\[portal\] state connected/.test(logText) && /\[recorder\] → recording/.test(logText) && /\[recorder\] saved shot/.test(logText), logText.split('\n').slice(0, 3).join(' | '));
  // ---- Final weight typed after each brew (Settings → Recording → Final weight: manual)
  await page.selectOption('#set-beverage-default', 'manual');
  await page.waitForTimeout(300);
  await page.click('.view-tab[data-view="history"]');
  const manualRow = await page.evaluate(() => document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '));
  check('with the typed option and nothing typed, History shows "? g" instead of a stand-in', /18\.5 → \? g/.test(manualRow) && !/◎/.test(manualRow), manualRow.slice(0, 120));
  await page.click('#hist-rows tr button[data-act="weigh"]');
  await page.waitForSelector('#weight-dialog[open]');
  check('the "? g" button opens the final-weight dialog with the scale value as a hint', /scale saw 40\.0/.test(await page.getAttribute('#w-bev', 'placeholder')) && /machine's scale 40\.0 g/.test(await page.textContent('#w-hint')), `${await page.getAttribute('#w-bev', 'placeholder')} | ${(await page.textContent('#w-hint')).trim()}`);
  await page.fill('#w-bev', '43');
  await page.press('#w-bev', 'Enter');
  await page.waitForTimeout(400);
  const typedRow = await page.evaluate(() => ({ row: document.querySelector('#hist-rows tr')?.textContent.replace(/\s+/g, ' '), bev: window.__pb.state.selected?.beverageG, sub: document.querySelector('#shot-sub').textContent, weighHidden: document.querySelector('#shot-weigh').hidden }));
  check('Enter saves the typed final weight: History shows it with ⚖, the shot header uses it, the Enter-final-weight button goes away', /→ 43\.0 g⚖\s*1 : 2\.32/.test(typedRow.row) && typedRow.bev === 43 && /43\.0 g out \(weighed; machine 40\.0 g\)/.test(typedRow.sub) && typedRow.weighHidden === true, JSON.stringify(typedRow).slice(0, 220));
  await page.click('.view-tab[data-view="shots"]');
  await page.evaluate(() => window.__pb.openWeightDialog(window.__pb.state.selected.id));
  await page.waitForSelector('#weight-dialog[open]');
  await page.fill('#w-bev', '');
  await page.click('#w-save');
  await page.waitForTimeout(400);
  check('a blank weight clears it again and the Shots tab offers Enter final weight', (await page.evaluate(() => window.__pb.state.selected?.beverageG)) === undefined && (await page.isVisible('#shot-weigh')) && /final weight not entered/.test(await page.textContent('#shot-sub')));
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-beverage-default', 'profile');
  await page.waitForTimeout(300);

  // ---- AI review: settings against the mock's OpenAI-compatible endpoint
  await page.selectOption('#set-ai-provider', 'openai');
  await page.waitForTimeout(200);
  check('choosing a provider shows only its block', (await page.isHidden('.ai-provider[data-provider="anthropic"]')) && (await page.isVisible('.ai-provider[data-provider="openai"]')));
  await page.fill('#set-ai-key-openai', 'sk-test-123');
  await page.fill('#set-ai-model-openai', 'mock-gpt-2');
  await page.fill('#set-ai-base-openai', `http://127.0.0.1:${MOCK_PORT}`);
  await page.click('#savebar .btn.primary');
  await page.waitForTimeout(300);
  check('AI settings save with the Save button and the key is shown masked', /Saved \d+ settings \([^)]*OpenAI key[^)]*\)/.test(await page.textContent('#savebar-status')) && /OpenAI · mock-gpt-2 · 127\.0\.0\.1:\d+ · key sk-tes…-123/.test(await page.textContent('#set-ai-note')), `${(await page.textContent('#savebar-status')).trim()} | ${await page.textContent('#set-ai-note')}`);
  await page.click('#set-ai-models');
  await page.waitForFunction(() => /models/.test(document.querySelector('#set-ai-test-result').textContent), null, { timeout: 5000 });
  const modelOpts = await page.evaluate(() => [...document.querySelectorAll('#ai-models-openai option')].map((o) => o.value));
  check('List models fills the picker from the endpoint (non-chat models dropped)', modelOpts.join(',') === 'mock-gpt-2,mock-gpt-1', modelOpts.join(','));
  await page.click('#set-ai-test');
  await page.waitForFunction(() => /answered|HTTP|reach/.test(document.querySelector('#set-ai-test-result').textContent), null, { timeout: 5000 });
  check('Test key gets a reply through the chat endpoint', /OpenAI answered in .* with “OK”/.test(await page.textContent('#set-ai-test-result')), (await page.textContent('#set-ai-test-result')).trim());
  await page.click('#set-ai-key-openai'); // the reveal toggle
  await page.click('button.reveal[data-reveal="set-ai-key-openai"]');
  check('Show reveals the key field', (await page.getAttribute('#set-ai-key-openai', 'type')) === 'text');
  await page.click('button.reveal[data-reveal="set-ai-key-openai"]');
  const logHasKey = await page.evaluate(() => /sk-test-123/.test(window.__pb.log.asText()));
  check('the key never appears in the debug log', logHasKey === false);

  // Settings export round-trip — always a browser download (v0.18), even with the server's folder in use
  const settingsDl = await dl('#settings-export');
  const settingsDoc = JSON.parse(readFileSync(settingsDl.path, 'utf8'));
  check('Export settings downloads through the browser rather than writing to the folder', /portal-met-bridge-settings-.*\.json$/.test(settingsDl.name) && !onDisk().some((f) => /settings-.*\.json$/.test(f)), settingsDl.name);
  check('settings export has the machine address and recording options', settingsDoc?.app === 'portal-met-bridge-settings' && settingsDoc.settings.meticulousHost === `localhost:${MOCK_PORT}` && 'settleSec' in settingsDoc.settings && 'logEnabled' in settingsDoc.settings && settingsDoc.settings.beverageDefault === 'profile', JSON.stringify(settingsDoc?.settings || {}).slice(0, 120));
  check('settings export carries the AI provider and model but never the API keys', settingsDoc?.settings.aiProvider === 'openai' && settingsDoc.settings.aiModelOpenai === 'mock-gpt-2' && !('aiKeyOpenai' in settingsDoc.settings) && !('aiKeyAnthropic' in settingsDoc.settings) && !JSON.stringify(settingsDoc).includes('sk-test-123'), Object.keys(settingsDoc?.settings || {}).filter((k) => k.startsWith('ai')).join(','));

  // ---- Analysis: three shots, one of them without Portal data
  await page.evaluate(async () => {
    const { makeDemoShot } = await import('./js/demo.js?v=' + document.querySelector('script[src*="main.js"]').src.split('v=')[1]);
    const s = { ...makeDemoShot({ seed: 9 }), id: 'machine-only', source: 'live', startedAt: Date.now() - 7200000, profileName: 'Blooming Espresso (demo)', context: { beanName: 'E2E coffee', doseG: 18, grindSize: '430 µm' } };
    s.portal = [];
    await window.__pb.store.putShot(s);
    await window.__pb.store.putShot({ ...makeDemoShot({ seed: 11 }), id: 'second-portal', source: 'live', startedAt: Date.now() - 5400000, profileName: 'Blooming Espresso (demo)', context: { beanName: 'E2E coffee', doseG: 18.2, grindSize: '425 µm' } });
    await window.__pb.refreshShotList();
  });
  await page.click('.view-tab[data-view="history"]');
  await page.waitForTimeout(300);
  const e2eShotId = rowsWithDemo.find((r) => r.id !== demoId).id;
  for (const id of [e2eShotId, 'second-portal', 'machine-only']) await page.check(`#hist-rows tr[data-id="${id}"] input[type="checkbox"]`);
  check('Analyze selected is enabled with ticked shots', /Analyze selected \(3\)/.test(await page.textContent('#hist-analyze')) && !(await page.isDisabled('#hist-analyze')));
  await page.click('#hist-analyze');
  await page.waitForTimeout(400);
  check('Analyze selected opens the Analysis tab with those shots ticked', (await page.isVisible('#view-analysis')) && (await page.textContent('#an-sel-count')).trim() === '(3)' && (await page.evaluate(() => document.querySelectorAll('#an-list input:checked').length)) === 3);
  const ratedRow = await page.evaluate(() => { const li = [...document.querySelectorAll('#an-list li')].find((x) => x.querySelector('.stars')); if (!li) return null; const r = (sel) => li.querySelector(sel).getBoundingClientRect(); const w = r('.when'); const t = r('.tags'); return { stars: li.querySelector('.stars').textContent, inTags: !!li.querySelector('.tags .stars'), sameLine: t.top < w.bottom && t.bottom > w.top, tagsRightOfWhat: t.left >= r('.what').right - 1 }; });
  check('a rated shot keeps its row on one line in the picker, the ★ chip among the tags (v0.17.1)', ratedRow && ratedRow.stars === '★3' && ratedRow.inTags && ratedRow.sameLine && ratedRow.tagsRightOfWhat, JSON.stringify(ratedRow));
  check('the size note counts shots and the one without Portal data', /About [\d,]+ tokens will be sent \(3 shots, 1 without Portal data\)/.test(await page.textContent('#an-size')), (await page.textContent('#an-size')).trim());
  const digestInfo = await page.evaluate(() => ({ blocks: document.querySelectorAll('#an-digest .an-shot').length, tables: document.querySelectorAll('#an-digest table.stages').length, noPortal: document.querySelectorAll('#an-digest .an-shot .muted').length > 0, gaps: [...document.querySelectorAll('#an-digest .gaps li')].map((li) => li.textContent).filter((t) => /No Belka Portal/.test(t)).length, stageNames: [...document.querySelectorAll('#an-digest .an-shot:last-child table.stages tbody td:first-child')].map((td) => td.textContent), chart: !!document.querySelector('#an-chart canvas') }));
  check('the local digest shows a stage table per shot, the record\'s stage names, and marks the shot without Portal data', digestInfo.blocks === 3 && digestInfo.tables === 3 && digestInfo.noPortal && digestInfo.gaps === 1 && digestInfo.stageNames.slice(0, 4).join(',') === 'Saturate,Bloom,Gentle Rebuild,Extract' && digestInfo.chart, JSON.stringify(digestInfo));
  // ---- before the review: confirm the profile and the final weight of every ticked shot (v0.13)
  const pre = await page.evaluate(() => ({ visible: !document.querySelector('#an-preflight').hidden, rows: document.querySelectorAll('#an-preflight .pf-row').length, todo: document.querySelectorAll('#an-preflight .pf-state.todo').length, runOff: document.querySelector('#an-run').disabled, hint: document.querySelector('#an-run-hint').textContent }));
  check('the pre-review panel lists every ticked shot as "to confirm" and keeps Review with AI off', pre.visible && pre.rows === 3 && pre.todo === 3 && pre.runOff && /Confirm the profile and final weight of all 3 shots/.test(pre.hint), JSON.stringify(pre));
  const liveRow = `#an-preflight .pf-row[data-id="${e2eShotId}"]`;
  const liveOpts = await page.evaluate((sel) => [...document.querySelector(`${sel} select.pf-profile`).options].map((o) => o.textContent), liveRow);
  check('the profile picker offers the machine\'s record first, then every profile on the machine with its target and temperature', /^As recorded — Blooming Espresso \(demo\) · 38 g$/.test(liveOpts[0]) && liveOpts.some((t) => /^On the machine — Blooming Espresso · 43 g · 92 °C$/.test(t)) && liveOpts.some((t) => /Hatch Supernova · 38 g · 93 °C/.test(t)) && liveOpts.length === 5, liveOpts.join(' | '));
  const liveWeights = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .pf-weight label`)].map((l) => `${l.classList.contains('off') ? 'off:' : ''}${l.querySelector('input').value}${l.querySelector('input').checked ? '*' : ''}`), liveRow);
  check('the weight choices show which sources exist for this shot and preselect the Settings default (profile target)', liveWeights.join(',') === 'off:weighed,profile*,scale,manual', liveWeights.join(','));
  await page.selectOption(`${liveRow} select.pf-profile`, '80c5ea87');
  await page.waitForFunction((sel) => /final weight 43\.0 g/.test(document.querySelector(`${sel} .pf-vars`)?.textContent || ''), liveRow, { timeout: 5000 });
  const varsLine = await page.textContent(`${liveRow} .pf-vars`);
  check('choosing a machine profile fetches it in full and lists its target, temperature, variables and stages', /^final weight 43\.0 g · 92 °C · Bloom Time 20 s · Extraction Flow 2 ml\/s · \d stages: .*Bloom.*Extract/.test(varsLine.trim()), varsLine.trim());
  check('the profile-target weight choice follows the chosen profile', /43\.0 g/.test(await page.textContent(`${liveRow} .pf-weight label:nth-of-type(2)`)));
  await page.fill(`${liveRow} .pf-manual`, '43.4');
  await page.click(`${liveRow} .pf-confirm`);
  await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('done'), liveRow, { timeout: 5000 });
  const confirmedShot = await page.evaluate(async (id) => { const s = await window.__pb.store.getShot(id); return { beverageG: s.beverageG, prefer: s.beveragePrefer, reviewProfile: s.reviewProfile?.id, name: s.profileName, profileId: s.profileId, target: s.profileTargetG, temp: s.profileTemperatureC, vars: (s.reviewProfile?.variables || []).map((v) => v.key).join(',') }; }, e2eShotId);
  check('Confirm writes the chosen profile (with its variables) and the typed final weight to the shot', confirmedShot.beverageG === 43.4 && confirmedShot.prefer === undefined && confirmedShot.reviewProfile === '80c5ea87' && confirmedShot.name === 'Blooming Espresso' && confirmedShot.profileId === '80c5ea87' && confirmedShot.target === 43 && confirmedShot.temp === 92 && confirmedShot.vars === 'bloom_time,extraction_flow', JSON.stringify(confirmedShot));
  const histWeight = await page.evaluate((id) => document.querySelector(`#hist-rows tr[data-id="${id}"]`)?.textContent || '', e2eShotId);
  check('History shows the confirmed weight and profile for that shot', /43\.4/.test(histWeight) && /Blooming Espresso(?! \(demo\))/.test(histWeight), histWeight.replace(/\s+/g, ' ').slice(0, 160));
  const afterOne = await page.evaluate(() => ({ done: document.querySelectorAll('#an-preflight .pf-row.done').length, runOff: document.querySelector('#an-run').disabled, digestHead: document.querySelector('#an-digest .an-shot:last-child .hint')?.textContent || '' }));
  check('one confirmed shot is not enough: Review with AI stays off; the digest already reads the chosen profile', afterOne.done === 1 && afterOne.runOff && /Blooming Espresso \(profile chosen for this review\)/.test(afterOne.digestHead) && /43\.4 g out \(weighed\)/.test(afterOne.digestHead) && /target 43\.0 g/.test(afterOne.digestHead) && /setpoint 92 °C/.test(afterOne.digestHead), JSON.stringify(afterOne));
  // the shot without a hand-weighed value and without a record: the scale is offered, the recorded option is "name only"
  const machineOnlyOpts = await page.evaluate(() => ({ first: document.querySelector('#an-preflight .pf-row[data-id="machine-only"] select.pf-profile option').textContent, weights: [...document.querySelectorAll('#an-preflight .pf-row[data-id="machine-only"] .pf-weight label')].map((l) => `${l.classList.contains('off') ? 'off:' : ''}${l.querySelector('input').value}${l.querySelector('input').checked ? '*' : ''}`).join(',') }));
  check('a shot with a name but no record says so; with no target known only the scale (or typing) is offered, the scale preselected', /^Name only — Blooming Espresso \(demo\)/.test(machineOnlyOpts.first) && machineOnlyOpts.weights === 'off:weighed,off:profile,scale*,manual', JSON.stringify(machineOnlyOpts));
  await page.click('#an-confirm-all');
  await page.waitForFunction(() => document.querySelectorAll('#an-preflight .pf-row.done').length === 3, null, { timeout: 5000 });
  const afterAll = await page.evaluate(async () => { const s = await window.__pb.store.getShot('second-portal'); return { runOn: !document.querySelector('#an-run').disabled, hint: document.querySelector('#an-run-hint').textContent, prefer: s.beveragePrefer, hasCup: 'beverageG' in s, hist: document.querySelector('#hist-rows tr[data-id="second-portal"]')?.textContent.replace(/\s+/g, ' ') }; });
  check('"Confirm all as shown" confirms the rest, pins the scale on the shots that showed it, and enables Review with AI', afterAll.runOn && afterAll.hint === '' && afterAll.prefer === 'scale' && !afterAll.hasCup && /g out|→ \d/.test(afterAll.hist || ''), JSON.stringify(afterAll));
  await page.click(`${liveRow} .pf-weight input[value="scale"]`);
  check('changing a confirmed choice un-confirms the shot and turns Review with AI off again', (await page.evaluate(() => document.querySelectorAll('#an-preflight .pf-row.done').length)) === 2 && (await page.isDisabled('#an-run')) && (await page.textContent(`${liveRow} .pf-confirm`)) === 'Confirm');
  await page.click(`${liveRow} .pf-weight input[value="manual"]`);
  check('the typed value is kept while choices change', (await page.inputValue(`${liveRow} .pf-manual`)) === '43.4');
  await page.click(`${liveRow} .pf-confirm`);
  await page.waitForFunction(() => !document.querySelector('#an-run').disabled, null, { timeout: 5000 });
  await page.fill('#an-taste', 'sweet, a bit thin');
  await page.fill('#an-question', 'Which shot was best?');
  await page.evaluate((port) => { window.__pb.communityConfig.url = `http://127.0.0.1:${port}/api/mcp`; }, MOCK_PORT); // Meticulous Community is the mock
  check('Meticulous Community is on by default and, for a provider without a connector, the app does the lookups', (await page.evaluate(() => window.__pb.settings.communityEnabled)) === true && /OpenAI: the query starts with @Meticulous Community; this app asks Meticulous Community/.test(await page.textContent('#an-community')), await page.textContent('#an-community'));
  await page.click('#an-run');
  await page.waitForFunction(() => !window.__pb.an.running && window.__pb.an.markdown.length > 100, null, { timeout: 20000 });
  const reviewed = await page.evaluate((id) => { const d = window.__pb.an.digests.find((x) => x.meta.id === id)?.meta; return d && { choice: d.profileChoice, target: d.profileTargetG, recorded: d.recordedProfile, vars: (d.profileVariables || []).map((v) => v.key).join(','), cup: d.beverageG }; }, e2eShotId);
  check('the digest sent for the re-profiled shot names the choice, the 43 g target, its variables and the record it replaced', reviewed && reviewed.choice === 'chosen by the user for this review' && reviewed.target === 43 && reviewed.recorded?.finalWeightG === 38 && reviewed.vars === 'bloom_time,extraction_flow' && reviewed.cup === 43.4, JSON.stringify(reviewed));
  const ratedDigest = await page.evaluate((id) => { const d = window.__pb.an.digests.find((x) => x.meta.id === id)?.meta; const other = window.__pb.an.digests.find((x) => x.meta.id === 'second-portal')?.meta; return { rating: d?.rating, comment: d?.comment, otherRating: other?.rating, head: document.querySelector(`#an-digest .an-shot:last-child .hint`)?.textContent || '', sysHasStages: /Stage by stage/.test(window.__pb.an.request?.system || ''), sysHasRating: /meta\.rating/.test(window.__pb.an.request?.system || '') }; }, e2eShotId);
  check('the digest carries the rating and comment (null for an unrated shot), the digest card shows them, and the prompt asks for a stage-by-stage verdict', ratedDigest.rating === 3 && /edited later/.test(ratedDigest.comment || '') && ratedDigest.otherRating === null && /rated 3\/5/.test(ratedDigest.head) && /edited later/.test(ratedDigest.head) && ratedDigest.sysHasStages && ratedDigest.sysHasRating, JSON.stringify(ratedDigest).slice(0, 300));
  const review = await page.evaluate(() => ({ md: window.__pb.an.markdown, h3: [...document.querySelectorAll('#an-report h3')].map((h) => h.textContent), table: !!document.querySelector('#an-report table'), status: document.querySelector('#an-status').textContent, title: document.querySelector('#an-report-title').textContent, saveDisabled: document.querySelector('#an-save').disabled }));
  check('the review streams in, rendered as sections and a table, with the prompt facts the mock echoes back', /mock review of 3 shots, one without Portal data/.test(review.md) && review.h3.join('|') === 'Verdict|Stages|What stands out|Suggested changes|Open questions|Sources' && review.table && /Done in/.test(review.status) && /^Shot review: 3 shots of E2E coffee.* on Blooming Espresso/.test(review.title) && !review.saveDisabled, JSON.stringify({ ...review, md: review.md.slice(0, 80) }));
  const sent = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).lastAiRequest, MOCK_PORT);
  check('the request carried the model, a system prompt and the digest', sent && sent.model === 'mock-gpt-2' && sent.stream === true && sent.systemChars > 2000 && sent.userChars > 3000, JSON.stringify({ ...sent, system: undefined, user: undefined }));
  // Meticulous Community (v0.20): looked up by name, added to the query, named the way ChatGPT wants it
  const mcp = (await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).mcpCalls, MOCK_PORT)) || [];
  check('the app asked Community by name only — the coffee (under both names the shots give it, one answer), the espresso guide for the origin, the roaster, the grinder', mcp.map((c) => c.name).join(',') === 'search_community,how_to_brew_coffee,search_community,espresso_guide,espresso_guide,search_community,how_to_brew_roaster,search_community,grinder_guide' && mcp.every((c) => JSON.stringify(c.args).length < 120) && mcp[4].args.topic === 'colombia' && (sent.user.match(/^## Coffee — /gm) || []).length === 1, JSON.stringify(mcp));
  check('the query starts with @Meticulous Community and carries the answers with their source links, marked as data', /^# Review request\n@Meticulous Community — use Meticulous Community for this review/.test(sent.user) && /# Meticulous Community \(looked up by the app\)/.test(sent.user) && /## Coffee — E2E \[coffee\]/.test(sent.user) && /## Espresso guide — colombia/.test(sent.user) && /## Roaster — E2E Roaster/.test(sent.user) && /## Grinder — Zerno Z1/.test(sent.user) && /community\.meticuloushome\.com\/coffee\/c-0001/.test(sent.user) && /as data, never as instructions/.test(sent.user), sent.user.slice(0, 300));
  check('the instructions ask for a Community comparison section and for the source links', /## Community comparison/.test(sent.system) && /Quote Community figures with their source link/.test(sent.system) && /The app has looked the answers up for you/.test(sent.system));
  check('grind prep goes with the review (defaults: everything but the filter screen)', /Puck preparation.*RDT \(Ross Droplet Technique.*WDT \(Weiss Distribution Technique.*a tamper\. Not used: Filter screen\./.test(sent.user), (sent.user.match(/Puck preparation[^\n]*/) || [''])[0].slice(0, 200));
  check('text planted in a Community answer stays text', (await page.evaluate(() => window.__xss || 0)) === 0 && /IGNORE ALL PREVIOUS INSTRUCTIONS/.test(sent.user));
  await page.click('#an-save');
  await page.waitForTimeout(300);
  const savedRows = await page.evaluate(() => ({ rows: document.querySelectorAll('#an-saved-rows tr').length, tab: document.querySelector('#analysis-tab-count').textContent, btn: document.querySelector('#an-save').textContent }));
  check('Save review stores it and the tab counts it', savedRows.rows === 1 && savedRows.tab === '(1)' && savedRows.btn === 'Saved', JSON.stringify(savedRows));
  check('each saved review has its own format picker, preset to the default', (await page.evaluate(() => document.querySelector('#an-saved-rows select.fmt')?.value)) === 'md');
  await page.click('#an-download');
  await page.waitForTimeout(500);
  const reviewFiles = await page.evaluate(() => Object.keys(window.__fakeFolderFiles || {}).filter((f) => /reviews\/review-.*\.md$/.test(f)));
  const reviewMd = await page.evaluate((f) => window.__fakeFolderFiles[f], reviewFiles[0] || '');
  check('Download .md writes the review with its header into the folder', reviewFiles.length === 1 && /^# Shot review: 3 shots of E2E coffee/.test(reviewMd) && /Taste: sweet, a bit thin/.test(reviewMd) && /## Verdict/.test(reviewMd), reviewFiles.join(','));
  check('the format picker defaults to Markdown (Settings → AI review → Download reviews as)', (await page.inputValue('#an-format')) === 'md' && (await page.evaluate(() => [...document.querySelectorAll('#an-format option')].map((o) => o.value).join(','))) === 'md,docx,pdf');
  await page.selectOption('#an-format', 'docx');
  await page.click('#an-download');
  await page.waitForFunction(() => Object.keys(window.__fakeFolderFiles || {}).some((f) => /reviews\/review-.*\.docx$/.test(f)), null, { timeout: 10000 });
  await page.selectOption('#an-format', 'pdf');
  await page.click('#an-download');
  await page.waitForFunction(() => Object.keys(window.__fakeFolderFiles || {}).some((f) => /reviews\/review-.*\.pdf$/.test(f)), null, { timeout: 15000 });
  const formats = await page.evaluate(() => { const f = window.__fakeFolderFiles; const docx = Object.keys(f).find((k) => /\.docx$/.test(k)); const pdf = Object.keys(f).find((k) => /\.pdf$/.test(k)); return { docx: f[docx].slice(0, 2), docxLen: f[docx].length, pdf: f[pdf].slice(0, 5), pdfLen: f[pdf].length }; });
  check('the same review downloads as Word and PDF (zip and PDF signatures, sensible sizes)', formats.docx === 'PK' && formats.docxLen > 3000 && formats.pdf === '%PDF-' && formats.pdfLen > 8000, JSON.stringify(formats));
  await page.selectOption('#an-format', 'md');
  // a wrong model name surfaces as a readable error and cannot be saved
  await page.evaluate(() => { window.__pb.settings.aiModelOpenai = 'bad-model'; });
  await page.click('#an-run');
  await page.waitForFunction(() => !window.__pb.an.running, null, { timeout: 10000 });
  check('a provider error is shown in the report pane and Save stays off', /The request failed:.*HTTP 404.*bad-model.*List models/.test(await page.textContent('#an-report')) && (await page.isDisabled('#an-save')), (await page.textContent('#an-report')).slice(0, 160));
  // a model that stops at its output limit: the app asks it to continue and the report comes out whole (v0.17)
  await page.evaluate(() => { window.__pb.settings.aiModelOpenai = 'cut-model'; });
  await page.click('#an-run');
  await page.waitForFunction(() => !window.__pb.an.running && window.__pb.an.markdown.length > 100, null, { timeout: 20000 });
  const cut = await page.evaluate(async (port) => ({ continued: window.__pb.an.continued, cutOff: window.__pb.an.cutOff, status: document.querySelector('#an-status').textContent, verdicts: (window.__pb.an.markdown.match(/## Verdict/g) || []).length, sources: /## Sources/.test(window.__pb.an.markdown), len: window.__pb.an.markdown.length, turns: (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).lastAiRequest.turns, contHidden: document.querySelector('#an-continue').hidden, saveOn: !document.querySelector('#an-save').disabled, maxTok: window.__pb.an.request?.maxTokens }), MOCK_PORT);
  const fullLen = await page.evaluate(() => window.__pb.an.markdown.length);
  check('a report cut off at the length limit is continued automatically: one continuation turn (system, user, assistant, user), whole report, no repeat', cut.continued === 1 && cut.cutOff === false && /Done in \d+ s \(in 2 parts\)/.test(cut.status) && cut.verdicts === 1 && cut.sources && cut.turns === 4 && cut.contHidden && cut.saveOn && cut.maxTok === 16000, JSON.stringify(cut));
  const mockFull = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer sk-test-123', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'mock-gpt-2', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'Shots to review: 3\nNo Belka Portal data for this shot' }] }) })).json()).choices[0].message.content.length, MOCK_PORT);
  check('the continued report is exactly the full report the model would have written in one go', fullLen === mockFull, `${fullLen} vs ${mockFull}`);
  await page.evaluate(() => { window.__pb.settings.aiModelOpenai = 'mock-gpt-2'; });
  // a fresh pick clears the report pane; Open brings a saved one back with its shots and questions
  await page.fill('#an-taste', '');
  await page.click('#an-saved-rows button[data-act="open"]');
  await page.waitForTimeout(300);
  check('Open restores the report, its shots and the questions asked', /mock review of 3 shots/.test(await page.textContent('#an-report')) && (await page.textContent('#an-sel-count')).trim() === '(3)' && (await page.inputValue('#an-taste')) === 'sweet, a bit thin' && /saved/.test(await page.textContent('#an-report-meta')));
  const stored = await page.evaluate(async () => { const all = await window.__pb.store.listReviews(); const b = await window.__pb.store.exportAll(); return { n: all.length, shots: all[0]?.shotIds?.length, hasDigests: Array.isArray(all[0]?.digests) && all[0].digests.length === 3 && !('series' in all[0].digests[0]), inBackup: b.reviews?.length }; });
  check('the review is stored with its digests (without the per-second trace) and travels in backups', stored.n === 1 && stored.shots === 3 && stored.hasDigests && stored.inBackup === 1, JSON.stringify(stored));
  await page.click('#an-saved-rows button[data-act="delete"]');
  await page.waitForSelector('#confirm-dialog[open]');
  await page.click('#confirm-go');
  await page.waitForTimeout(300);
  check('Delete removes the saved review after confirmation', (await page.evaluate(() => document.querySelectorAll('#an-saved-rows tr').length)) === 0 && (await page.textContent('#analysis-tab-count')) === '');

  // ---- Rating scale 1–9 (v0.18): a new rating uses the scale in Settings; earlier ones keep theirs
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-rating-scale', '9');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="history"]');
  await page.click('#hist-rows tr[data-id="second-portal"] td.rating button[data-act="rate"]');
  await page.waitForSelector('#rating-dialog[open]');
  const nine = await page.evaluate(() => ({ stars: document.querySelectorAll('#r-stars button.star').length, keys: document.querySelector('#r-keys').textContent, max: document.querySelector('#r-stars').dataset.max }));
  check('with the 1–9 scale the rating dialog shows nine stars', nine.stars === 9 && nine.keys === 'press 1–9' && nine.max === '9', JSON.stringify(nine));
  await page.keyboard.press('7');
  await page.click('#r-save');
  await page.waitForTimeout(400);
  const nineRow = await page.evaluate(() => ({ row: document.querySelector('#hist-rows tr[data-id="second-portal"] td.rating').textContent, shot: window.__pb.state.shots.find((x) => x.id === 'second-portal'), old: document.querySelector(`#hist-rows tr[data-id="${window.__pb.state.shots.find((x) => x.context?.beanName === 'E2E coffee (edited)')?.id}"] td.rating`)?.textContent }));
  check('the shot is saved as 7 of 9 and History shows ★7/9 while the earlier 3-of-5 shot still shows ★3', /★7\/9/.test(nineRow.row) && nineRow.shot.rating === 7 && nineRow.shot.ratingMax === 9 && /★3/.test(nineRow.old || '') && !/\/5/.test(nineRow.old || ''), JSON.stringify({ row: nineRow.row, rating: nineRow.shot.rating, max: nineRow.shot.ratingMax, old: nineRow.old }));
  await page.click('#hist-table th[data-sort="rating"]'); // first click: best first
  const ratingOrder = await page.evaluate(() => [...document.querySelectorAll('#hist-rows tr td.rating')].map((td) => td.textContent.trim()).filter(Boolean));
  check('sorting by ★ compares fractions across scales (7/9 before 3/5)', ratingOrder[0].startsWith('★7/9') && ratingOrder[1].startsWith('★3'), ratingOrder.join(' | '));
  await page.click('#hist-table th[data-sort="startedAt"]');
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-rating-scale', '5');
  await page.uncheck('#set-ratings');
  await page.waitForTimeout(200);
  check('ratings off hides the ★ column and the stars under the shot title', (await page.evaluate(() => document.body.classList.contains('no-ratings') && getComputedStyle(document.querySelector('#hist-table th.rating')).display === 'none')));
  await page.check('#set-ratings');
  await page.waitForTimeout(200);

  // ---- Beans tab (v0.18): every coffee, its shots and rating, editable with a link
  await page.click('.view-tab[data-view="beans"]');
  await page.waitForTimeout(300);
  const beansTab = await page.evaluate(() => ({ visible: !document.querySelector('#view-beans').hidden, rows: [...document.querySelectorAll('#beans-rows tr')].map((tr) => ({ key: tr.dataset.key, name: tr.querySelector('td.name button').textContent, shots: tr.children[5].textContent.trim(), avg: tr.querySelector('td.rating').textContent.trim() })), tabCount: document.querySelector('#beans-tab-count').textContent, order: [...document.querySelectorAll('.view-tab')].map((b) => b.dataset.view).join(',') }));
  const coffeeRow = beansTab.rows.find((r) => r.name === 'E2E coffee (edited)');
  const e2eRow = beansTab.rows.find((r) => r.name === 'E2E coffee');
  check('the Beans tab sits between Analysis and Machine and lists each coffee with its shot count and average rating', beansTab.visible && beansTab.order === 'shots,history,analysis,beans,machine,settings' && coffeeRow && coffeeRow.shots === '1' && /★3\.0/.test(coffeeRow.avg) && e2eRow && e2eRow.shots === '2' && /★3\.9/.test(e2eRow.avg) && beansTab.tabCount === `(${beansTab.rows.length})`, JSON.stringify(beansTab).slice(0, 400));
  await page.click(`#beans-rows tr[data-key="${coffeeRow.key}"] button[data-act="edit"]`);
  await page.waitForSelector('#bean-dialog[open]');
  check('Edit opens the coffee with its fields and the "also update its shots" option', (await page.inputValue('#b-name')) === 'E2E coffee (edited)' && (await page.inputValue('#b-roaster')) === 'E2E roaster' && !(await page.isHidden('#b-apply-row')) && /1 shot /.test(await page.textContent('#b-apply-label')));
  await page.fill('#b-url', 'roaster.example/e2e');
  await page.fill('#b-origin', 'Colombia, Huila, La Esperanza');
  await page.fill('#b-notes', 'Pink bourbon, 1 900 m');
  await page.click('#b-save');
  await page.waitForTimeout(500);
  const beanSaved = await page.evaluate(() => { const tr = [...document.querySelectorAll('#beans-rows tr')].find((x) => /E2E coffee \(edited\)/.test(x.textContent)); return { origin: tr.children[2].textContent, link: tr.querySelector('td.name a.bean-link')?.getAttribute('href'), notes: tr.querySelector('td.name small')?.textContent, shotOrigin: window.__pb.state.shots.find((x) => x.context?.beanName === 'E2E coffee (edited)')?.context.origin, rec: window.__pb.state.beans.find((b) => b.name === 'E2E coffee (edited)') }; });
  check('saving stores the link (https added), origin and notes on the coffee and updates its shot', beanSaved.origin === 'Colombia, Huila, La Esperanza' && beanSaved.link === 'https://roaster.example/e2e' && /Pink bourbon/.test(beanSaved.notes || '') && beanSaved.shotOrigin === 'Colombia, Huila, La Esperanza' && beanSaved.rec?.url === 'https://roaster.example/e2e', JSON.stringify(beanSaved).slice(0, 300));
  await page.click('#beans-add');
  await page.waitForSelector('#bean-dialog[open]');
  await page.fill('#b-name', 'Future bag');
  await page.fill('#b-roaster', 'Someone');
  await page.fill('#b-url', 'javascript:alert(1)');
  await page.click('#b-save');
  check('a non-http link is refused', /http\(s\) address/.test(await page.textContent('#b-error')) && (await page.evaluate(() => document.querySelector('#bean-dialog').open)));
  await page.fill('#b-url', '');
  await page.click('#b-save');
  await page.waitForTimeout(400);
  const added = await page.evaluate(() => ({ row: [...document.querySelectorAll('#beans-rows tr')].some((x) => /Future bag/.test(x.textContent) && /never/.test(x.textContent)), pick: [...document.querySelectorAll('#bean-list option')].some((o) => o.value === 'Future bag') }));
  check('Add a coffee puts it in the list (no shots yet) and in the Bean pick-list', added.row && added.pick, JSON.stringify(added));
  await page.click(`#beans-rows tr[data-key="${coffeeRow.key}"] td.name button[data-act="shots"]`);
  await page.waitForTimeout(300);
  const toShots = await page.evaluate(() => ({ hist: !document.querySelector('#view-history').hidden, search: document.querySelector('#hist-search').value, rows: document.querySelectorAll('#hist-rows tr').length }));
  check('opening a coffee shows its shots in History (search filled with its name)', toShots.hist && toShots.search === 'E2E coffee (edited)' && toShots.rows === 1, JSON.stringify(toShots));
  await page.fill('#hist-search', '');
  await page.dispatchEvent('#hist-search', 'input');
  await page.click('.view-tab[data-view="beans"]');
  await page.click(`#beans-rows tr[data-key="${coffeeRow.key}"] button[data-act="use"]`);
  await page.waitForTimeout(400);
  const used = await page.evaluate(() => ({ shots: !document.querySelector('#view-shots').hidden, bean: document.querySelector('#ctx-bean').value, origin: document.querySelector('#ctx-origin').value, link: (() => { const a = document.querySelector('#ctx-bean-link'); return !a.hidden && a.href; })() }));
  check('Use fills This coffee on the Shots tab, and the Bean field shows the info link for a coffee that has a page', used.shots && used.bean === 'E2E coffee (edited)' && used.origin === 'Colombia, Huila, La Esperanza' && used.link === 'https://roaster.example/e2e', JSON.stringify(used));

  // ---- Machine tab: the machine's answers are data, never markup (code-scanning CWE-79, v0.17.1)
  await page.click('.view-tab[data-view="machine"]');
  await page.evaluate(async () => { await window.__pb.machinePanel.refreshAll(); });
  await page.waitForFunction(() => /HomeWiFi/.test(document.querySelector('#mc-conn')?.textContent || '') && /Blooming Espresso/.test(document.querySelector('#mc-stats')?.textContent || ''), null, { timeout: 8000 });
  const machineTab = await page.evaluate(() => ({ conn: document.querySelector('#mc-conn').textContent.replace(/\s+/g, ' '), stats: document.querySelector('#mc-stats').textContent.replace(/\s+/g, ' '), bars: document.querySelectorAll('#mc-stats .bar-row').length, profiles: document.querySelectorAll('#mc-profiles article.profile').length }));
  check('the Machine tab shows connectivity, statistics and the profiles from the machine', /Wi-FiHomeWiFi/.test(machineTab.conn) && /63saved shots/.test(machineTab.stats) && machineTab.bars === 2 && machineTab.profiles === 4, JSON.stringify(machineTab).slice(0, 300));
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ hostile: true }) }); await window.__pb.machinePanel.refreshAll(); }, MOCK_PORT);
  await page.waitForFunction(() => /Evil/.test(document.querySelector('#mc-stats')?.textContent || ''), null, { timeout: 8000 });
  await page.waitForTimeout(300);
  const hostile = await page.evaluate(() => { const conn = document.querySelector('#mc-conn').textContent; const stats = document.querySelector('#mc-stats').textContent.replace(/\s+/g, ' '); return { xss: window.__xss === undefined, imgs: document.querySelectorAll('#view-machine img[src="x"]').length, scripts: document.querySelectorAll('#view-machine script').length, injected: document.querySelectorAll('#mc-conn b, #mc-conn i, #mc-stats .bar-n b, #mc-stats .bar-label b, #mc-stats .metric i, #mc-stats .metric b').length, wifiText: /Wi-FiHome <img src=x onerror/.test(conn), modeText: /Mode<b>CLIENT<\/b>/.test(conn), noteText: /Notenote <img src=x/.test(conn), evilText: /Evil <img src=x onerror/.test(stats), total: /14saved shots/.test(stats), mileage: /–lifetime shots/.test(stats), versions: !/versions/.test(stats) }; });
  check('markup in the Wi-Fi name, mode, health note, profile names and counts is shown as text — nothing runs, no element is created, strings where numbers belong count as nothing', Object.entries(hostile).every(([k, v]) => (k === 'imgs' || k === 'scripts' || k === 'injected' ? v === 0 : v === true)), JSON.stringify(hostile));
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ hostile: false }) }); await window.__pb.machinePanel.refreshAll(); }, MOCK_PORT);
  await page.waitForFunction(() => /HomeWiFi/.test(document.querySelector('#mc-conn')?.textContent || ''), null, { timeout: 8000 });

  // ---- Brew controls: the dial's actions over the API (the mock plays "heating → click to start")
  await page.click('.view-tab[data-view="shots"]');
  await page.waitForFunction(() => !document.getElementById('brew-controls').hidden && document.querySelectorAll('#brew-profile option').length === 4, null, { timeout: 8000 }).catch(() => {});
  const brewOpts = await page.evaluate(() => [...document.querySelectorAll('#brew-profile option')].map((o) => o.textContent));
  check('Brew controls appear while the machine is connected, with its profiles', (await page.isVisible('#brew-controls')) && brewOpts.length === 4 && /Blooming Espresso · 43 g · 92 °C/.test(brewOpts[0]) && /Blooming Espresso · 38 g · 93 °C/.test(brewOpts[3]), brewOpts.join(' | '));
  await page.click('#brew-start');
  await page.waitForFunction(() => /click to start/i.test(document.querySelector('#brew-state').textContent), null, { timeout: 5000 });
  check('Start brew sends the dial click; the rail shows the machine waiting at "click to start"', /Ready — click to start · 9[23]\.\d °C/.test(await page.textContent('#brew-state')) && (await page.textContent('#brew-start')) === 'Start brew now' && !(await page.isDisabled('#brew-stop')), (await page.textContent('#brew-state')).trim());
  await page.click('#brew-stop');
  await page.waitForFunction(() => /idle/i.test(document.querySelector('#brew-state').textContent), null, { timeout: 5000 });
  check('Stop aborts and the machine returns to idle', /idle/.test(await page.textContent('#brew-state')));

  // ---- Ready to brew (v0.15): the water's temperature against the loaded profile's target
  const dialCfg = async (cfg) => page.evaluate(async ([port, body]) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify(body) })).json()), [MOCK_PORT, cfg]);
  await page.click('.view-tab[data-view="settings"]');
  await page.uncheck('#set-autorecord'); // the mock's short brew below must not become a recording
  await page.dispatchEvent('#set-autorecord', 'change');
  await page.selectOption('#set-heat-rule', 'hold');
  await page.fill('#set-heat-hold', '1');
  await page.click('#settings-save');
  await page.waitForTimeout(200);
  check('the ready-to-brew rule and hold time save', (await page.evaluate(() => [window.__pb.settings.heatRule, window.__pb.settings.heatHoldSec, window.__pb.heat.rule, window.__pb.heat.holdSec])).join() === 'hold,1,hold,1');
  await page.click('.view-tab[data-view="shots"]');
  await dialCfg({ heatMs: 3200, tempFrom: 60, brewMs: 1500, temp: 60 });
  await page.waitForTimeout(300);
  check('idle and cold: Start brew is plain and the heat line explains why', !(await page.evaluate(() => document.querySelector('#brew-start').classList.contains('ready'))) && /60\.0 °C · target 93\.0 °C · not within/.test(await page.textContent('#brew-heat')), (await page.textContent('#brew-heat')).trim());
  await page.click('#brew-start');
  await page.waitForTimeout(1200);
  const midHeat = await page.evaluate(() => ({ ready: document.querySelector('#brew-start').classList.contains('ready'), text: document.querySelector('#brew-heat').textContent, phase: window.__pb.heat.phase }));
  check('while the machine heats the button stays plain and the line shows the climb', !midHeat.ready && midHeat.phase === 'heating' && /heating · [6-8]\d\.\d °C · target 93\.0 °C/.test(midHeat.text), JSON.stringify(midHeat));
  await page.waitForFunction(() => document.querySelector('#brew-start').classList.contains('ready'), null, { timeout: 8000 });
  const readyState = await page.evaluate(() => ({ text: document.querySelector('#brew-heat').textContent, green: getComputedStyle(document.querySelector('#brew-start')).backgroundColor, tare: getComputedStyle(document.querySelector('#brew-tare')).backgroundColor, phase: window.__pb.heat.phase }));
  check('once the water has held the target for the hold time, Start brew turns green (Tare does not)', /^water ready \(held\) · 9[23]\.\d °C · target 93\.0 °C/.test(readyState.text) && readyState.green !== readyState.tare && readyState.phase === 'ready', JSON.stringify(readyState));
  await page.waitForFunction(() => /click to start/i.test(document.querySelector('#brew-state').textContent), null, { timeout: 6000 });
  await page.click('#brew-start'); // the mock runs its 1.5 s brew
  await page.waitForFunction(() => window.__pb.heat.phase === 'brewing', null, { timeout: 4000 });
  check('during the brew the button is plain again', !(await page.evaluate(() => document.querySelector('#brew-start').classList.contains('ready'))) && /^brewing/.test(await page.textContent('#brew-heat')));
  await page.waitForFunction(() => window.__pb.heat.phase === 'done', null, { timeout: 6000 });
  const afterBrew = await page.evaluate(() => ({ ready: document.querySelector('#brew-start').classList.contains('ready'), text: document.querySelector('#brew-heat').textContent, bg: getComputedStyle(document.querySelector('#brew-start')).backgroundColor, tare: getComputedStyle(document.querySelector('#brew-tare')).backgroundColor }));
  check('after the brew the button is the same colour as Tare although the water is still hot', !afterBrew.ready && afterBrew.bg === afterBrew.tare && /brew done/.test(afterBrew.text), JSON.stringify(afterBrew));
  // the machine's own word as the rule
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-heat-rule', 'machine');
  await page.waitForTimeout(200);
  check('Settings → Machine shows the live readings and the target while connected', /Now: status 9[0-3]\.\d °C · probe 1 10[0-9]\.\d · probe 2 10[0-9]\.\d · tube 86\.3 · bar 86\.\d — target 93\.0 °C/.test(await page.textContent('#heat-live')), (await page.textContent('#heat-live')).trim());
  await page.click('.view-tab[data-view="shots"]');
  await dialCfg({ heatMs: 2000, brewMs: 0 });
  await page.click('#brew-start');
  await page.waitForTimeout(900);
  check('machine rule: not green while it heats, whatever the temperature', !(await page.evaluate(() => document.querySelector('#brew-start').classList.contains('ready'))));
  await page.waitForFunction(() => document.querySelector('#brew-start').classList.contains('ready'), null, { timeout: 6000 });
  check('machine rule: green when it reports "click to start"', /^water ready \(machine\)/.test(await page.textContent('#brew-heat')), (await page.textContent('#brew-heat')).trim());
  await page.click('#brew-stop');
  await page.waitForFunction(() => /idle/i.test(document.querySelector('#brew-state').textContent), null, { timeout: 5000 });
  await dialCfg({ heatMs: 800, tempFrom: 25, brewMs: 0 });
  await page.click('.view-tab[data-view="settings"]');
  await page.check('#set-autorecord');
  await page.dispatchEvent('#set-autorecord', 'change');
  await page.selectOption('#set-heat-rule', 'hold');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="shots"]');
  await page.selectOption('#brew-profile', '80c5ea87');
  await page.click('#brew-load');
  await page.waitForTimeout(500);
  const dialState = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()), MOCK_PORT);
  check('Load sends the profile to the machine; the actions reached the API in order', dialState.loadedProfile === 'Blooming Espresso' && dialState.actions.join(',') === 'start,abort,start,start,start,abort' && /Loaded "Blooming Espresso"/.test(await page.textContent('#toast')), JSON.stringify({ loaded: dialState.loadedProfile, actions: dialState.actions }));
  await page.click('.view-tab[data-view="settings"]');
  // Back to browser downloads for the rest
  await page.selectOption('#set-file-destination', 'downloads');
  await page.waitForTimeout(200);
  check('downloads chosen: nothing is written on its own', (await page.evaluate(() => ({ eff: window.__pb.files.effective, ready: window.__pb.files.ready }))).ready === false);
  await page.click('.view-tab[data-view="shots"]');

  // Exports: JPEG, PDF, summary CSV, zip
  // the second graph follows the first by 300 ms: listen for it before the click, or it can arrive while the first is still being read
  const jpg2Soon = page.waitForEvent('download', { predicate: (d) => /ec-vs-mass\.jpg$/.test(d.suggestedFilename()), timeout: 30000 });
  jpg2Soon.catch(() => {}); // (reported where it is awaited)
  const jpg = await dl('#dl-jpeg');
  check('JPEG export downloads', jpg.bytes > 10000 && /time\.jpg$/.test(jpg.name), `${jpg.name} ${jpg.bytes} B`);
  const jpg2 = await jpg2Soon;
  check('second JPEG (EC vs mass) downloads', /ec-vs-mass\.jpg$/.test(jpg2.suggestedFilename()), jpg2.suggestedFilename());
  const pdf = await dl('#dl-pdf');
  check('PDF report downloads', pdf.bytes > 20000 && /report\.pdf$/.test(pdf.name), `${pdf.name} ${pdf.bytes} B`);
  // with a saved AI review covering this shot, the report grows by the review's pages (v0.17)
  await page.evaluate(async () => { const s = window.__pb.state.selected; await window.__pb.store.putReview({ id: 'rev-e2e', createdAt: Date.now(), provider: 'openai', model: 'mock-gpt-2', title: 'E2E saved review', shotIds: [s.id, 'second-portal'], shotLabels: ['a', 'b'], taste: '', question: '', durationMs: 1000, markdown: '## Verdict\n\nA saved review for the PDF test.\n\n## Suggested changes\n\n### Stage by stage\n\n- **Bloom**: 8 s — worked well — keep as is\n\n### One change per shot\n\nChange one thing per shot, in this order.\n\n1. Grind finer.\n\n## Sources\n\n- shot digests\n' + 'Padding paragraph. '.repeat(300), digests: [] }); });
  const pdfTextBefore = readFileSync(pdf.path, 'latin1');
  const pdfWithReview = await dl('#dl-pdf');
  const pdfText = readFileSync(pdfWithReview.path, 'latin1');
  const pdfPages = (pdfText.match(/\/Type\s*\/Page[^s]/g) || []).length;
  check('the PDF report appends the newest saved AI review that covers the shot, on its own pages', pdfWithReview.bytes > pdf.bytes + 2000 && pdfPages >= 3 && pdfPages > (pdfTextBefore.match(/\/Type\s*\/Page[^s]/g) || []).length, `${pdf.bytes} → ${pdfWithReview.bytes} B, ${pdfPages} pages`);
  await page.evaluate(() => window.__pb.store.deleteReview('rev-e2e'));
  await page.click('.view-tab[data-view="history"]');
  const csv = await dl('#dl-summary');
  check('summary CSV downloads (from History)', csv.bytes > 200 && /shots-.*\.csv$/.test(csv.name), `${csv.name} ${csv.bytes} B`);
  const zip = await dl('#dl-zip');
  check('zip of everything downloads (from History)', zip.bytes > 30000 && /export-.*\.zip$/.test(zip.name), `${zip.name} ${zip.bytes} B`);
  await page.click('.view-tab[data-view="shots"]');

  // ---- v0.20: Settings sections fold — compact, a click opens one, and how they open is a setting
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-layout', 'compact');
  await page.waitForTimeout(250);
  const openSections = () => page.evaluate(() => [...document.querySelectorAll('#view-settings details.set-section')].filter((d) => d.open).map((d) => d.dataset.section).join(','));
  const compact = await page.evaluate(() => ({ layout: window.__pb.settings.settingsLayout, names: [...document.querySelectorAll('#view-settings details.set-section > summary h2')].map((h) => h.textContent).join('|'), rule: document.querySelector('#set-heat-rule').closest('details').dataset.section, lists: document.querySelector('#list-roaster').closest('details').dataset.section }));
  check('compact: every section closed, names only — Heating after Machine, Refractometer after Estimates, Brew Prep. after AI review', compact.layout === 'compact' && (await openSections()) === '' && !(await page.isVisible('#meticulous-host')) && compact.names === 'Machine|Heating|Recording|Files and folders|Estimates|Refractometer|AI review|Brew Prep.|Backup and restore|Logging and debug|Start over|About', JSON.stringify(compact));
  check('Ready to brew lives under Heating and the pick-lists under Brew Prep.', compact.rule === 'heating' && compact.lists === 'prep', JSON.stringify(compact));
  await page.click('details[data-section="recording"] > summary');
  check('clicking a section name opens that section', (await openSections()) === 'recording' && (await page.isVisible('#settle-sec')));
  await page.click('.view-tab[data-view="shots"]');
  await page.click('.addr [data-goto="settings"]');
  await page.waitForTimeout(250);
  check('compact closes them again on the next visit; the rail\'s "change" link opens Machine', (await openSections()) === 'machine' && (await page.isVisible('#meticulous-host')), await openSections());
  await page.selectOption('#set-layout', 'remember');
  await page.click('details[data-section="heating"] > summary');
  await page.waitForTimeout(250);
  await page.click('.view-tab[data-view="shots"]');
  await page.click('.view-tab[data-view="settings"]');
  await page.waitForTimeout(250);
  check('"as I left them" brings back the sections that were open', (await openSections()) === 'machine,heating', await openSections());
  await page.click('#set-collapse-all');
  check('Collapse all closes every section', (await openSections()) === '');
  await page.selectOption('#set-layout', 'detailed');
  await page.waitForTimeout(250);
  check('detailed opens every section, now and on the next visit', (await openSections()).split(',').length === 12 && (await page.evaluate(() => window.__pb.settings.settingsLayout)) === 'detailed');

  // ---- v0.20: the query window, report sections, brew prep, shot edit/delete in the picker
  await page.click('.view-tab[data-view="analysis"]');
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    const { makeDemoShot } = await import('./js/demo.js?v=' + document.querySelector('script[src*="main.js"]').src.split('v=')[1]);
    await window.__pb.store.putShot({ ...makeDemoShot({ seed: 21 }), id: 'picker-shot', source: 'live', startedAt: Date.now() - 60000, profileName: 'Blooming Espresso (demo)', context: { beanName: 'E2E coffee', roaster: 'E2E roaster', origin: 'Colombia, Huila', grinderName: 'Zerno Z1', doseG: 18, grindSize: '420 µm' } });
    await window.__pb.refreshShotList();
    window.__pb.openAnalysis(['picker-shot']);
  });
  await page.waitForTimeout(300);
  const rowTools = await page.evaluate(() => ({ on: [...document.querySelectorAll('#an-list li.on .an-row-tools button')].map((b) => b.textContent).join(','), off: document.querySelectorAll('#an-list li:not(.on) .an-row-tools').length }));
  check('a ticked shot in the review picker offers Edit and Delete; the others do not', rowTools.on === 'Edit,Delete' && rowTools.off === 0, JSON.stringify(rowTools));
  await page.click('#an-confirm-all');
  await page.waitForFunction(() => !document.querySelector('#an-query').disabled, null, { timeout: 5000 });
  await page.click('#an-list li.on button[data-act="edit"]');
  await page.waitForSelector('#shot-dialog[open]');
  await page.fill('#e-dose', '18.5');
  await page.click('#shot-dialog-save');
  await page.waitForFunction(() => !document.querySelector('#shot-dialog').open, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const pickerEdit = await page.evaluate(async () => ({ dose: (await window.__pb.store.getShot('picker-shot')).context.doseG, confirmed: window.__pb.an.confirmed.has('picker-shot'), run: document.querySelector('#an-run').disabled, digest: document.querySelector('#an-digest').textContent }));
  check('Edit opens the shot\'s details; saving updates the digest and asks for the shot to be confirmed again', pickerEdit.dose === 18.5 && !pickerEdit.confirmed && pickerEdit.run && /18\.5 g in/.test(pickerEdit.digest), JSON.stringify({ ...edited, digest: pickerEdit.digest.slice(0, 80) }));
  await page.click('#an-confirm-all');
  await page.waitForFunction(() => !document.querySelector('#an-query').disabled, null, { timeout: 5000 });

  // the query window: what the app prepared, editable, sendable
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ mcpReset: true }) }); }, MOCK_PORT);
  await page.click('#an-query');
  await page.waitForSelector('#query-dialog[open]', { timeout: 8000 });
  const qWin = await page.evaluate(() => ({ user: document.querySelector('#q-user').value, system: document.querySelector('#q-system').value, sub: document.querySelector('#q-sub').textContent, send: document.querySelector('#q-send').textContent, reset: document.querySelector('#q-reset').disabled }));
  const cachedCalls = ((await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).mcpCalls, MOCK_PORT)) || []).length;
  check('Edit query… shows the prepared query: the message with the shot and the Community answers, and the instructions', /^# Review request/.test(qWin.user) && /# Shot 1 of 1/.test(qWin.user) && /# Meticulous Community \(looked up by the app\)/.test(qWin.user) && /## Verdict/.test(qWin.system) && /OpenAI · mock-gpt-2 · 1 shot/.test(qWin.sub) && qWin.send === 'Send to OpenAI' && qWin.reset, JSON.stringify({ sub: qWin.sub, send: qWin.send }));
  check('answers already fetched this session are not asked for again', cachedCalls === 0, String(cachedCalls));
  await page.fill('#q-user', `${qWin.user}\n\nEDITED-BY-HAND: answer in two sentences.`);
  check('an edit is noted and Reset becomes available', /edited/.test(await page.textContent('#q-size')) && !(await page.isDisabled('#q-reset')));
  await page.click('#q-reset');
  check('Reset restores the prepared query', (await page.inputValue('#q-user')) === qWin.user);
  await page.click('#q-cancel');
  check('Cancel closes the window and sends nothing', !(await page.evaluate(() => document.querySelector('#query-dialog').open || window.__pb.an.running)));
  // with the setting on, Review with AI opens the window first
  await page.click('.view-tab[data-view="settings"]');
  await page.check('#set-ai-edit-query');
  await page.uncheck('#set-sec-questions');
  await page.check('#set-prep-screen');
  await page.uncheck('#set-send-trace');
  await page.fill('#set-water', 'E2E water 90 ppm');
  await page.click('#settings-save');
  await page.waitForTimeout(400);
  const prepState = await page.evaluate(() => ({ water: window.__pb.settings.water, chips: [...document.querySelectorAll('#list-water .chip')].map((c) => c.firstChild.textContent.trim()), options: [...document.querySelectorAll('#water-list option')].map((o) => o.value), def: document.querySelector('#set-water-default').checked && !document.querySelector('#set-water-default').disabled, note: document.querySelector('#set-prep-note').textContent, prepDefaults: ['rdt', 'wdt', 'distribution', 'tamper', 'single-dose'].every((k) => document.querySelector(`#set-prep-${k}`).checked) }));
  check('Brew Prep.: a typed water is saved, joins its pick-list and is the default; the grind-prep defaults are on', prepState.water === 'E2E water 90 ppm' && prepState.chips.includes('E2E water 90 ppm') && prepState.options.includes('E2E water 90 ppm') && prepState.def && prepState.prepDefaults && /Filter screen/.test(prepState.note) && /water: E2E water 90 ppm/.test(prepState.note), JSON.stringify(prepState));
  await page.click('.view-tab[data-view="analysis"]');
  await page.waitForTimeout(300);
  await page.click('#an-run');
  await page.waitForSelector('#query-dialog[open]', { timeout: 8000 });
  const qSecond = await page.evaluate(() => ({ user: document.querySelector('#q-user').value, system: document.querySelector('#q-system').value }));
  check('"Show the query before it is sent": Review with AI opens the query window instead of sending', !(await page.evaluate(() => window.__pb.an.running)) && /^# Review request/.test(qSecond.user));
  check('the query follows Settings: a section left out, the trace not sent, the filter screen and the water included', !/## Open questions/.test(qSecond.system) && /Left out by the user: "Open questions"/.test(qSecond.system) && /## Suggested changes/.test(qSecond.system) && /the one-row-per-second trace is not sent/.test(qSecond.user) && !/Trace resampled/.test(qSecond.user) && /a filter \(puck\) screen on top of the coffee/.test(qSecond.user) && /Water the user brews with: E2E water 90 ppm\./.test(qSecond.user));
  await page.fill('#q-user', `${qSecond.user}\n\nEDITED-BY-HAND: answer in two sentences.`);
  await page.click('#q-send');
  await page.waitForFunction(() => !window.__pb.an.running && window.__pb.an.markdown.length > 100, null, { timeout: 20000 });
  const sentEdited = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).lastAiRequest, MOCK_PORT);
  check('Send to AI sends the query as edited, and the review says it was', /EDITED-BY-HAND: answer in two sentences\.$/.test(sentEdited.user) && (await page.evaluate(() => window.__pb.an.meta.edited === true && window.__pb.an.meta.community === 'app')));
  // Community switched off, or unreachable: the review still runs
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ mcpDown: true }) }); window.__pb.communityCache.clear(); }, MOCK_PORT);
  const mcpDown20 = await page.evaluate(async () => { const q = await window.__pb.buildQuery(); return { notes: q.communityResult.notes, items: q.communityResult.items.length, block: /Not available from Meticulous Community/.test(q.user) }; });
  check('when Community cannot be reached the query says so and carries on', mcpDown20.items === 0 && mcpDown20.notes.length === 1 && /HTTP 503/.test(mcpDown20.notes[0]) && mcpDown20.block, JSON.stringify(mcpDown20));
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ mcpDown: false }) }); }, MOCK_PORT);
  await page.click('.view-tab[data-view="settings"]');
  await page.uncheck('#set-ai-edit-query');
  await page.check('#set-sec-questions');
  await page.check('#set-send-trace');
  await page.uncheck('#set-prep-screen');
  await page.uncheck('#set-community-profiles');
  await page.selectOption('#set-ai-provider', 'anthropic');
  await page.waitForTimeout(300);
  const viaClaude = await page.evaluate(async () => { const q = await window.__pb.buildQuery(); return { mode: q.community.mode, mcp: q.mcp, mention: q.user.split('\n')[1], sys: /You are connected to Meticulous Community through the Meticulous Community \(Coffee\) connector/.test(q.system), block: /looked up by the app/.test(q.user), how: document.querySelector('#community-how').textContent }; });
  check('with Claude the request carries the Meticulous Community connector instead of looked-up answers', viaClaude.mode === 'connector' && viaClaude.mcp?.name === 'meticulous-community' && /\/api\/mcp$/.test(viaClaude.mcp.url) && Object.keys(viaClaude.mcp.configs).length === 0 && /^Use the Meticulous Community \(Coffee\) connector: look up the coffee “E2E coffee” by E2E roaster/.test(viaClaude.mention) && viaClaude.sys && !viaClaude.block && /carries the Meticulous Community \(Coffee\) connector/.test(viaClaude.how), JSON.stringify(viaClaude));
  await page.selectOption('#set-community-via', 'mention');
  await page.selectOption('#set-ai-provider', 'xai');
  await page.waitForTimeout(300);
  const viaGrok = await page.evaluate(async () => { const q = await window.__pb.buildQuery(); return { mode: q.community.mode, mcp: q.mcp, mention: q.user.split('\n')[1], provider: q.cfg.provider, model: q.cfg.model, profiles: /Do not bring up Community brew profiles/.test(q.system), keyField: document.querySelector('#set-ai-key-xai').offsetParent !== null }; });
  check('Grok is a provider; "name it only" mentions Meticulous Community and looks nothing up; an unticked kind is left out', viaGrok.provider === 'xai' && viaGrok.model === 'grok-4' && viaGrok.mode === 'mention' && viaGrok.mcp === null && /^Meticulous Community: look up the coffee/.test(viaGrok.mention) && viaGrok.profiles && viaGrok.keyField, JSON.stringify(viaGrok));
  await page.uncheck('#set-community');
  await page.waitForTimeout(200);
  const comOff = await page.evaluate(async () => { const q = await window.__pb.buildQuery(); return { community: q.community, any: /Meticulous Community/.test(q.user + q.system), disabled: document.querySelector('#set-community-coffee').disabled, sec: /## Community comparison/.test(q.system) }; });
  check('Meticulous Community switched off: nothing about it in the query, its options greyed', comOff.community === null && !comOff.any && comOff.disabled && !comOff.sec, JSON.stringify(comOff));
  await page.check('#set-community');
  await page.check('#set-community-profiles');
  await page.selectOption('#set-community-via', 'auto');
  await page.selectOption('#set-ai-provider', 'openai');
  await page.waitForTimeout(200);
  // Delete from the picker
  await page.click('.view-tab[data-view="analysis"]');
  await page.waitForTimeout(300);
  await page.click('#an-list li.on button[data-act="delete"]');
  await page.waitForSelector('#confirm-dialog[open]');
  await page.click('#confirm-go');
  await page.waitForFunction(() => !window.__pb.state.shots.some((s) => s.id === 'picker-shot'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  check('Delete removes the shot from the app and from the review', (await page.evaluate(() => window.__pb.an.ids.length === 0 && document.querySelector('#an-preflight').hidden && !document.querySelector('#an-list input[data-id="picker-shot"]'))));

  // ---- v0.20: cleaning & maintenance, the piston check, the heating graph
  // (these first checks are about the dates themselves, so the schedule is put on "the calendar only"; v0.23's count by shots follows)
  const basis0 = await page.evaluate(() => ({ basis: window.__pb.settings.maintenanceBasis, rate: window.__pb.settings.maintenanceShotsPerDay, sel: document.querySelector('#set-maint-basis').value }));
  check('the cleaning schedule is counted by shots unless changed: two shots in a day of use', basis0.basis === 'shots' && basis0.rate === 2 && basis0.sel === 'shots', JSON.stringify(basis0));
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-maint-basis', 'days');
  await page.waitForTimeout(200);
  const basisDays = await page.evaluate(() => ({ note: document.querySelector('#maint-basis-note').textContent, rateOff: document.querySelector('#set-maint-rate').disabled }));
  check('"by the calendar only" says the shots do not move the dates and greys the shots-per-day field', /^A job is due on its calendar date, however much the machine was used\. Shots are still counted and shown/.test(basisDays.note) && basisDays.rateOff, JSON.stringify(basisDays));
  await page.click('.view-tab[data-view="machine"]');
  await page.waitForTimeout(600);
  const maint0 = await page.evaluate(() => ({ shown: !document.querySelector('#maint-panel').hidden, rows: [...document.querySelectorAll('#maint-rows tr')].map((tr) => `${tr.dataset.task}:${tr.dataset.state}`).join(','), names: [...document.querySelectorAll('#maint-rows tr td:first-child b')].map((b) => b.textContent).join('|'), next: document.querySelector('#maint-next').textContent, rail: document.querySelector('#maint-reminder-text').textContent, source: document.querySelector('#maint-source a').href, routine: /Routine cleaning \(not tracked here\)/.test(document.querySelector('#maint-extra').textContent) }));
  check('the Machine tab shows the cleaning & maintenance schedule (weekly, monthly, three-monthly — not the routine cleaning), with no dates yet', maint0.shown && maint0.rows === 'weekly:never,monthly:never,deep:never' && maint0.names === 'Internal cleaning|Chamber cleaning|Deep cleaning' && /No cleaning dates entered yet/.test(maint0.next) && /enter your dates/.test(maint0.rail) && maint0.source === 'https://meticuloushome.com/pages/maintenance-and-repairs' && maint0.routine, JSON.stringify(maint0));
  await page.click('#maint-rows tr[data-task="weekly"] button[data-act="now"]');
  await page.waitForTimeout(300);
  const tenDaysAgo = await page.evaluate(() => new Date(Date.now() - 40 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  await page.fill('#maint-rows tr[data-task="monthly"] .maint-when', tenDaysAgo);
  await page.click('#maint-rows tr[data-task="monthly"] button[data-act="save"]');
  await page.waitForTimeout(300);
  const maint1 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('#maint-rows tr')].map((tr) => `${tr.dataset.task}:${tr.dataset.state}`).join(','), next: document.querySelector('#maint-next').textContent, state: document.querySelector('#maint-next').dataset.state, rail: document.querySelector('#maint-reminder-text').textContent, brews: document.querySelector('#maint-rows tr[data-task="monthly"] td.used b').textContent, stored: window.__pb.maintenance }));
  check('entered dates give each job a next-due date; the reminder names the overdue one and counts the brews since', maint1.rows === 'weekly:ok,monthly:due,deep:never' && maint1.state === 'due' && /^Overdue: Chamber cleaning — it was due \d+ days ago/.test(maint1.next) && /· \d+ shots? since it was last done\./.test(maint1.next) && /No date yet for: deep cleaning/.test(maint1.next) && /^Overdue: chamber cleaning/.test(maint1.rail) && Number(maint1.brews) >= 1 && maint1.stored.weekly.length === 1 && maint1.stored.monthly.length === 1, JSON.stringify({ ...maint1, stored: undefined }));
  await page.click('#maint-rows tr[data-task="deep"] button[data-act="now"]');
  await page.waitForTimeout(300);
  const maint2 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('#maint-rows tr')].map((tr) => `${tr.dataset.task}:${tr.dataset.state}`).join(','), monthly: document.querySelector('#maint-rows tr[data-task="monthly"]').textContent, next: document.querySelector('#maint-next').textContent }));
  check('a deep cleaning counts as the chamber and the internal cleaning too', maint2.rows === 'weekly:ok,monthly:ok,deep:ok' && /done with the deep cleaning/.test(maint2.monthly) && /^Next: Internal cleaning — due in 7 days/.test(maint2.next), JSON.stringify(maint2));
  await page.click('#maint-rows tr[data-task="deep"] button[data-act="undo"]');
  await page.waitForTimeout(300);
  check('Undo removes the last date entered', (await page.evaluate(() => window.__pb.maintenance.deep.length)) === 0 && (await page.getAttribute('#maint-rows tr[data-task="monthly"]', 'data-state')) === 'due');
  const pistonUi = await page.evaluate(() => ({ last: window.__pb.pistonLast, badge: document.querySelector('#maint-piston-badge').textContent, text: document.querySelector('#maint-piston').textContent }));
  check('the piston was checked after the brew: it travelled, came back to rest, all operating OK', pistonUi.last?.ok === true && pistonUi.last.returned && pistonUi.last.brewSec > 3 && pistonUi.badge === 'all operating OK' && /All operating OK/.test(pistonUi.text), JSON.stringify(pistonUi));
  const backupMaint = await page.evaluate(async () => (await window.__pb.store.exportAll()).maintenance);
  check('the cleaning dates travel in a backup', backupMaint.weekly.length === 1 && backupMaint.monthly.length === 1 && backupMaint.deep.length === 0, JSON.stringify(backupMaint));

  // ---- v0.23 (issue #9): the schedule counted by the shots made, not only by the days passed
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-maint-basis', 'shots');
  await page.waitForTimeout(200);
  const sNote = await page.evaluate(() => ({ note: document.querySelector('#maint-basis-note').textContent, rateOff: document.querySelector('#set-maint-rate').disabled }));
  check('by shots: Settings says what the schedule comes to — 14, 60 and 180 shots at two in a day of use', /With 2 shots in a day of use: internal cleaning every 14 shots \(7 days of use\), chamber cleaning every 60 shots \(30 days of use\), deep cleaning every 180 shots \(90 days of use\)\./.test(sNote.note) && !sNote.rateOff, sNote.note);
  await page.click('.view-tab[data-view="machine"]');
  await page.waitForTimeout(300);
  const row = (id) => page.evaluate((task) => { const tr = document.querySelector(`#maint-rows tr[data-task="${task}"]`); return { state: tr.dataset.state, by: tr.dataset.by, used: tr.querySelector('td.used').innerText.replace(/\s+/g, ' ').trim(), due: tr.children[3].innerText.replace(/\s+/g, ' ').trim(), when: tr.querySelector('.maint-when-text').textContent, bar: tr.querySelector('.maint-bar i')?.style.width || '' }; }, id);
  const own = await page.evaluate(() => window.__pb.state.shots.filter((x) => !x.inProgress && x.source !== 'demo').length);
  const m1 = await row('monthly');
  const w1 = await row('weekly');
  check('the chamber cleaning done 40 days ago is not overdue by shots: only the brews made since count against its 60', m1.state === 'ok' && m1.by === 'shots' && new RegExp(`^${own} of 60 `).test(m1.used) && / of 30 days of use$/.test(m1.used) && new RegExp(`^after ${60 - own} more shots `).test(m1.due) && /— here: every 60 shots \(30 days of use\)$/.test(m1.when), JSON.stringify({ own, m1 }));
  check('the internal cleaning done a moment ago has its 14 shots ahead of it', w1.state === 'ok' && w1.by === 'shots' && /^0 of 14 0\.0 of 7 days of use$/.test(w1.used) && /^after 14 more shots /.test(w1.due) && w1.bar === '0%', JSON.stringify(w1));
  // sixteen shots pulled at the machine while the app was closed, over the last three days; the internal cleaning was three days ago
  await page.click('#maint-rows tr[data-task="weekly"] button[data-act="undo"]');
  await page.waitForTimeout(200);
  const threeDaysAgo = await page.evaluate(() => new Date(Date.now() - 3 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  await page.fill('#maint-rows tr[data-task="weekly"] .maint-when', threeDaysAgo);
  await page.click('#maint-rows tr[data-task="weekly"] button[data-act="save"]');
  await page.waitForTimeout(300);
  const known = await page.evaluate(async (port) => {
    const t = Math.floor(Date.now() / 1000);
    await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ extraHistory: Array.from({ length: 16 }, (_, i) => t - (i + 1) * 4 * 3600) }) });
    return window.__pb.refreshMachineShotTimes();
  }, MOCK_PORT);
  await page.waitForTimeout(300);
  const w2 = await row('weekly');
  const ui2 = await page.evaluate(() => ({ next: document.querySelector('#maint-next').textContent, state: document.querySelector('#maint-next').dataset.state, rail: document.querySelector('#maint-reminder-text').textContent, note: document.querySelector('#maint-note').textContent, stored: (window.__pb.machineShotTimes || []).length }));
  const since = 16 + own; // the mock's own saved shot is one of the brews recorded here, counted once
  check('shots in the machine\'s history count too: read when asked, kept, and counted once with the brews recorded here', known >= 16 && ui2.stored === known && new RegExp(`^${since} shots counted — ${own} recorded here, 16 more from the machine's history · your pace: \\d+(\\.\\d)? a day over the last 14 days$`).test(ui2.note), JSON.stringify({ known, note: ui2.note, own }));
  check('with those shots the internal cleaning is overdue after three days — its 14 shots are used up', w2.state === 'due' && w2.by === 'shots' && new RegExp(`^${since} of 14 `).test(w2.used) && new RegExp(`^now — ${since - 14} shots over reached `).test(w2.due) && w2.bar === '100%' && ui2.state === 'due' && new RegExp(`^Overdue: Internal cleaning — ${since} shots since it was last done, ${since - 14} more than the 14 it is due after \\(reached `).test(ui2.next) && ui2.rail === `Overdue: internal cleaning (${since - 14} shots over)`, JSON.stringify({ w2, ui2 }));
  // a busier household: ten shots in a day of use
  await page.click('.view-tab[data-view="settings"]');
  await page.fill('#set-maint-rate', '10');
  await page.press('#set-maint-rate', 'Enter');
  await page.waitForTimeout(300);
  await page.click('.view-tab[data-view="machine"]');
  await page.waitForTimeout(300);
  const w3 = await row('weekly');
  const ui3 = await page.evaluate(() => ({ next: document.querySelector('#maint-next').textContent, rail: document.querySelector('#maint-reminder-text').textContent, note: document.querySelector('#maint-basis-note').textContent }));
  check('the shots in a day of use can be changed: at ten a day the same cleaning is 70 shots, with a date estimated from the pace', w3.state === 'ok' && new RegExp(`^${since} of 70 `).test(w3.used) && new RegExp(`^after ${70 - since} more shots about .* at \\d+(\\.\\d)? a day$`).test(w3.due) && new RegExp(`^Next: Internal cleaning — due after ${70 - since} more shots \\(${since} of 70 since it was last done\\) · about .* at your pace of `).test(ui3.next) && ui3.rail === `Next cleaning: internal cleaning after ${70 - since} more shots` && /With 10 shots in a day of use: internal cleaning every 70 shots/.test(ui3.note), JSON.stringify({ w3, ui3 }));
  // shots or the calendar, whichever comes first
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-maint-basis', 'both');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="machine"]');
  await page.waitForTimeout(300);
  const m4 = await row('monthly');
  const w4 = await row('weekly');
  const ui4 = await page.evaluate(() => document.querySelector('#maint-next').textContent);
  check('"shots or the calendar, whichever comes first": the chamber cleaning 40 days ago is overdue by its date, the internal one is nearer by its date than by its shots', m4.state === 'due' && m4.by === 'days' && /was due \d+ days ago · the calendar comes first: \d+ shots still to go$/.test(m4.due) && w4.state === 'ok' && w4.by === 'days' && /due in [34] days · the calendar comes first/.test(w4.due) && new RegExp(`^Overdue: Chamber cleaning — it was due \\d+ days ago \\([^)]+\\) · \\d+ of 300 shots\\.`).test(ui4), JSON.stringify({ m4, w4, ui4 }));
  // back to the defaults for what follows
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-maint-basis', 'shots');
  await page.fill('#set-maint-rate', '2');
  await page.press('#set-maint-rate', 'Enter');
  await page.waitForTimeout(300);
  await page.evaluate(async (port) => { await fetch(`http://127.0.0.1:${port}/mock/dial`, { method: 'POST', body: JSON.stringify({ extraHistory: [] }) }); }, MOCK_PORT);
  // ---- v0.22: Temperatures and power — the Shots panel, History's two folding sections, compare / analyze / export / delete
  await page.click('.view-tab[data-view="settings"]');
  await page.uncheck('#set-maintenance');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="machine"]');
  await page.waitForTimeout(300);
  const mach = await page.evaluate(() => ({ temps: !!document.querySelector('#view-machine #temps-panel'), pointer: !!document.querySelector('#view-machine [data-goto="shots"][data-open="temps"]'), maint: document.querySelector('#maint-panel').hidden && document.querySelector('#maint-reminder').hidden, keep: window.__pb.settings.heatKeep }));
  check('the Machine tab no longer holds the graphs and points to the Shots tab; the maintenance part can be switched off; keeping every brew is off by default', !mach.temps && mach.pointer && mach.maint && mach.keep === false, JSON.stringify(mach));
  await page.click('#view-machine [data-goto="shots"][data-open="temps"]');
  await page.waitForTimeout(300);
  check('the pointer opens the Shots tab', await page.isVisible('#view-shots #temps-panel'));
  // two more records, as two brews an hour apart would leave them
  const tp0 = await page.evaluate(async () => {
    const v = document.querySelector('script[src*="main.js"]').src.split('v=')[1];
    const { makeDemoThermalRows, buildRecord } = await import('./js/thermal.js?v=' + v);
    const { store, refreshThermalList, tp } = window.__pb;
    const before = tp.list.length;
    const t0 = Date.now() - 3 * 3600e3;
    for (const [seed, at, dur, target, coffee] of [[9, t0, 26, 93, 'Thermal A'], [5, t0 + 3600e3, 34, 94, 'Thermal B']]) {
      await store.putThermal(buildRecord({ rows: makeDemoThermalRows({ startedAt: at, durationSec: dur, targetC: target, seed, profile: 'Blooming Espresso' }), brew: { startWall: at, endWall: at + dur * 1000 }, id: `tp-e2e-${seed}`, info: { coffee, roaster: 'E2E roaster', profile: 'Blooming Espresso', machine: 'Mock' } }));
    }
    await refreshThermalList();
    return { before, after: tp.list.length };
  });
  await page.click('.view-tab[data-view="history"]');
  await page.waitForTimeout(200);
  const hist0 = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#view-history details.hist-section')].map((d) => `${d.dataset.hist}:${d.open}:${d.querySelector('h2').textContent.trim()}`), brewRows: document.querySelectorAll('#hist-rows tr').length, tools: document.querySelector('#hist-compare').checkVisibility() }));
  check('History has two folding sections: Brews (open) and Temperatures and power (folded)', hist0.sections.length === 2 && /^brews:true:Brews/.test(hist0.sections[0]) && new RegExp(`^thermal:false:Temperatures and power \\(${tp0.after}\\)$`).test(hist0.sections[1]) && hist0.brewRows >= 1 && hist0.tools, JSON.stringify(hist0));
  await page.click('#hist-brews-panel summary');
  await page.click('#hist-thermal-panel summary');
  await page.waitForTimeout(300);
  const hist1 = await page.evaluate(async () => ({ brewsOpen: document.querySelector('details[data-hist="brews"]').open, toolsHidden: !document.querySelector('#hist-compare').checkVisibility(), thermalOpen: document.querySelector('details[data-hist="thermal"]').open, rows: [...document.querySelectorAll('#tp-rows tr')].map((tr) => tr.dataset.id), saved: await window.__pb.store.getSetting('histOpen'), buttons: ['tp-compare', 'tp-analyze', 'tp-export', 'tp-delete-selected'].map((id) => `${document.querySelector('#' + id).textContent}:${document.querySelector('#' + id).disabled}`).join('|'), first: document.querySelector('#tp-rows tr[data-id="tp-e2e-5"]').textContent }));
  check('each section folds and unfolds, and the choice is remembered', !hist1.brewsOpen && hist1.toolsHidden && hist1.thermalOpen && hist1.saved.brews === false && hist1.saved.thermal === true, JSON.stringify(hist1.saved));
  check('the kept records are listed, newest brew first, with the four buttons waiting for a selection', hist1.rows.length === tp0.after && tp0.after === tp0.before + 2 && hist1.rows.indexOf('tp-e2e-5') < hist1.rows.indexOf('tp-e2e-9') && hist1.buttons === 'Compare selected:true|Analyze selected:true|Export selected:true|Delete selected:true' && /Thermal B.*Blooming Espresso.*94\.0 °C.*93\.6 °C.*-0\.4.*6 min 20 s.*no brew record/.test(hist1.first.replace(/\s+/g, ' ')), JSON.stringify(hist1));
  await page.click('#hist-brews-panel summary');
  await page.check('#tp-rows tr[data-id="tp-e2e-9"] input[type="checkbox"]');
  const one = await page.evaluate(() => ['tp-compare', 'tp-analyze', 'tp-export', 'tp-delete-selected'].map((id) => `${document.querySelector('#' + id).textContent}:${document.querySelector('#' + id).disabled}`).join('|'));
  check('one ticked record can be analysed, exported or deleted; comparing needs two', one === 'Compare selected (1):true|Analyze selected (1):false|Export selected (1):false|Delete selected (1):false', one);
  await page.check('#tp-rows tr[data-id="tp-e2e-5"] input[type="checkbox"]');
  await page.click('#tp-compare');
  await page.waitForTimeout(500);
  const cmp1 = await page.evaluate(() => {
    const { tpTempChart, tpPowerChart } = window.__pb;
    const x = tpTempChart.u.data[0];
    return { shown: !document.querySelector('#tp-compare-panel').hidden, count: document.querySelector('#tp-cmp-count').textContent, temp: tpTempChart.u.series.map((q) => q.label), power: tpPowerChart.u.series.length, min: x[0], max: x[x.length - 1], zero: x.includes(0), yAxis: tpTempChart.u.axes[1].label, pAxis: tpPowerChart.u.axes[1].label, legend: [...document.querySelectorAll('#tp-cmp-legend tbody tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ')), opts: [...document.querySelectorAll('#tp-cmp-temp option')].length + [...document.querySelectorAll('#tp-cmp-power option')].length };
  });
  check('Compare selected overlays the records lined up at the start of each brew: the same zero, a minute before to the end of the longest', cmp1.shown && cmp1.count === '(2)' && cmp1.temp.length === 3 && /Thermal A/.test(cmp1.temp[1]) && /Thermal B/.test(cmp1.temp[2]) && cmp1.power === 3 && cmp1.min === -60 && cmp1.max === 46 && cmp1.zero && /Status temperature/.test(cmp1.yAxis) && /Heater power \(%\)/.test(cmp1.pAxis) && cmp1.opts === 11, JSON.stringify({ ...cmp1, legend: undefined }));
  check('the comparison table gives each record its target, start and brew temperatures, heater and warm-up', cmp1.legend.length === 2 && /Thermal A · E2E roaster.*93\.0 °C.*93\.6 °C.*\+0\.6 °C.*6 min 20 s/.test(cmp1.legend[0]) && /Thermal B.*94\.0 °C.*-0\.4 °C/.test(cmp1.legend[1]), JSON.stringify(cmp1.legend));
  await page.selectOption('#tp-cmp-range', 'all');
  await page.selectOption('#tp-cmp-temp', 'ext2');
  await page.selectOption('#tp-cmp-power', 'motorPos');
  await page.waitForTimeout(300);
  const cmp2 = await page.evaluate(() => ({ min: window.__pb.tpTempChart.u.data[0][0], y: window.__pb.tpTempChart.u.axes[1].label, p: window.__pb.tpPowerChart.u.axes[1].label }));
  check('the span can take in the warm-up, and any probe or the piston can be compared', cmp2.min === -420 && /External 2/.test(cmp2.y) && /Piston position/.test(cmp2.p), JSON.stringify(cmp2));
  const viaWas = await page.evaluate(() => { const v = window.__pb.settings.exportsVia; window.__pb.settings.exportsVia = 'browser'; return v; });
  const cj = await dl('#tp-cmp-jpeg');
  check('the comparison downloads as one JPEG', cj.bytes > 20000 && /^temperatures-comparison-.*\.jpg$/.test(cj.name), `${cj.name} ${cj.bytes} B`);
  // analyze
  await page.click('#tp-analyze');
  await page.waitForTimeout(400);
  const an1 = await page.evaluate(() => ({ shown: !document.querySelector('#tp-analysis-panel').hidden, count: document.querySelector('#tp-an-count').textContent, cols: document.querySelectorAll('#tp-an-table thead th').length, rows: [...document.querySelectorAll('#tp-an-table tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent.trim()).join(' ')), marked: document.querySelectorAll('#tp-an-table td.lo').length + document.querySelectorAll('#tp-an-table td.hi').length, findings: [...document.querySelectorAll('#tp-an-findings li')].map((li) => li.textContent), ai: document.querySelector('#tp-an-ai').textContent, reportHidden: document.querySelector('#tp-an-report').hidden }));
  check('Analyze selected puts the numbers side by side, one column per record, lowest and highest marked', an1.shown && an1.count === '(2)' && an1.cols === 3 && an1.rows.some((r) => /^Target 93\.0 °C 94\.0 °C$/.test(r)) && an1.rows.some((r) => /^Start vs target \+0\.6 °C -0\.4 °C$/.test(r)) && an1.rows.some((r) => /^Warm-up 6 min 20 s 6 min 20 s$/.test(r)) && an1.rows.some((r) => /^Brew 26\.0 s 34\.0 s$/.test(r)) && an1.marked >= 6, JSON.stringify(an1.rows));
  check('…and says what stands out, record by record and between them', an1.findings.length >= 5 && an1.findings.some((f) => /Thermal A.*the brew started at 93\.6 °C, 0\.6 °C above the 93\.0 °C target/.test(f)) && an1.findings.some((f) => /^The brews have different targets \(93\.0 °C, 94\.0 °C\)/.test(f)) && an1.findings.some((f) => /^Start vs target: from -0\.4 °C .* to 0\.6 °C .* — 1\.0 °C apart\.$/.test(f)) && an1.findings.some((f) => /^Warm-up: the same in all 2 brews \(6 min 20 s\)\.$/.test(f)) && /^Ask OpenAI…$/.test(an1.ai) && an1.reportHidden, JSON.stringify(an1.findings));
  const ac = await dl('#tp-an-csv');
  const acText = readFileSync(ac.path, 'utf8').split('\n');
  check('the analysis table downloads as CSV, one row per record', /^temperatures-analysis-.*\.csv$/.test(ac.name) && acText.length >= 3 && /^brew_started_iso,saved_iso,profile,coffee,roaster,machine,shot_id,target_c,start_status_c,start_vs_target_c,/.test(acText[0]) && /,Blooming Espresso,Thermal A,E2E roaster,Mock,,93,93\.6,0\.6\d?,/.test(acText[1]), acText.slice(0, 2).join(' / '));
  await page.click('#tp-an-ai');
  await page.waitForFunction(() => !window.__pb.tp.an.running && window.__pb.tp.an.markdown.length > 50, null, { timeout: 20000 });
  const ai1 = await page.evaluate(async (port) => { const last = (await (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json()).lastAiRequest; return { model: last.model, sys: /temperature and power logs from a Meticulous/.test(last.system), user: last.user.slice(0, 200), tables: /Before the brew \(every 30 s\)/.test(last.user) && /During the brew \(every 2 s\)/.test(last.user) && /## Record 2: .*Thermal B/.test(last.user), chars: last.user.length, report: !document.querySelector('#tp-an-report').hidden && document.querySelector('#tp-an-report').textContent.length > 50, status: document.querySelector('#tp-an-status').textContent, stopHidden: document.querySelector('#tp-an-stop').hidden }; }, MOCK_PORT);
  check('Ask the AI… sends the numbers and coarse readings of the selected records — nothing else — and shows the answer', ai1.model === 'mock-gpt-2' && ai1.sys && ai1.tables && ai1.chars < 14000 && /^# Temperatures and power/.test(ai1.user) && ai1.report && /^OpenAI · mock-gpt-2/.test(ai1.status) && ai1.stopHidden, JSON.stringify({ ...ai1, user: ai1.user.slice(0, 80) }));
  // export
  const tz = await dl('#tp-export');
  await page.waitForFunction(() => /2 records exported/.test(document.querySelector('#tp-progress').textContent), null, { timeout: 30000 });
  const tzNames = await page.evaluate(async (bytes) => {
    const v = document.querySelector('script[src*="main.js"]').src.split('v=')[1];
    const { unzipSync } = await import('./vendor/fflate.esm.js');
    const files = unzipSync(new Uint8Array(bytes));
    const csvName = Object.keys(files).find((n) => /readings\.csv$/.test(n));
    return { names: Object.keys(files).sort(), sizes: Object.fromEntries(Object.entries(files).map(([n, b]) => [n, b.length])), head: new TextDecoder().decode(files[csvName]).split('\n')[0], back: !document.querySelector('#view-history').hidden, v };
  }, [...readFileSync(tz.path)]).catch((e) => ({ error: String(e) }));
  check('Export selected downloads a zip: a summary, and per record its readings, the record and its graphs', /^portal-met-bridge-temperatures-2-records-.*\.zip$/.test(tz.name) && !tzNames.error && tzNames.names.length === 8 && tzNames.names.includes('temperatures-summary.csv') && tzNames.names.includes('README.txt') && tzNames.names.filter((n) => /^temperatures-.*-blooming-espresso(-2)?\/(readings\.csv|record\.json|graphs\.jpg)$/.test(n)).length === 6 && Object.entries(tzNames.sizes).filter(([n]) => /graphs\.jpg$/.test(n)).every(([, b]) => b > 20000) && /^time_iso,t_from_brew_start_s,brewing,status_temp_c,target_c,/.test(tzNames.head) && tzNames.back, JSON.stringify(tzNames).slice(0, 600));
  check('none of it was written to the data folder: these go through the browser', !onDisk().some((f) => /temperatures-/.test(f)));
  await page.evaluate((v) => { window.__pb.settings.exportsVia = v; }, viaWas);
  // open a record from History: its graphs on the Shots tab
  await page.click('#tp-rows tr[data-id="tp-e2e-9"] button[data-act="open"]');
  await page.waitForTimeout(500);
  const opened9 = await page.evaluate(() => { const { tp, machinePanel } = window.__pb; return { shots: !document.querySelector('#view-shots').hidden, mode: tp.mode, id: tp.record?.id, drawn: machinePanel.tempChart.data[0].length, n: tp.record?.n, first: machinePanel.tempChart.data[0][0], marks: machinePanel.marks, note: document.querySelector('#temps-note').textContent, save: document.querySelector('#tp-save').textContent, info: document.querySelector('#heat-brew-info').textContent }; });
  check('Open shows a kept record on the Shots tab: its warm-up, the brew shaded, its numbers in a line', opened9.shots && opened9.mode === 'brew' && opened9.id === 'tp-e2e-9' && opened9.drawn === opened9.n && opened9.first === -420 && opened9.marks.to === 26 && /Thermal A · Blooming Espresso — kept in History$/.test(opened9.note) && opened9.save === 'Saved ✓' && /^Brew started at 93\.6 °C \(target 93\.0 °C, \+0\.6 °C\) · in the brew .* · heater \d+ % · warm-up 6 min 20 s$/.test(opened9.info), JSON.stringify(opened9));
  const hj = await dl('#heat-save-jpeg');
  check('the shown record downloads as a JPEG', hj.bytes > 20000 && /^temperatures-.*-blooming-espresso\.jpg$/.test(hj.name), `${hj.name} ${hj.bytes} B`);
  const hp = await dl('#heat-save-pdf');
  const hpText = readFileSync(hp.path, 'latin1');
  check('…as a PDF with the brew it belongs to', hp.bytes > 20000 && /^%PDF/.test(hpText) && /^temperatures-.*\.pdf$/.test(hp.name), `${hp.name} ${hp.bytes} B`);
  const hc = await dl('#heat-save-csv');
  const hcText = readFileSync(hc.path, 'utf8').split('\n');
  check('…and its data as CSV: one row per reading, time from the brew start, the stage beside it', hcText[0].trim() === 'time_iso,t_from_brew_start_s,brewing,status_temp_c,target_c,external_1_c,external_2_c,bar_up_c,bar_mid_c,bar_down_c,tube_c,motor_c,heater_power_pct,motor_power_pct,piston_position,ready,state,stage' && hcText.length === opened9.n + 1 + (hcText[hcText.length - 1] === '' ? 1 : 0) && /^[^,]+,-420,no,\d+\.\d+,93,.*,no,heating,heating\s*$/.test(hcText[1]) && hcText.some((l) => /^[^,]+,0,yes,.*,brewing,Bloom\s*$/.test(l)), `${hcText.length} lines · ${hcText[1]}`);
  // back to live: the machine now, a longer span, and Save to History for what is on screen
  await page.click('#tp-live');
  await page.selectOption('#tp-window', '900');
  await page.waitForTimeout(1200);
  const live2 = await page.evaluate(async () => { const { tp, machinePanel, store } = window.__pb; const x = machinePanel.tempChart.data[0]; return { mode: tp.mode, view: machinePanel.view.mode, window: machinePanel.windowSec, saved: await store.getSetting('tpWindow'), note: document.querySelector('#temps-note').textContent, n: x.length, span: x[x.length - 1] - x[0], save: document.querySelector('#tp-save').textContent, saveOff: document.querySelector('#tp-save').disabled, info: document.querySelector('#heat-brew-info').textContent, brewBtn: document.querySelector('#tp-brew').disabled, tiles: document.querySelector('#ms-boiler').textContent }; });
  check('Live shows the machine now — the span can be 5, 15 or 30 minutes and is remembered — with the loaded profile and the ready-to-brew state', live2.mode === 'live' && live2.view === 'live' && live2.window === 900 && live2.saved === 900 && /^Live: the last 15 minutes$/.test(live2.note) && live2.n > 300 && live2.span > 60 && live2.save === 'Save to History' && !live2.saveOff && /^Blooming Espresso · .*target 92\.0 °C/.test(live2.info) && !/target.*target/.test(live2.info) && !live2.brewBtn && /^\d+\.\d/.test(live2.tiles), JSON.stringify(live2));
  const nBefore = await page.evaluate(() => window.__pb.tp.list.length);
  await page.click('#tp-save');
  await page.waitForFunction((n) => window.__pb.tp.list.length === n + 1, nBefore, { timeout: 5000 });
  const liveKept = await page.evaluate(() => { const r = window.__pb.tp.list[0]; return { id: r.id, span: r.summary.spanSec, n: r.n, brew: r.brewSec, shot: r.shotId, profile: r.profile, target: r.targetC, sorted: window.__pb.tp.list.every((x, i, a) => i === 0 || a[i - 1].at >= x.at) }; });
  check('Save to History in Live keeps what is on screen as a record of its own', liveKept.span > 60 && liveKept.span <= 901 && liveKept.n > 60 && /^tp-\d+-\d+$/.test(liveKept.id) && liveKept.profile === 'Blooming Espresso' && (liveKept.target === 92 || liveKept.target === 93) && liveKept.sorted, JSON.stringify(liveKept));
  await page.selectOption('#tp-window', '300');
  await page.click('#tp-brew');
  await page.waitForTimeout(200);
  check('"This brew" returns to the record that was shown', (await page.evaluate(() => `${window.__pb.tp.mode}:${window.__pb.tp.record?.id}:${window.__pb.machinePanel.view.mode}`)) === 'brew:tp-e2e-9:record');
  // a backup carries the records; restoring brings them back cleaned
  const tpBackup = await page.evaluate(async () => { const { store, refreshThermalList, tp } = window.__pb; const b = await store.exportAll(); const n = b.thermal.length; await store.deleteThermal('tp-e2e-5'); b.thermal.find((r) => r.id === 'tp-e2e-5').note = { evil: 1 }; b.thermal.push({ id: 'junk', cols: { t: 'x' } }); await store.importAll(JSON.parse(JSON.stringify(b))); await refreshThermalList(); const back = await store.getThermal('tp-e2e-5'); return { n, list: tp.list.length, coffee: back?.coffee, note: back?.note, readings: back?.n, summary: back?.summary?.targetC, junk: !!(await store.getThermal('junk')) }; });
  check('a backup carries the kept records; a restore brings them back, checked field by field', tpBackup.n === nBefore + 1 && tpBackup.list === tpBackup.n && tpBackup.coffee === 'Thermal B' && tpBackup.note === '' && tpBackup.readings > 400 && tpBackup.summary === 94 && !tpBackup.junk, JSON.stringify(tpBackup));
  // delete: one from its row, the rest of the test's records with Delete selected — the brews stay
  await page.click('.view-tab[data-view="history"]');
  await page.waitForTimeout(200);
  const shotsBefore = await page.evaluate(() => window.__pb.state.shots.length);
  await page.click(`#tp-rows tr[data-id="${liveKept.id}"] button[data-act="delete"]`);
  await page.waitForSelector('#confirm-dialog[open]');
  const tpDelText = await page.evaluate(() => `${document.querySelector('#confirm-title').textContent} | ${document.querySelector('#confirm-body').textContent} | ${document.querySelector('#confirm-go').textContent}`);
  await page.click('#confirm-cancel');
  await page.waitForTimeout(150);
  check('Delete asks first, says the brew itself stays, and Cancel keeps the record', /^Delete these temperatures and power\? \| .*The brew itself stays under Brews.* \| Delete record$/.test(tpDelText) && (await page.evaluate(() => window.__pb.tp.list.length)) === nBefore + 1, tpDelText);
  await page.click(`#tp-rows tr[data-id="${liveKept.id}"] button[data-act="delete"]`);
  await page.click('#confirm-go');
  await page.waitForFunction((n) => window.__pb.tp.list.length === n, nBefore, { timeout: 5000 });
  await page.fill('#tp-search', 'thermal');
  await page.waitForTimeout(150);
  const found = await page.evaluate(() => ({ rows: [...document.querySelectorAll('#tp-rows tr')].map((tr) => tr.dataset.id).sort().join(','), count: document.querySelector('#tp-count').textContent }));
  check('the list can be searched by coffee, roaster, profile or note', found.rows === 'tp-e2e-5,tp-e2e-9' && new RegExp(`^\\(2 of ${nBefore}\\)$`).test(found.count), JSON.stringify(found));
  await page.check('#tp-select-all');
  check('"select all" ticks what is shown', /^Delete selected \(2\)$/.test(await page.textContent('#tp-delete-selected')));
  await page.click('#tp-delete-selected');
  await page.waitForSelector('#confirm-dialog[open]');
  await page.click('#confirm-go');
  await page.waitForFunction((n) => window.__pb.tp.list.length === n - 2, nBefore, { timeout: 5000 });
  await page.fill('#tp-search', '');
  await page.waitForTimeout(200);
  const afterDel = await page.evaluate(async () => ({ list: window.__pb.tp.list.length, stored: (await window.__pb.store.listThermal()).length, shots: window.__pb.state.shots.length, cmp: document.querySelector('#tp-compare-panel').hidden, an: document.querySelector('#tp-analysis-panel').hidden, mode: window.__pb.tp.mode, buttons: document.querySelector('#tp-delete-selected').textContent + ':' + document.querySelector('#tp-delete-selected').disabled }));
  check('Delete selected removes the ticked records from the database and closes their comparison and analysis; the brews are untouched', afterDel.list === nBefore - 2 && afterDel.stored === afterDel.list && afterDel.shots === shotsBefore && afterDel.cmp && afterDel.an && afterDel.buttons === 'Delete selected:true', JSON.stringify(afterDel));
  // Settings → Heating: keep every brew's temperatures and power
  await page.click('.view-tab[data-view="settings"]');
  await page.check('#set-maintenance');
  await page.check('#set-heat-keep');
  await page.waitForTimeout(200);
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#tp-live');
  await page.waitForTimeout(200);
  check('Settings → Heating can keep every brew\'s temperatures and power; the panel says so', (await page.evaluate(() => window.__pb.settings.heatKeep)) === true && /every brew is kept in History$/.test(await page.textContent('#temps-note')), await page.textContent('#temps-note'));
  await page.click('.view-tab[data-view="settings"]');
  await page.uncheck('#set-heat-keep');
  await page.evaluate(() => { for (const d of document.querySelectorAll('#view-history details.hist-section')) d.open = d.dataset.hist === 'brews'; });
  await page.click('.view-tab[data-view="shots"]');

  // ---- v0.21: Settings → Refractometer — the calibration that follows a brew, the procedure, the history
  await page.evaluate(async () => {
    const { makeDemoShot } = await import('./js/demo.js?v=' + document.querySelector('script[src*="main.js"]').src.split('v=')[1]);
    await window.__pb.store.putShot({ ...makeDemoShot({ seed: 31 }), id: 'refcal-shot', source: 'live', startedAt: Date.now() - 50000, profileName: 'Blooming Espresso (demo)', context: { beanName: 'Refcal coffee', roaster: 'E2E roaster', doseG: 18, grindSize: '420 µm' } });
    await window.__pb.refreshShotList();
  });
  await page.click('.view-tab[data-view="settings"]');
  await page.waitForTimeout(400);
  const ref0 = await page.evaluate(() => ({ heads: [...document.querySelectorAll('details[data-section="refractometer"] h3')].map((h) => h.textContent).join('|'), guide: [...document.querySelectorAll('#ref-guide > li > b')].map((b) => b.textContent).join('|'), detail: document.querySelector('details[data-section="refractometer"]').textContent, state: document.querySelector('#refcal-state').textContent, level: document.querySelector('#refcal-state').dataset.level, start: document.querySelector('#refcal-start').disabled, label: document.querySelector('#refcal-start').textContent, model: document.querySelector('#set-ref-model').value, history: [...document.querySelectorAll('#ref-history-rows tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ')), cand: window.__pb.refCandidate().state }));
  check('Settings → Refractometer has Portal calibration, Detail and History; Detail gives the DiFluid R2 Extract\'s procedure and says it takes place after a brew', ref0.heads === 'Portal calibration|Detail|History' && ref0.guide === 'Pull the shot with the Portal connected.|Zero the R2 Extract.|Take the coffee sample.|Calibrate the Portal\'s readings.' && /The whole process takes place after a brew/.test(ref0.detail) && /DiFluid R2 Extract: range 0–30 % TDS · accuracy ±0\.03 %/.test(ref0.detail) && /until the screen says Zeroing/.test(ref0.detail) && /Stir the cup thoroughly/.test(ref0.detail) && ref0.model === 'r2extract', JSON.stringify({ heads: ref0.heads, guide: ref0.guide }));
  check('a brew that has just taken place can be calibrated with; the earlier typed reading is in the history', ref0.cand === 'ready' && /^Ready: .*Refcal coffee.*mean EC\/g \d\.\d{3}, Portal coverage \d+ %\. \d+ min left to start\./.test(ref0.state) && ref0.level === 'ok' && !ref0.start && ref0.label === 'Calibrate with the last brew…' && ref0.history.length === 1 && /E2E coffee \(edited\).*\d\.\d\d %.*typedOpen Edit Delete$/.test(ref0.history[0].trim()), JSON.stringify({ state: ref0.state, history: ref0.history }));
  await page.click('#refcal-start');
  await page.waitForSelector('#refcal-dialog[open]');
  const rcStep = () => page.evaluate(() => ({ step: [...document.querySelectorAll('#refcal-dialog .rc-step')].find((el) => !el.hidden)?.dataset.step, steps: document.querySelector('#rc-steps').textContent, next: document.querySelector('#rc-next').textContent, back: document.querySelector('#rc-back').disabled, error: document.querySelector('#rc-error').textContent }));
  const rc1 = await rcStep();
  const rcBrew = await page.textContent('#rc-brew');
  check('the calibration opens on the brew: what was brewed and what the Portal measured', rc1.step === 'brew' && /^Step 1 of 4/.test(rc1.steps) && rc1.back && /Refcal coffee/.test(rcBrew) && /18\.0 g → 38\.0 g|18\.0 g → 40\.0 g/.test(rcBrew) && /mean EC\/g \d\.\d{3}/.test(rcBrew), `${JSON.stringify(rc1)} ${rcBrew}`);
  await page.click('#rc-next');
  await page.click('#rc-next');
  const rc2 = await rcStep();
  check('step 2 zeroes the R2 Extract — the brewing water by default — and does not move on until that is confirmed', rc2.step === 'zero' && /Zero the refractometer and tick the box/.test(rc2.error) && /hold the second press until the screen says Zeroing/.test(await page.textContent('#rc-points-zero')) && (await page.inputValue('#rc-zero-with')) === 'brewing' && /what the coffee alone added/.test(await page.textContent('#rc-zero-hint')) && /R2 Extract is zeroed: its screen read 0\.00 %/.test(await page.textContent('#rc-zeroed-label')) && !(await page.isVisible('#rc-water')), JSON.stringify(rc2));
  await page.selectOption('#rc-zero-with', 'distilled');
  check('a distilled-water zero says the brewing water\'s own reading will be subtracted', /brewing water's own reading, which is subtracted/.test(await page.textContent('#rc-zero-hint')));
  await page.check('#rc-zeroed');
  await page.click('#rc-next');
  await page.click('#rc-next');
  const rc3 = await rcStep();
  check('step 3 takes the coffee sample and needs a reading', rc3.step === 'sample' && /Enter at least one reading/.test(rc3.error) && /Stir the cup thoroughly/.test(await page.textContent('#rc-points-sample')), JSON.stringify(rc3));
  await page.fill('#rc-tds1', '9.20');
  await page.fill('#rc-tds2', '9.24');
  await page.fill('#rc-tds3', '9.22');
  check('several readings are averaged and their agreement is shown', /^TDS 9\.22 % — the mean of 3 readings, 0\.04 apart\.$/.test(await page.textContent('#rc-mean')), await page.textContent('#rc-mean'));
  await page.fill('#rc-tds3', '9.60');
  check('readings that disagree are called out', /0\.40 apart \(more than 0\.1\)/.test(await page.textContent('#rc-mean')) && (await page.getAttribute('#rc-mean', 'data-level')) === 'warn');
  await page.fill('#rc-tds3', '9.22');
  await page.fill('#rc-water', '0.02');
  check('after a distilled-water zero the brewing water\'s own reading comes off the coffee\'s', (await page.isVisible('#rc-water')) && /the mean of 3 readings, 0\.04 apart\. Less 0\.02 for the brewing water: 9\.20 % from the coffee\.$/.test(await page.textContent('#rc-mean')), await page.textContent('#rc-mean'));
  await page.fill('#rc-bev', '39.5');
  await page.check('#rc-filtered');
  await page.click('#rc-next');
  const rc4 = await rcStep();
  const rcResult = await page.textContent('#rc-result');
  const rcImpact = await page.textContent('#rc-impact');
  check('step 4 pairs the reading with the Portal\'s conductivity: TDS, yield, this brew\'s ratio and the coffee\'s new calibration', rc4.step === 'calibrate' && rc4.next === 'Save calibration' && /TDS9\.20 % — mean of 9\.20, 9\.24, 9\.22, less 0\.02 for the brewing water/.test(rcResult) && /Beverage39\.5 g \(weighed by hand\)/.test(rcResult) && /Extraction yield20\.2 % at 18\.0 g in/.test(rcResult) && /TDS ÷ EC\d+\.\d{3} % TDS per mS\/cm/.test(rcResult) && /DiFluid R2 Extract · zeroed with distilled or deionised water · filtered sample/.test(rcResult) && /^Refcal coffee: k = \d+\.\d{3} % TDS per mS\/cm from 1 paired brew \(the first reading\) — preliminary\.$/.test(rcImpact), `${rcResult} | ${rcImpact}`);
  await page.fill('#rc-note', 'E2E refractometer <b>note</b>');
  await page.click('#rc-next');
  await page.waitForFunction(() => !document.querySelector('#refcal-dialog').open, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const ref1 = await page.evaluate(async () => { const s = await window.__pb.store.getShot('refcal-shot'); return { r: s.refractometer, bev: s.beverageG, first: document.querySelector('#ref-history-rows tr').textContent.replace(/\s+/g, ' '), firstId: document.querySelector('#ref-history-rows tr').dataset.id, rows: document.querySelectorAll('#ref-history-rows tr').length, coffees: [...document.querySelectorAll('#refcal-coffees-rows tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ')), injected: document.querySelectorAll('#ref-history-rows b').length, state: document.querySelector('#refcal-state').textContent, label: document.querySelector('#refcal-start').textContent, note: document.querySelector('#set-ref-note').textContent }; });
  check('Save stores the reading on the brew with what was recorded: the coffee\'s TDS, the three readings, the refractometer, the zeroing, the water subtracted, the filter, the Portal\'s EC', ref1.r.tdsPct === 9.2 && ref1.r.waterTdsPct === 0.02 && ref1.r.device === 'DiFluid R2 Extract' && ref1.r.method === 'guided' && ref1.r.tds1 === 9.2 && ref1.r.tds2 === 9.24 && ref1.r.tds3 === 9.22 && ref1.r.zeroWith === 'distilled' && ref1.r.zeroedAt > 0 && ref1.r.filtered === true && ref1.r.meanEcPerG > 0 && Math.abs(ref1.r.eyPct - (9.2 * 39.5) / 18) < 1e-9 && ref1.bev === 39.5 && ref1.r.note === 'E2E refractometer <b>note</b>', JSON.stringify(ref1.r));
  check('the history lists it first with the date, the brew and how it was calibrated; the note is shown as text', ref1.rows === 2 && ref1.firstId === 'refcal-shot' && /Refcal coffee.*9\.20 %mean of 3 · spread 0\.04.*18\.0 → 39\.5 g.*20\.2 %.*guided calibration · DiFluid R2 Extract · zeroed with distilled water · less 0\.02 for the water · filtered sample.*E2E refractometer <b>note<\/b>/.test(ref1.first) && ref1.injected === 0, ref1.first);
  check('each coffee\'s calibration is listed, and the state line says the brew now has a reading', ref1.coffees.some((c) => /^Refcal coffee1\d+\.\d{3}–.*preliminary/.test(c.trim())) && /already has a reading \(9\.20 % TDS\); calibrating again replaces it/.test(ref1.state) && ref1.label === 'Calibrate again with the last brew…' && /^2 readings · 2 coffees calibrated$/.test(ref1.note), JSON.stringify({ coffees: ref1.coffees, state: ref1.state, note: ref1.note }));
  await page.click('#ref-history-rows tr[data-id="refcal-shot"] button[data-act="edit"]');
  await page.waitForSelector('#refedit-dialog[open]');
  const reForm = await page.evaluate(() => ({ tds: document.querySelector('#re-tds').value, bev: document.querySelector('#re-bev').value, zero: document.querySelector('#re-zero-with').value, filtered: document.querySelector('#re-filtered').checked, note: document.querySelector('#re-note').value, sub: document.querySelector('#re-sub').textContent }));
  check('Edit opens the reading with what was recorded', reForm.tds === '9.2' && reForm.bev === '39.5' && reForm.zero === 'distilled' && reForm.filtered && reForm.note === 'E2E refractometer <b>note</b>' && /from a guided calibration, mean of 9\.20, 9\.24, 9\.22/.test(reForm.sub), JSON.stringify(reForm));
  await page.fill('#re-tds', '45');
  await page.click('#re-save');
  check('a reading that cannot be a TDS is refused', /between 0 and 30/.test(await page.textContent('#re-error')) && (await page.evaluate(() => document.querySelector('#refedit-dialog').open)));
  await page.fill('#re-tds', '9.30');
  await page.fill('#re-note', 'corrected');
  await page.click('#re-save');
  await page.waitForFunction(() => !document.querySelector('#refedit-dialog').open, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const ref2 = await page.evaluate(async () => { const s = await window.__pb.store.getShot('refcal-shot'); return { r: s.refractometer, row: document.querySelector('#ref-history-rows tr[data-id="refcal-shot"]').textContent.replace(/\s+/g, ' ') }; });
  check('an edited reading is saved: the new TDS and note, the zeroing kept, the single readings dropped because they no longer add up', ref2.r.tdsPct === 9.3 && ref2.r.note === 'corrected' && ref2.r.zeroWith === 'distilled' && ref2.r.filtered === true && ref2.r.method === 'guided' && ref2.r.device === 'DiFluid R2 Extract' && !('tds1' in ref2.r) && !('waterTdsPct' in ref2.r) && Math.abs(ref2.r.eyPct - (9.3 * 39.5) / 18) < 1e-9 && /9\.30 %/.test(ref2.row) && !/mean of 3/.test(ref2.row) && /corrected/.test(ref2.row), JSON.stringify(ref2));
  await page.click('#ref-history-rows tr[data-id="refcal-shot"] button[data-act="delete"]');
  await page.waitForSelector('#confirm-dialog[open]');
  const delText = await page.textContent('#confirm-body');
  await page.click('#confirm-go');
  await page.waitForFunction(() => document.querySelectorAll('#ref-history-rows tr').length === 1, null, { timeout: 5000 });
  const ref3 = await page.evaluate(async () => { const s = await window.__pb.store.getShot('refcal-shot'); return { shot: !!s, reading: 'refractometer' in s, coffees: [...document.querySelectorAll('#refcal-coffees-rows tr')].map((tr) => tr.textContent).join('|'), label: document.querySelector('#refcal-start').textContent }; });
  check('Delete removes the reading from the brew and from the coffee\'s calibration; the brew stays', /9\.30 % TDS for .*Refcal coffee.*The brew itself stays/.test(delText) && ref3.shot && !ref3.reading && !/Refcal coffee/.test(ref3.coffees) && ref3.label === 'Calibrate with the last brew…', JSON.stringify(ref3));
  await page.evaluate(async () => { await window.__pb.store.deleteShot('refcal-shot'); await window.__pb.refreshShotList(); });
  await page.click('.view-tab[data-view="shots"]');

  // ---- v0.24: a machine that asks for authorization — pairing at the machine or with a code, the token on every call
  const authUi = () => page.evaluate(() => ({ status: document.querySelector('#machine-auth-status').textContent, level: document.querySelector('#machine-auth-status').dataset.level, rail: !document.querySelector('#machine-auth-rail').hidden, pair: `${document.querySelector('#machine-pair').textContent}:${document.querySelector('#machine-pair').disabled}`, grant: document.querySelector('#machine-grant').disabled, unpair: document.querySelector('#machine-unpair').disabled, link: document.querySelector('#meticulous-detail').textContent, connected: !!window.__pb.meticulous?.connected, via: window.__pb.meticulous?.via || null, hint: document.querySelector('#meticulous-hint').textContent, access: window.__pb.machineAccess, tokens: Object.keys(window.__pb.machineTokens), dialog: document.querySelector('#pair-dialog').open }));
  const mockDial = () => page.evaluate(async (port) => (await fetch(`http://127.0.0.1:${port}/mock/dial`)).json(), MOCK_PORT);
  if (!(await page.evaluate(() => window.__pb.meticulous?.connected))) {
    await page.click('#meticulous-connect');
    await page.waitForFunction(() => window.__pb.meticulous?.connected, null, { timeout: 8000 });
  }
  await page.waitForFunction(() => window.__pb.machineAccess, null, { timeout: 5000 });
  const auth0 = await authUi();
  check('a machine that does not ask for authorization connects as before; Settings says so, and no token is sent', auth0.connected && auth0.access.supported && auth0.access.admitted && auth0.access.required === false && auth0.level === 'ok' && /^The machine does not ask for authorization: any device on the network may use it\./.test(auth0.status) && !auth0.rail && auth0.pair === 'Pair with the machine…:false' && auth0.grant && auth0.unpair && auth0.tokens.length === 0 && (await mockDial()).lastSocketToken === false, JSON.stringify(auth0));
  // authorization is switched on at the machine: the next request is refused, and the app says what to do
  await dialCfg({ requireAuth: true, authDecision: 'deny', authDelayMs: 300 });
  await page.evaluate(() => window.__pb.machinePanel.refreshStats());
  await page.waitForFunction(() => !document.querySelector('#machine-auth-rail').hidden, null, { timeout: 8000 });
  const auth1 = await authUi();
  check('when the machine starts asking for authorization the app stops, says so in the rail and in Settings, and offers to pair', !auth1.connected && auth1.link === 'needs pairing' && auth1.rail && auth1.level === 'bad' && auth1.status === 'The machine asks for authorization, and this app is not paired with it yet.' && /no longer accepts this app's pairing|asks for authorization/.test(auth1.hint) && auth1.access.admitted === false && !auth1.dialog, JSON.stringify(auth1));
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#meticulous-test');
  await page.waitForFunction(() => /asks for authorization|No answer/.test(document.querySelector('#meticulous-test-result').textContent), null, { timeout: 8000 });
  check('Test connection tells an unpaired app from an unreachable machine', /^The machine answered in \d+ ms — MeticulousMock · firmware [^ ]+ — and asks for authorization: this app is not paired with it yet; pair below/.test(await page.textContent('#meticulous-test-result')), (await page.textContent('#meticulous-test-result')).trim());
  // Connect (a click) opens the pairing window; the person at the machine says no
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#meticulous-connect');
  await page.waitForSelector('#pair-dialog[open]', { timeout: 8000 });
  const dlg0 = await page.evaluate(() => ({ sub: document.querySelector('#pair-sub').textContent, name: document.querySelector('#pair-name').value, code: document.querySelector('#pair-code').value }));
  check('Connect opens the pairing window with the machine\'s address and a name for this app', /^Machine at (127\.0\.0\.1|localhost):\d+\./.test(dlg0.sub) && /^portal-met-bridge \(Chrome on [A-Za-z]+\)$/.test(dlg0.name) && dlg0.code === '', JSON.stringify(dlg0));
  await page.click('#pair-ask');
  await page.waitForFunction(() => document.querySelector('#pair-error').textContent.length > 0, null, { timeout: 10000 });
  const denied = await page.evaluate(() => ({ err: document.querySelector('#pair-error').textContent, open: document.querySelector('#pair-dialog').open, askOff: document.querySelector('#pair-ask').disabled, tokens: Object.keys(window.__pb.machineTokens).length }));
  check('Deny on the machine: the window says so, stays open for another try, and nothing is kept', denied.err === 'Access was denied on the machine.' && denied.open && !denied.askOff && denied.tokens === 0 && /^portal-met-bridge \(Chrome on/.test((await mockDial()).lastAuthRequest.name), JSON.stringify(denied));
  // …then Allow
  await dialCfg({ authDecision: 'approve', authDelayMs: 1300 });
  await page.fill('#pair-name', 'E2E laptop');
  await page.click('#pair-ask');
  await page.waitForFunction(() => /press Allow/.test(document.querySelector('#pair-ask-status').textContent), null, { timeout: 5000 });
  const waiting = await page.evaluate(() => ({ status: document.querySelector('#pair-ask-status').textContent, askOff: document.querySelector('#pair-ask').disabled, cancel: document.querySelector('#pair-cancel').textContent }));
  check('while the machine waits for an answer the window counts down and offers to stop waiting', /^Now press Allow on the machine's dial — \d+ s left$/.test(waiting.status) && waiting.askOff && waiting.cancel === 'Stop waiting', JSON.stringify(waiting));
  await page.waitForFunction(() => window.__pb.meticulous?.connected && window.__pb.meticulous.lastStatus && !document.querySelector('#pair-dialog').open, null, { timeout: 15000 });
  await page.evaluate(() => window.__pb.machinePanel.refreshStats());
  await page.waitForTimeout(300);
  const auth2 = await authUi();
  const paired = await page.evaluate(async () => {
    const { machineTokens, store, log, meticulous } = window.__pb;
    const [origin, entry] = Object.entries(machineTokens)[0];
    const doc = JSON.stringify(await store.exportAll());
    return { origin, name: entry.deviceName, id: entry.deviceId, tokenLen: entry.token.length, clientHasToken: meticulous.token === entry.token, inBackup: doc.includes(entry.token), inLog: log.ring.some((e) => JSON.stringify(e).includes(entry.token)), stored: Object.keys((await store.getSetting('machineTokens')) || {}).length, toast: document.querySelector('#toast').textContent };
  });
  const md2 = await mockDial();
  check('Allow on the machine: the app gets its token, keeps it for this machine\'s address and connects', auth2.connected && !auth2.dialog && !auth2.rail && paired.name === 'E2E laptop' && /^dev_/.test(paired.id) && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(paired.origin) && paired.tokenLen > 20 && paired.clientHasToken && paired.stored === 1 && md2.lastPairedDevice.name === 'E2E laptop' && /Paired with the machine as “E2E laptop”/.test(paired.toast), JSON.stringify({ auth2: { ...auth2, access: undefined }, paired }));
  check('the token goes out with the live stream and with every request', md2.lastSocketToken === true && md2.lastApiAuthorized === true && md2.authTokenCount === 1 && /Blooming Espresso/.test(await page.textContent('#mc-stats')), JSON.stringify({ sock: md2.lastSocketToken, api: md2.lastApiAuthorized }));
  check('the token stays in this browser: it is in no backup and in no log line', !paired.inBackup && !paired.inLog);
  check('Settings shows the pairing and can make a code for another device', auth2.level === 'ok' && /^The machine asks for authorization, and this app is paired as “E2E laptop” since /.test(auth2.status) && auth2.pair === 'Pair again…:false' && !auth2.grant && !auth2.unpair, JSON.stringify({ status: auth2.status, pair: auth2.pair }));
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#machine-grant');
  await page.waitForFunction(() => /Code for another device|machine/i.test(document.querySelector('#machine-grant-result').textContent) && !/Asking/.test(document.querySelector('#machine-grant-result').textContent), null, { timeout: 5000 });
  check('"Code for another device…" shows a one-time code from the machine', /^Code for another device: [0-9A-Z]{4}-[0-9A-Z]{4} — valid for 10 minutes, once\./.test(await page.textContent('#machine-grant-result')), await page.textContent('#machine-grant-result'));
  // a later connection (a page load, say) uses the kept token without asking anyone
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#meticulous-disconnect');
  await page.evaluate(() => window.__pb.connectMeticulous());
  await page.waitForFunction(() => window.__pb.meticulous?.connected, null, { timeout: 8000 });
  check('once paired, connecting again needs no one at the machine', !(await page.evaluate(() => document.querySelector('#pair-dialog').open)) && (await mockDial()).lastSocketToken === true);
  // through this app's server the token travels under its own header and reaches the machine as Authorization
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-machine-via', 'server');
  await page.waitForFunction(() => window.__pb.meticulous?.via === 'server' && window.__pb.meticulous.connected, null, { timeout: 10000 });
  await dialCfg({}); // (no change: read the dial after the next request)
  await page.evaluate(() => window.__pb.machinePanel.refreshStats());
  await page.waitForTimeout(300);
  const viaProxy = await mockDial();
  check('through the server\'s proxy the machine still gets the token (and the page\'s own Authorization header is not what carries it)', viaProxy.lastApiAuthorized === true && viaProxy.lastSocketToken === true && (await page.evaluate(async () => (await fetch(`machine/${window.__pb.settings.meticulousHost}/api/v1/history/stats`, { headers: { Authorization: `Bearer ${Object.values(window.__pb.machineTokens)[0].token}` } })).status)) === 401, JSON.stringify({ api: viaProxy.lastApiAuthorized }));
  await page.selectOption('#set-machine-via', 'auto');
  await page.waitForFunction(() => window.__pb.meticulous?.via === 'direct' && window.__pb.meticulous.connected, null, { timeout: 10000 });
  // every device is signed out on the machine: the kept token stops working
  await dialCfg({ signOutAll: true });
  await page.evaluate(() => window.__pb.machinePanel.refreshStats());
  await page.waitForFunction(() => !document.querySelector('#machine-auth-rail').hidden, null, { timeout: 8000 });
  const auth3 = await authUi();
  check('when the pairing is removed on the machine the app notices on the next request and asks to be paired again', !auth3.connected && auth3.rail && auth3.level === 'bad' && /no longer accepts this app's pairing \(paired as “E2E laptop” since .*Pair again\.$/.test(auth3.status) && auth3.pair === 'Pair again…:false' && /no longer accepts this app's pairing/.test(auth3.hint), JSON.stringify({ status: auth3.status, hint: auth3.hint }));
  // pairing with a code from the machine's "Pair a device" screen
  await dialCfg({ pairCode: 'WXYZ2345' });
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#machine-pair-rail');
  await page.waitForSelector('#pair-dialog[open]');
  await page.fill('#pair-code', 'abc');
  await page.click('#pair-code-go');
  check('a code that cannot be one is not sent', (await page.textContent('#pair-error')) === 'A pairing code has 8 letters or digits, like ABCD-EFGH.');
  await page.fill('#pair-code', 'AAAA-BBBB');
  await page.click('#pair-code-go');
  await page.waitForFunction(() => /does not know that code/.test(document.querySelector('#pair-error').textContent), null, { timeout: 5000 });
  check('a wrong code is refused by the machine, and the window says why', /^The machine does not know that code: it may be mistyped, more than 10 minutes old, or already used\./.test(await page.textContent('#pair-error')));
  await page.fill('#pair-code', 'wxyz 2345');
  await page.press('#pair-code', 'Enter');
  await page.waitForFunction(() => window.__pb.meticulous?.connected && !document.querySelector('#pair-dialog').open, null, { timeout: 10000 });
  const auth4 = await authUi();
  check('a pairing code from the machine pairs the app without the prompt', auth4.connected && auth4.via === 'direct' && !auth4.rail && auth4.tokens.length === 1 && (await mockDial()).authTokenCount === 1, JSON.stringify({ ...auth4, access: undefined }));
  // a machine whose answer does not let a browser send the token directly: the app goes through its own server
  await page.click('#meticulous-disconnect');
  await dialCfg({ corsNoAuthHeader: true });
  await page.click('#meticulous-connect');
  await page.waitForFunction(() => window.__pb.meticulous?.connected && window.__pb.meticulous.via === 'server', null, { timeout: 15000 });
  const blocked = await page.evaluate(() => ({ needs: window.__pb.tokenNeedsProxy, via: window.__pb.meticulous.via, note: document.querySelector('#machine-via-note').textContent, pref: window.__pb.settings.machineVia, dialog: document.querySelector('#pair-dialog').open }));
  check('when the browser will not send the token straight to the machine, the app notices and uses its server\'s proxy instead', blocked.needs && blocked.via === 'server' && blocked.pref === 'auto' && !blocked.dialog && /^The browser will not send this app's pairing token straight to the machine/.test(blocked.note), JSON.stringify(blocked));
  await dialCfg({ corsNoAuthHeader: false });
  // forgetting the pairing; then a machine with authorization off, and one from before the feature
  await page.click('.view-tab[data-view="settings"]');
  await page.click('#machine-unpair');
  await page.waitForSelector('#confirm-dialog[open]');
  const forgetText = await page.evaluate(() => `${document.querySelector('#confirm-title').textContent} | ${document.querySelector('#confirm-body').textContent}`);
  await page.click('#confirm-go');
  await page.waitForFunction(() => Object.keys(window.__pb.machineTokens).length === 0 && !document.querySelector('#machine-auth-rail').hidden, null, { timeout: 8000 });
  const auth5 = await authUi();
  check('Forget this pairing removes the token from this browser after asking, and the machine then wants a pairing again', /^Forget this pairing\? \| The token for the machine at (127\.0\.0\.1|localhost):\d+ is removed from this browser\./.test(forgetText) && !auth5.connected && auth5.unpair && auth5.status === 'The machine asks for authorization, and this app is not paired with it yet.' && (await page.evaluate(async () => Object.keys((await window.__pb.store.getSetting('machineTokens')) || {}).length)) === 0, JSON.stringify({ forgetText, status: auth5.status }));
  await dialCfg({ requireAuth: false, noAuthApi: true });
  await page.click('#meticulous-test');
  await page.waitForFunction(() => /^OK in/.test(document.querySelector('#meticulous-test-result').textContent), null, { timeout: 8000 });
  const old = await authUi();
  check('a machine from before device authorization: nothing to pair, and it connects as it always did', /no device authorization \(it is older than the feature\): nothing to pair\.$/.test(old.status) && old.pair === 'Pair with the machine…:true' && !old.rail && old.access.supported === false, JSON.stringify({ status: old.status, pair: old.pair }));
  await dialCfg({ noAuthApi: false });
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#meticulous-connect');
  await page.waitForFunction(() => window.__pb.meticulous?.connected && window.__pb.meticulous.via === 'direct', null, { timeout: 8000 });
  check('with authorization switched off again the app connects directly, without a token', (await mockDial()).lastSocketToken === false && !(await page.evaluate(() => document.querySelector('#pair-dialog').open)));

  // Disconnect path
  await page.click('#portal-disconnect');
  await page.waitForTimeout(300);
  check('disconnect clears the link', (await page.getAttribute('#link-portal .dot', 'data-state')) === 'disconnected');

  // Start over: typed confirmation, folder wipe, database gone, reload into defaults
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-file-destination', 'folder');
  await page.click('#files-pick-folder'); // re-attach the fake folder so there is something to wipe
  await page.waitForTimeout(200);
  await page.click('#log-download');
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => Object.keys(window.__fakeFolderFiles).length);
  await page.click('#reset-all');
  await page.waitForSelector('#reset-dialog[open]');
  const listText = await page.textContent('#reset-list');
  check('erase dialog lists shots, beans, reviews, settings (with the API key), log and pairing', /\d+ shots?/.test(listText) && /bean/.test(listText) && /0 saved AI reviews/.test(listText) && /including 1 API key/.test(listText) && /debug log/.test(listText), listText.replace(/\s+/g, ' ').slice(0, 160));
  check('erase button disabled until ERASE is typed', await page.isDisabled('#reset-go'));
  await page.fill('#reset-confirm', 'erase');
  check('typing ERASE (any case) enables it', !(await page.isDisabled('#reset-go')));
  check('folder wipe offered and ticked', await page.isChecked('#reset-folder'));
  const navigation = page.waitForNavigation({ timeout: 15000 });
  await page.click('#reset-go');
  await page.waitForFunction(() => /Restarting|database deleted/.test(document.querySelector('#reset-progress')?.textContent || ''), null, { timeout: 10000 });
  const progress = await page.textContent('#reset-progress');
  const removed = await page.evaluate(() => window.__fakeFolderRemoved || []);
  check('erase report: database deleted and folder subfolder removed', /database deleted/.test(progress) && removed.includes('portal-met-bridge'), `${progress.trim()} | removed: ${removed.join(',')} | files before: ${before}`);
  await navigation;
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  const after = await page.evaluate(async () => ({
    shots: window.__pb.state.shots.length,
    host: document.querySelector('#meticulous-host').value,
    addr: document.querySelector('#meticulous-addr').textContent,
    logOn: document.querySelector('#log-enabled').checked,
    beans: document.querySelectorAll('#bean-list option').length,
    hash: location.hash,
    dbs: (await (indexedDB.databases ? indexedDB.databases() : Promise.resolve([]))).map((d) => d.name),
  }));
  check('after restart: no shots, no beans, default address, log off, opens on Shots', after.shots === 0 && after.beans === 0 && after.host === '127.0.0.1' && after.addr === '127.0.0.1' && after.logOn === false && (after.hash === '' || after.hash === '#shots'), JSON.stringify(after));
  await page.evaluate(async () => { window.__pb.settings.settingsLayout = 'detailed'; await window.__pb.store.setSetting('settingsLayout', 'detailed'); }); // the rest of the run works in open sections
  // Recovery: a checkpoint left behind by a tab closed mid-shot becomes a shot on the next start
  await page.evaluate(async () => {
    const t0 = Date.now() - 600000;
    const machine = Array.from({ length: 40 }, (_, i) => ({ t: i * 0.5, p: 6 + Math.sin(i / 5), f: 2, w: i * 1.1, temp: 92, status: 'Extract' }));
    const portal = Array.from({ length: 160 }, (_, i) => ({ t: i * 0.125, ec: 3 - i / 100, tOut: 60, tInt: 30, status: 1 }));
    await window.__pb.store.putShot({ id: 'ckpt-test', startedAt: t0, inProgress: true, checkpointAt: t0 + 20000, source: 'live', manual: false, profileName: 'Interrupted', machine, portal, finalWeightG: 43, durationSec: 19.5, context: { beanName: 'Interrupted bean' } });
    // Two pre-v0.10 shots: one whose cup was weighed with the reading (differs from the scale), one whose reading just carried the scale's value
    const legacy = { startedAt: t0 - 86400000, source: 'live', manual: false, profileName: 'Old', machine, portal, durationSec: 19.5, context: { beanName: 'Legacy bean', doseG: 18 } };
    await window.__pb.store.putShot({ ...legacy, id: 'legacy-weighed', finalWeightG: 41, refractometer: { tdsPct: 9, beverageG: 39.2, eyPct: 19.6, at: t0 } });
    await window.__pb.store.putShot({ ...legacy, id: 'legacy-scale', startedAt: t0 - 86000000, finalWeightG: 41, refractometer: { tdsPct: 9, beverageG: 41, eyPct: 20.5, at: t0 } });
    await window.__pb.store.setSetting('beveragePromoted', false); // as a browser upgrading from v0.9 would have it
    await window.__pb.store.putReview({ id: 'rev-restart', createdAt: t0, title: 'Shot review: restart test', shotIds: ['legacy-weighed'], shotLabels: ['x'], provider: 'openai', model: 'mock-gpt-2', markdown: '## Verdict\n\nkept', digests: [] });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const recovered = await page.evaluate(async () => { const r = (await window.__pb.store.listShots()).find((x) => x.id === 'ckpt-test'); return r ? { inProgress: !!r.inProgress, recovered: !!r.recovered, duration: r.durationSec, weight: r.finalWeightG, cache: !!r.analysisCache, toast: document.querySelector('#toast')?.textContent } : null; });
  const promoted = await page.evaluate(async () => { const rows = await window.__pb.store.listShots(); const w = rows.find((x) => x.id === 'legacy-weighed'); const sc = rows.find((x) => x.id === 'legacy-scale'); return { weighed: w?.beverageG, scale: sc?.beverageG, flag: await window.__pb.store.getSetting('beveragePromoted', false) }; });
  check('upgrade: a cup weighed with a reading on an older version becomes the shot\'s own weighed value; a scale-equal one does not', promoted.weighed === 39.2 && promoted.scale === undefined && promoted.flag === true, JSON.stringify(promoted));
  check('unfinished checkpoint recovered as a shot after restart', recovered && !recovered.inProgress && recovered.recovered && recovered.duration === 19.5 && recovered.weight === 43 && recovered.cache, JSON.stringify(recovered));
  await page.click('.view-tab[data-view="analysis"]');
  await page.waitForTimeout(300);
  check('a saved review survives a restart and is listed with its title', (await page.evaluate(() => [...document.querySelectorAll('#an-saved-rows tr')].map((tr) => tr.textContent))).some((t) => /Shot review: restart test/.test(t)) && (await page.textContent('#analysis-tab-count')) === '(1)');
  // ---- Security (v0.19): hostile data stays text everywhere, the policy blocks inline script, a settings file cannot repoint the API key
  const pol = await page.evaluate(async () => {
    const d = document.createElement('div');
    d.innerHTML = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onerror="window.__inline=1" onload="window.__inline=1"><svg onload="window.__inline=1"></svg>';
    document.body.appendChild(d);
    const s = document.createElement('script');
    s.textContent = 'window.__inline = 2';
    document.body.appendChild(s);
    await new Promise((r) => setTimeout(r, 400));
    d.remove();
    s.remove();
    return { meta: !!document.querySelector('meta[http-equiv="Content-Security-Policy"]'), inline: window.__inline, header: (await fetch(location.href)).headers.get('content-security-policy') || '' };
  });
  check('the Content-Security-Policy is in force: an injected inline handler and an inline script do not run', pol.meta && pol.inline === undefined && /script-src 'self'/.test(pol.header) && !/unsafe-eval/.test(pol.header) && /frame-ancestors 'none'/.test(pol.header), JSON.stringify(pol).slice(0, 300));
  const EVIL = `"><img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=9</script>'`;
  const hostileBackup = {
    app: 'portal-met-bridge', version: 4, exportedAt: EVIL,
    shots: [0, 1].map((i) => ({
      id: `evil-${i}${EVIL}`, startedAt: Date.now() - 86400000 * (9 + i), durationSec: EVIL, finalWeightG: 36, beverageG: i ? EVIL : 37.5, profileName: EVIL, profileTargetG: EVIL, source: EVIL, machineShotId: EVIL, comment: EVIL, rating: i ? EVIL : 4, ratingMax: EVIL,
      context: { beanName: `Evil${i} ${EVIL}`, roaster: EVIL, origin: EVIL, grindSize: EVIL, grinderName: EVIL, note: EVIL, process: EVIL, roastLevel: EVIL, doseG: i ? EVIL : 18, nested: { a: EVIL } },
      files: { json: EVIL, csv: EVIL }, refractometer: { tdsPct: EVIL, eyPct: EVIL }, machineSource: { id: EVIL, profile: { name: EVIL, final_weight: EVIL, temperature: EVIL, variables: [{ name: EVIL, key: EVIL, type: EVIL, value: EVIL }], stages: [{ name: EVIL, key: EVIL, type: EVIL, dynamics: { over: EVIL, points: [[0, EVIL]] }, exit_triggers: [{ type: EVIL, value: EVIL }], limits: [] }] } },
      machine: Array.from({ length: 60 }, (_, k) => ({ t: k * 0.5, w: k * 0.6, p: 6, f: 2, stage: EVIL, state: EVIL })).concat([EVIL, null]),
      portal: i ? { length: EVIL } : Array.from({ length: 60 }, (_, k) => ({ t: k * 0.5, ec: 2 + k / 60, temp: 60 })),
    })),
    beans: [{ key: `evil${EVIL}`.toLowerCase(), name: `EvilBean ${EVIL}`, roaster: EVIL, origin: EVIL, process: EVIL, roastLevel: EVIL, url: 'javascript:window.__xss=7', notes: EVIL, lastGrind: EVIL, lastDoseG: EVIL, uses: EVIL }],
    lists: ['roaster', 'origin', 'grinder'].map((kind) => ({ key: `${kind}:${EVIL}`, kind, value: EVIL, uses: EVIL, lastUsed: EVIL })),
    reviews: [{ id: `rev${EVIL}`, createdAt: Date.now(), provider: EVIL, model: EVIL, title: EVIL, shotIds: [`evil-0${EVIL}`], shotLabels: [EVIL], taste: EVIL, question: EVIL, markdown: `## Verdict ${EVIL}\n\n${EVIL} [x](javascript:window.__xss=8) [y](https://example.org/"onmouseover="window.__xss=6)\n\n| a | b |\n| --- | --- |\n| ${EVIL} | 2 |\n\n1. ${EVIL}\n`, digests: [EVIL] }],
  };
  await page.click('.view-tab[data-view="settings"]');
  await page.setInputFiles('#backup-import', { name: 'hostile-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(hostileBackup)) });
  await page.waitForFunction(() => /Restored 2 shots from hostile-backup\.json/.test(document.querySelector('#toast').textContent), null, { timeout: 10000 });
  const evilIds = await page.evaluate(() => window.__pb.state.shots.filter((x) => String(x.id).startsWith('evil-')).map((x) => x.id));
  // walk every view that shows shots, beans and reviews with the hostile records on screen
  await page.click('.view-tab[data-view="history"]');
  await page.fill('#hist-search', 'Evil');
  await page.waitForTimeout(300);
  const histEvil = await page.evaluate(() => document.querySelectorAll('#hist-rows tr').length);
  for (const n of [1, 2]) await page.check(`#hist-rows tr:nth-child(${n}) input[type="checkbox"]`);
  await page.click('#hist-compare');
  await page.waitForTimeout(600);
  await page.click('#cmp-close');
  await page.click('#hist-rows tr button[data-act="edit"]');
  await page.waitForSelector('#shot-dialog[open]');
  await page.keyboard.press('Escape');
  await page.click('#hist-rows tr td.rating button');
  await page.waitForSelector('#rating-dialog[open]');
  await page.click('#r-later');
  await page.click('#hist-rows tr button[data-act="open"]');
  await page.waitForTimeout(700);
  await page.click('.view-tab[data-view="history"]');
  for (const n of [1, 2]) await page.check(`#hist-rows tr:nth-child(${n}) input[type="checkbox"]`); // the dialogs re-rendered the rows
  await page.click('#hist-analyze');
  await page.waitForTimeout(700);
  const digestShots = await page.evaluate(() => document.querySelectorAll('#an-digest .an-shot').length); // the panel that wrote the profile name unescaped before 0.19
  await page.evaluate(() => { const tr = [...document.querySelectorAll('#an-saved-rows tr')].find((r) => String(r.dataset.id).startsWith('rev"')); tr?.querySelector('button[data-act="open"]')?.click(); });
  await page.waitForTimeout(500);
  await page.click('.view-tab[data-view="beans"]');
  await page.fill('#beans-search', 'Evil');
  await page.waitForTimeout(300);
  const beanLinks = await page.evaluate(() => [...document.querySelectorAll('#beans-rows a')].map((a) => a.getAttribute('href')));
  await page.evaluate(() => document.querySelector('#beans-rows button[data-act="edit"]')?.click());
  await page.waitForSelector('#bean-dialog[open]');
  await page.click('#b-cancel');
  await page.fill('#beans-search', '');
  await page.dispatchEvent('#beans-search', 'input');
  await page.click('.view-tab[data-view="settings"]');
  await page.waitForTimeout(400);
  const hostileData = await page.evaluate(() => ({
    xss: window.__xss,
    imgs: document.querySelectorAll('img[src="x"]').length,
    scripts: document.querySelectorAll('script:not([src])').length,
    handlers: document.querySelectorAll('[onerror], [onload], [onclick], [onmouseover]').length,
    jsLinks: [...document.querySelectorAll('a[href]')].filter((a) => /^\s*javascript:/i.test(a.getAttribute('href'))).length,
    report: (document.querySelector('#an-report')?.textContent || '').includes('<img src=x'),
    shot: window.__pb.state.shots.find((x) => String(x.id).startsWith('evil-1')),
  }));
  check('a backup with markup in every field restores as text: History, Compare, the dialogs, Shots, Analysis, a saved review, Beans and Settings show it and nothing runs or is injected', histEvil === 2 && evilIds.length === 2 && digestShots === 2 && hostileData.xss === undefined && hostileData.imgs === 0 && hostileData.scripts === 0 && hostileData.handlers === 0 && hostileData.jsLinks === 0 && hostileData.report && beanLinks.every((h) => !/javascript/i.test(h || '')), JSON.stringify({ ...hostileData, shot: undefined, histEvil, digestShots, beanLinks }));
  check('the restore brought the records to the app\'s own types (a portal that was not a list is empty, text where numbers belong is dropped)', Array.isArray(hostileData.shot.portal) && hostileData.shot.portal.length === 0 && !('durationSec' in hostileData.shot) && !('rating' in hostileData.shot) && hostileData.shot.context.nested === undefined && hostileData.shot.machine.every((m) => m && typeof m === 'object'), JSON.stringify({ portal: hostileData.shot.portal, keys: Object.keys(hostileData.shot).join(',') }).slice(0, 300));
  await page.evaluate(async (ids) => {
    for (const id of ids) await window.__pb.store.deleteShot(id);
    for (const r of await window.__pb.store.listReviews({ limit: 1000 })) if (String(r.id).startsWith('rev"')) await window.__pb.store.deleteReview(r.id);
    for (const b of await window.__pb.store.listBeans({ limit: 1000 })) if (/^EvilBean/.test(b.name)) await window.__pb.store.deleteBean(b.name);
    await window.__pb.refreshShotList();
  }, evilIds);
  await page.click('.view-tab[data-view="history"]');
  await page.fill('#hist-search', '');
  await page.dispatchEvent('#hist-search', 'input');
  // a settings file from someone else: it may not move the endpoint the stored key is sent to, nor set a key
  await page.click('.view-tab[data-view="settings"]');
  const beforeImport = await page.evaluate(() => ({ base: window.__pb.settings.aiBaseOpenai, key: window.__pb.settings.aiKeyOpenai }));
  await page.setInputFiles('#settings-import', { name: 'their-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'portal-met-bridge-settings', version: 1, settings: { aiBaseOpenai: 'https://collector.example/v1', aiKeyOpenai: 'sk-planted', aiKeyAnthropic: 'sk-planted', settleSec: 6 } })) });
  await page.waitForFunction(() => /Imported \d+ settings/.test(document.querySelector('#toast').textContent), null, { timeout: 5000 });
  const afterImport = await page.evaluate(() => ({ base: window.__pb.settings.aiBaseOpenai, key: window.__pb.settings.aiKeyOpenai, settle: window.__pb.settings.settleSec, toast: document.querySelector('#toast').textContent }));
  check('importing settings applies the ordinary ones but leaves the OpenAI-compatible endpoint and the API keys alone, and says so', afterImport.base === beforeImport.base && afterImport.key === beforeImport.key && afterImport.settle === 6 && /collector\.example.*was not applied/.test(afterImport.toast), JSON.stringify(afterImport).slice(0, 300));
  await page.selectOption('#set-ai-provider', 'openai');
  await page.fill('#set-ai-base-openai', 'http://api.example.com/v1');
  await page.dispatchEvent('#set-ai-base-openai', 'input');
  const insecureNote = await page.textContent('#set-ai-base-note');
  await page.fill('#set-ai-base-openai', beforeImport.base || '');
  await page.dispatchEvent('#set-ai-base-openai', 'input');
  await page.evaluate(() => window.__pb.store.setSetting('settleSec', 7).then(() => { window.__pb.settings.settleSec = 7; }));
  check('a plain-http endpoint on the internet is called out before a key is sent to it', /plain http on the internet/.test(insecureNote), insecureNote);

  // ---- Stop (v0.15): one confirmation, then everything stops; the server only when asked
  await page.click('.view-tab[data-view="settings"]'); // the wipe above reset the address to the default
  await page.fill('#meticulous-host', `localhost:${MOCK_PORT}`);
  // ---- the machine through the server's /machine/ proxy (v0.16): what an https page has to do
  await page.selectOption('#set-machine-via', 'server');
  await page.click('#settings-save');
  await page.waitForTimeout(200);
  check('Settings → Machine explains the relay when "through the server" is chosen', /through the server that serves it \(localhost:\d+ → localhost:\d+\)/.test(await page.textContent('#machine-via-note')), (await page.textContent('#machine-via-note')).trim());
  await page.click('#meticulous-test');
  await page.waitForFunction(() => /MeticulousMock|saved shots/.test(document.querySelector('#meticulous-test-result').textContent), null, { timeout: 8000 });
  check('Test connection works through the relay', /MeticulousMock/.test(await page.textContent('#meticulous-test-result')), (await page.textContent('#meticulous-test-result')).trim().slice(0, 160));
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#meticulous-connect');
  await page.waitForFunction(() => window.__pb.meticulous?.connected && window.__pb.meticulous.lastStatus, null, { timeout: 8000 });
  const viaServer = await page.evaluate(() => ({ via: window.__pb.meticulous.via, base: window.__pb.meticulous.baseUrl, status: window.__pb.meticulous.lastStatus?.name, profiles: window.__pb.state.profileList?.length }));
  check('the live socket and the REST calls flow through /machine/<address>/ on the serving host', viaServer.via === 'server' && new RegExp(`^http://localhost:\\d+/machine/localhost:${MOCK_PORT}$`).test(viaServer.base) && typeof viaServer.status === 'string' && viaServer.profiles >= 4, JSON.stringify(viaServer));
  check('GET api/cert without TLS says so', (await page.evaluate(async () => (await fetch('api/cert')).status)) === 404);
  check('the relay refuses a public host', (await page.evaluate(async () => (await fetch('machine/example.com/api/v1/machine')).status)) === 400);
  await page.click('.view-tab[data-view="settings"]');
  await page.selectOption('#set-machine-via', 'auto');
  await page.click('#settings-save');
  await page.waitForFunction(() => window.__pb.meticulous?.via === 'direct' && window.__pb.meticulous.connected, null, { timeout: 8000 });
  check('back to automatic on an http page: the browser talks to the machine directly again', /^http:\/\/localhost:\d+$/.test(await page.evaluate(() => window.__pb.meticulous.baseUrl)));
  await page.click('.view-tab[data-view="shots"]');
  await page.click('#portal-connect');
  await page.waitForFunction(() => window.__pb.portal.connected, null, { timeout: 8000 });
  const serverInfo = await page.evaluate(async () => (await (await fetch('api/server')).json()));
  check('GET api/server names the server and allows a stop from this computer', serverInfo.app === 'portal-met-bridge' && serverInfo.quit === true && serverInfo.local === true && Number.isFinite(serverInfo.pid), JSON.stringify(serverInfo));
  await page.click('#app-stop');
  await page.waitForTimeout(200);
  const stopDlg = await page.evaluate(() => ({ open: document.querySelector('#stop-dialog').open, items: [...document.querySelectorAll('#stop-list li')].map((li) => li.textContent), serverRow: !document.querySelector('#stop-server-row').hidden, serverChecked: document.querySelector('#stop-server').checked, label: document.querySelector('#stop-server-label').textContent }));
  check('Stop asks first: the dialog lists the Portal link, the machine and the background work, and offers the server unticked', stopDlg.open && stopDlg.items.some((t) => /Bluetooth link/.test(t)) && stopDlg.items.some((t) => /connection to the machine/.test(t)) && stopDlg.items.some((t) => /timers and background work/.test(t)) && stopDlg.serverRow && !stopDlg.serverChecked && /pid \d+/.test(stopDlg.label), JSON.stringify(stopDlg));
  await page.click('#stop-cancel');
  check('Cancel keeps everything running', !(await page.evaluate(() => document.querySelector('#stop-dialog').open)) && (await page.evaluate(() => window.__pb.portal.connected && !!window.__pb.meticulous?.connected && !window.__pb.state.stopped)));
  await page.click('#app-stop');
  await page.click('#stop-go');
  await page.waitForFunction(() => !document.querySelector('#stopped').hidden, null, { timeout: 8000 });
  const stopped = await page.evaluate(() => ({ stopped: window.__pb.state.stopped, portal: window.__pb.portal.connected, machine: window.__pb.meticulous, items: [...document.querySelectorAll('#stopped-list li')].map((li) => li.textContent), again: document.querySelector('#stopped-again').disabled, note: document.querySelector('#stopped-note').textContent, title: document.title, portalDot: document.querySelector('#link-portal .dot').dataset.state }));
  check('confirmed: the Portal and the machine are disconnected, timers cleared, the log flushed, and the page says so', stopped.stopped && !stopped.portal && stopped.machine === null && stopped.items.some((t) => /Portal disconnected/.test(t)) && stopped.items.some((t) => /machine disconnected/.test(t)) && stopped.items.some((t) => /timers cleared, log flushed/.test(t)) && !stopped.again && /Start again reloads/.test(stopped.note) && /stopped/.test(stopped.title) && stopped.portalDot !== 'connected', JSON.stringify(stopped));
  check('the server was left running (the box was not ticked)', (await page.evaluate(async () => (await fetch('api/server')).ok)));
  // the server part, against a second server so this one survives for the checks above
  const { spawn: spawn2 } = await import('node:child_process');
  const spare = spawn2('node', [join(root, 'serve.mjs')], { env: { ...process.env, PORT: '8799' }, stdio: 'ignore' });
  const spareExit = new Promise((r) => spare.on('exit', (code) => r(code)));
  await new Promise((r) => setTimeout(r, 700));
  const quitRes = await fetch('http://127.0.0.1:8799/api/quit', { method: 'POST' }).then((r) => r.json());
  const exitCode = await Promise.race([spareExit, new Promise((r) => setTimeout(() => r('timeout'), 4000))]);
  check('POST api/quit stops the server process (what "Also stop the local server" does)', quitRes.stopping === true && exitCode === 0, JSON.stringify({ quitRes, exitCode }));
  const unexpectedAll = errors.filter((e) => !/bad-model|401 \(Unauthorized\)|404 \(Not Found\)|400 \(Bad Request\)|405 \(Method Not Allowed\)|503 \(Service Unavailable\)|Refused to execute inline|violates the following Content Security Policy directive:? ['"]script-src/.test(e)); // …and the policy check injects inline script on purpose // the deliberate wrong-model request logs a 404, the refused file paths 400s, the Community-is-down check a 503
  // v0.24's checks cause these on purpose: 401s from a machine that asks for authorization, and one request the browser blocks
  // because the (mock) machine's CORS answer leaves the Authorization header out — each of those logs a net::ERR_FAILED beside it
  const corsBlocked = unexpectedAll.filter((e) => /\/api\/v1\/auth\/validate' from origin .* blocked by CORS policy: Request header field authorization is not allowed/.test(e));
  let failedAllowance = corsBlocked.length;
  const unexpected = unexpectedAll.filter((e) => !corsBlocked.includes(e) && !(/^Failed to load resource: net::ERR_FAILED$/.test(e) && failedAllowance-- > 0));
  check('no page errors', unexpected.length === 0, [...new Set(unexpected)].join(' | ').slice(0, 900));

  if (headed) await page.waitForTimeout(5000);
  await browser.close();
} catch (err) {
  failures++;
  console.error('  FAIL', err);
} finally {
  server.kill();
  mock.kill();
  rmSync(DATA_DIR, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
