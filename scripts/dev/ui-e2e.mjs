// Drive the real UI end to end through headless Chrome (DevTools Protocol), with REAL Claude:
// privacy notice -> resume upload -> analysis -> job URL -> fit report -> answers -> tailoring
// -> downloads -> history, saving a screenshot at each milestone. Uses your plan allowance.
// Start a server on a fresh data folder first, e.g.
//   PERFECT_SUIT_DATA_DIR=/tmp/ps-e2e PERFECT_SUIT_PORT=7851 PERFECT_SUIT_NO_OPEN=1 npm start
// usage: node scripts/dev/ui-e2e.mjs http://127.0.0.1:7851 <resume.pdf|docx> <job URL> <screenshot dir>
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [base, resumeFile, jobUrl, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const t0 = Date.now();
const log = (...a) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...a);

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ps-e2e-'))}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve) => {
  let buf = '';
  chrome.stderr.on('data', (d) => {
    buf += d;
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
    if (m) resolve(m[1]);
  });
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else events.push(msg);
});
let sid;
const send = (method, params = {}, sessionId = sid) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, undefined);
({ sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true }, undefined));
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.enable');
await send('Runtime.enable');
await send('DOM.enable');

const js = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(expr, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await js(`!!(${expr})`)) return;
    await sleep(1000);
  }
  await shot(`timeout-${label}`);
  throw new Error(`timed out waiting for ${label}`);
}
const textPresent = (t) => `document.body.innerText.includes(${JSON.stringify(t)})`;
async function click(text, selector = 'button, a') {
  const ok = await js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim().includes(${JSON.stringify(text)}) && !e.disabled); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`no enabled control "${text}"`);
  await sleep(400);
}
async function setValue(selector, value) {
  await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(300);
}
let n = 0;
async function shot(name) {
  const { cssContentSize } = await send('Page.getLayoutMetrics');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: Math.min(6000, Math.ceil(cssContentSize.height)), deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${String(++n).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  log('screenshot', name);
}

// 1. First run: onboarding with the privacy notice.
await send('Page.navigate', { url: base });
await waitFor(textPresent('Before we start: your data'), 20000, 'privacy notice');
await shot('privacy-notice');
await click('I understand');
await waitFor(textPresent('First, your measurements.'), 20000, 'upload step');

// 2. Upload the resume through the real file input.
const { root } = await send('DOM.getDocument', { depth: -1 });
const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
await send('DOM.setFileInputFiles', { nodeId, files: [resumeFile] });
log('uploaded', resumeFile);
await waitFor(textPresent('Taking your measurements'), 30000, 'analysis start');
await shot('analysing');
await waitFor(textPresent('Your profile is ready.') + ' || ' + textPresent('did not finish'), 360000, 'analysis end');
if (await js(textPresent('did not finish'))) {
  await shot('analysis-failed');
  throw new Error('analysis failed');
}
await click('Review my profile');
await waitFor(textPresent('Skills and evidence'), 20000, 'profile page');
await shot('profile');

// 3. Bring a real job by URL.
await click('Dashboard');
await waitFor('document.querySelector("textarea")', 20000, 'dashboard');
await setValue('textarea', jobUrl);
await click('Fetch the posting');
await waitFor(textPresent('Measure my fit') + ' || ' + textPresent('Paste the full job description'), 60000, 'retrieval');
await shot('job-preview');
if (!(await js(textPresent('Measure my fit')))) throw new Error('retrieval failed in UI');
await click('Measure my fit');
await waitFor(textPresent('Measuring the fit'), 30000, 'measure start');
await shot('measuring');
await waitFor(textPresent('Requirement by requirement') + ' || ' + textPresent('did not finish'), 360000, 'fit report');
await sleep(1500);
await shot('fit-report');

// 4. Answer questions: mandatory items "Yes" (the fictional candidate is US-based), the rest "Not sure".
const hasQuestions = await js(`!!document.querySelector('#questions')`);
if (hasQuestions) {
  await js(`(() => {
    const groups = [...document.querySelectorAll('#questions .seg')];
    for (const g of groups) {
      const block = g.closest('.grid');
      const mandatory = block && block.innerText.includes('Mandatory for this role');
      const target = [...g.querySelectorAll('button')].find((b) => b.textContent.trim() === (mandatory ? 'Yes' : 'Not sure'));
      target && target.click();
    }
    return groups.length;
  })()`);
  await sleep(500);
  const textareas = await js(`document.querySelectorAll('#questions textarea').length`);
  for (let i = 0; i < textareas; i++) {
    await js(`(() => { const el = document.querySelectorAll('#questions textarea')[${i}]; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'Yes — confirmed in my own words for this test run.'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  }
  await click('re-measure');
  await sleep(2000);
  await shot('after-answers');
}

// 5. Tailor if eligible; otherwise record the out-of-stock outcome.
const canTailor = await js(`(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.includes('Tailor My Suit')); return !!b && !b.disabled; })()`);
const outOfStock = await js(textPresent('This suit is currently out of stock.'));
log('decision', { canTailor, outOfStock });
if (canTailor) {
  await click('Tailor My Suit');
  await waitFor(textPresent('Tailoring your suit'), 30000, 'generation start');
  await shot('tailoring');
  await waitFor(`location.pathname.startsWith('/suits/')`, 420000, 'results page');
  await waitFor(textPresent('Your suit is ready'), 30000, 'results banner');
  await sleep(1500);
  await shot('results-resume');
  const dl = await js(`(async () => { const a = [...document.querySelectorAll('a')].find(e => e.textContent.trim() === 'PDF'); const r = await fetch(a.href); const b = new Uint8Array(await r.arrayBuffer()); return { status: r.status, type: r.headers.get('content-type'), magic: String.fromCharCode(...b.slice(0, 5)), disposition: r.headers.get('content-disposition') }; })()`);
  log('pdf download', dl);
  const docx = await js(`(async () => { const a = [...document.querySelectorAll('a')].find(e => e.textContent.trim() === 'Word'); const r = await fetch(a.href); const b = new Uint8Array(await r.arrayBuffer()); return { status: r.status, magic: String.fromCharCode(...b.slice(0, 2)), size: b.length }; })()`);
  log('docx download', docx);
  await click('Cover letter', 'button[role=tab]');
  await sleep(1200);
  await shot('results-cover-letter');
  await click('Checks', 'button[role=tab]');
  await sleep(800);
  await shot('results-checks');
  await click('History');
  await waitFor(textPresent('No. 001'), 20000, 'history');
  await shot('history');
} else {
  await shot(outOfStock ? 'out-of-stock' : 'not-eligible');
}
log('done');
ws.close();
chrome.kill('SIGTERM');
