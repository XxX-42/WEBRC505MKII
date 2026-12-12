import { describe, expect, it } from 'vitest';
import { sameDeskPatch, buildDeskGraph, parseDeskOverrides, type DeskLink } from '../../src/audio/DeskRouting';

const binding = { deviceId:'test',channel:3,channelCount:2,tracks:[2,4] };
const patch = parseDeskOverrides({ 'desk-mic-1': binding, 'desk-main-l': binding });
const cable: DeskLink = { type:'xlr',a:'mic-2',b:'desk-mic-1' };
const left: DeskLink = { type:'ts',a:'desk-main-l',b:'main-l' };
const right: DeskLink = { type:'ts',a:'main-r',b:'desk-main-r' };
describe('Desktop signal graph', () => {
  it('requires both ends and preserves channel and track selection', () => {
    const result = buildDeskGraph(patch,[cable,{...left,b:null}],'physical',id => id==='mic-2' ? 0.5 : 1);
    expect(result.audioRoutes[0]).toMatchObject({...binding,connected:true,direction:'input',rearPortId:'mic-2',gain:0.5});
    expect(result.audioRoutes[1]).toMatchObject({connected:false,direction:'output'});
  });
  it('masks the disconnected side of a stereo device', () => {
    for (const [links,side] of [[[left],'left'],[[right],'right'],[[left,right],undefined]] as const) {
      expect(buildDeskGraph(patch,links,'physical').audioRoutes[1]).toMatchObject({connected:true,side});
    }
  });
  it('keeps manual routes on unplug only in selection mode', () => {
    expect(buildDeskGraph(patch,[],'select').audioRoutes.every(r=>r.connected)).toBe(true);
    expect(buildDeskGraph(patch,[],'physical').audioRoutes.some(r=>r.connected)).toBe(false);
    expect(buildDeskGraph({},[cable],'physical').audioRoutes).toEqual([]);
  });
  it('compares live native patches independently of order and explicit defaults', () => {
    const graph=buildDeskGraph(patch,[cable,left],'physical').audioRoutes;
    expect(sameDeskPatch(graph.map(r=>({...r,thru:true})).reverse(),graph)).toBe(true);
    expect(sameDeskPatch(graph,[])).toBe(false);
    expect(sameDeskPatch(graph,graph.map(r=>({...r,channel:1})))).toBe(false);
    expect(sameDeskPatch(null,[])).toBe(false);
  });
  it('rejects invalid stored track or channel assignments before applying any route', () => {
    for (const item of [{tracks:[1,1]}, {tracks:[6]}, {channel:0}, {channelCount:3}, {deviceId:''}]) {
      expect(()=>parseDeskOverrides({...patch,'desk-pc-in':{...binding,...item}})).toThrow();
    }
    expect(()=>parseDeskOverrides({'desk-pedal':binding})).toThrow();
  });
});
