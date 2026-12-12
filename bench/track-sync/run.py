"""python bench/track-sync/run.py [label] [callbacks-per-replicate] [cpu-index]"""
import ctypes, datetime, hashlib, json, math, os, pathlib, platform, subprocess, sys
P=pathlib.Path
here=P(__file__).resolve().parent
root=here.parents[1]
label=sys.argv[1] if len(sys.argv)>1 else datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
if P(label).name!=label or label in ("",".",".."): raise ValueError("invalid label")
count=int(sys.argv[2]) if len(sys.argv)>2 else 5000
cpu=int(sys.argv[3]) if len(sys.argv)>3 else None
if cpu is not None:
    k=ctypes.WinDLL("kernel32",use_last_error=True)
    k.GetCurrentProcess.restype=ctypes.c_void_p
    k.SetProcessAffinityMask.argtypes=[ctypes.c_void_p,ctypes.c_size_t]
    if not k.SetProcessAffinityMask(k.GetCurrentProcess(),1<<cpu):
        raise ctypes.WinError(ctypes.get_last_error())
out=here/"results"/label
out.mkdir(parents=True,exist_ok=False)
exe={k:here/("build-"+k)/"v7.exe" for k in ("base","current")}
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def digests():
    return [s.split()[-1] for s in subprocess.check_output([sys.executable,here/"build.py","--check"],text=True).splitlines()]
meta=dict(time=datetime.datetime.now().astimezone().isoformat(),machine=platform.platform(),processor=platform.processor(),cpu=cpu,
          base="3dde6092e989168132683698210655b93ca6bb2c",sourceDigestsLiveCurrentBase=digests(),
          currentHead=subprocess.check_output(["git","rev-parse","HEAD"],cwd=root,text=True).strip(),
          hashes={k:sha(v) for k,v in exe.items()},harness=sha(here/"v7.cpp"),compiler="MSVC x64 CMake Release",
          hz=48000,channels=2,tracks=5,callbacksPerReplica=count,scope="NativeAudioCore::audioCallback wall clock, NO_HARDWARE, controls outside timer, no MIDI driver or FX, no physical XRUN measurement")
(out/"metadata.json").write_text(json.dumps(meta,indent=2))
def measure(samples,n):
    values=sorted(samples)
    budget=1e9*n/48000
    def q(p): return values[math.ceil(len(values)*p)-1]/1000
    return dict(samples=len(values),p50us=q(.5),p99us=q(.99),p999us=q(.999),maxus=q(1),over=sum(x>budget for x in values),budgetus=round(budget/1000,3))
fields=("nonfinite","silentBlocks","newCalls","queueOverflow","queueUnderflow","controlReject","telemetryNonfinite","telemetryDeadlineMiss","telemetryEvaluated")
def cpu_clock():
    k=ctypes.WinDLL('kernel32', use_last_error=True)
    idle,system,user=(ctypes.c_uint64() for i in range(3))
    if not k.GetSystemTimes(ctypes.byref(idle),ctypes.byref(system),ctypes.byref(user)):
        raise ctypes.WinError(ctypes.get_last_error())
    return idle.value,system.value+user.value
def cpu_load(t1,t2):return round((1-(t2[0]-t1[0])/(t2[1]-t1[1]))*100,2)
first=cpu_clock()
rows=[]
for n in (48,128):
    for mode in ("steady","pan_dub","speed"):
        collected={}
        for i,letter in enumerate("ABBA" if mode!="speed" else "BB"):
            k="base" if letter=="A" else "current"
            begin=cpu_clock()
            p=subprocess.run([exe[k],str(n),mode,str(count)],text=True,capture_output=True,timeout=90,cwd=here)
            if p.returncode: raise RuntimeError((k,mode,n,p.returncode,p.stderr,p.stdout[:300]))
            data=json.loads(p.stdout)
            data["version"]=k
            data["systemBusyPct"]=cpu_load(begin,cpu_clock())
            assert (data["mode"],data["frames"],len(data["ns"]))==(mode,n,count)
            data.update(measure(data["ns"],n))
            (out/f"{n}-{mode}-{i+1}-{k}.json").write_text(json.dumps(data))
            collected.setdefault(k,[]).append(data)
        hashes=set(r["pcmHash"] for records in collected.values() for r in records)
        for k,records in collected.items():
            samples=[v for r in records for v in r["ns"]]
            summary=dict(version=k,frames=n,mode=mode,**measure(samples,n),**{f:sum(r[f] for r in records) for f in fields},
                         hashMatched=len(hashes)==1,pcmHash=records[0]["pcmHash"])
            summary['systemBusyPct']=[r['systemBusyPct'] for r in records]
            print(json.dumps(summary),flush=True)
            rows.append(summary)
meta["systemBusyPct"]=cpu_load(first,cpu_clock())
meta["afterDigestsLiveCurrentBase"]=digests()
(out/"metadata.json").write_text(json.dumps(meta,indent=2))
(out/"summary.json").write_text(json.dumps(rows,indent=2))
print(out,flush=True)
