import { chromium } from 'playwright';
import { probe, validate } from './probe.mjs';
import { checkPlayback, checkHiddenVideo } from './pressure.mjs';
import { testDelivery } from './sync.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

// Reproducible non-speech input. No physical capture, external servers or existing accounts.
function noise() {
  const samples = 48000 * 3;
  const wav = Buffer.alloc(44 + 2 * samples);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(48000,24); wav.writeUInt32LE(96000,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write('data',36); wav.writeUInt32LE(2*samples,40);
  let seed = 7;
  for (let i=0; i<samples; i++) {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
    wav.writeInt16LE((seed >>> 19) - 4096, 44 + 2*i);
  }
  return wav;
}
async function ready(url, proc) {
  for (let i=0; i<120; i++) {
    if (proc.exitCode !== null || proc.signalCode || !proc.pid) throw Error('Test service unavailable: ' + url);
    try { if ((await fetch(url,{signal:AbortSignal.timeout(500)})).ok) return; } catch { /* spawning */ }
    await sleep(100);
  }
  throw Error('Service did not start: ' + url);
}
async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  const done = once(child, 'exit');
  child.kill('SIGKILL');
  await done;
}
export async function testCall(base, app) {
  const dir = await mkdtemp(join(tmpdir(), 'atrium-call-'));
  const lkUrl = 'http://127.0.0.1:19880';
  const code = randomUUID().slice(0,12);
  const password = randomUUID();
  const count = process.env.ATRIUM_CHAOS ? 4 : 2;
  let lk, api, browser, log = '';
  const livekit = () => {
    const iface = process.platform === 'darwin' ? 'lo0' : 'lo';
    const child = spawn('livekit-server', ['--dev','--bind','127.0.0.1','--node-ip','127.0.0.1',
      '--config-body', 'port: 19880\nrtc:\n  tcp_port: 19881\n  udp_port: 19882\n  use_external_ip: false\n  enable_loopback_candidate: true\n  interfaces:\n    includes: ["'+iface+'"]'],
    {stdio:'ignore'});
    child.on('error',() => console.error('Install livekit-server v1.13.10 on PATH to run this test.'));
    return child;
  };
  const backend = () => {
    const child = spawn('python3',['-m','uvicorn','app:app','--app-dir','server','--host','127.0.0.1','--port','18010'],{
      env:{...process.env,DATA_DIR:dir,WEB_DIST:'',ATRIUM_PING_URL:app+'/noop',LIVEKIT_URL:lkUrl.replace('http:', 'ws:'),
        LIVEKIT_API:lkUrl,LIVEKIT_API_KEY:'devkey',LIVEKIT_API_SECRET:'secret',INVITE_CODE:code,APP_SECRET:randomUUID(),RELAY_ONLY:'0'},
      stdio:['ignore','pipe','inherit'] });
    child.stdout.on('data', chunk => { log = (log + chunk).slice(-120000); });
    return child;
  };
  async function request(path,data,token) {
    const r=await fetch(app+'/api/'+path, {method:data?'POST':'GET',body:JSON.stringify(data),
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}});
    assert.equal(r.status,200,path+' HTTP '+r.status);
    return r.json();
  }
  try {
    await writeFile(join(dir,'probe.wav'),noise());
    api=backend(); lk=livekit();
    await Promise.all([ready(app+'/api/setup',api),ready(lkUrl,lk)]);
    const admin=await request('setup',{name:'Alice',code,serverName:'QA',password});
    const invite=(await request('invite',undefined,admin.token)).code;
    const tokens=[admin.token];
    for (const name of ['Bob','Charlie','Dora'].slice(0,count-1))
      tokens.push((await request('register',{name,password,invite})).token);
    browser=await chromium.launch({channel:process.env.ATRIUM_CHROME,args:[
      '--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture='+join(dir,'probe.wav'),'--autoplay-policy=no-user-gesture-required','--disable-background-networking']});
    const errors=[];
    const pages=await Promise.all(tokens.map(async (token,index)=>{
      const page=await browser.newPage();
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(t=>{
        localStorage.setItem('hangout_token',t);
        localStorage.setItem('atrium_net_checked',String(Date.now()));
      },token);
      // Only the receiver emulates the Electron shell. The call and media are real.
      if (index===1) await page.addInitScript(()=>{
        window.atriumDesktop={
          platform:'darwin', onWindowHidden(fn){window.simulateHidden=fn;},
          setBadge(){}, onOpenConversation(){}, incomingCall(){}, callHandled(){}, notify(){},
        };
      });
      await page.goto(base);
      await page.evaluate(async()=>{
        const store=(await import('/src/store/index.ts')).useStore;
        window.get=store.getState;
        window.voice=await import('/src/voice/voice.ts');
        window.socketModule=await import('/src/socket.ts');
        window.recovery=[];
        store.subscribe((s,prev)=>{if (s.voiceRecovery!==prev.voiceRecovery) recovery.push(s.voiceRecovery);});
      });
      await page.waitForFunction(()=>get().me && socketModule.getSocket()?.connected);
      await page.evaluate(async()=>{
        window.channel=get().channels.find(c=>c.kind==='voice').id;
        await voice.setVoicePrefs({noise:'off'});
        window.audio=new AudioContext();
        await audio.resume();
        const probes=new Map();
        window.signals=()=>{
          const live=new Set();
          let n=0;
          for (const peer of get().room?.remoteParticipants.values() ?? []) {
            const pub=peer.getTrackPublication('microphone');
            const t=pub?.track?.mediaStreamTrack;
            if (!t || t.readyState!=='live') continue;
            live.add(t);
            if (!probes.has(t)) {
              const src=audio.createMediaStreamSource(new MediaStream([t]));
              const an=audio.createAnalyser();
              src.connect(an);
              probes.set(t,{src,an,buf:new Float32Array(an.fftSize)});
            }
            const {an,buf}=probes.get(t);
            an.getFloatTimeDomainData(buf);
            if (buf.some(x=>Math.abs(x)>0.001)) n++;
          }
          for (const [t,v] of probes) if (!live.has(t)) {v.src.disconnect();probes.delete(t);}
          return n;
        };
      });
      return page;
    }));
    const [a,b]=pages;
    const all=fn=>Promise.all(pages.map(p=>p.evaluate(fn)));
    const expectSignals=(page,n,timeout=15000)=>page.waitForFunction(target=>signals()===target,n,{polling:100,timeout});
    const audible=()=>Promise.all(pages.map(p=>expectSignals(p,count-1,40000)));
    // Exercise the unmodified maintenance check against an empty and an active SFU.
    const installer = await readFile('deploy/install.sh', 'utf8');
    const check = installer.split("<<'PYROOMS'\n")[1].split('\nPYROOMS')[0].replace('http://127.0.0.1:7880', lkUrl);
    function verifyGuard(expected) {
      const result = spawnSync('python3', ['-c', check], {encoding:'utf8',
        env:{...process.env,LIVEKIT_API_KEY:'devkey',LIVEKIT_API_SECRET:'secret'}});
      assert.equal(result.status, expected, result.stderr || 'unexpected maintenance status');
    }
    verifyGuard(0);
    await all(()=>voice.joinVoice(channel));
    await audible();
    verifyGuard(42);
    console.log('PASS maintenance check permits idle SFU and defers during calls');
    console.log('PASS',count,'clients receiving all other microphones');
    await checkPlayback(a,count-1);
    if (process.env.ATRIUM_CHAOS) {
      const started=Date.now();
      await stop(lk);
      await sleep(3000);
      lk=livekit();
      await ready(lkUrl,lk);
      await audible();
      console.log('SFU restart to bidirectional audio, ms',Date.now()-started);
      const states=await all(()=>recovery);
      for(const statesOfClient of states) {
        assert.ok(statesOfClient.some(Boolean), 'missing recovery state');
        assert.equal(statesOfClient.at(-1),null);
      }
      await sleep(500);
      assert.match(log,/at=recovered .*recoveries=1 recovery=[1-9]/);
      console.log('PASS recovery indicator and recovery telemetry',states);
    }
    await a.route('**/api/voice-token',r=>r.fulfill({status:503,body:'test unavailable'}),{times:1});
    await a.evaluate(()=>voice.setBypass(true));
    assert.equal(await a.evaluate(()=>get().voicePrefs.relayOnly),false);
    await audible();
    console.log('PASS failed switch preserves call and route');
    await a.evaluate(()=>voice.toggleMute());
    await expectSignals(b,count-2);
    await a.evaluate(()=>voice.toggleMute());
    await audible();
    for (let i=0;i<3;i++) {
      await a.evaluate(async()=>{await voice.leaveVoice(); await voice.setVoicePrefs({sensitivity:-5}); await voice.joinVoice(channel);});
      await a.waitForFunction(()=>get().room?.localParticipant.getTrackPublication('microphone')?.track?.mediaStreamTrack.enabled===false);
      await sleep(650);
      await expectSignals(b,count-2);
      await a.evaluate(()=>voice.setVoicePrefs({sensitivity:-100}));
      await audible();
    }
    console.log('PASS mute and three sensitivity gate cycles');
    await a.evaluate(async()=>{
      const local=get().room.localParticipant;
      window.input=local.getTrackPublication('microphone').track.mediaStreamTrack;
      local.setMicrophoneEnabled=async()=>{throw Error('injected mute error');};
      await voice.toggleMute();
    });
    await expectSignals(b,count-2);
    assert.deepEqual(await a.evaluate(()=>[get().voiceStatus,get().muted,input.readyState]),['idle',true,'ended']);
    console.log('PASS mute rejection stops capture and transmission');
    await a.evaluate(async()=>{await voice.joinVoice(channel);if(get().muted) await voice.toggleMute();await voice.toggleCamera();});
    await b.waitForFunction(id=>get().room.remoteParticipants.get(id)?.getTrackPublication('camera')?.track,admin.user.id);
    await audible();
    await checkHiddenVideo(b,admin.user.id,count-1);
    await a.evaluate(async()=>{
      const local=get().room.localParticipant;
      window.camera=local.getTrackPublication('camera').track.mediaStreamTrack;
      const unpublish=local.unpublishTrack.bind(local);
      local.unpublishTrack=async()=>{local.unpublishTrack=unpublish;throw Error('injected camera error');};
      await voice.toggleCamera();
    });
    assert.deepEqual(await a.evaluate(()=>[get().voiceStatus,camera.readyState]),['idle','ended']);
    await b.waitForFunction(id=>!get().room.remoteParticipants.get(id)?.getTrackPublication('camera')?.track,admin.user.id);
    console.log('PASS camera rejection stops capture and transmission');
    await all(()=>voice.leaveVoice());
    await testDelivery(a,b);
    const measurements=await probe(browser,app,await a.evaluate(()=>channel),tokens.slice(0,2));
    validate(measurements,false);
    console.log('PASS two-way probe',JSON.stringify(measurements));
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await Promise.all([stop(api),stop(lk)]);
    await rm(dir,{recursive:true,force:true});
  }
}
