import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import Rc505MidiDesk from '../../src/components/panel/Rc505MidiDesk.vue';
import { parseMidiBindings } from '../../src/audio/deskMidi';
import { midiMemory } from '../../src/composables/useMidiDesk';

const m = vi.hoisted(() => ({
  note:vi.fn(), load:vi.fn(async (_slot:number)=>{}), rec:vi.fn(), stop:vi.fn(), playAll:vi.fn(),
  startRhythm:vi.fn(), stopRhythm:vi.fn(), stopAll:vi.fn(), deskMidi:vi.fn(), tempo:vi.fn()
}));
vi.mock('../../src/audio/AudioEngine',()=>({
  AudioEngine:{getInstance:()=>({
    getUiStatus:()=>({ready:true}),disconnectMidiInput:vi.fn(),dispatchDeskMidiNote:m.note,
    tracks:[{triggerStop:m.stop}],playAllTracks:m.playAll,stopAllTracks:m.stopAll,
    rhythmEngine:{start:m.startRhythm,stop:m.stopRhythm},
  })}
}));
vi.mock('../../src/audio/NativeBridgeClient',()=>({NativeBridgeClient:class { deskMidi=m.deskMidi; }}));
vi.mock('../../src/core/Transport',()=>({Transport:{getInstance:()=>({setBpm:m.tempo})}}));
vi.mock('../../src/composables/useUiLanguage',()=>({useUiLanguage:()=>({language:{value:'zh-CN'}})}));
vi.mock('../../src/composables/useRc505Memory',()=>({useRc505Memory:()=>({state:{busy:false,number:1},load:m.load})}));
vi.mock('../../src/composables/rc505MemoryWiring',async()=>{
  const {shallowRef}=await import('vue');
  return {midiMemory:{browser:shallowRef([]),native:shallowRef([])}};
});
vi.mock('../../src/composables/deviceTrackControllers',()=>({getDeviceTrackController:()=>({handleRecPlay:m.rec})}));
vi.mock('../../src/composables/useFxPanelState',()=>({useFxPanelState:vi.fn()}));
vi.mock('../../src/composables/browserTrackFxParameters',()=>({isBrowserInputFilter:()=>false}));
vi.mock('../../src/composables/deskPedal',()=>({useDeskPedal:vi.fn()}));

class FakePort extends EventTarget {
  id:string;
  name:string;
  state='connected';
  open=vi.fn(async()=>{});
  close=vi.fn(async()=>{});
  constructor(id:string) { super();this.id=id;this.name='MIDI '+id; }
  send(...data:number[]) {
    this.dispatchEvent(Object.assign(new Event('midimessage'),{data:Uint8Array.from(data)}));
  }
}
let wrapper:VueWrapper;
const byId=(id:string)=>wrapper.get('[data-testid="midi-'+id+'"]');
const show=async(mode:'browser'|'native'='browser',connectedDin=true)=>{
  wrapper=mount(Rc505MidiDesk,{props:{mode,open:true,patchMode:'physical',connectedDin,connectedUsb:true},
    global:{stubs:{teleport:true}}});
  if(mode==='browser') await byId('connect').trigger('click');
  await flushPromises();
};
let din:FakePort,usb:FakePort,extra:FakePort;
let access:EventTarget;
beforeEach(()=>{
  vi.clearAllMocks();
  localStorage.clear();
  midiMemory.browser.value=parseMidiBindings(undefined);
  midiMemory.native.value=parseMidiBindings(undefined);
  din=new FakePort('din');
  usb=new FakePort('usb');
  extra=new FakePort('extra');
  access=Object.assign(new EventTarget(),{inputs:new Map([din,usb,extra].map(p=>[p.id,p]))});
  vi.stubGlobal('navigator',{requestMIDIAccess:async()=>access});
});
afterEach(()=>{
  wrapper?.unmount();
  vi.unstubAllGlobals();
  document.body.innerHTML='';
  localStorage.clear();
});
describe('MIDI desk UI and live cable routing',()=>{
  it('learns without firing the target and dispatches on a new press after confirmation',async()=>{
    await show();
    await byId('din').setValue('din');
    await byId('learn').trigger('click');
    din.send(0xb0,21,127);
    await nextTick();
    expect(m.rec).not.toHaveBeenCalled();
    expect(wrapper.get('input[type="number"]').element).toHaveProperty('value','21');
    await byId('apply').trigger('click');
    expect(midiMemory.browser.value[0]).toMatchObject({portId:'din',number:21,enabled:true,target:'track.1.rec'});
    din.send(0xb0,21,0);din.send(0xb0,21,127);din.send(0xb0,21,127);
    expect(m.rec).toHaveBeenCalledTimes(1);
    din.send(0xc0,8);
    expect(m.load).toHaveBeenCalledWith(9);
  });
  it('intercepts a panel selection without firing the picked control',async()=>{
    await show();
    await byId('din').setValue('din');
    document.body.innerHTML='<section data-track-id="1"><button class="stop-disc"></button></section>';
    const stop=document.querySelector<HTMLButtonElement>('button.stop-disc')!;
    const click=vi.fn();
    stop.addEventListener('click',click);
    await byId('pick').trigger('click');
    stop.click();
    await nextTick();
    expect(click).not.toHaveBeenCalled();
    din.send(0xb0,65,127);
    await nextTick();
    await byId('apply').trigger('click');
    din.send(0xb0,65,127);
    expect(m.stop).toHaveBeenCalledTimes(1);
  });
  it('releases held notes on cable or device removal and leaves select mode active without a cable',async()=>{
    await show();
    await byId('din').setValue('din');
    din.send(0x90,60,80);
    await wrapper.setProps({connectedDin:false});
    din.send(0x90,61,80);
    expect(m.note).toHaveBeenCalledTimes(2);
    expect(m.note).toHaveBeenLastCalledWith(expect.objectContaining({note:60,noteOn:false}));
    await wrapper.setProps({patchMode:'select'});
    din.send(0x90,62,80);
    din.state='disconnected';
    access.dispatchEvent(new Event('statechange'));
    expect(m.note).toHaveBeenCalledTimes(4);
    expect(m.note).toHaveBeenLastCalledWith(expect.objectContaining({note:62,noteOn:false}));
    expect(din.close).toHaveBeenCalledTimes(2);
  });
  it('allows extra ports only in expanded mode and follows a single clock',async()=>{
    await show();
    await byId('din').setValue('din');
    await byId('usb').setValue('usb');
    expect(wrapper.find('.extras').exists()).toBe(false);
    await byId('mode').setValue('true');
    await wrapper.get('.extras input').setValue(true);
    extra.send(0x90,60,80);
    expect(m.note).toHaveBeenCalledOnce();
    await byId('clock').setValue('din');
    usb.send(0xfa);din.send(0xfa);din.send(0xfc);
    expect(m.playAll).toHaveBeenCalledOnce();
    expect(m.stopRhythm).toHaveBeenCalledOnce();
    await byId('mode').setValue('false');
    expect(extra.close).toHaveBeenCalledOnce();
    expect(din.close).not.toHaveBeenCalled();
  });
  it('does not erase host configuration on page teardown or replay stale Native PC events',async()=>{
    let active:string[]=[];
    let seq=1;
    m.deskMidi.mockImplementation(async(body?:{ports:string[]})=>{
      if(body) active=body.ports;
      return {inputs:[{id:'din',name:'DIN'}],connected:active,memoryRequest:{seq,slot:7}};
    });
    await show('native');
    expect(m.load).not.toHaveBeenCalled();
    await byId('din').setValue('din');
    await flushPromises();
    expect(active).toEqual(['din']);
    seq++;
    await byId('connect').trigger('click');
    await flushPromises();
    expect(m.load).toHaveBeenCalledExactlyOnceWith(7);
    wrapper.unmount();
    await show('native',false);
    expect(m.load).toHaveBeenCalledOnce();
    expect(active).toEqual(['din']);
    expect(m.deskMidi.mock.calls.filter(([body])=>body).length).toBe(1);
  });
  it('accepts the first Native learning result, sends the resolved assignment and leaves execution to the host',async()=>{
    let active:string[]=[];
    const pressed={portId:'din',type:'cc',number:70,value:127,channel:2,seq:1};
    m.deskMidi.mockImplementation(async(body?:{ports:string[];learn:boolean})=>{
      if(body) active=body.ports;
      return {inputs:[{id:'din',name:'DIN'}],connected:active,learn:body?.learn,lastEvent:body?.learn?pressed:undefined};
    });
    await show('native');
    await byId('din').setValue('din');
    await flushPromises();
    await byId('learn').trigger('click');
    await flushPromises();
    expect(wrapper.get('input[type="number"]').element).toHaveProperty('value','70');
    await byId('apply').trigger('click');
    await flushPromises();
    // A periodic status GET may follow the configuration POST.
    expect(m.deskMidi).toHaveBeenCalledWith(expect.objectContaining({
      ports:['din'],learn:false,bindings:[expect.objectContaining({number:70,channel:2,portId:'din',target:'track.1.rec'})]
    }));
    expect(m.rec).not.toHaveBeenCalled();
  });
  it('serializes host configuration changes including cable removal and select-mode restore',async()=>{
    let unblock!:()=>void;
    let active:string[]=[];
    m.deskMidi.mockImplementation(async(body?:{ports:string[]})=>{
      if(body?.ports.length===1 && body.ports[0]==='din') await new Promise<void>(resolve=>{unblock=resolve;});
      if(body) active=body.ports;
      return {inputs:[{id:'din',name:'DIN'},{id:'usb',name:'USB'}],connected:active};
    });
    await show('native');
    await byId('din').setValue('din');
    await byId('usb').setValue('usb');
    await wrapper.setProps({connectedDin:false});
    expect(active).toEqual([]);
    unblock();
    await flushPromises();
    expect(active).toEqual(['usb']);
    await wrapper.setProps({connectedUsb:false});
    await flushPromises();
    expect(active).toEqual([]);
    await wrapper.setProps({patchMode:'select'});
    await flushPromises();
    expect(active).toEqual(['din','usb']);
  });
});
