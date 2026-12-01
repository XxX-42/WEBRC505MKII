// Device-free callback benchmark: CPU deadlines are not hardware XRUNs.
#include "native_audio_core.hpp"
#include "native_alloc_tracker.hpp"
#if defined(__linux__)
#include <sys/resource.h>
#endif
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <iostream>
#include <vector>
#if defined(_M_IX86) || defined(_M_X64) || defined(__i386__) || defined(__x86_64__)
#include <xmmintrin.h>
#endif
using namespace webrc::native;
#include "native_benchmark_access.hpp"
int main(int argc,char** argv){
 const std::string fpMode=argc>11?argv[11]:"default";
 if(fpMode!="default"&&fpMode!="ftz-daz")return 20;
#if defined(_M_IX86) || defined(_M_X64) || defined(__i386__) || defined(__x86_64__)
 struct RestoreMxcsr { unsigned saved; ~RestoreMxcsr(){_mm_setcsr(saved);} } restoreMxcsr{_mm_getcsr()};
 if(fpMode=="ftz-daz")_mm_setcsr(restoreMxcsr.saved | (1U<<15U) | (1U<<6U));
#else
 if(fpMode=="ftz-daz")return 20;
#endif
 const std::string initialMxcsr =
#if defined(_M_IX86) || defined(_M_X64) || defined(__i386__) || defined(__x86_64__)
     std::to_string(restoreMxcsr.saved);
#else
     "null";
#endif
 const unsigned rate=argc>1?std::stoul(argv[1]):48000, frames=argc>2?std::stoul(argv[2]):64, tracks=argc>3?std::stoul(argv[3]):5;
 const unsigned fxMode=argc>4?std::stoul(argv[4]):1; const bool fx=fxMode!=0;
 const std::string transport=argc>6?argv[6]:"playback";
 const unsigned channels=argc>7?std::stoul(argv[7]):2;
 const std::string supplement=argc>8?argv[8]:"none";
 const std::string boundaries=argc>9?argv[9]:"none";
 const std::string profile=argc>10?argv[10]:"mixed";
 const std::string sharedProfile=argc>12?argv[12]:"mixed";
 if(sharedProfile!="mixed"&&sharedProfile!="preamp"&&sharedProfile!="robot")return 21;
 const bool extras=supplement!="none";
 const unsigned count=argc>5?std::stoul(argv[5]):3000;
 const bool supportedFrames=frames==64||frames==128||frames==256||frames==512||frames==1024;
 if((rate!=44100&&rate!=48000)||!supportedFrames||(tracks!=1&&tracks!=5)||!count||channels<1||channels>2||fxMode>2||(transport!="playback"&&transport!="record"&&transport!="overdub")||(boundaries!="none"&&boundaries!="batch"&&boundaries!="pan")||((boundaries=="batch"||boundaries=="pan")&&(tracks!=5||transport!="playback"))) return 1;
 NativeAudioCore core; if(!NativeAudioCoreTestAccess::prepare(core,rate,frames,channels,transport=="record"?60:1))return 2;
 std::vector<float> input(frames*2),output(frames*2);
 for(unsigned t=0;t<tracks;++t){
  if(!NativeAudioCoreTestAccess::command(core,CommandType::Record,t))return 3;
  for(unsigned b=0;b<(supplement=="live-mono-short"?1U:rate/frames);++b){
   for(unsigned f=0;f<frames;++f){input[channels*f]=.08f*std::sin((b*frames+f)*(110.+t*31.)*6.28318530718/rate);if(channels==2)input[2*f+1]=.07f*std::cos((b*frames+f)*(173.+t*43.)*6.28318530718/rate);}
   if(NativeAudioCoreTestAccess::run(core,input.data(),output.data(),frames))return 3;
  }
  NativeAudioCoreTestAccess::command(core,CommandType::StopRecordOrPlayback,t);NativeAudioCoreTestAccess::run(core,nullptr,output.data(),frames);
  NativeAudioCoreTestAccess::command(core,CommandType::Play,t);NativeAudioCoreTestAccess::run(core,nullptr,output.data(),frames);
 }
 // Stress every track with four active expensive slots; not a claim of global worst-case.
 const char* heavyIds[]={"preamp","dist","robot","reverb"};
 const char* realisticIds[]={"chorus","fractional_delay","dynamics","reverb"};
 const char** ids=fxMode==2?realisticIds:heavyIds;
 const char* singleIds[]={profile.c_str(),profile.c_str(),profile.c_str(),profile.c_str()};
 if(profile!="mixed"){if(profile!="preamp"&&profile!="dist"&&profile!="robot"&&profile!="reverb")return 19;ids=singleIds;}
 if(fx) for(unsigned t=0;t<tracks;++t)for(unsigned s=0;s<4;++s){std::string err;if(!core.setNativeCatalogSlot(static_cast<NativeEffectSlot>(s),ids[s],{},false,err,NativeCatalogFxPath::Track,t+1)){std::cerr<<err;return 4;}}
 if(extras){
  const char* inIds[]={"filter.lpf","manual_pan","dynamics","radio"};const char* sharedIds[]={"chorus","reverb","tape_echo","stereo_enhance"};std::string error;
  if(sharedProfile!="mixed")for(unsigned s=0;s<4;++s){inIds[s]=sharedProfile.c_str();sharedIds[s]=sharedProfile.c_str();}
  for(unsigned s=0;s<4;++s){if(!core.setNativeCatalogSlot(static_cast<NativeEffectSlot>(s),inIds[s],{},false,error,NativeCatalogFxPath::Input,0)||!core.setNativeCatalogSlot(static_cast<NativeEffectSlot>(s),sharedIds[s],{},false,error,NativeCatalogFxPath::Track,0))return 14;}
  NativeRhythmConfig rhythm;rhythm.enabled=true;if(!core.setNativeRhythmConfig(rhythm,error))return 14;
  if(supplement=="live-mono"||supplement=="live-poly"||supplement=="live-mono-short"){NativePitchConfig pitch;pitch.enabled=true;pitch.trackId=1;pitch.semitones=7;pitch.mode=supplement=="live-poly"?NativePitchMode::LivePolyPhaseVocoder:NativePitchMode::LiveMonoKeepPitch;if(!core.setNativePitchConfig(pitch,error))return 14;}
 }
 float inputFxPeak=0;std::size_t rhythmVoices=0;
 for(unsigned b=0;b<1000;++b){if(NativeAudioCoreTestAccess::run(core,extras?input.data():nullptr,output.data(),frames))return 5;if(extras){inputFxPeak=std::max(inputFxPeak,NativeAudioCoreTestAccess::inputFxPeak(core,frames));rhythmVoices=std::max(rhythmVoices,NativeAudioCoreTestAccess::activeVoices(core));}}
 if(extras&&(!NativeAudioCoreTestAccess::extraRoutesHealthy(core)||inputFxPeak<=0||!rhythmVoices))return 15;
 if(fx&&!NativeAudioCoreTestAccess::healthy(core,tracks))return 6;
 if(transport=="record")for(unsigned t=0;t<tracks;++t)if(!NativeAudioCoreTestAccess::command(core,CommandType::Clear,t))return 11;
 if(transport!="playback")for(unsigned t=0;t<tracks;++t)if(!NativeAudioCoreTestAccess::command(core,transport=="record"?CommandType::Record:CommandType::ToggleOverdub,t))return 11;
 std::vector<double> ns;ns.reserve(count);std::uint64_t hash=14695981039346656037ULL;double peak=0,sum=0;unsigned over=0;bool stereo=false;
 const double budget=1e9*frames/rate;
#if defined(NATIVE_BENCH_BASELINE_NO_BATCH)
 if(boundaries=="batch"){std::cerr<<"batch boundary workload not supported by baseline";return 18;}
#else
 if(boundaries=="batch"||boundaries=="pan") NativeAudioCoreTestAccess::setRunning(core,true);
#endif
 std::array<std::uint64_t,kNativeTrackCount> panRevisions{};
 const std::string effectiveMxcsr =
#if defined(_M_IX86) || defined(_M_X64) || defined(__i386__) || defined(__x86_64__)
     std::to_string(_mm_getcsr());
#else
     "null";
#endif
 for(unsigned b=0;b<count;++b){
#if !defined(NATIVE_BENCH_BASELINE_NO_BATCH)
  if(boundaries=="batch") {
   const auto baseline=core.getStatus();
   std::array<std::uint64_t,kNativeTrackCount> revisions{},accepted{},provenance{};
   std::array<double,kNativeTrackCount> bpm{};
   for(std::size_t track=0;track<kNativeTrackCount;++track) revisions[track]=baseline.nativeScheduledLoop[track].requestedRevision;
   std::uint64_t batchId=0;std::string error;
   if(!core.scheduleNativeTrackTransportBatch(0x1fU,(b%2U)==0U?NativeScheduledLoopAction::Stop:NativeScheduledLoopAction::Play,
       baseline.nativeSampleFrame,baseline.nativeSampleFrame+frames/2U,baseline.nativeTrackStates,revisions,
       baseline.nativeRecordStopRequested,bpm,provenance,0U,1U,b+1U,error,&batchId,&accepted)) {std::cerr<<error;return 17;}
  }
#endif
  if(boundaries=="pan") {
   const int pan=(b%2U)==0U?25:-25;
   for(std::size_t track=0;track<kNativeTrackCount;++track){
    std::uint64_t accepted=0;std::string error;
    if(!core.setNativeTrackPan(track,pan,panRevisions[track],accepted,error)||accepted!=panRevisions[track]+1U){std::cerr<<error;return 22;}
    panRevisions[track]=accepted;
   }
  }
  test_alloc::beginTracking();auto start=std::chrono::steady_clock::now();if(NativeAudioCoreTestAccess::run(core,(transport=="playback"&&!extras)?nullptr:input.data(),output.data(),frames))return 7;
  double elapsed=std::chrono::duration<double,std::nano>(std::chrono::steady_clock::now()-start).count();test_alloc::endTracking();ns.push_back(elapsed);sum+=elapsed;over+=elapsed>budget;
  if(boundaries=="pan") {
   const auto applied=core.getStatus();const int pan=(b%2U)==0U?25:-25;
   for(std::size_t track=0;track<kNativeTrackCount;++track)
    if(applied.nativePanRequestedRevision[track]!=panRevisions[track]||applied.nativePanAppliedRevision[track]!=panRevisions[track]||
       applied.nativeTrackRequestedPans[track]!=pan||applied.nativeTrackPans[track]!=pan){std::cerr<<"PAN callback acknowledgement mismatch";return 23;}
  }
  for(unsigned f=0;f<frames;++f)stereo|=output[2*f]!=output[2*f+1];
  for(float v:output){if(!std::isfinite(v))return 8;peak=std::max(peak,std::abs(double(v)));std::uint32_t bits;std::memcpy(&bits,&v,4);hash^=bits;hash*=1099511628211ULL;}
 }
 if(fx&&!NativeAudioCoreTestAccess::healthy(core,tracks))return 9;
 const auto status=core.getStatus();
 if(extras&&(!NativeAudioCoreTestAccess::extraRoutesHealthy(core)||!status.nativeRhythmEnabled))return 15;
 if((supplement=="live-mono"||supplement=="live-poly")&&!status.nativePitchActive)return 16;
 if(supplement=="live-mono-short" && (status.nativePitchActive || status.nativePitchFallbackReason!=NativePitchFallbackReason::LoopShorterThanLatency))return 16;
 const auto expected=transport=="record"?LooperState::Recording:transport=="overdub"?LooperState::Overdubbing:
     boundaries=="batch" && (count%2U)!=0U?LooperState::Stopped:LooperState::Playing;
 for(unsigned t=0;t<tracks;++t){if(status.nativeTrackStates[t]!=expected)return 12;if(transport=="record"&&NativeAudioCoreTestAccess::recordedFrames(core,t)!=static_cast<std::size_t>(count)*frames)return 13;}
 std::uint64_t peakRssKiB=0;
#if defined(__linux__)
 rusage usage{};if(getrusage(RUSAGE_SELF,&usage)==0)peakRssKiB=usage.ru_maxrss;
#endif
 std::sort(ns.begin(),ns.end());auto q=[&](double p){return ns[std::min(ns.size()-1,static_cast<size_t>(std::ceil(p*ns.size())-1))];};
 std::cout<<"{\"sampleRate\":"<<rate<<",\"supplement\":\""<<supplement<<"\",\"fpMode\":\""<<fpMode<<"\",\"initialMxcsr\":"<<initialMxcsr<<",\"effectiveMxcsr\":"<<effectiveMxcsr<<",\"sharedProfile\":\""<<sharedProfile<<"\",\"profile\":\""<<profile<<"\",\"boundaries\":\""<<boundaries<<"\",\"inputFxPeak\":"<<inputFxPeak<<",\"rhythmVoicesObserved\":"<<rhythmVoices<<",\"frames\":"<<frames<<",\"tracks\":"<<tracks<<",\"inputChannels\":"<<channels<<",\"transport\":\""<<transport<<"\",\"fxMode\":"<<fxMode<<",\"fx\":"<<(fx?"true":"false")<<",\"callbacks\":"<<count<<",\"meanNs\":"<<sum/count<<",\"p50Ns\":"<<q(.5)<<",\"p95Ns\":"<<q(.95)<<",\"p99Ns\":"<<q(.99)<<",\"p999Ns\":"<<q(.999)<<",\"maxNs\":"<<ns.back()<<",\"cpuBudgetExceedances\":"<<over<<",\"budgetNs\":"<<budget<<",\"peak\":"<<peak<<",\"peakRssKiB\":"<<peakRssKiB<<",\"callbackAllocations\":"<<test_alloc::count()<<",\"stereoDistinct\":"<<(stereo?"true":"false")<<",\"hash\":\""<<hash<<"\",\"hardwareStatus\":\"HARDWARE_BLOCKED\"}\n";
 return !test_alloc::count()&&(transport=="record"||((channels==1||stereo)&&peak>0))?0:10;
}
