// Builds with the repository's NO_HARDWARE RtAudio stub. No audio stream/port.
#include "native_audio_core.hpp"
#include "native_alloc_tracker.hpp"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
using namespace webrc::native;
constexpr unsigned rate = 48000, warm = 512, tracks = 5;
constexpr double tau = 6.283185307179586;
void require(bool ok, const char* context) {
    if (!ok) { std::fprintf(stderr, "v7: %s\n", context); std::exit(1); }
}
namespace webrc::native {
// Same device-free setup as tests/native_benchmark_access.hpp. Seed a
// deterministic stereo loop and 120 BPM metadata per track before timing.
struct NativeAudioCoreTestAccess {
    static void prepare(NativeAudioCore& c, unsigned frames, bool dub) {
        EngineConfig cfg; cfg.sampleRate=rate; cfg.bufferFrames=frames;
        c.currentConfig_=cfg; c.inputChannels_=2; c.nativeLooperMaxRecordSeconds_=1;
        require(c.outputStage_->prepare(rate) && c.nativeInputFxBank_.prepare(rate)
             && c.nativePitchProcessor_->prepare(rate,70,1200) && c.nativePolyPitchProcessor_->prepare(rate)
             && c.nativeRhythmEngine_.prepare(rate) && c.nativeRhythmEngine_.setConfig(c.nativeRhythmConfig_,0), "prepare");
        std::vector<float> pcm(2*rate);
        for(unsigned t=0; t<tracks; ++t) {
            auto& loop=c.looperForTrack(t);
            for(unsigned i=0;i<rate;++i) {
                pcm[2*i]=float(.065*std::sin(tau*(113+43*t)*i/rate));
                pcm[2*i+1]=float(.058*std::cos(tau*(191+51*t)*i/rate));
            }
            require(loop.prepare(rate,1,2) && loop.writeEmptyStereoLoopSlice(pcm.data(),0,rate),"PCM");
            loop.restoreMetadata({dub && t==4 ? LooperState::Overdubbing : LooperState::Playing,rate,rate,0});
            double bpm=120; std::uint64_t bits; std::memcpy(&bits,&bpm,8);
            c.originalTempoBpmBits_[t].store(bits);
        }
        c.engineRunning_.store(true);
    }
    static void stop(NativeAudioCore& c){ c.engineRunning_.store(false); }
    static int run(NativeAudioCore& c, float* in, float* out, unsigned n) {
        return NativeAudioCore::audioCallback(out,in,n,0,0,&c);
    }
    static void verify(NativeAudioCore& c, bool dub, double bpm, unsigned phase) {
        for(unsigned t=0;t<tracks;++t) {
            auto& loop=c.looperForTrack(t);
            require(loop.state()==(dub && t==4 ? LooperState::Overdubbing : LooperState::Playing), "track state");
            require(loop.loopLengthSamples()==rate,"loop length");
#ifdef V7_CURRENT
            const double expect = bpm && t<4 ? bpm/120 * ((t+phase)%2 ? 2.0 : 0.5) : 1.0;
            require(std::abs(loop.tempoRatio()-expect)<1e-8,"speed not applied");
#endif
        }
    }
};
}
int main(int argc,char** argv) {
    require(argc==4,"v7.exe 48|128 steady|pan_dub|speed COUNT");
    const unsigned n=std::stoul(argv[1]), count=std::stoul(argv[3]);
    const std::string mode=argv[2];
    const bool speed=mode=="speed", dynamic=mode!="steady";
    require((n==48 || n==128) && count>=100 && count<=50000 && (speed || !dynamic || mode=="pan_dub"), "bad workload");
#ifndef V7_CURRENT
    require(!speed,"baseline does not support XFADE");
#endif
    using A=NativeAudioCoreTestAccess;
    auto storage=std::make_unique<NativeAudioCore>(); auto& core=*storage;
    A::prepare(core,n,dynamic);
    std::vector<float> in(n*2), out(n*2);
    for(unsigned i=0;i<n;++i) { in[i*2]=float(.003*std::sin(tau*i/n)); in[2*i+1]=float(.002*std::cos(tau*i/n)); }
    std::array<std::uint64_t,tracks> revisions{};
    unsigned phase=0; double bpm=0;
    std::uint64_t settingsRev=0;
    std::string error;
    auto configure=[&](unsigned b) {
        if(dynamic) {
            for(unsigned t=0;t<tracks;++t) {
                std::uint64_t rev=0;
                require(core.setNativeTrackPan(t,(b+t)%2?25:-25,revisions[t],rev,error),"PAN");
                require(rev==revisions[t]+1,"PAN revision");
                revisions[t]=rev;
            }
        }
#ifdef V7_CURRENT
        if(speed) {
            if(b%64==0) {
                phase=(b/64)%2;
                Rc505Settings settings;
                for(unsigned t=0;t<4;++t) {
                    auto& track=settings.tracks[t];
                    track.tempoMode=track.tempoSync=1;
                    track.speed=(t+phase)%2 ? 2 : 0;
                }
                require(core.setRc505Settings(settings,error,&settingsRev),"speed revision");
            }
            if(b%8==0) {
                bpm=122.0+0.05*((b/8)%41);
                require(core.setMidiTempo(bpm),"synthetic MIDI BPM");
            }
        }
#endif
    };
    for(unsigned b=0;b<warm;++b) {
        configure(b);
        require(!A::run(core,in.data(),out.data(),n),"warmup callback");
    }
    A::verify(core,dynamic,bpm,phase);
    const auto before=core.getStatus().callbackTelemetry;
    std::vector<long long> samples(count);
    const auto initialAllocs=test_alloc::count();
    unsigned nonfinite=0, silent=0;
    std::uint64_t hash=14695981039346656037ULL;
    double peak=0;
    for(unsigned b=0;b<count;++b) {
        configure(warm+b);
        test_alloc::beginTracking();
        const auto start=std::chrono::steady_clock::now();
        const auto result=A::run(core,in.data(),out.data(),n);
        const auto end=std::chrono::steady_clock::now();
        test_alloc::endTracking();
        samples[b]=std::chrono::duration_cast<std::chrono::nanoseconds>(end-start).count();
        require(result==0,"audioCallback");
        A::verify(core,dynamic,bpm,phase);
        bool audible=false;
        for(float v:out) {
            nonfinite+=!std::isfinite(v);
            audible|=std::abs(v)>1e-7f;
            peak=std::max(peak,std::abs(double(v)));
            std::uint32_t bits; std::memcpy(&bits,&v,4); hash^=bits; hash*=1099511628211ULL;
        }
        silent+=!audible;
    }
    const auto status=core.getStatus();
    if(dynamic) for(unsigned t=0;t<tracks;++t) require(status.nativePanAppliedRevision[t]==revisions[t],"PAN acknowledgment");
#ifdef V7_CURRENT
    if(speed) require(status.rc505SettingsAppliedRevision==settingsRev,"speed acknowledgment");
#endif
    const auto after=status.callbackTelemetry;
    A::stop(core);
    require(after.callbackCount-before.callbackCount==count,"callback count");
    require(after.hardwareCallbackCount==0,"unexpected hardware");
    std::printf("{\"frames\":%u,\"mode\":\"%s\",\"callbacks\":%u,\"warmup\":%u,\"pcmHash\":\"%016llx\",\"peak\":%.8f,"
        "\"nonfinite\":%u,\"silentBlocks\":%u,\"newCalls\":%zu,\"queueOverflow\":%llu,\"queueUnderflow\":%llu,"
        "\"controlReject\":%llu,\"telemetryNonfinite\":%llu,\"telemetryDeadlineMiss\":%llu,\"telemetryEvaluated\":%llu,\"ns\":[",
        n,mode.c_str(),count,warm,hash,peak,nonfinite,silent,test_alloc::count()-initialAllocs,
        after.audioQueueOverflow-before.audioQueueOverflow,after.audioQueueUnderflow-before.audioQueueUnderflow,
        after.controlQueueReject-before.controlQueueReject,after.nonFiniteOutput-before.nonFiniteOutput,
        after.deadlineMiss-before.deadlineMiss,after.deadlineEvaluatedCallbacks-before.deadlineEvaluatedCallbacks);
    for(unsigned i=0;i<count;++i) std::printf("%s%lld", i ? "," : "",samples[i]);
    std::puts("]}");
}
