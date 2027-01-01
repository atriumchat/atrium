// Two isolated pages already signed in to the local API by the RTC harness.
import assert from 'node:assert/strict';

export async function testDelivery(a, b) {
  await Promise.all([a, b].map(async page => {
    await page.evaluate(async () => {
      const { selectChannel } = await import('/src/store/index.ts');
      window.testChat = get().channels.find(channel => channel.kind === 'text').id;
      selectChannel(testChat);
    });
    await page.waitForFunction(() => get().hasMore[testChat] !== undefined && socketModule.getSocket()?.connected);
  }));

  const sent = await a.evaluate(async () => {
    const socket = socketModule.getSocket();
    const original = socket.emitWithAck.bind(socket);
    const attempts = [];
    socket.emitWithAck = async (...args) => {
      const ack = await original(...args);
      if (args[0] === 'message:send') {
        attempts.push(args[1].clientMessageId);
        if (attempts.length === 1) throw Error('lost ack after successful commit');
      }
      return ack;
    };
    try {
      return { ok: await socketModule.sendMessage(testChat, 'ack probe'), attempts };
    } finally {
      socket.emitWithAck = original;
    }
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.attempts.length, 2);
  assert.ok(sent.attempts[0] && sent.attempts[0] === sent.attempts[1]);
  await b.waitForFunction(() => get().messages[testChat]?.some(m => m.content === 'ack probe'));
  const counts = await b.evaluate(async () => {
    const { api } = await import('/src/api.ts');
    const count = list => list.filter(m => m.content === 'ack probe').length;
    return [count(get().messages[testChat]), count(await api.messages(testChat))];
  });
  assert.deepEqual(counts, [1, 1]);

  let injected = false;
  await a.route('**/api/bootstrap', async route => {
    injected = true;
    await route.fulfill({ status: 503, body: 'Temporary test failure' });
  }, { times: 1 });
  await a.evaluate(() => {
    const socket = socketModule.getSocket();
    socket.io.reconnection(false);
    socket.io.engine.close();
  });
  await a.waitForFunction(() => !socketModule.getSocket().connected && get().syncStatus === 'offline');
  assert.equal(await b.evaluate(() => socketModule.sendMessage(testChat, 'offline probe')), true);
  await a.evaluate(() => {
    const socket = socketModule.getSocket();
    socket.io.reconnection(true);
    socket.connect();
  });
  await a.waitForFunction(() => get().syncStatus === 'online' && get().messages[testChat]?.some(m => m.content === 'offline probe'), null, { timeout: 12_000 });
  assert.ok(injected);
  console.log('PASS committed message + lost ACK, reconnect + temporary bootstrap failure');
}
