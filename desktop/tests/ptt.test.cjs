const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture({ permission = true, fail = false } = {}) {
  const hook = new EventEmitter();
  hook.start = () => { if (fail) throw new Error('native hook unavailable'); };
  hook.stop = () => {};
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../ptt.js'), 'utf8'), {
    module, process: { platform: 'darwin' },
    require: (name) => name === 'electron'
      ? { systemPreferences: { isTrustedAccessibilityClient: () => permission } }
      : { uIOhook: hook, UiohookKey: { F13: 13 } },
  });
  return { hook, ptt: module.exports };
}

test('PTT confirms only a working global hook', () => {
  assert.equal(fixture({ permission: false }).ptt.watch('F13'), false);
  assert.equal(fixture({ fail: true }).ptt.watch('F13'), false);
  assert.equal(fixture().ptt.watch('Unknown'), false);
  assert.equal(fixture().ptt.watch('F13'), true);
});

test('PTT releases on suspend and cannot respond after stop', () => {
  const { hook, ptt } = fixture();
  const events = [];
  ptt.onChange(down => events.push(down));
  ptt.watch('F13');
  hook.emit('keydown', { keycode: 13 });
  ptt.release();
  hook.emit('keydown', { keycode: 13 });
  ptt.stop();
  hook.emit('keydown', { keycode: 13 });
  assert.equal(ptt.active(), false);
  assert.deepEqual(events, [true, false, true, false]);
});
