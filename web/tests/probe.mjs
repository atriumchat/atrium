// An opt-in probe for a dedicated test room. The SDK runs in two isolated browser contexts.
// The probe never requests device permissions or plays received media through the speakers.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export async function probe(browser, origin, channelId, credentials, relayOnly = false) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' && url.hostname !== '127.0.0.1')) throw Error('Expected an HTTPS origin');
  if (!channelId || credentials.length !== 2 || !credentials.every(Boolean) || credentials[0] === credentials[1])
    throw Error('Use a dedicated private test room and two distinct test accounts');
  const contexts = [];
  try {
    const grants = await Promise.all(credentials.map(async token => {
      const response = await fetch(origin + '/api/voice-token', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({channelId}), signal: AbortSignal.timeout(8000), redirect: 'error',
      });
      if (!response.ok) throw Error('Probe token request HTTP ' + response.status);
      const grant = await response.json();
      const endpoint = new URL(grant.url);
      if (url.protocol === 'https:' && (endpoint.protocol !== 'wss:' || endpoint.host !== url.host)) throw Error('Unexpected signalling host');
      return grant;
    }));
    const peers = [];
    for (const grant of grants) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = await context.newPage();
      // A routed mock document has public network address space in Chromium. For the local
      // test use an actual loopback JSON response so connecting to the local SFU works.
      const local = origin + '/__atrium_probe__';
      await page.route(local, r => r.fulfill({contentType:'text/html',body:'<!doctype html><title>Probe</title>'}));
      await page.goto(url.hostname === '127.0.0.1' ? origin + '/api/health/live' : local);
      await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
      peers.push({page,grant});
    }
    return await Promise.all(peers.map(async ({page,grant},idx) => {
      await page.evaluate(async ({grant,idx,relayOnly})=>{
        const { Room, Track, RoomEvent } = window.LivekitClient;
        const ctx = new AudioContext();
        await ctx.resume();
        const destination = ctx.createMediaStreamDestination();
        const osc = ctx.createOscillator();
        // Different frequencies distinguish the remote source from a local loop.
        osc.frequency.value = idx === 0 ? 750 : 1500;
        const gain = ctx.createGain();
        gain.gain.value = 0.08;
        osc.connect(gain).connect(destination);
        osc.start();
        const room = new Room();
        const start = performance.now();
        window.probeRoom = room;
        window.signal = null;
        room.on(RoomEvent.TrackSubscribed, (track, pub) => {
          if (pub.source !== Track.Source.Microphone) return;
          const player = document.createElement('audio');
          player.muted = true;
          track.attach(player);
          window.player = player;
          const source = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack.clone()]));
          const analyser = ctx.createAnalyser();
          analyser.smoothingTimeConstant = 0;
          source.connect(analyser);
          const sink = ctx.createGain();
          sink.gain.value = 0;
          analyser.connect(sink).connect(ctx.destination);
          window.nodes = {source,ctx,osc,destination,analyser};
          const bins = new Float32Array(analyser.frequencyBinCount);
          const target = Math.round((idx ? 750 : 1500) * analyser.fftSize / ctx.sampleRate);
          window.signal = () => {
            analyser.getFloatFrequencyData(bins);
            return Math.max(...bins.slice(target - 1, target + 2)) > -55;
          };
        });
        await room.connect(grant.url, grant.token, relayOnly ? {rtcConfig:{iceTransportPolicy:'relay'}} : {});
        await room.localParticipant.publishTrack(destination.stream.getAudioTracks()[0], {source:Track.Source.Microphone});
        window.connectedMs = Math.round(performance.now()-start);
        window.joinStart = start;
      },{grant,idx,relayOnly});
      await page.waitForFunction(() => window.signal?.(), null, { timeout:12000, polling:100 });
      return page.evaluate(async () => {
        const firstAudioMs = Math.round(performance.now() - window.joinStart);
        let heard = 0;
        for (let i=0; i<15; i++) {
          await new Promise(r=>setTimeout(r,100));
          if (window.signal()) heard++;
        }
        const manager = window.probeRoom.engine.pcManager;
        const stats = await (manager.subscriber ?? manager.publisher).getStats();
        const selected = Array.from(stats.values()).find(s=>s.type==='candidate-pair' && s.nominated && s.state==='succeeded');
        const candidate = selected && stats.get(selected.localCandidateId);
        const relay = candidate?.candidateType === 'relay';
        return { connectedMs: window.connectedMs, firstAudioMs, heard, relay,
          transport: relay ? candidate.relayProtocol ?? 'relay' : candidate?.protocol ?? 'unknown' };
      });
    }));
  } finally {
    await Promise.allSettled(contexts.map(c=>c.close()));
  }
}
export function validate(results, relayOnly) {
  if (results.some(r=>r.heard < 14 || (relayOnly && !r.relay))) throw Error('No stable bidirectional audio on the requested route');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const relayOnly = env.ATRIUM_PROBE_RELAY === '1';
  const browser = await chromium.launch({channel:env.ATRIUM_CHROME,args:['--autoplay-policy=no-user-gesture-required']});
  const deadline = setTimeout(() => { void browser.close(); },45000);
  try {
    const result = await probe(browser,env.ATRIUM_PROBE_ORIGIN,env.ATRIUM_PROBE_CHANNEL,
      [env.ATRIUM_PROBE_TOKEN_A,env.ATRIUM_PROBE_TOKEN_B],relayOnly);
    console.log(JSON.stringify(result));
    validate(result,relayOnly);
  } catch {
    console.error('Voice probe failed. Check reachability, test accounts, signalling, and media path.');
    process.exitCode=1;
  } finally { clearTimeout(deadline); await browser.close(); }
}
