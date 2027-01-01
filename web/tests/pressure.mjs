import assert from 'node:assert/strict';

// Chrome renderer slowdown is isolated to this tab, not imposed on the host. Tap only the
// output already routed to the call destination, after the SDK gain node. No second speaker.
async function attachTaps(page) {
  await page.evaluate(async () => {
    const { getCallOutputContext } = await import('/src/voice/output.ts');
    const ctx = getCallOutputContext();
    window.testOutput = ctx;
    window.testRoom = get().room;
    const taps = [];
    for (const participant of window.testRoom.remoteParticipants.values()) {
      const track = participant.getTrackPublication('microphone')?.track;
      // Test-only inspection of the pinned SDK's final gain. Has to fail if its graph changes.
      if (!track?.gainNode || track.gainNode.context !== ctx) throw Error('No Web Audio playout graph');
      const tap = ctx.createAnalyser();
      track.gainNode.connect(tap);
      taps.push([track.gainNode,tap,new Float32Array(tap.fftSize)]);
    }
    window.detachTaps = () => { for (const [gain,tap] of taps) gain.disconnect(tap); };
    window.playing = () => taps.filter(([,tap,samples])=>{
      tap.getFloatTimeDomainData(samples);
      return samples.some(sample=>Math.abs(sample)>0.001);
    }).length;
  });
}

async function detachTaps(page) {
  await page.evaluate(()=>{detachTaps(); delete window.testRoom; delete window.testOutput; delete window.detachTaps; delete window.playing;});
}

export async function checkPlayback(page, peers) {
  await attachTaps(page);
  const session = await page.context().newCDPSession(page);
  try {
    await page.waitForFunction(n=>playing()===n,peers,{timeout:6000});
    await session.send('Emulation.setCPUThrottlingRate',{rate:4});
    const before = await page.evaluate(async () => {
      const started = performance.now();
      await testOutput.suspend();
      return [started,testOutput.currentTime];
    });
    await page.waitForFunction(([at,n])=>testOutput.state==='running' && testOutput.currentTime>at+0.1 && playing()===n,
      [before[1],peers],{timeout:8000,polling:100});
    const result = await page.evaluate(async ([start,n])=>{
      const resumeMs = Math.round(performance.now()-start);
      let audible = 0;
      for(let i=0;i<25;i++) {
        await new Promise(r=>setTimeout(r,100));
        if(playing()===n) audible++;
      }
      return {resumeMs,audible,roomPreserved:testRoom===get().room, contextPreserved:testOutput.state==='running'};
    }, [before[0],peers]);
    assert.ok(result.audible>=23 && result.roomPreserved && result.contextPreserved,JSON.stringify(result));
    console.log('PASS renderer 4x slowdown, suspended output resumed in same call',JSON.stringify(result));
  } finally {
    await session.send('Emulation.setCPUThrottlingRate',{rate:1});
    await session.detach();
    await detachTaps(page);
  }
}

// Exercise the real SDK receiver and SFU. Only the shell visibility signal is simulated.
export async function checkHiddenVideo(page, id, peers) {
  await attachTaps(page);
  try {
    await page.waitForFunction(async ([sender,n])=>{
      const track=testRoom.remoteParticipants.get(sender)?.getTrackPublication('camera')?.track;
      return playing()===n && (await track?.getReceiverStats())?.framesDecoded>=5;
    },[id,peers],{timeout:10000,polling:100});
    const result=await page.evaluate(async ([sender,n])=>{
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const track=testRoom.remoteParticipants.get(sender).getTrackPublication('camera').track;
      const frames=async()=>(await track.getReceiverStats()).framesDecoded;
      const start=await frames();
      await wait(1000);
      const visible=await frames()-start;
      simulateHidden(true);
      // Ignore in-flight frames while the server applies the subscription change.
      await wait(1000);
      const stopped=await frames();
      let audible=0;
      for(let i=0;i<20;i++) {
        await wait(100);
        if (playing()===n) audible++;
      }
      const paused=await frames();
      simulateHidden(false);
      const deadline=performance.now()+8000;
      while(await frames()<paused+5 && performance.now()<deadline) await wait(100);
      return {visible,hidden:paused-stopped,restored:await frames()-paused,audible,roomPreserved:testRoom===get().room};
    },[id,peers]);
    assert.ok(result.visible>0 && result.hidden===0 && result.restored>=5 && result.audible>=19 && result.roomPreserved,JSON.stringify(result));
    console.log('PASS video frames decoded before/during/after hide, audio in background',JSON.stringify(result));
  } finally {
    await page.evaluate(()=>simulateHidden(false));
    await detachTaps(page);
  }
}
