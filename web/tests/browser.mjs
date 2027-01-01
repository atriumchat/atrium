// Run from the repository root. All test users, media and servers are ephemeral.
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const rtc = process.argv.includes('--rtc');
const fixture = new Map([
  ['/src/socket.regression.ts', ['src/socket.ts', 'export const __catchUp = catchUp;']],
  ['/src/voice/voice.regression.ts', ['src/voice/voice.ts', 'export function __setReporter(value: QualityReporter) { reporter = value; }']],
]);
const app = 'http://127.0.0.1:18010';
const server = await createServer({
  root: resolve('web'), configFile: resolve('web/vite.config.ts'), logLevel: 'error',
  cacheDir: resolve(rtc ? 'node_modules/.vite-rtc' : 'node_modules/.vite-browser'),
  // regressions.html imports two virtual modules that only exist after the dev server starts.
  optimizeDeps: { entries: ['index.html', 'tests/*-regressions.html'] },
  plugins: [{
    name: 'atrium-test-modules', enforce: 'pre',
    resolveId(id) { if (fixture.has(id)) return resolve('web' + id); },
    load(id) {
      for (const [name,[source,extra]] of fixture) {
        if (id === resolve('web' + name)) return readFileSync(resolve('web', source), 'utf8') + '\n' + extra;
      }
    },
  }],
  server: { hmr: false, watch: null, host: '127.0.0.1', port: 15190, strictPort: true, proxy: {
    '/api': app, '/socket.io': { target: app, ws: true },
  } },
});
let browser;
try {
  await server.listen();
  const base = 'http://127.0.0.1:15190';
  if (rtc) {
    const { testCall } = await import('./rtc.mjs');
    await testCall(base, app);
  } else {
    browser = await chromium.launch({ channel: process.env.ATRIUM_CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
    for (const [file, reduced, width = 1280, platform] of [
      ['regressions'], ['chat-regressions'], ['chat-regressions', true],
      ['device-regressions'], ['device-regressions', false, 320], ['performance-regressions'], ['voice-regressions'], ['quick-switch-regressions'], ['quick-switch-regressions', true],
      ['layout-regressions'], ['layout-regressions', false, 320], ['layout-regressions', false, 1280, 'darwin'],
      ['message-search-regressions'], ['message-search-regressions', false, 390],
    ]) {
      console.log(file, width, platform ?? 'web', reduced ? 'reduced-motion' : '');
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
      if (platform) await page.addInitScript((platform) => {
        window.installs = 0;
        window.atriumDesktop = {
          platform, onOpenConversation() {}, setBadge() {}, callHandled() {}, incomingCall() {},
          update: {
            get: async () => ({ status: 'ready', current: '1.0', version: '2.0' }),
            onChange() {},
            async install() { window.installs++; },
          },
        };
      }, platform);
      page.setDefaultTimeout(30_000);
      const issues = [];
      page.on('pageerror', e => issues.push(e.message));
      page.on('response', r => {
        if (r.status() >= 400 && r.request().resourceType() === 'script') issues.push(r.status() + ' ' + r.url());
      });
      // These tests mock the API in JS. Background work must not contact a live service.
      await page.route(/\/(?:socket\.io|api)\//, r => r.fulfill({ status: 503, body: 'offline fixture' }));
      try {
        await page.goto(base + '/tests/' + file + '.html');
        if (file === 'regressions') await page.waitForFunction(() => !!document.getElementById('run').onclick);
        if (file === 'chat-regressions' && reduced) {
          await page.locator('#run-browser').click();
          const step = text => page.waitForFunction(t => document.querySelector('#browser-output').textContent.includes(t), text);
          await step('Click the Fixture');
          await page.locator('button[aria-label="Fixture"]').first().click();
          for (const [text,key] of [['Press Enter on the focused','Enter'], ['Press Enter on Open','Enter'], ['Press Escape','Escape']]) {
            await step(text);
            await page.keyboard.press(key);
          }
          await step('PASS browser');
        } else {
          if (file !== 'voice-regressions') await page.locator('#run').click();
          if (file === 'chat-regressions') {
            await page.waitForFunction(() => document.querySelector('#output').textContent.includes('RESULT:'));
            assert.match(await page.locator('#output').innerText(), /, 0 failed/);
          } else {
            await page.waitForFunction(() => ['pass','fail'].includes(document.body.dataset.result));
            assert.equal(await page.locator('body').getAttribute('data-result'), 'pass');
          }
        }
        assert.deepEqual(issues, []);
        console.log('PASS', (await page.locator('pre').allTextContents()).join(' ').match(/RESULT: .*/)?.[0] ?? '');
      } catch (error) {
        console.error(issues, (await page.locator('pre, #browser-output').allTextContents()).join('\n').slice(-2200), error.message);
        process.exitCode = 1;
      } finally { await page.close(); }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
