import { describe, expect, it, vi } from 'vitest';
import { BrowserAudioEngine } from '../../src/audio/BrowserAudioEngine';
import { BrowserHrmAutoFX } from '../../src/audio/fx/BrowserHrmAutoFX';
import { BrowserWorkletFX } from '../../src/audio/fx/BrowserWorkletFX';
import { FxProcessor } from '../../src/audio/worklet/FxProcessor';
import { decodeDeskMessage, DeskMidiDispatcher } from '../../src/audio/deskMidi';

// Connect the actual production MIDI messages to both production processors.
// Only AudioContext time and cross-thread MessagePort delivery are simulated.
describe('MIDI desk → browser voice processors',()=>{
  it('opens OSC VOC, requests two HRM voices, then releases both on Note Off',()=>{
    const sampleRate=8000;
    const context={currentTime:0,sampleRate};
    const osc=new FxProcessor({processorOptions:{algorithm:'osc-voc',sampleRate,bypassed:false,parameters:{oscVocMidiChannel:1,mix:1}}});
    const hrm=new FxProcessor({processorOptions:{algorithm:'hrm-auto',sampleRate,bypassed:false,parameters:{hrmAutoMidiChannel:1}}});
    const targets=vi.fn();
    hrm.port.postMessage=targets;
    const bridge=(fx:FxProcessor)=>({port:{postMessage:(data:unknown)=>fx.port.onmessage?.({data})}});
    const oscSlot=Object.assign(Object.create(BrowserWorkletFX.prototype),{node:bridge(osc),algorithm:'osc-voc'});
    const hrmSlot=Object.assign(Object.create(BrowserHrmAutoFX.prototype),{analyzerNode:bridge(hrm)});
    const privateRoute=vi.fn();
    const engine=Object.assign(Object.create(BrowserAudioEngine.prototype),{
      context,inputFxInstances:[oscSlot],trackFxInstances:[hrmSlot],perTrackFxChains:[{sendMidiNote:privateRoute}]
    }) as BrowserAudioEngine;
    const desk=new DeskMidiDispatcher({note:e=>engine.dispatchDeskMidiNote(e),action:vi.fn(),memory:vi.fn()});
    const send=(...bytes:number[])=>desk.dispatch(decodeDeskMessage('din',bytes)!,context.currentTime*1000,{
      bindings:[],notes:true,programChange:false,voiceChannel:1,controlChannel:1
    });
    const render=(start:number)=>{
      const l=new Float32Array(128),r=new Float32Array(128);
      let energy=0;
      for(let frame=start;frame<start+8192;frame+=128){
        const src=Float32Array.from({length:128},(_,i)=>0.25*Math.sin(2*Math.PI*220*(frame+i)/sampleRate));
        hrm.process([[src]],[[l,r]]);
        osc.process([[src]],[[l,r]]);
        if(frame>=start+4096) for(const value of l)energy+=value*value;
      }
      context.currentTime=(start+8192)/sampleRate;
      return Math.sqrt(energy/4096);
    };
    send(0x91,60,100); // different voice channel
    expect(privateRoute).not.toHaveBeenCalled();
    const before=render(0);
    send(0x90,60,100);
    const sounding=render(8192);
    send(0x80,60,0);
    const tail=render(16384);
    expect(privateRoute).toHaveBeenCalledWith(3,expect.objectContaining({note:60,velocity:100,noteOn:true}));
    expect(privateRoute).toHaveBeenLastCalledWith(3,expect.objectContaining({note:60,noteOn:false}));
    expect(targets).toHaveBeenCalledWith(expect.objectContaining({type:'hrm-auto-target',voiceCount:2,activeNoteCount:1}));
    expect(targets).toHaveBeenCalledWith(expect.objectContaining({type:'hrm-auto-target',voiceCount:0,activeNoteCount:0}));
    expect(sounding).toBeGreaterThan(0.0001);
    expect(before).toBeLessThan(sounding*0.01);
    expect(tail).toBeLessThan(sounding*0.01);
  });
});
