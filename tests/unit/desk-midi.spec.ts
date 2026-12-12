import { describe, it, expect, vi } from 'vitest';
import { blankBinding, decodeDeskMessage, DeskMidiDispatcher, parseMidiBindings, resolveMidiBindings, type MidiBinding } from '../../src/audio/deskMidi';

const binding = (target:string, overrides:Partial<MidiBinding> = {}):MidiBinding =>
  ({...blankBinding(0),enabled:true,target,channel:1,...overrides});
const make = () => {
  const callbacks = { note:vi.fn(), action:vi.fn(), memory:vi.fn() };
  const dispatcher = new DeskMidiDispatcher(callbacks);
  const config = {notes:true,controlChannel:1,voiceChannel:1,programChange:true,bindings:[] as MidiBinding[]};
  const send = (port:string,...bytes:number[]) => dispatcher.dispatch(decodeDeskMessage(port,bytes)!,0,config);
  return { ...callbacks,dispatcher,config,send };
};
describe('Wiring desk MIDI assignments', () => {
  it('validates Memory slots without accepting global locks or invalid command targets', () => {
    const b = parseMidiBindings(undefined);
    expect(b).toHaveLength(16);
    expect(parseMidiBindings(b)).toEqual(b);
    b[0]!.locked = true;
    expect(() => parseMidiBindings(b)).toThrow();
    expect(parseMidiBindings(b,true)[0]?.locked).toBe(true);
    b[0]!.target='track.1.clear';
    expect(() => parseMidiBindings(b,true)).toThrow();
  });
  it('applies lock, then Memory, then fallback separately for each source port', () => {
    const mem = binding('track.1.fx',{portId:'A'});
    const common = binding('track.1.stop');
    const both = (g:MidiBinding) => resolveMidiBindings(['A','B'],1,true,[mem],[g]).map(b=>b.target);
    expect(both(common)).toEqual(['track.1.fx','track.1.stop']);
    expect(both({...common,locked:true})).toEqual(['track.1.stop','track.1.stop']);
    expect(resolveMidiBindings(['A','B'],1,false,[mem],[{...common,locked:true}])).toEqual([mem]);
  });
  it('strict mode ignores unsupported control numbers and note assignments; channel zero follows RX CTL', () => {
    const all=[0,1,31,32,63,64,95,96,127].map(number=>binding('master.level',{number,channel:0}));
    all.push(binding('track.1.stop',{type:'note'}));
    const strict=resolveMidiBindings(['din'],4,false,all,[]);
    expect(strict.map(b=>b.number)).toEqual([1,31,64,95]);
    expect(strict.every(b=>b.channel===4)).toBe(true);
    expect(resolveMidiBindings(['din'],4,true,all,[])).toHaveLength(10);
  });
  it('ignores malformed packets, real-time data and non-control channels for Program Change', () => {
    const { send,memory }=make();
    expect(decodeDeskMessage('a',[0xf8])).toBeUndefined();
    expect(decodeDeskMessage('a',[0xb0,12])).toBeUndefined();
    expect(decodeDeskMessage('a',[0xb0,128,20])).toBeUndefined();
    send('a',0xc0,0);send('a',0xc0,98);send('a',0xc0,99);send('a',0xc1,0);
    expect(memory.mock.calls).toEqual([[1],[99]]);
  });
  it('releases an overlapping note only after the last owning input leaves', () => {
    const {send,note,dispatcher}=make();
    send('a',0x90,60,90);send('b',0x90,60,70);send('a',0x90,60,0);
    expect(note).toHaveBeenCalledTimes(1);
    dispatcher.release('b');
    expect(note).toHaveBeenLastCalledWith(expect.objectContaining({note:60,noteOn:false}));
    send('a',0x80,60,95);
    expect(note).toHaveBeenCalledTimes(2);
  });
  it('deduplicates pedal presses and routes release to the original target', () => {
    const {config,send,action,dispatcher}=make();
    config.bindings=[binding('track.1.fx',{portId:'p',mode:'momentary'})];
    send('p',0xb0,1,127);send('p',0xb0,1,127);
    config.bindings=[binding('track.2.rec',{portId:'p'})];
    dispatcher.release();
    send('p',0xb0,1,0);send('p',0xb0,1,127);send('p',0xb0,1,0);
    expect(action.mock.calls.map(([b,v])=>[b.target,v])).toEqual([['track.1.fx',127],['track.1.fx',0],['track.2.rec',127]]);
  });
  it('handles all-notes-off and all-sound-off without stopping another controller', () => {
    const {send,note}=make();
    send('one',0x90,60,127);send('two',0x90,61,127);
    send('one',0xb0,123,0);
    expect(note).toHaveBeenCalledTimes(3);
    expect(note).toHaveBeenLastCalledWith(expect.objectContaining({note:60,noteOn:false}));
    send('two',0xb0,120,0);
    expect(note).toHaveBeenLastCalledWith(expect.objectContaining({note:61,noteOn:false}));
  });
  it('keeps continuous zero values and isolates ports', () => {
    const {send,config,action}=make();
    config.bindings=[binding('inputFx.A.knob',{portId:'c',mode:'continuous'})];
    send('a',0xb0,1,127);send('c',0xb0,1,24);send('c',0xb0,1,0);
    expect(action.mock.calls.map(([,v])=>v)).toEqual([24,0]);
  });
});
