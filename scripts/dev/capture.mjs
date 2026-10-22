// Full-page screenshots at a true viewport via the Chrome DevTools Protocol (headless Chrome
// enforces a 500px minimum window, so --screenshot can't produce real phone captures).
// usage: node scripts/dev/capture.mjs <out-dir> <width> <mobile:0|1> <name>=<url> [...]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [outDir, width, mobile, ...pages] = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), 'ps-cap-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
const listeners = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else for (const l of listeners) l(msg);
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

for (const spec of pages) {
  const [name, url] = spec.split(/=(.*)/s);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const w = Number(width);
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: mobile === '1' ? 844 : 900, deviceScaleFactor: 1, mobile: mobile === '1' }, sessionId);
  await send('Page.enable', {}, sessionId);
  const loaded = new Promise((r) => listeners.push((m) => m.sessionId === sessionId && m.method === 'Page.loadEventFired' && r()));
  await send('Page.navigate', { url }, sessionId);
  await loaded;
  await new Promise((r) => setTimeout(r, 3500)); // let data load and entrance motion settle
  const { cssContentSize } = await send('Page.getLayoutMetrics', {}, sessionId);
  const height = Math.min(9000, Math.ceil(cssContentSize.height));
  const overflow = Math.ceil(cssContentSize.width) > w;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height, deviceScaleFactor: 1, mobile: mobile === '1' }, sessionId);
  await new Promise((r) => setTimeout(r, 400));
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`${name}: ${w}x${height}${overflow ? `  HORIZONTAL OVERFLOW (content ${Math.ceil(cssContentSize.width)}px)` : ''}`);
  await send('Target.closeTarget', { targetId });
}
ws.close();
chrome.kill('SIGTERM');
