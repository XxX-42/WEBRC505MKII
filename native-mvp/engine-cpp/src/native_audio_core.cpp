#include "native_audio_core.hpp"
#include "native_route_streams.hpp"
#include "native_official_fx.hpp"
#include "native_hrm_auto_processor.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <new>
#include <sstream>
#include <stdexcept>
#include <thread>

namespace webrc::native {

#if defined(NATIVE_CALLBACK_NO_HARDWARE)
std::atomic<NativeAudioCore::CallbackCommandTestHook> NativeAudioCore::callbackCommandTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::callbackCommandTestContext_{nullptr};
std::atomic<NativeAudioCore::CallbackEntryTestHook> NativeAudioCore::callbackEntryTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::callbackEntryTestContext_{nullptr};
std::atomic<NativeAudioCore::CallbackBeforeEnterTestHook> NativeAudioCore::callbackBeforeEnterTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::callbackBeforeEnterTestContext_{nullptr};
std::atomic<NativeAudioCore::CallbackEntryTestHook> NativeAudioCore::callbackBeforeBatchPublishTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::callbackBeforeBatchPublishTestContext_{nullptr};
std::atomic<NativeAudioCore::AutoRecBeforeTriggerTestHook> NativeAudioCore::autoRecBeforeTriggerTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::autoRecBeforeTriggerTestContext_{nullptr};
std::atomic<NativeAudioCore::AutoRecBeforeTriggerTestHook> NativeAudioCore::autoRecAfterClaimTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::autoRecAfterClaimTestContext_{nullptr};
std::atomic<NativeAudioCore::CallbackCommandTestHook> NativeAudioCore::autoRecBeforeStopGuardTestHook_{nullptr};
std::atomic<void*> NativeAudioCore::autoRecBeforeStopGuardTestContext_{nullptr};
#endif

namespace {

constexpr std::uint8_t kLegacyFilterQParameterIndex = 0xFFU;
constexpr std::uint8_t kOfficialTempoParameterIndex = 0xFEU;
constexpr std::uint8_t kOfficialMeterParameterIndex = 0xFDU;
constexpr unsigned int kNativeBounceSwitchBits = 1U + static_cast<unsigned int>(kNativeTrackCount) * 2U;
constexpr std::uint64_t kNativeBounceSwitchMask = (1ULL << kNativeBounceSwitchBits) - 1ULL;
static_assert(kNativeBounceSwitchBits == 11U &&
    (NativeAudioCore::kMaximumSafeProjectContentRevision << kNativeBounceSwitchBits) <=
        std::numeric_limits<std::uint64_t>::max() - kNativeBounceSwitchMask,
    "Native Bounce settings and safe revision must fit one atomic snapshot");

static_assert(std::atomic<std::uint64_t>::is_always_lock_free,
    "project-load revisions are updated on the audio callback and must remain lock-free");
static_assert(std::atomic<std::uint64_t>::is_always_lock_free,
    "original tempo metadata is published on the audio callback and must remain lock-free");
static_assert(std::atomic<std::uint64_t>::is_always_lock_free &&
    std::atomic<unsigned int>::is_always_lock_free && std::atomic<bool>::is_always_lock_free,
    "Native Rhythm phase publication must use lock-free atomics on the audio callback");
static_assert(std::atomic<unsigned int>::is_always_lock_free && std::atomic<bool>::is_always_lock_free,
    "callback telemetry uses only lock-free fixed-size atomics");
static_assert(std::atomic<unsigned int>::is_always_lock_free,
    "callback stop fencing must use a lock-free active-callback counter");

void advanceProjectRevision(std::atomic<std::uint64_t>& revision) noexcept {
    auto observed = revision.load(std::memory_order_relaxed);
    while (observed < NativeAudioCore::kMaximumSafeProjectContentRevision) {
        if (revision.compare_exchange_weak(
                observed,
                observed + 1U,
                std::memory_order_release,
                std::memory_order_relaxed)) {
            return;
        }
    }
}

std::uint64_t originalTempoBits(std::optional<double> bpm) noexcept {
    if (!bpm.has_value()) return 0U;
    std::uint64_t bits = 0U;
    static_assert(sizeof(bits) == sizeof(*bpm), "tempo metadata requires binary64 storage");
    std::memcpy(&bits, &*bpm, sizeof(bits));
    return bits;
}

std::optional<double> originalTempoFromBits(std::uint64_t bits) noexcept {
    if (bits == 0U) return std::nullopt;
    double bpm = 0.0;
    std::memcpy(&bpm, &bits, sizeof(bpm));
    if (!std::isfinite(bpm) || bpm < 40.0 || bpm > 300.0) return std::nullopt;
    return bpm;
}

std::uint64_t encodeNativeBounceSnapshot(const NativeBounceSettings& settings, std::uint64_t revision) noexcept {
    std::uint64_t switches = settings.bounceSw ? 1ULL : 0ULL;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (settings.bounceIn[track]) switches |= 1ULL << (1U + static_cast<unsigned int>(track));
        if (settings.bounceTrack[track]) switches |= 1ULL << (1U + static_cast<unsigned int>(kNativeTrackCount) + static_cast<unsigned int>(track));
    }
    return (revision << kNativeBounceSwitchBits) | switches;
}

NativeBounceSettings decodeNativeBounceSettings(std::uint64_t snapshot) noexcept {
    const std::uint64_t switches = snapshot & kNativeBounceSwitchMask;
    NativeBounceSettings settings{};
    settings.bounceSw = (switches & 1ULL) != 0U;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        settings.bounceIn[track] = (switches & (1ULL << (1U + static_cast<unsigned int>(track)))) != 0U;
        settings.bounceTrack[track] = (switches & (1ULL << (1U + static_cast<unsigned int>(kNativeTrackCount) + static_cast<unsigned int>(track)))) != 0U;
    }
    return settings;
}

std::uint64_t nativeBounceSnapshotRevision(std::uint64_t snapshot) noexcept {
    return snapshot >> kNativeBounceSwitchBits;
}

RtAudio::Api toRtAudioApi(Backend backend) {
    return backend == Backend::Asio ? RtAudio::WINDOWS_ASIO : RtAudio::WINDOWS_WASAPI;
}

std::string makeDeviceId(const std::string& backend, unsigned int deviceId) {
    return backend + ":" + std::to_string(deviceId);
}

bool parseDeviceId(const std::string& raw, unsigned int& outDeviceId) {
    const auto separator = raw.find(':');
    const auto numeric = separator == std::string::npos ? raw : raw.substr(separator + 1);
    try {
        outDeviceId = static_cast<unsigned int>(std::stoul(numeric));
        return true;
    } catch (...) {
        return false;
    }
}

bool nativeRhythmMeasureBoundaryFrame(
    std::uint64_t originFrame, std::uint64_t measureOrdinal, unsigned int sampleRate, double bpm,
    unsigned int meterNumerator, unsigned int meterDenominator, std::uint64_t& absoluteFrame) noexcept {
    const auto stepsNumerator = static_cast<std::uint64_t>(meterNumerator) * 16U;
    if (sampleRate == 0U || meterDenominator == 0U || stepsNumerator == 0U ||
        stepsNumerator % meterDenominator != 0U || !std::isfinite(bpm) || bpm <= 0.0) return false;
    const auto stepsPerMeasure = stepsNumerator / meterDenominator;
    if (stepsPerMeasure == 0U || measureOrdinal > std::numeric_limits<std::uint64_t>::max() / stepsPerMeasure) return false;
    const auto stepOrdinal = measureOrdinal * stepsPerMeasure;
    const double stepOffset = static_cast<double>(stepOrdinal) * static_cast<double>(sampleRate) * 15.0 / bpm;
    const auto remaining = std::numeric_limits<std::uint64_t>::max() - originFrame;
    if (!std::isfinite(stepOffset) || stepOffset < 0.0 || stepOffset >= static_cast<double>(remaining)) return false;
    const auto roundedOffset = static_cast<std::uint64_t>(std::floor(stepOffset + 0.5));
    if (roundedOffset > remaining) return false;
    absoluteFrame = originFrame + roundedOffset;
    return true;
}

} // namespace

std::string backendToString(Backend backend) {
    return backend == Backend::Asio ? "ASIO" : "WASAPI";
}

std::string looperStateToString(LooperState state) {
    switch (state) {
    case LooperState::Recording: return "Recording";
    case LooperState::Stopped: return "Stopped";
    case LooperState::Playing: return "Playing";
    case LooperState::Overdubbing: return "Overdubbing";
    case LooperState::Empty:
    default: return "Empty";
    }
}

std::optional<Backend> backendFromString(const std::string& raw) {
    if (raw == "WASAPI") return Backend::Wasapi;
    if (raw == "ASIO") return Backend::Asio;
    return std::nullopt;
}

NativeAudioCore::NativeAudioCore()
    : deviceCatalog_(buildCatalog()),
      looper_(48000U, 0U, 2U),
      additionalLoopers_{
          LooperCore(48000U, 0U, 2U), LooperCore(48000U, 0U, 2U),
          LooperCore(48000U, 0U, 2U), LooperCore(48000U, 0U, 2U)
      } {
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        nativeTrackFxApplyApplied_[track].store(true, std::memory_order_relaxed);
        nativeTrackFxApplyAppliedRevision_[track].store(0U, std::memory_order_relaxed);
        nativeTrackFxApplySemanticRevision_[track].store(0U, std::memory_order_relaxed);
        nativeTrackFxApplyFaultRevision_[track].store(0U, std::memory_order_relaxed);
        nativeTrackFxApplyPeak_[track].store(0.0f, std::memory_order_relaxed);
        nativeTrackFxApplyRms_[track].store(0.0f, std::memory_order_relaxed);
        nativeLoopTransportAppliedRevision_[track].store(0U, std::memory_order_relaxed);
        nativeLoopTransportFaultRevision_[track].store(0U, std::memory_order_relaxed);
        nativeLoopTransportAppliedOneShot_[track].store(false, std::memory_order_relaxed);
        nativeLoopTransportAppliedReverse_[track].store(false, std::memory_order_relaxed);
    }
}

NativeAudioCore::~NativeAudioCore() {
    std::string ignored;
    stop(ignored);
}

DeviceCatalog NativeAudioCore::getDeviceCatalog() const {
    std::lock_guard<std::mutex> lock(controlMutex_);
    return deviceCatalog_;
}

DeviceCatalog NativeAudioCore::refreshDeviceCatalogIfStopped() {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (!engineRunning_.load(std::memory_order_acquire)) deviceCatalog_ = buildCatalog();
    return deviceCatalog_;
}

std::optional<EngineConfig> NativeAudioCore::getCurrentConfig() const {
    std::lock_guard<std::mutex> lock(controlMutex_);
    return currentConfig_;
}

NativeAudioCore::CallbackTelemetryScope::CallbackTelemetryScope(NativeAudioCore& owner, unsigned int callbackKind,
    void* outputBuffer, const void* inputBuffer, unsigned int bufferFrames, RtAudioStreamStatus status) noexcept
    : started(std::chrono::steady_clock::now()), core(owner), output(outputBuffer), frames(bufferFrames),
      kind(callbackKind), sampleRate(owner.currentConfig_ ? owner.currentConfig_->sampleRate : 0U) {
    core.telemetryCallbacksByKind_[kind].fetch_add(1U, std::memory_order_relaxed);
    const bool hardware = core.hardwareStreamOpened_.load(std::memory_order_acquire);
    if (hardware) core.telemetryHardwareCallbacks_.fetch_add(1U, std::memory_order_relaxed);
    // RtAudio.h defines INPUT_OVERFLOW=0x1, OUTPUT_UNDERFLOW=0x2.
    const std::array<bool, 3U> flags{{(status & 0x1U) != 0U, (status & 0x2U) != 0U, (status & ~0x3U) != 0U}};
    for (std::size_t index=0U; index<flags.size(); ++index) if (flags[index]) {
        core.telemetryStatusFlags_[index].fetch_add(1U, std::memory_order_relaxed);
        if (hardware) core.telemetryHardwareStatusFlags_[index].fetch_add(1U, std::memory_order_relaxed);
    }
    if (frames > kMaxCallbackFrames) core.telemetryOversizeCallback_.fetch_add(1U, std::memory_order_relaxed);
    if (inputBuffer != nullptr && frames <= kMaxCallbackFrames && core.inputChannels_ <= 2U) {
        const auto* input = static_cast<const float*>(inputBuffer);
        const std::size_t samples = static_cast<std::size_t>(frames) * core.inputChannels_;
        for (std::size_t index=0U; index<samples; ++index) if (!std::isfinite(input[index])) {
            core.telemetryNonFiniteInput_.fetch_add(1U, std::memory_order_relaxed); break;
        }
    }
}

NativeAudioCore::CallbackTelemetryScope::~CallbackTelemetryScope() noexcept {
    // Split render writes to the physical (possibly mono) destination.
    // Duplex processing sees the stereo scratch before the final downmix.
    const auto channels = kind == 2U ? core.deviceOutputChannels_ : core.outputChannels_;
    if (output != nullptr && frames <= kMaxCallbackFrames && channels <= 2U) {
        const auto* samples = static_cast<const float*>(output);
        const std::size_t count = static_cast<std::size_t>(frames) * channels;
        for (std::size_t index=0U; index<count; ++index) if (!std::isfinite(samples[index])) {
            core.telemetryNonFiniteOutput_.fetch_add(1U, std::memory_order_relaxed); break;
        }
    }
    const auto elapsed = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now()-started).count();
    core.recordCallbackDuration(kind, frames, sampleRate, elapsed > 0 ? static_cast<std::uint64_t>(elapsed) : 0U);
}

void NativeAudioCore::recordCallbackDuration(unsigned int kind, unsigned int frames, unsigned int sampleRate, std::uint64_t durationNs) noexcept {
    const auto bin=std::min<std::uint64_t>(durationNs/kNativeCallbackDurationBinWidthNs,kNativeCallbackDurationBins-1U);
    telemetryDurationHistogram_[static_cast<std::size_t>(bin)].fetch_add(1U,std::memory_order_relaxed);
    // Each RtAudio stream serializes its callbacks. Split input/output have distinct kinds.
    if (durationNs > telemetryMaximumDurationNs_[kind].load(std::memory_order_relaxed)) telemetryMaximumDurationNs_[kind].store(durationNs,std::memory_order_relaxed);
    telemetryLatestSampleRate_[kind].store(sampleRate,std::memory_order_relaxed);
    telemetryLatestBufferFrames_[kind].store(frames,std::memory_order_relaxed);
    if (sampleRate != 0U && frames != 0U) {
        telemetryDeadlineEvaluated_[kind].fetch_add(1U,std::memory_order_relaxed);
        if (durationNs > static_cast<std::uint64_t>(frames)*1000000000ULL/sampleRate) telemetryDeadlineMisses_[kind].fetch_add(1U,std::memory_order_relaxed);
    }
}

void NativeAudioCore::markHardwareStreamOpened() noexcept {
#if !defined(NATIVE_CALLBACK_NO_HARDWARE)
    hardwareStreamOpened_.store(true,std::memory_order_release);
#endif
}

bool NativeAudioCore::setMixerLevel(unsigned int channel, unsigned int percent, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before mixer changes."; return false;
    }
    if (channel > 8U || percent > 200U) { error = "Mixer channel must be 0..8 and level 0..200."; return false; }
    if (channel == 7U) mixerLoopLevel_.store(percent, std::memory_order_release);
    else if (channel == 8U) mixerInputLevel_.store(percent, std::memory_order_release);
    else mixerLevels_[channel].store(percent, std::memory_order_release);
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setTrackFaderLevel(unsigned int trackId, unsigned int percent, std::string& error) {
    if (trackId < 1U || trackId > kNativeTrackCount || percent > 100U) {
        error = "Track ID must be 1..5 and fader level 0..100.";
        return false;
    }
    trackFaderLevels_[trackId - 1U].store(percent, std::memory_order_release);
    return true;
}

NativeTrackPhaseProvenance NativeAudioCore::readTrackPhaseProvenance(std::size_t trackIndex) const noexcept {
    NativeTrackPhaseProvenance value{};
    if (trackIndex >= kNativeTrackCount) return value;
    for (unsigned int attempt = 0U; attempt < 4U; ++attempt) {
        const auto before = trackPhaseProvenanceSequence_[trackIndex].load(std::memory_order_acquire);
        if ((before & 1U) != 0U) continue;
        value.verified = trackPhaseProvenanceVerified_[trackIndex].load(std::memory_order_relaxed);
        value.firstMeasureFrames = trackPhaseFirstMeasureFrames_[trackIndex].load(std::memory_order_relaxed);
        value.startFrame = trackPhaseStartFrame_[trackIndex].load(std::memory_order_relaxed);
        value.stopFrame = trackPhaseStopFrame_[trackIndex].load(std::memory_order_relaxed);
        value.rhythmEpoch = trackPhaseRhythmEpoch_[trackIndex].load(std::memory_order_relaxed);
        value.sampleRate = trackPhaseSampleRate_[trackIndex].load(std::memory_order_relaxed);
        value.contentRevision = trackPhaseContentRevision_[trackIndex].load(std::memory_order_relaxed);
        value.pcmFrames = trackPhasePcmFrames_[trackIndex].load(std::memory_order_relaxed);
        value.startMeasureOrdinal = trackPhaseStartMeasureOrdinal_[trackIndex].load(std::memory_order_relaxed);
        value.stopMeasureOrdinal = trackPhaseStopMeasureOrdinal_[trackIndex].load(std::memory_order_relaxed);
        value.measureCount = trackPhaseMeasureCount_[trackIndex].load(std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_acquire);
        const auto after = trackPhaseProvenanceSequence_[trackIndex].load(std::memory_order_relaxed);
        if (before == after && (after & 1U) == 0U) return value;
    }
    return {};
}

void NativeAudioCore::writeTrackPhaseProvenance(
    std::size_t trackIndex, const NativeTrackPhaseProvenance& value) noexcept {
    if (trackIndex >= kNativeTrackCount) return;
    auto sequence = trackPhaseProvenanceSequence_[trackIndex].load(std::memory_order_relaxed);
    if (sequence > std::numeric_limits<std::uint64_t>::max() - 2U) sequence = 0U;
    trackPhaseProvenanceSequence_[trackIndex].store(sequence + 1U, std::memory_order_relaxed);
    // Match the Rhythm phase seqlock: keep the odd marker ordered before the
    // relaxed payload stores, then publish the even sequence with release.
    std::atomic_thread_fence(std::memory_order_release);
    trackPhaseProvenanceVerified_[trackIndex].store(value.verified, std::memory_order_relaxed);
    trackPhaseFirstMeasureFrames_[trackIndex].store(value.firstMeasureFrames, std::memory_order_relaxed);
    trackPhaseStartFrame_[trackIndex].store(value.startFrame, std::memory_order_relaxed);
    trackPhaseStopFrame_[trackIndex].store(value.stopFrame, std::memory_order_relaxed);
    trackPhaseRhythmEpoch_[trackIndex].store(value.rhythmEpoch, std::memory_order_relaxed);
    trackPhaseSampleRate_[trackIndex].store(value.sampleRate, std::memory_order_relaxed);
    trackPhaseContentRevision_[trackIndex].store(value.contentRevision, std::memory_order_relaxed);
    trackPhasePcmFrames_[trackIndex].store(value.pcmFrames, std::memory_order_relaxed);
    trackPhaseStartMeasureOrdinal_[trackIndex].store(value.startMeasureOrdinal, std::memory_order_relaxed);
    trackPhaseStopMeasureOrdinal_[trackIndex].store(value.stopMeasureOrdinal, std::memory_order_relaxed);
    trackPhaseMeasureCount_[trackIndex].store(value.measureCount, std::memory_order_relaxed);
    trackPhaseProvenanceSequence_[trackIndex].store(sequence + 2U, std::memory_order_release);
}

EngineStatus NativeAudioCore::getStatus() const {
    auto& mutableCore = const_cast<NativeAudioCore&>(*this);
    std::lock_guard<std::mutex> producerLock(mutableCore.commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    // Pair the graph reader reservation with the callback claim. A reader
    // arriving after a claim waits on the control thread; the callback never
    // waits, locks, or destroys anything for a status request.
    for (;;) {
        projectGraphReaders_.fetch_add(1U, std::memory_order_seq_cst);
        if (projectImportState_.load(std::memory_order_seq_cst) != NativeProjectImportState::Claimed) break;
        projectGraphReaders_.fetch_sub(1U, std::memory_order_seq_cst);
        std::this_thread::yield();
    }
    struct GraphReadReservation {
        std::atomic<unsigned int>& readers;
        ~GraphReadReservation() { readers.fetch_sub(1U, std::memory_order_seq_cst); }
    } graphReadReservation{projectGraphReaders_};
    mutableCore.finalizeProjectImportLocked();
    // Callback publication of an inactive history record is the release
    // boundary. Reclaim its now-unreachable PCM here on the control thread so
    // retained-byte accounting recovers even if the user makes no later edit.
    mutableCore.reclaimInactiveHistoryPcmLocked();

    const auto projectRevisionAtSnapshotStart = projectContentRevision_.load(std::memory_order_acquire);
    EngineStatus status;
    status.rc505SettingsRequestedRevision = rc505Requested_.load(std::memory_order_acquire);
    status.rc505SettingsAppliedRevision = rc505Applied_.load(std::memory_order_acquire);
    status.rc505Settings = rc505SettingsRing_[status.rc505SettingsAppliedRevision % rc505SettingsRing_.size()];
    status.nativeAutoRecEnabled = nativeAutoRecEnabledApplied_.load(std::memory_order_acquire);
    status.nativeAutoRecSensitivity = nativeAutoRecSensitivityApplied_.load(std::memory_order_acquire);
    status.nativeAutoRecRequestedRevision = nativeAutoRecRequestedRevision_.load(std::memory_order_acquire);
    status.nativeAutoRecAppliedRevision = nativeAutoRecAppliedRevision_.load(std::memory_order_acquire);
    status.nativeRecordActionDub = recordActionDubRequested_;
    status.nativeRecordQuantizeMeasure = recordQuantizeMeasure_.load(std::memory_order_acquire);
    status.nativeRecordActionRequestedRevision = recordActionRequestedRevision_;
    status.nativeRecordActionAppliedRevision = recordActionAppliedRevision_.load(std::memory_order_acquire);
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
        status.nativeAutoRecArmRequestedRevision[i] = nativeAutoRecArmRequested_[i].load(std::memory_order_acquire);
        status.nativeAutoRecArmAppliedRevision[i] = nativeAutoRecArmApplied_[i].load(std::memory_order_acquire);
        status.nativeAutoRecTriggerAppliedRevision[i] = nativeAutoRecTriggerApplied_[i].load(std::memory_order_acquire);
        status.nativeAutoRecTriggerContentRevision[i] = nativeAutoRecTriggerContentRevision_[i].load(std::memory_order_acquire);
        status.nativeAutoRecCancelAppliedRevision[i] = nativeAutoRecCancelApplied_[i].load(std::memory_order_acquire);
        status.nativeAutoRecArmed[i] = nativeAutoRecArmGeneration_[i].load(std::memory_order_acquire) != 0U;
        status.nativeAutoRecIntentIds[i] = nativeAutoRecIntentIds_[i];
        status.nativeAutoRecStopIntentIds[i] = nativeAutoRecStopIntentIds_[i];
        status.nativeAutoRecStopArmRevisions[i] = nativeAutoRecStopArmRevisions_[i];
        status.nativeAutoRecStopExpectedContentRevisions[i] = nativeAutoRecStopExpectedContentRevisions_[i];
        status.nativeAutoRecStopRequestedRevisions[i] = nativeAutoRecStopRequestedRevisions_[i].load(std::memory_order_acquire);
        status.nativeAutoRecStopAppliedRevisions[i] = nativeAutoRecStopAppliedRevisions_[i].load(std::memory_order_acquire);
        status.nativeAutoRecStopRejectedRevisions[i] = nativeAutoRecStopRejectedRevisions_[i].load(std::memory_order_acquire);
        status.nativeAutoRecStopAppliedContentRevisions[i] = nativeAutoRecStopAppliedContentRevisions_[i].load(std::memory_order_acquire);
        status.nativeLoopSync[i] = status.rc505Settings.tracks[i].loopSync != 0;
        status.nativeRecordFinishRequested[i] = recordFinishRequested_[i];
        status.nativeRecordFinishApplied[i] = recordFinishApplied_[i].load(std::memory_order_acquire);
        status.nativeRecordFinishCancelled[i] = recordFinishCancelled_[i].load(std::memory_order_acquire);
        status.rc505PendingStopMode[i] = rc505PendingStopMode_[i].load(std::memory_order_acquire);
        status.rc505PendingFrame[i] = rc505PendingFrame_[i].load(std::memory_order_acquire);
        status.rc505NextStartFrame[i] = rc505NextStartFrame_[i].load(std::memory_order_acquire);
        status.nativeRecordStopRequested[i] = recordStopRequested_[i];
        status.nativeRecordStopApplied[i] = recordStopApplied_[i].load(std::memory_order_acquire);
        status.nativeRecordStopCommittedRevision[i] = recordStopCommittedRevision_[i].load(std::memory_order_acquire);
        status.nativeRecordStopCancelled[i] = recordStopCancelledRevision_[i].load(std::memory_order_acquire);
        status.nativeRecordingTempoTokenValid[i] = nativeRecordingTempoTokenValid_[i].load(std::memory_order_acquire);
        const auto tokenBpmBits = nativeRecordingTempoTokenBpmBits_[i].load(std::memory_order_acquire);
        std::memcpy(&status.nativeRecordingTempoTokenBpm[i], &tokenBpmBits, sizeof(tokenBpmBits));
        status.nativeRecordingTempoTokenRevision[i] = nativeRecordingTempoTokenRevision_[i].load(std::memory_order_acquire);
        status.nativeScheduledLoop[i] = nativeLoopFrameScheduler_.status(i);
    }
    status.mixerLoopLevel = mixerLoopLevel_.load(std::memory_order_acquire);
    status.mixerInputLevel = mixerInputLevel_.load(std::memory_order_acquire);
    for (std::size_t i = 0U; i < mixerLevels_.size(); ++i) status.mixerLevels[i] = mixerLevels_[i].load(std::memory_order_acquire);
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) status.trackFaderLevels[i] = trackFaderLevels_[i].load(std::memory_order_acquire);
    status.engineRunning = engineRunning_.load(std::memory_order_acquire);
    if (currentConfig_) {
        status.audioRoutes = currentConfig_->audioRoutes;
        if (deskStreams_) status.audioRouteStatus = deskStreams_->status();
        else if (status.audioRoutes) for (const auto& route : *status.audioRoutes)
            status.audioRouteStatus.push_back({route.portId, false, 0.0f, 0, 0, 0.0, {}});
        status.backend = currentConfig_->backend;
        status.outputBackend = currentConfig_->outputBackend;
        status.inputChannel = currentConfig_->inputChannel;
        status.inputChannelCount = currentConfig_->inputChannelCount;
        status.outputChannel = currentConfig_->outputChannel;
        status.outputChannelCount = currentConfig_->outputChannelCount;
        status.requestedBufferFrames = currentConfig_->bufferFrames;
        status.inputBufferFrames = inputBufferFrames_;
        status.outputBufferFrames = outputBufferFrames_;
        status.inputDeviceId = currentConfig_->inputDeviceId;
        status.outputDeviceId = currentConfig_->outputDeviceId;
        status.sampleRate = currentConfig_->sampleRate;
        status.bufferFrames = inputBufferFrames_ > 0U ? inputBufferFrames_ : currentConfig_->bufferFrames;
        status.monitoringEnabled = currentConfig_->monitoringEnabled;
    }

    const auto backendKey = backendToString(status.backend);
    if (const auto inputsIt = deviceCatalog_.inputsByBackend.find(backendKey); inputsIt != deviceCatalog_.inputsByBackend.end()) {
        if (const auto* device = findDeviceLocked(inputsIt->second, status.inputDeviceId)) {
            status.inputDeviceName = device->name;
        }
    }
    if (const auto outputsIt = deviceCatalog_.outputsByBackend.find(backendToString(status.outputBackend.value_or(status.backend))); outputsIt != deviceCatalog_.outputsByBackend.end()) {
        if (const auto* device = findDeviceLocked(outputsIt->second, status.outputDeviceId)) {
            status.outputDeviceName = device->name;
        }
    }

    status.state = static_cast<LooperState>(looperState_.load(std::memory_order_acquire));
    status.nativeLooperTrackCount = static_cast<unsigned int>(kNativeTrackCount);
    status.nativeLooperMultiTrackImplemented = true;
    status.nativeLooperTracksStereo = true;
    status.projectArchiveV2Supported = true;
    status.nativeLooperMaxRecordSeconds = static_cast<unsigned int>(nativeLooperMaxRecordSeconds_);
    status.nativeLooperPreallocatedBytes = nativeLooperPreallocatedBytes_;
    status.nativeLooperStorageBudgetBytes = currentConfig_
        ? currentConfig_->nativeLooperStorageBudgetBytes
        : LooperCore::kDefaultAggregateLoopStorageBudgetBytes;
    status.nativeHistoryBudgetBytes = kNativeHistoryBudgetBytes;
    status.nativeHistoryRetainedBytes = historyRetainedBytes_.load(std::memory_order_acquire);
    status.nativeMarkVersion = 1U;
    status.nativeMarkBudgetBytes = kNativeHistoryBudgetBytes;
    status.nativeMarkRetainedBytes = 0U;
    status.nativeOutputLowPassAvailable = true;
    status.nativeOutputLowPassEnabled = outputLowPassEnabled_.load(std::memory_order_acquire);
    status.nativeOutputHighPassAvailable = true;
    status.nativeOutputHighPassEnabled = outputHighPassEnabled_.load(std::memory_order_acquire);
    status.nativeOutputDriveAvailable = false;
    status.nativeOutputDriveEnabled = false;
    status.nativeReverbAvailable = true;
    status.nativeReverbEnabled = nativeReverbConfig_.enabled;
    status.nativeReverbWetMix = nativeReverbConfig_.wetMix;
    status.nativeReverbRt60Seconds = nativeReverbConfig_.rt60Seconds;
    status.nativeReverbDampingCutoffHz = nativeReverbConfig_.dampingCutoffHz;
    status.nativeReverbAlgorithmicLatencyFrames = NativeOutputStage::reverbMinimumDelayFramesForSampleRate(status.sampleRate);
    status.nativeTrackOutputBankAvailable = true;
    status.nativeTrackOutputSlotActive = NativeTrackOutputBank::kActiveSlots;
    status.nativeTrackOutputMultiTrackImplemented = false;
    status.nativeFractionalDelayAvailable = true;
    status.nativeFractionalDelayEnabled = nativeFractionalDelayConfig_.enabled;
    status.nativeFractionalDelaySlot = nativeFractionalDelayConfig_.slot;
    status.nativeFractionalDelayAlgorithm = nativeFractionalDelayConfig_.algorithm;
    status.nativeFractionalDelayMs = nativeFractionalDelayConfig_.delayMs;
    status.nativeFractionalDelayWetMix = nativeFractionalDelayConfig_.wetMix;
    status.nativeFractionalDelayFeedback = nativeFractionalDelayConfig_.feedback;
    status.nativeFractionalDelayMaxMs = 2000.0f;
    status.nativeCompressorAvailable = true;
    status.nativeCompressorEnabled = nativeCompressorConfig_.enabled;
    status.nativeCompressorSlot = nativeCompressorConfig_.slot;
    status.nativeCompressorAlgorithm = nativeCompressorConfig_.algorithm;
    status.nativeCompressorThresholdDb = nativeCompressorConfig_.thresholdDb;
    status.nativeCompressorRatio = nativeCompressorConfig_.ratio;
    status.nativeCompressorAttackMs = nativeCompressorConfig_.attackMs;
    status.nativeCompressorReleaseMs = nativeCompressorConfig_.releaseMs;
    status.nativeCompressorWetMix = nativeCompressorConfig_.wetMix;
    status.nativeCompressorMakeupDb = nativeCompressorConfig_.makeupDb;
    status.nativeChorusAvailable = true;
    status.nativeChorusEnabled = nativeChorusConfig_.enabled;
    status.nativeChorusSlot = nativeChorusConfig_.slot;
    status.nativeChorusAlgorithm = nativeChorusConfig_.algorithm;
    status.nativeChorusRateHz = nativeChorusConfig_.rateHz;
    status.nativeChorusDepthMs = nativeChorusConfig_.depthMs;
    status.nativeChorusFeedback = nativeChorusConfig_.feedback;
    status.nativeChorusWetMix = nativeChorusConfig_.wetMix;
    status.nativePhaserAvailable = true;
    status.nativePhaserEnabled = nativePhaserConfig_.enabled;
    status.nativePhaserSlot = nativePhaserConfig_.slot;
    status.nativePhaserAlgorithm = nativePhaserConfig_.algorithm;
    status.nativePhaserStages = nativePhaserConfig_.stages;
    status.nativePhaserRateHz = nativePhaserConfig_.rateHz;
    status.nativePhaserDepth = nativePhaserConfig_.depth;
    status.nativePhaserFeedback = nativePhaserConfig_.feedback;
    status.nativePhaserWetMix = nativePhaserConfig_.wetMix;
    status.nativeAutoPanAvailable = true;
    status.nativeAutoPanEnabled = nativeAutoPanConfig_.enabled;
    status.nativeAutoPanSlot = nativeAutoPanConfig_.slot;
    status.nativeAutoPanAlgorithm = nativeAutoPanConfig_.algorithm;
    status.nativeAutoPanRateHz = nativeAutoPanConfig_.rateHz;
    status.nativeAutoPanDepth = nativeAutoPanConfig_.depth;
    status.nativeAutoPanWaveform = nativeAutoPanConfig_.waveform;
    status.nativeAutoPanWetMix = nativeAutoPanConfig_.wetMix;
    status.nativeCatalogGraphAvailable = true;
    for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
        const auto nativeSlot = static_cast<NativeEffectSlot>(slot);
        status.nativeCatalogSlotEffectIds[slot] = std::string(outputStage_->trackFxBank().effectId(nativeSlot));
        status.nativeCatalogSlotBypassed[slot] = nativeCatalogSlotBypassed_[slot];
        status.nativeInputCatalogSlotEffectIds[slot] = std::string(nativeInputFxBank_.effectId(nativeSlot));
        status.nativeInputCatalogSlotBypassed[slot] = nativeInputCatalogSlotBypassed_[slot];
    }
    status.fullFxGraphImplemented = false;
    status.nativeRhythmAvailable = true;
    const auto midiRhythm = midiRhythmOverride_.load(std::memory_order_acquire);
    status.nativeRhythmEnabled = midiRhythm < 0 ? nativeRhythmConfig_.enabled : midiRhythm != 0;
    status.nativeRhythmPatternCatalogAvailable = true;
    status.nativeRhythmPatternIndex = nativeRhythmConfig_.patternIndex;
    if (const auto* pattern = nativeRhythmPatternByIndex(nativeRhythmConfig_.patternIndex)) {
        status.nativeRhythmPatternId = std::string(pattern->id);
        status.nativeRhythmGenre = std::string(pattern->genre);
        status.nativeRhythmPatternName = std::string(pattern->pattern);
        status.nativeRhythmBeat = std::string(pattern->beat);
        status.nativeRhythmMeterNumerator = pattern->meterNumerator;
        status.nativeRhythmMeterDenominator = pattern->meterDenominator;
    }
    status.nativeRhythmEventsCleanRoomProcedural = true;
    status.nativePitchCorrectionAvailable = nativePitchConfig_.mode == NativePitchMode::LivePolyPhaseVocoder
        ? nativePolyPitchProcessor_->prepared()
        : nativePitchProcessor_->prepared();
    status.nativePitchCorrectionImplemented = true;
    status.nativePitchEnabled = nativePitchConfig_.enabled;
    status.nativePitchTrackId = nativePitchConfig_.trackId;
    status.nativePitchMode = nativePitchConfig_.mode;
    status.nativePitchReversePlayback = nativePitchConfig_.reversePlayback;
    status.nativePitchActive = nativePitchActive_.load(std::memory_order_acquire);
    status.nativePitchVoiced = nativePitchVoiced_.load(std::memory_order_acquire);
    status.nativePitchSemitones = nativePitchConfig_.semitones;
    status.nativePitchFrequencyHz = nativePitchFrequencyHz_.load(std::memory_order_acquire);
    status.nativePitchConfidence = nativePitchConfidence_.load(std::memory_order_acquire);
    status.nativePitchLatencySamples = nativePitchConfig_.mode == NativePitchMode::LivePolyPhaseVocoder
        ? nativePolyPitchProcessor_->latencySamples()
        : nativePitchProcessor_->latencySamples();
    status.nativePitchFallbackReason = nativePitchFallbackReason_.load(std::memory_order_acquire);
    status.nativeTempoAppliedRevision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
    mutableCore.finalizeFirstTempoLocked();
    status.nativeRhythmBpm = nativeRhythmConfig_.bpm;
    status.nativeTempoRequestedRevision = nativeTempoRequestedRevision_;
    status.nativeTempoIntentHigh = nativeTempoIntentHigh_;
    status.nativeTempoIntentLow = nativeTempoIntentLow_;
    status.nativeRhythmConfigIntentHigh = nativeRhythmConfigIntentHigh_;
    status.nativeRhythmConfigIntentLow = nativeRhythmConfigIntentLow_;
    status.nativeRhythmConfigRevision = nativeRhythmConfigRevision_;
    status.nativeTempoAppliedValid = nativeTempoAppliedValid_.load(std::memory_order_acquire);
    status.nativeRhythmKitIndex = nativeRhythmConfig_.kitIndex;
    status.nativeRhythmVariation = nativeRhythmConfig_.variation;
    status.nativeRhythmSection = nativeRhythmConfig_.section;
    status.nativeRhythmSwingPercent = nativeRhythmConfig_.swingPercent;
    status.nativeRhythmQuantizeGrid = nativeRhythmConfig_.quantizeGrid;
    status.nativeRhythmVolume = nativeRhythmConfig_.volume;
    status.loopProgress = loopProgress_.load(std::memory_order_acquire);
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        status.nativeRecordTempoConfirmRequested[track] = recordTempoConfirmRequested_[track];
        status.nativeRecordTempoConfirmApplied[track] = recordTempoConfirmApplied_[track].load(std::memory_order_acquire);
        status.nativeRecordTempoConfirmAccepted[track] = recordTempoConfirmAccepted_[track].load(std::memory_order_acquire);
        status.nativeTrackStates[track] = static_cast<LooperState>(trackStates_[track].load(std::memory_order_acquire));
        status.nativeTrackProgress[track] = trackProgress_[track].load(std::memory_order_acquire);
        status.nativeTrackContentRevision[track] = trackContentRevision_[track].load(std::memory_order_acquire);
        status.nativeTrackLoopLengthSamples[track] = nativeTrackLoopLengthSamples_[track].load(std::memory_order_acquire);
        status.nativeTrackPhaseProvenance[track] = readTrackPhaseProvenance(track);
        status.nativeTrackLoopTransportStatus[track] = trackLoopTransportStatus_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportRequestedRevision[track] = nativeLoopTransportRequestedRevision_[track];
        status.nativeLoopTransportAppliedRevision[track] = nativeLoopTransportAppliedRevision_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportFaultRevision[track] = nativeLoopTransportFaultRevision_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportAppliedOneShot[track] = nativeLoopTransportAppliedOneShot_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportAppliedReverse[track] = nativeLoopTransportAppliedReverse_[track].load(std::memory_order_acquire);
        for (;;) {
            const auto sequence = nativePanAppliedSequence_[track].load(std::memory_order_acquire);
            if ((sequence & 1U) != 0U) { std::this_thread::yield(); continue; }
            status.nativeTrackPans[track] = nativeTrackPans_[track].load(std::memory_order_relaxed);
            status.nativePanAppliedRevision[track] = nativePanAppliedRevision_[track].load(std::memory_order_relaxed);
            std::atomic_thread_fence(std::memory_order_acquire);
            if (nativePanAppliedSequence_[track].load(std::memory_order_relaxed) == sequence) break;
        }
        status.nativeTrackRequestedPans[track] = nativeTrackRequestedPans_[track].load(std::memory_order_acquire);
        status.nativePanRequestedRevision[track] = nativePanRequestedRevision_[track].load(std::memory_order_acquire);
        status.nativeTrackDubModes[track] = nativeTrackDubModes_[track].load(std::memory_order_acquire);
        status.nativeTrackRequestedDubModes[track] = nativeTrackRequestedDubModes_[track].load(std::memory_order_acquire);
        status.nativeDubModeRequestedRevision[track] = nativeDubModeRequestedRevision_[track].load(std::memory_order_acquire);
        status.nativeDubModeAppliedRevision[track] = nativeDubModeAppliedRevision_[track].load(std::memory_order_acquire);
        status.nativeVocoderCarrierStatuses[track] = engineRunning_.load(std::memory_order_acquire)
            ? nativeVocoderCarrierStatuses_[track].load(std::memory_order_acquire) : NativeVocoderCarrierStatus::NotRequested;
        status.nativeTrackHistory[track].canUndo = historyCanUndo_[track].load(std::memory_order_acquire);
        status.nativeTrackHistory[track].canRedo = historyCanRedo_[track].load(std::memory_order_acquire);
        status.nativeTrackHistory[track].retainedPcmBytes = historyPcmBytes_[track].load(std::memory_order_acquire);
        status.nativeTrackHistory[track].unavailableReason = historyFailure_[track].load(std::memory_order_acquire);
        auto& mark = status.nativeTrackMarks[track];
        mark.retainedPcmBytes = markPcmBytes_[track].load(std::memory_order_acquire);
        mark.exists = mark.retainedPcmBytes != 0U;
        mark.busy = markBusy_[track].load(std::memory_order_acquire);
        mark.requestedGeneration = markRequestedGeneration_[track].load(std::memory_order_acquire);
        mark.appliedGeneration = markAppliedGeneration_[track].load(std::memory_order_acquire);
        mark.canClear = mark.exists && !mark.busy;
        mark.canSet = !mark.exists && !mark.busy &&
            trackMarkUnavailableReasonLocked(track) == "none";
        mark.unavailableReason = mark.exists || mark.canSet
            ? "none" : trackMarkUnavailableReasonLocked(track);
        status.nativeMarkRetainedBytes += mark.retainedPcmBytes;
        auto& trackFxApply = status.nativeTrackFxApply[track];
        trackFxApply.requested = nativeTrackFxApplyRequested_[track];
        trackFxApply.applied = nativeTrackFxApplyApplied_[track].load(std::memory_order_acquire);
        trackFxApply.requestedRevision = nativeTrackFxApplyRequestedRevision_[track];
        trackFxApply.appliedRevision = nativeTrackFxApplyAppliedRevision_[track].load(std::memory_order_acquire);
        trackFxApply.semanticRevision = nativeTrackFxApplySemanticRevision_[track].load(std::memory_order_acquire);
        trackFxApply.controlFaulted = trackFxApply.requestedRevision != 0U &&
            trackFxApply.requestedRevision == nativeTrackFxApplyFaultRevision_[track].load(std::memory_order_acquire);
        trackFxApply.peak = nativeTrackFxApplyPeak_[track].load(std::memory_order_acquire);
        trackFxApply.rms = nativeTrackFxApplyRms_[track].load(std::memory_order_acquire);
    }
    status.projectContentRevision = projectContentRevision_.load(std::memory_order_acquire);
    status.projectContentRevisionSnapshotStable =
        projectRevisionAtSnapshotStart == status.projectContentRevision;
    for (std::size_t track = 0; track < kNativeTrackCount; ++track)
        if (status.nativePanRequestedRevision[track] != status.nativePanAppliedRevision[track]) status.projectContentRevisionSnapshotStable = false;
    for (std::size_t i = 0; i < mixerPeaks_.size(); ++i)
        for (std::size_t side = 0; side < 2U; ++side)
            status.mixerPeaks[i][side] = mixerPeaks_[i][side].load(std::memory_order_relaxed);
    status.panelRequested = panelRequested_.load(std::memory_order_acquire);
    status.panelRevision = panelApplied_.load(std::memory_order_acquire);
    status.panelValues = status.panelRevision == status.panelRequested ? panelNext_ : panelPrevious_;
    status.mixerInputMuted = mixerInputMuted_.load(std::memory_order_acquire);
    status.mixerInputMuteRequested = mixerInputMuteRequested_.load(std::memory_order_acquire);
    status.inputPeak = inputPeak_.load(std::memory_order_acquire);
    status.outputPeak = outputPeak_.load(std::memory_order_acquire);
    status.xrunsOrDropouts = xrunsOrDropouts_.load(std::memory_order_acquire);
    auto& telemetry=status.callbackTelemetry;
    for(std::size_t kind=0U;kind<3U;++kind) {
        telemetry.callbacksByKind[kind]=telemetryCallbacksByKind_[kind].load(std::memory_order_relaxed);
        telemetry.callbackCount+=telemetry.callbacksByKind[kind];
        telemetry.statusFlags[kind]=telemetryStatusFlags_[kind].load(std::memory_order_relaxed);
        telemetry.hardwareStatusFlags[kind]=telemetryHardwareStatusFlags_[kind].load(std::memory_order_relaxed);
        telemetry.deadlineMiss+=telemetryDeadlineMisses_[kind].load(std::memory_order_relaxed);
        telemetry.deadlineEvaluatedCallbacks+=telemetryDeadlineEvaluated_[kind].load(std::memory_order_relaxed);
        telemetry.maximumDurationNs=std::max(telemetry.maximumDurationNs,telemetryMaximumDurationNs_[kind].load(std::memory_order_relaxed));
        telemetry.latestSampleRate[kind]=telemetryLatestSampleRate_[kind].load(std::memory_order_relaxed);
        telemetry.latestBufferFrames[kind]=telemetryLatestBufferFrames_[kind].load(std::memory_order_relaxed);
    }
    telemetry.observed=telemetry.callbackCount!=0U;
    telemetry.hardwareCallbackCount=std::min(telemetry.callbackCount,telemetryHardwareCallbacks_.load(std::memory_order_relaxed));
    telemetry.audioQueueOverflow=telemetryAudioQueueOverflow_.load(std::memory_order_relaxed);
    telemetry.audioQueueUnderflow=telemetryAudioQueueUnderflow_.load(std::memory_order_relaxed);
    telemetry.controlQueueReject=telemetryControlQueueReject_.load(std::memory_order_relaxed);
    telemetry.oversizeCallback=telemetryOversizeCallback_.load(std::memory_order_relaxed);
    telemetry.nonFiniteInput=telemetryNonFiniteInput_.load(std::memory_order_relaxed);
    telemetry.nonFiniteOutput=telemetryNonFiniteOutput_.load(std::memory_order_relaxed);
    telemetry.runtimeResetCount=telemetryRuntimeResetCount_.load(std::memory_order_relaxed);
    for(std::size_t index=0U;index<kNativeCallbackDurationBins;++index) {
        telemetry.durationHistogram[index]=telemetryDurationHistogram_[index].load(std::memory_order_relaxed);
        telemetry.timingSamples+=telemetry.durationHistogram[index];
    }
    const auto quantileUpperBound=[&telemetry](std::uint64_t divisor)->std::optional<std::uint64_t> {
        if(telemetry.timingSamples==0U) return std::nullopt;
        const auto rank=telemetry.timingSamples-telemetry.timingSamples/divisor;
        std::uint64_t cumulative=0U;
        for(std::size_t index=0U;index<kNativeCallbackDurationBins;++index) {
            cumulative+=telemetry.durationHistogram[index];
            if(cumulative>=rank) return index+1U==kNativeCallbackDurationBins ? std::nullopt
                : std::optional<std::uint64_t>((index+1U)*kNativeCallbackDurationBinWidthNs);
        }
        return std::nullopt;
    };
    telemetry.p99UpperBoundNs=quantileUpperBound(100U);
    telemetry.p999UpperBoundNs=quantileUpperBound(1000U);
    status.callbackTicks = callbackTicks_.load(std::memory_order_acquire);
    status.nativeSampleFrame = publishedCallbackFrameCursor_.load(std::memory_order_acquire);
    status.midiTempoBpm = midiTempo_.load(std::memory_order_acquire);
    status.nativeRhythmPhase = readNativeRhythmPhase(status.nativeRhythmPhaseSnapshotStable,
        status.nativeRhythmPhaseSnapshotRevision);
    status.nativeRhythmPhase.available = status.nativeRhythmPhase.available &&
        status.nativeRhythmPhaseSnapshotStable && status.engineRunning;
    // Native Rhythm is the only phase source exposed by this bounded slice.
    status.nativeRhythmFrameSchedulingAvailable = status.nativeRhythmPhase.available;
    const auto collectOscVocSlots = [](const NativeEffectBank& bank,
                                       auto& destination) {
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            const auto* processor = dynamic_cast<const NativeOscVocProcessor*>(
                bank.processor(static_cast<NativeEffectSlot>(slot)));
            if (processor == nullptr) continue;
            auto& item = destination[slot];
            item.selected = true;
            item.currentFrame = processor->currentFrame();
            item.queuedEvents = processor->queuedEventCount();
            item.overflowEventCount = processor->overflowEventCount();
            item.lateEventCount = processor->lateEventCount();
            item.rejectedEventCount = processor->rejectedEventCount();
        }
    };
    collectOscVocSlots(nativeInputFxBank_, status.nativeInputOscVocSlots);
    collectOscVocSlots(outputStage_->trackFxBank(), status.nativeTrackOscVocSlots);
    const auto collectCatalogMidiSlots = [](const NativeEffectBank& bank, auto& destination) {
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            auto& item = destination[slot];
            const auto* selected = bank.processor(static_cast<NativeEffectSlot>(slot));
            const auto* oscVoc = dynamic_cast<const NativeOscVocProcessor*>(selected);
            const auto* hrmAuto = dynamic_cast<const NativeHrmAutoProcessor*>(selected);
            if (oscVoc != nullptr) {
                item.selected = true;
                item.effectId = std::string(oscVoc->stableId());
                item.queueCapacity = kNativeOscVocEventQueueCapacity;
                item.currentFrame = oscVoc->currentFrame();
                item.queuedEvents = oscVoc->queuedEventCount();
                item.overflowEventCount = oscVoc->overflowEventCount();
                item.lateEventCount = oscVoc->lateEventCount();
                item.rejectedEventCount = oscVoc->rejectedEventCount();
            } else if (hrmAuto != nullptr) {
                item.selected = true;
                item.effectId = std::string(hrmAuto->stableId());
                item.queueCapacity = NativeHrmAutoProcessor::eventQueueCapacity();
                item.currentFrame = hrmAuto->currentFrame();
                item.queuedEvents = hrmAuto->queuedEventCount();
                item.overflowEventCount = hrmAuto->overflowEventCount();
                item.lateEventCount = hrmAuto->lateEventCount();
                item.rejectedEventCount = hrmAuto->rejectedEventCount();
            }
        }
    };
    collectCatalogMidiSlots(nativeInputFxBank_, status.nativeInputCatalogMidiSlots);
    collectCatalogMidiSlots(outputStage_->trackFxBank(), status.nativeTrackCatalogMidiSlots);
    status.nativeCatalogControlFaultCount = nativeCatalogControlFaultCount_.load(std::memory_order_acquire);
    for (std::size_t bankIndex = 0U; bankIndex < 2U; ++bankIndex) {
        const auto& bank = bankIndex == 0U ? nativeInputFxBank_ : outputStage_->trackFxBank();
        auto& slots = bankIndex == 0U ? status.nativeInputCatalogSlots : status.nativeCatalogSlots;
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            auto& destination = slots[slot];
            const auto* processor = bank.processor(static_cast<NativeEffectSlot>(slot));
            const auto& published = nativeSharedFxPublished_[bankIndex][slot];
            destination.effectId = std::string(bank.effectId(static_cast<NativeEffectSlot>(slot)));
            destination.parameters = nativeCatalogAuthoredParameters_[bankIndex][slot];
            destination.bypassed = bankIndex == 0U ? nativeInputCatalogSlotBypassed_[slot] : nativeCatalogSlotBypassed_[slot];
            destination.requestedRevision = nativeSharedSlotRevision_[bankIndex][slot];
            destination.appliedRevision = published.appliedRevision.load(std::memory_order_acquire);
            destination.appliedBypassed = published.appliedBypassed.load(std::memory_order_acquire);
            destination.prepared = processor != nullptr && currentConfig_ && processor->sampleRate() == currentConfig_->sampleRate;
            destination.controlFaulted = destination.requestedRevision != 0U && destination.requestedRevision ==
                published.controlFaultRevision.load(std::memory_order_acquire);
            destination.processingFaulted = published.processingFaulted.load(std::memory_order_acquire);
        }
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto& bank = nativePerTrackFxBanks_[track];
        collectCatalogMidiSlots(bank, status.nativePerTrackCatalogMidiSlots[track]);
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            auto& destination = status.nativePerTrackCatalogSlots[track][slot];
            const auto* processor = bank.processor(static_cast<NativeEffectSlot>(slot));
            destination.effectId = std::string(bank.effectId(static_cast<NativeEffectSlot>(slot)));
            destination.parameters = nativeCatalogAuthoredParameters_[track + 2U][slot];
            destination.bypassed = nativePerTrackSlotBypassed_[track][slot];
            destination.appliedBypassed = nativePerTrackFxPublished_[track][slot].appliedBypassed.load(std::memory_order_acquire);
            destination.prepared = processor != nullptr && currentConfig_ && processor->sampleRate() == currentConfig_->sampleRate;
            destination.processingFaulted = nativePerTrackFxPublished_[track][slot].processingFaulted.load(std::memory_order_acquire);
            destination.requestedRevision = nativePerTrackSlotRevision_[track][slot];
            destination.appliedRevision = nativePerTrackFxPublished_[track][slot].appliedRevision.load(std::memory_order_acquire);
            destination.controlFaulted = destination.requestedRevision != 0U && destination.requestedRevision ==
                nativePerTrackFxPublished_[track][slot].controlFaultRevision.load(std::memory_order_acquire);
        }
    }
    if (audio_ && audio_->isStreamOpen()) {
        status.streamTimeSeconds = audio_->getStreamTime();
    } else if (deskStreams_ && currentConfig_ && currentConfig_->sampleRate) {
        status.streamTimeSeconds = static_cast<double>(publishedCallbackFrameCursor_.load()) / currentConfig_->sampleRate;
    } else if (captureAudio_ && captureAudio_->isStreamOpen()) {
        status.streamTimeSeconds = captureAudio_->getStreamTime();
    }
    status.inputLatencyMs = status.sampleRate > 0
        ? (static_cast<double>(status.bufferFrames) / static_cast<double>(status.sampleRate)) * 1000.0
        : 0.0;
    status.outputLatencyMs = status.sampleRate > 0 && status.outputBufferFrames > 0
        ? (1000.0 * status.outputBufferFrames) / status.sampleRate : status.inputLatencyMs;
    status.roundTripEstimateMs = status.inputLatencyMs + status.outputLatencyMs;
    status.lastError = lastError_;
    status.nativeMemoryLoopTransports = nativeMemoryLoopTransportSettings_;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        status.nativeLoopTransportRequestedRevision[track] = nativeLoopTransportRequestedRevision_[track];
        status.nativeLoopTransportAppliedRevision[track] = nativeLoopTransportAppliedRevision_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportFaultRevision[track] = nativeLoopTransportFaultRevision_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportAppliedOneShot[track] = nativeLoopTransportAppliedOneShot_[track].load(std::memory_order_acquire);
        status.nativeLoopTransportAppliedReverse[track] = nativeLoopTransportAppliedReverse_[track].load(std::memory_order_acquire);
    }
    status.nativeMemoryDubModes = nativeMemoryDubModeSettings_;
    status.nativeMemoryTrackPans = nativeMemoryTrackPans_;
    const auto requestedBounceSnapshot = nativeBounceRequestedSnapshot_.load(std::memory_order_acquire);
    const auto appliedBounceSnapshot = nativeBounceAppliedSnapshot_.load(std::memory_order_acquire);
    status.nativeBounce = decodeNativeBounceSettings(appliedBounceSnapshot);
    status.nativeBounceRequestedRevision = nativeBounceSnapshotRevision(requestedBounceSnapshot);
    status.nativeBounceAppliedRevision = nativeBounceSnapshotRevision(appliedBounceSnapshot);
    return status;
}

bool NativeAudioCore::validateLoopStorageBudgetLocked(
    unsigned int sampleRate,
    std::uint64_t budgetBytes,
    std::string& error
) const {
    constexpr std::size_t kChannels = 2U;
    if (budgetBytes < LooperCore::kMinimumAggregateLoopStorageBudgetBytes ||
        budgetBytes > LooperCore::kMaximumAggregateLoopStorageBudgetBytes) {
        std::ostringstream message;
        message << "Native loop-storage budget must be between "
                << (LooperCore::kMinimumAggregateLoopStorageBudgetBytes / (1024U * 1024U))
                << " MiB and "
                << (LooperCore::kMaximumAggregateLoopStorageBudgetBytes / (1024U * 1024U))
                << " MiB.";
        error = message.str();
        return false;
    }
    const std::size_t safeSeconds = LooperCore::maximumDurationSecondsForBudget(
        sampleRate,
        static_cast<unsigned int>(kChannels),
        kNativeTrackCount,
        LooperCore::kMaximumLoopSeconds,
        budgetBytes
    );
    const std::size_t requestedSeconds = LooperCore::kMaximumLoopSeconds;
    if (safeSeconds < requestedSeconds) {
        const std::uint64_t requiredBytes = static_cast<std::uint64_t>(requestedSeconds) * sampleRate *
            kChannels * sizeof(float) * kNativeTrackCount;
        std::ostringstream message;
        message << "Native five-track stereo loops need " << requiredBytes
                << " bytes for " << requestedSeconds << " seconds per track at " << sampleRate
                << " Hz, exceeding the selected " << (budgetBytes / (1024U * 1024U))
                << " MiB loop-storage budget. This setting supports at most " << safeSeconds
                << " seconds per track; select a larger budget (up to "
                << (LooperCore::kMaximumAggregateLoopStorageBudgetBytes / (1024U * 1024U))
                << " MiB) to preserve the " << requestedSeconds << "-second maximum at this rate.";
        error = message.str();
        return false;
    }
    error.clear();
    return true;
}

bool NativeAudioCore::prepareLoopStorageLocked(
    unsigned int sampleRate,
    std::uint64_t budgetBytes,
    std::string& error
) {
    constexpr std::size_t kChannels = 2U;
    if (!validateLoopStorageBudgetLocked(sampleRate, budgetBytes, error)) return false;
    const std::size_t requestedSeconds = LooperCore::kMaximumLoopSeconds;

    const std::uint64_t expectedAggregateBytes = static_cast<std::uint64_t>(requestedSeconds) * sampleRate *
        kChannels * sizeof(float) * kNativeTrackCount;
    const bool alreadyPreparedForFormat = nativeLooperMaxRecordSeconds_ == requestedSeconds &&
        nativeLooperPreallocatedBytes_ == expectedAggregateBytes &&
        looper_.capacityFrames() == static_cast<std::size_t>(sampleRate) * requestedSeconds &&
        looper_.sampleRate() == sampleRate && looper_.channels() == kChannels &&
        std::all_of(additionalLoopers_.begin(), additionalLoopers_.end(), [sampleRate](const LooperCore& track) {
            return track.capacityFrames() == static_cast<std::size_t>(sampleRate) * LooperCore::kMaximumLoopSeconds &&
                track.sampleRate() == sampleRate && track.channels() == 2U;
        });
    if (alreadyPreparedForFormat) {
        // Stream/backend/buffer changes and budget adjustments must not erase
        // a finalized loop when its storage format is already compatible.
        error.clear();
        return true;
    }

    nativeLooperPreallocatedBytes_ = 0U;
    nativeLooperMaxRecordSeconds_ = 0U;
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
        std::vector<float>().swap(historyPcm_[i]);
        std::vector<float>().swap(markPcm_[i]);
        markPcmBytes_[i].store(0U, std::memory_order_release);
        markCandidateBytes_[i].store(0U, std::memory_order_release);
        markEligibleAfterOverdub_[i].store(false, std::memory_order_release);
        markBusy_[i].store(false, std::memory_order_release);
        markRequestedGeneration_[i].store(0U, std::memory_order_release);
        markAppliedGeneration_[i].store(0U, std::memory_order_release);
        recordingMirrorReserved_[i].store(false, std::memory_order_release);
        historyPcmBytes_[i].store(0U, std::memory_order_release);
        historyCanUndo_[i].store(false, std::memory_order_release);
        historyCanRedo_[i].store(false, std::memory_order_release);
        historyPcmActive_[i].store(false, std::memory_order_release);
        overdubSnapshotReady_[i].store(false, std::memory_order_release);
        historyRecords_[i] = {};
        recordingHistoryPending_[i] = false;
        historyFailure_[i].store(NativeHistoryFailure::None, std::memory_order_release);
    }
    historyRetainedBytes_.store(0U, std::memory_order_release);
    if (!looper_.prepare(sampleRate, requestedSeconds, static_cast<unsigned int>(kChannels))) {
        error = "Unable to allocate and pre-touch the bounded Native loop store within the configured memory budget.";
        nativeLooperPreallocatedBytes_ = looper_.storageBytes();
        return false;
    }
    nativeLooperPreallocatedBytes_ = looper_.storageBytes();
    for (auto& track : additionalLoopers_) {
        if (!track.prepare(sampleRate, requestedSeconds, static_cast<unsigned int>(kChannels))) {
            error = "Unable to allocate and pre-touch all five bounded Native loop stores within the configured memory budget.";
            for (const auto& preparedTrack : additionalLoopers_) nativeLooperPreallocatedBytes_ += preparedTrack.storageBytes();
            return false;
        }
        nativeLooperPreallocatedBytes_ += track.storageBytes();
    }
    // Re-preparing storage only occurs with no active/non-empty loops. Still
    // advance revisions so an in-flight multi-track snapshot can detect a
    // concurrent format/configuration boundary.
    for (auto& revision : trackContentRevision_) advanceProjectRevision(revision);
    advanceProjectRevision(projectContentRevision_);
    nativeLooperMaxRecordSeconds_ = requestedSeconds;
    error.clear();
    return true;
}

bool NativeAudioCore::hasNonEmptyTrackLocked() const noexcept {
    for (const auto& state : trackStates_) {
        if (state.load(std::memory_order_acquire) != static_cast<int>(LooperState::Empty)) return true;
    }
    return false;
}

bool NativeAudioCore::hasActiveSynchronizedRecordingLocked() const noexcept {
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (!nativeLoopSync_[track].load(std::memory_order_acquire)) continue;
        const auto state = static_cast<LooperState>(trackStates_[track].load(std::memory_order_acquire));
        if (state == LooperState::Recording || recordStartPending_[track].load(std::memory_order_acquire) ||
            nativeScheduledLoopPending_[track].load(std::memory_order_acquire)) return true;
    }
    return false;
}

bool NativeAudioCore::applyConfig(const EngineConfig& config, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "A Native project import is pending; wait for its generation status before changing the audio configuration.";
        updateLastErrorLocked(error);
        return false;
    }
    // A cable gate or track send on an existing stream may change during
    // recording. Never reopen hardware for these changes.
    if (currentConfig_ && deskStreams_ && config.audioRoutes &&
        config.sampleRate == currentConfig_->sampleRate &&
        config.bufferFrames == currentConfig_->bufferFrames &&
        config.nativeLooperStorageBudgetBytes == currentConfig_->nativeLooperStorageBudgetBytes &&
        config.monitoringEnabled == currentConfig_->monitoringEnabled &&
        config.inputDeviceId == currentConfig_->inputDeviceId && config.outputDeviceId == currentConfig_->outputDeviceId &&
        config.backend == currentConfig_->backend && config.outputBackend == currentConfig_->outputBackend &&
        config.inputChannel == currentConfig_->inputChannel && config.inputChannelCount == currentConfig_->inputChannelCount &&
        config.outputChannel == currentConfig_->outputChannel && config.outputChannelCount == currentConfig_->outputChannelCount) {
        auto checked = config;
        if (!validateConfigLocked(checked, error)) return false;
        if (deskStreams_->update(*checked.audioRoutes, deskFx_,
            [&](DeskRouteFx& fx) { return prepareDeskFx(*checked.audioRoutes, fx); })) {
            currentConfig_ = std::move(checked);
            lastError_.clear();
            return true;
        }
    }
    if (hasActiveSynchronizedRecordingLocked()) {
        error = "Audio reconfiguration is blocked during a Native LOOP SYNC recording; finish it with measure STOP or PCM-preserving emergency STOP first.";
        updateLastErrorLocked(error);
        return false;
    }
    EngineConfig validated = config;
    if (!validateConfigLocked(validated, error)) {
        updateLastErrorLocked(error);
        return false;
    }
    // Reject a known-over-budget rate before closing the current stream or
    // changing its configuration. Failed admission must leave a valid
    // existing 300-second setup intact.
    if (!validateLoopStorageBudgetLocked(validated.sampleRate, validated.nativeLooperStorageBudgetBytes, error)) {
        updateLastErrorLocked(error);
        return false;
    }

    const std::optional<EngineConfig> previousConfig = currentConfig_;
    const bool loopFormatChanged = !previousConfig || previousConfig->sampleRate != validated.sampleRate;
    const auto nonEmptyLoopError = [] {
        return std::string("Sample-rate changes are blocked while any Native track contains a loop or is recording. Export or back up the loops, clear all five tracks, then try again.");
    };
    // Avoid interrupting a running engine for a configuration that would
    // invalidate existing loop samples. Recheck after stopping below to close
    // the race with a callback that begins recording just after this check.
    if (loopFormatChanged && hasNonEmptyTrackLocked()) {
        error = nonEmptyLoopError();
        updateLastErrorLocked(error);
        return false;
    }

    const bool wasRunning = engineRunning_.load(std::memory_order_acquire);
    if (wasRunning) {
        closeStreamLocked();
    }

    const auto restorePreviousConfiguration = [&](const std::string& failure, bool restoreLoopStorage) {
        std::string result = failure;
        if (previousConfig) {
            currentConfig_ = *previousConfig;
            if (restoreLoopStorage) {
                std::string storageError;
                if (!prepareLoopStorageLocked(
                        previousConfig->sampleRate,
                        previousConfig->nativeLooperStorageBudgetBytes,
                        storageError)) {
                    result += " Previous loop-storage format could not be restored: " + storageError;
                }
            }
            (void)nativePitchProcessor_->prepare(
                previousConfig->sampleRate,
                70.0f,
                1200.0f,
                nativePitchConfig_.semitones
            );
            (void)nativePolyPitchProcessor_->prepare(
                previousConfig->sampleRate,
                nativePitchConfig_.semitones
            );
            resetRuntimeStateLocked();
            if (wasRunning) {
                std::string restartError;
                if (!openStreamLocked(restartError)) {
                    result += " Previous audio configuration could not be restarted: " + restartError;
                }
            }
        } else {
            currentConfig_.reset();
        }
        error = std::move(result);
        updateLastErrorLocked(error);
        return false;
    };

    if (loopFormatChanged && hasNonEmptyTrackLocked()) {
        const auto failure = nonEmptyLoopError();
        if (wasRunning) {
            std::string restartError;
            if (!openStreamLocked(restartError)) {
                error = failure + " The previous audio stream could not be restarted: " + restartError;
                updateLastErrorLocked(error);
                return false;
            }
        }
        error = failure;
        updateLastErrorLocked(error);
        return false;
    }

    const bool pitchPrepared = nativePitchProcessor_->prepare(
        validated.sampleRate,
        70.0f,
        1200.0f,
        nativePitchConfig_.semitones
    );
    const bool polyPitchPrepared = nativePolyPitchProcessor_->prepare(
        validated.sampleRate,
        nativePitchConfig_.semitones
    );
    const bool selectedPitchPrepared = nativePitchConfig_.mode == NativePitchMode::LivePolyPhaseVocoder
        ? polyPitchPrepared
        : pitchPrepared;
    if (!selectedPitchPrepared && nativePitchConfig_.enabled) {
        error = nativePitchConfig_.mode == NativePitchMode::LivePolyPhaseVocoder
            ? "Native LIVE_POLY Signalsmith pitch could not allocate its pre-stream buffers."
            : "Native LIVE_MONO pitch could not allocate its pre-stream history buffers.";
        return restorePreviousConfiguration(error, false);
    }

    if (loopFormatChanged || nativeLooperMaxRecordSeconds_ == 0U) {
        if (!prepareLoopStorageLocked(validated.sampleRate, validated.nativeLooperStorageBudgetBytes, error)) {
            const std::string allocationError = error;
            return restorePreviousConfiguration(allocationError, loopFormatChanged || nativeLooperMaxRecordSeconds_ == 0U);
        }
    }

    currentConfig_ = validated;
    looper_.applyCommand({CommandType::SetMonitoring, currentConfig_->monitoringEnabled});
    resetRuntimeStateLocked();
    lastError_.clear();

    if (wasRunning && !openStreamLocked(error)) {
        const std::string openError = error;
        return restorePreviousConfiguration(openError, loopFormatChanged);
    }

    return true;
}

bool NativeAudioCore::start(std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native project import generation before changing stream state.";
        return false;
    }
    if (!currentConfig_) {
        if (deviceCatalog_.backends.empty()) {
            error = "No supported native audio backend was detected.";
            updateLastErrorLocked(error);
            return false;
        }

        EngineConfig defaultConfig;
        defaultConfig.backend = Backend::Wasapi;
        const auto backendKey = backendToString(defaultConfig.backend);
        const auto inputs = deviceCatalog_.inputsByBackend[backendKey];
        const auto outputs = deviceCatalog_.outputsByBackend[backendKey];
        defaultConfig.inputDeviceId = deviceCatalog_.defaultInputIdByBackend[backendKey];
        defaultConfig.outputDeviceId = deviceCatalog_.defaultOutputIdByBackend[backendKey];
        if (defaultConfig.inputDeviceId.empty() && !inputs.empty()) {
            defaultConfig.inputDeviceId = inputs.front().id;
        }
        if (defaultConfig.outputDeviceId.empty() && !outputs.empty()) {
            defaultConfig.outputDeviceId = outputs.front().id;
        }
        defaultConfig.sampleRate = 48000;
        defaultConfig.bufferFrames = 128;
        if (!validateConfigLocked(defaultConfig, error)) {
            updateLastErrorLocked(error);
            return false;
        }
        if (!validateLoopStorageBudgetLocked(defaultConfig.sampleRate, defaultConfig.nativeLooperStorageBudgetBytes, error)) {
            updateLastErrorLocked(error);
            return false;
        }
        currentConfig_ = defaultConfig;
        if (!prepareLoopStorageLocked(currentConfig_->sampleRate, currentConfig_->nativeLooperStorageBudgetBytes, error)) {
            updateLastErrorLocked(error);
            return false;
        }
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        return true;
    }

    if (!openStreamLocked(error)) {
        updateLastErrorLocked(error);
        return false;
    }

    return true;
}

bool NativeAudioCore::stop(std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for or cancel the pending Native project import before stopping the audio engine.";
        return false;
    }
    if (hasActiveSynchronizedRecordingLocked()) {
        error = "Stop the active Native LOOP SYNC recording first; use its measure STOP or the PCM-preserving emergency STOP before stopping the engine.";
        return false;
    }
    closeStreamLocked();
    return true;
}

bool NativeAudioCore::record(std::string& error) {
    return recordTrack(0U, error);
}

bool NativeAudioCore::recordTrack(std::size_t trackIndex, std::string& error, std::optional<double> provenanceBpm,
                                  std::uint64_t provenanceRevision) {
    return queueTrackCommand(CommandType::Record, trackIndex, error, provenanceBpm, provenanceRevision);
}

bool NativeAudioCore::setNativeAutoRecSettings(bool enabled, unsigned int sensitivity,
    std::uint64_t expectedRevision, std::uint64_t& acceptedRevision, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (sensitivity < 1U || sensitivity > 100U || expectedRevision > kMaximumSafeProjectContentRevision) {
        error = "AUTO REC sensitivity must be 1..100 and revision a safe integer."; return false;
    }
    const auto currentRequestedRevision = nativeAutoRecRequestedRevision_.load(std::memory_order_acquire);
    if (expectedRevision != currentRequestedRevision) { error = "AUTO REC settings revision conflict."; return false; }
    if (!engineRunning_.load(std::memory_order_acquire)) { error = "Start the Native audio engine before editing AUTO REC settings."; return false; }
    if (nativeAutoRecAppliedRevision_.load(std::memory_order_acquire) != currentRequestedRevision) {
        error = "Wait for the pending AUTO REC settings callback acknowledgement."; return false;
    }
    if (commandQueue_.size() != 0U || std::any_of(pendingTrackStateCommands_.begin(), pendingTrackStateCommands_.end(),
        [](const auto& pending) { return pending.load(std::memory_order_acquire) != 0U; })) {
        error = "Wait for pending Native record/track commands before changing AUTO REC settings."; return false;
    }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native Memory import before editing AUTO REC."; return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto requested = nativeAutoRecArmRequested_[track].load(std::memory_order_acquire);
        const auto applied = nativeAutoRecArmApplied_[track].load(std::memory_order_acquire);
        const auto cancelled = nativeAutoRecCancelApplied_[track].load(std::memory_order_acquire);
        const auto triggered = nativeAutoRecTriggerApplied_[track].load(std::memory_order_acquire);
        if (nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire) != 0U ||
            (requested > applied && cancelled < requested) ||
            (requested != 0U && cancelled != requested && triggered != requested)) {
            error = "AUTO REC settings cannot change while a track is armed or an arm is pending."; return false;
        }
    }
    if (currentRequestedRevision >= kMaximumSafeProjectContentRevision) { error = "AUTO REC settings revision exhausted."; return false; }
    const auto revision = currentRequestedRevision + 1U;
    const float db = -12.0f - static_cast<float>(sensitivity - 1U) * (48.0f / 99.0f);
    const float threshold = std::pow(10.0f, db / 20.0f);
    nativeAutoRecEnabledRequested_.store(enabled, std::memory_order_relaxed);
    nativeAutoRecSensitivityRequested_.store(sensitivity, std::memory_order_relaxed);
    nativeAutoRecThresholdRequested_.store(threshold, std::memory_order_relaxed);
    nativeAutoRecRequestedRevision_.store(revision, std::memory_order_release);
    acceptedRevision = revision;
    error.clear(); return true;
}

bool NativeAudioCore::armNativeAutoRec(std::size_t trackIndex, const std::string& intentId,
    std::uint64_t expectedArmRevision, std::uint64_t& acceptedArmRevision, bool& duplicate, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    acceptedArmRevision = 0U; duplicate = false;
    if (trackIndex >= kNativeTrackCount || intentId.size() != 32U ||
        !std::all_of(intentId.begin(), intentId.end(), [](unsigned char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }) ||
        std::all_of(intentId.begin(), intentId.end(), [](char c) { return c == '0'; })) {
        error = "AUTO REC requires a track and nonzero lowercase 32-hex intentId."; return false;
    }
    const auto current = nativeAutoRecArmRequested_[trackIndex].load(std::memory_order_acquire);
    if (nativeAutoRecIntentIds_[trackIndex] == intentId && expectedArmRevision < kMaximumSafeProjectContentRevision &&
        expectedArmRevision + 1U == current) {
        acceptedArmRevision = current; duplicate = true; error.clear(); return true;
    }
    if (nativeAutoRecIntentIds_[trackIndex] == intentId && current != 0U) {
        error = "An AUTO REC intentId cannot be reused for a different arm generation."; return false;
    }
    const auto settingsRevision = nativeAutoRecRequestedRevision_.load(std::memory_order_acquire);
    if (nativeAutoRecAppliedRevision_.load(std::memory_order_acquire) != settingsRevision) {
        error = "Wait for the AUTO REC settings callback acknowledgement."; return false;
    }
    if (!nativeAutoRecEnabledApplied_.load(std::memory_order_acquire)) { error = "Native AUTO REC is disabled."; return false; }
    if (!engineRunning_.load(std::memory_order_acquire)) { error = "Start the Native audio engine before arming AUTO REC."; return false; }
    if (expectedArmRevision != current) { error = "AUTO REC arm revision conflict."; return false; }
    if (nativeAutoRecArmGeneration_[trackIndex].load(std::memory_order_acquire) != 0U ||
        (current > nativeAutoRecArmApplied_[trackIndex].load(std::memory_order_acquire) &&
         nativeAutoRecCancelApplied_[trackIndex].load(std::memory_order_acquire) < current) ||
        (current != 0U && nativeAutoRecCancelApplied_[trackIndex].load(std::memory_order_acquire) != current &&
         nativeAutoRecTriggerApplied_[trackIndex].load(std::memory_order_acquire) != current)) {
        error = "This track already has a pending or active AUTO REC arm."; return false;
    }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || commandQueue_.size() != 0U ||
        nativeLoopSync_[trackIndex].load(std::memory_order_acquire) || recordQuantizeMeasure_.load(std::memory_order_acquire) ||
        static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire)) != LooperState::Empty ||
        recordStartPending_[trackIndex].load(std::memory_order_acquire) || nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "AUTO REC requires an Empty track, no pending transport, and LOOP SYNC / REC QUANTIZE OFF."; return false;
    }
    if (current >= kMaximumSafeProjectContentRevision) { error = "AUTO REC arm revision exhausted."; return false; }
    acceptedArmRevision = current + 1U;
    nativeAutoRecIntentIds_[trackIndex] = intentId;
    nativeAutoRecArmRequested_[trackIndex] = acceptedArmRevision;
    nativeAutoRecTriggerApplied_[trackIndex].store(0U, std::memory_order_release);
    nativeAutoRecTriggerContentRevision_[trackIndex].store(0U, std::memory_order_release);
    nativeAutoRecCancelApplied_[trackIndex].store(0U, std::memory_order_release);
    nativeAutoRecArmGeneration_[trackIndex].store(acceptedArmRevision, std::memory_order_release);
    error.clear(); return true;
}

bool NativeAudioCore::cancelNativeAutoRec(std::size_t trackIndex, const std::string& intentId,
    std::uint64_t armRevision, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount || armRevision == 0U || nativeAutoRecIntentIds_[trackIndex] != intentId ||
        nativeAutoRecArmRequested_[trackIndex].load(std::memory_order_acquire) != armRevision) {
        error = "AUTO REC cancel identity does not match the latest arm generation."; return false;
    }
    if (nativeAutoRecCancelApplied_[trackIndex].load(std::memory_order_acquire) == armRevision) { error.clear(); return true; }
    if (nativeAutoRecTriggerApplied_[trackIndex].load(std::memory_order_acquire) == armRevision) {
        error = "AUTO REC trigger already won; cancellation is too late."; return false;
    }
    auto expected = armRevision;
    if (!nativeAutoRecArmGeneration_[trackIndex].compare_exchange_strong(expected, 0U,
            std::memory_order_acq_rel, std::memory_order_acquire)) {
        error = "AUTO REC generation is resolving or is no longer armed; read status before retrying."; return false;
    }
    nativeAutoRecCancelApplied_[trackIndex].store(armRevision, std::memory_order_release);
    error.clear(); return true;
}

bool NativeAudioCore::stopNativeAutoRecGeneration(std::size_t trackIndex, const std::string& intentId,
    std::uint64_t armRevision, std::uint64_t expectedContentRevision, const std::string& stopIntentId,
    bool& duplicate, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    duplicate = false;
    const auto validId = [](const std::string& value) {
        return value.size() == 32U && std::any_of(value.begin(), value.end(), [](char c) { return c != '0'; }) &&
            std::all_of(value.begin(), value.end(), [](unsigned char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
    };
    if (trackIndex >= kNativeTrackCount || !validId(intentId) || !validId(stopIntentId) || armRevision == 0U ||
        expectedContentRevision > kMaximumSafeProjectContentRevision) {
        error = "AUTO REC STOP requires valid track, arm/stop intents, arm revision, and content revision."; return false;
    }
    if (nativeAutoRecStopIntentIds_[trackIndex] == stopIntentId) {
        if (nativeAutoRecStopArmRevisions_[trackIndex] != armRevision ||
            nativeAutoRecStopExpectedContentRevisions_[trackIndex] != expectedContentRevision ||
            nativeAutoRecIntentIds_[trackIndex] != intentId) {
            error = "AUTO REC stopIntentId is already bound to a different fingerprint."; return false;
        }
        duplicate = true; error.clear(); return true;
    }
    const auto previousRequest = nativeAutoRecStopRequestedRevisions_[trackIndex].load(std::memory_order_acquire);
    const auto previousApplied = nativeAutoRecStopAppliedRevisions_[trackIndex].load(std::memory_order_acquire);
    const auto previousRejected = nativeAutoRecStopRejectedRevisions_[trackIndex].load(std::memory_order_acquire);
    if (previousRequest != std::max(previousApplied, previousRejected)) {
        error = "An AUTO REC STOP receipt is still pending; read its status before submitting another."; return false;
    }
    if (previousRequest >= kMaximumSafeProjectContentRevision) {
        error = "AUTO REC STOP revision exhausted."; return false;
    }
    const auto requestRevision = previousRequest + 1U;
    nativeAutoRecStopIntentIds_[trackIndex] = stopIntentId;
    nativeAutoRecStopArmRevisions_[trackIndex] = armRevision;
    nativeAutoRecStopExpectedContentRevisions_[trackIndex] = expectedContentRevision;
    nativeAutoRecStopRejectedRevisions_[trackIndex].store(0U, std::memory_order_relaxed);
    nativeAutoRecStopAppliedContentRevisions_[trackIndex].store(0U, std::memory_order_relaxed);
    nativeAutoRecStopRequestedRevisions_[trackIndex].store(requestRevision, std::memory_order_release);
    const auto rejectIntent = [this, trackIndex, requestRevision, &error](const char* reason) {
        nativeAutoRecStopRejectedRevisions_[trackIndex].store(requestRevision, std::memory_order_release);
        error = reason;
        return true;
    };
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        !engineRunning_.load(std::memory_order_acquire) || commandQueue_.size() != 0U ||
        pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        return rejectIntent("AUTO REC STOP requires a running engine and no pending track/project command.");
    }
    const auto currentContentRevision = trackContentRevision_[trackIndex].load(std::memory_order_acquire);
    if (nativeAutoRecIntentIds_[trackIndex] != intentId ||
        nativeAutoRecArmRequested_[trackIndex].load(std::memory_order_acquire) != armRevision ||
        nativeAutoRecTriggerApplied_[trackIndex].load(std::memory_order_acquire) != armRevision ||
        nativeAutoRecTriggerContentRevision_[trackIndex].load(std::memory_order_acquire) != expectedContentRevision ||
        currentContentRevision != expectedContentRevision ||
        static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire)) != LooperState::Recording) {
        return rejectIntent("AUTO REC STOP target no longer matches the triggered take and content revision.");
    }
    if (recordStopRequested_[trackIndex] >= kMaximumSafeProjectContentRevision) {
        return rejectIntent("Native STOP revision exhausted.");
    }
    const auto stopRevision = recordStopRequested_[trackIndex] + 1U;
    Command command{};
    command.type = CommandType::StopRecordOrPlayback;
    command.trackIndex = static_cast<std::uint8_t>(trackIndex);
    command.revision = stopRevision;
    command.expectedContentRevision = expectedContentRevision;
    command.expectedStopRevision = requestRevision;
    command.autoRecStopGuard = true;
    command.autoRecArmRevision = armRevision;
    recordStopRequested_[trackIndex] = stopRevision;
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    if (!commandQueue_.push(command)) {
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        recordStopRequested_[trackIndex] = stopRevision - 1U;
        nativeAutoRecStopRejectedRevisions_[trackIndex].store(requestRevision, std::memory_order_release);
        telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed);
        return rejectIntent("Native command queue is full; AUTO REC take was not stopped.");
    }
    error.clear(); return true;
}

bool NativeAudioCore::setRecordAction(bool overdub, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || commandQueue_.size() != 0U) {
        error = "Wait for pending Memory/track commands before changing REC ACTION."; return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto revision = nativeAutoRecArmRequested_[track].load(std::memory_order_acquire);
        if (nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire) != 0U ||
            (revision != 0U && nativeAutoRecCancelApplied_[track].load(std::memory_order_acquire) != revision &&
             nativeAutoRecTriggerApplied_[track].load(std::memory_order_acquire) != revision)) {
            error = "Cancel or resolve every AUTO REC arm before changing REC ACTION."; return false;
        }
    }
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
        const auto state = static_cast<LooperState>(trackStates_[i].load(std::memory_order_acquire));
        if (state == LooperState::Recording || state == LooperState::Overdubbing || recordStartPending_[i].load(std::memory_order_acquire) || recordingMirrorReserved_[i].load(std::memory_order_acquire) || nativeScheduledLoopPending_[i].load(std::memory_order_acquire)) {
            error = "Finish recording/overdubbing before changing REC ACTION."; return false;
        }
    }
    if (recordActionDubRequested_ == overdub) return true;
    if (recordActionRequestedRevision_ >= kMaximumSafeProjectContentRevision) { error = "REC ACTION revision exhausted."; return false; }
    const auto revision = recordActionRequestedRevision_ + 1U;
    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!commandQueue_.push({CommandType::SetRecordAction, overdub, 0U, revision})) {
            telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed); error = "Command queue is full."; return false;
        }
    } else {
        recordActionDubApplied_.store(overdub, std::memory_order_release);
        recordActionAppliedRevision_.store(revision, std::memory_order_release);
    }
    recordActionDubRequested_ = overdub; recordActionRequestedRevision_ = revision;
    advanceProjectRevision(projectContentRevision_); error.clear(); return true;
}

bool NativeAudioCore::setRecordQuantizeMeasure(bool enabled, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || commandQueue_.size() != 0U) {
        error = "Wait for pending Memory/track commands before changing REC QUANTIZE."; return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto revision = nativeAutoRecArmRequested_[track].load(std::memory_order_acquire);
        if (nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire) != 0U ||
            (revision != 0U && nativeAutoRecCancelApplied_[track].load(std::memory_order_acquire) != revision &&
             nativeAutoRecTriggerApplied_[track].load(std::memory_order_acquire) != revision)) {
            error = "Cancel or resolve AUTO REC before changing REC QUANTIZE."; return false;
        }
    }
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
        const auto state = static_cast<LooperState>(trackStates_[i].load(std::memory_order_acquire));
        if (state == LooperState::Recording || state == LooperState::Overdubbing || nativeScheduledLoopPending_[i].load(std::memory_order_acquire)) {
            error = "Finish recording/overdubbing before changing REC QUANTIZE."; return false;
        }
    }
    if (recordQuantizeMeasure_.load(std::memory_order_acquire) != enabled) {
        recordQuantizeMeasure_.store(enabled, std::memory_order_release);
        advanceProjectRevision(projectContentRevision_);
    }
    error.clear(); return true;
}

bool NativeAudioCore::setRc505Settings(const Rc505Settings& settings, std::string& error, std::uint64_t* acceptedRevision) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    return publishRc505SettingsLocked(settings, error, acceptedRevision);
}

bool NativeAudioCore::publishRc505SettingsLocked(const Rc505Settings& settings, std::string& error,
                                                  std::uint64_t* acceptedRevision) {
    if (acceptedRevision) *acceptedRevision = 0U;
    if (!rc505Valid(settings)) { error = "Invalid RC-505 playback or track settings."; return false; }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for Memory import before editing RC-505 settings."; return false;
    }
    const auto revision = rc505Requested_.load(std::memory_order_acquire);
    const auto& previous = rc505SettingsRing_[revision % rc505SettingsRing_.size()];
    if (rc505Pack(previous) == rc505Pack(settings)) {
        if (acceptedRevision) *acceptedRevision = revision;
        error.clear(); return true;
    }
    for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
        const auto& old = previous.tracks[i];
        const auto& next = settings.tracks[i];
        const auto state = static_cast<LooperState>(trackStates_[i].load(std::memory_order_acquire));
        if ((old.loopSync != next.loopSync || old.loopMode != next.loopMode ||
             old.measure != next.measure || old.playMode != next.playMode ||
             previous.loopLength != settings.loopLength) &&
            (state == LooperState::Recording || state == LooperState::Overdubbing ||
             nativeScheduledLoopPending_[i].load(std::memory_order_acquire) ||
             pendingTrackStateCommands_[i].load(std::memory_order_acquire) != 0U ||
             nativeAutoRecArmGeneration_[i].load(std::memory_order_acquire) != 0U)) {
            error = "Finish the affected recording or scheduled transition before changing loop timing."; return false;
        }
    }
    if (revision >= kMaximumSafeProjectContentRevision ||
        revision - rc505Applied_.load(std::memory_order_acquire) >= rc505SettingsRing_.size() - 1U) {
        telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed);
        error = "RC-505 settings revision or queue capacity exhausted."; return false;
    }
    const auto next = revision + 1U;
    rc505SettingsRing_[next % rc505SettingsRing_.size()] = settings;
    for (std::size_t i = 0; i < kNativeTrackCount; ++i)
        nativeLoopSync_[i].store(settings.tracks[i].loopSync != 0, std::memory_order_release);
    rc505Requested_.store(next, std::memory_order_release);
    if (!engineRunning_.load(std::memory_order_acquire)) rc505Applied_.store(next, std::memory_order_release);
    if (acceptedRevision) *acceptedRevision = next;
    advanceProjectRevision(projectContentRevision_);
    error.clear(); return true;
}

bool NativeAudioCore::setTrackLoopSync(std::size_t trackIndex, bool enabled, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount) { error = "Invalid Native track for LOOP SYNC."; return false; }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || commandQueue_.size() != 0U) {
        error = "Wait for pending Memory/track commands before changing LOOP SYNC."; return false;
    }
    const auto autoRecRevision = nativeAutoRecArmRequested_[trackIndex].load(std::memory_order_acquire);
    if (nativeAutoRecArmGeneration_[trackIndex].load(std::memory_order_acquire) != 0U ||
        (autoRecRevision != 0U && nativeAutoRecCancelApplied_[trackIndex].load(std::memory_order_acquire) != autoRecRevision &&
         nativeAutoRecTriggerApplied_[trackIndex].load(std::memory_order_acquire) != autoRecRevision)) {
        error = "Cancel or resolve AUTO REC before changing LOOP SYNC."; return false;
    }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (state == LooperState::Recording || state == LooperState::Overdubbing || nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Finish recording/overdubbing before changing LOOP SYNC."; return false;
    }
    auto settings = rc505SettingsRing_[rc505Requested_.load(std::memory_order_acquire) % rc505SettingsRing_.size()];
    settings.tracks[trackIndex].loopSync = enabled ? 1 : 0;
    return publishRc505SettingsLocked(settings, error, nullptr);
}

bool NativeAudioCore::finishRecordingTrack(std::size_t trackIndex, std::string& error,
                                           std::optional<double> provenanceBpm, std::uint64_t provenanceRevision,
                                           std::uint64_t* acceptedRevision) {
    if (acceptedRevision) *acceptedRevision = 0U;
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount || !engineRunning_.load(std::memory_order_acquire) ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || commandQueue_.size() != 0U ||
        nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire) ||
        static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire)) != LooperState::Recording) {
        error = "REC completion requires a recording track and no pending track/Memory command."; return false;
    }
    if (nativeLoopTransportPendingCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for Native loop transport callback acknowledgement before completing REC."; return false;
    }
    if (pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for pending track commands before completing REC."; return false;
    }
    if (recordFinishRequested_[trackIndex] != recordFinishApplied_[trackIndex].load(std::memory_order_acquire) &&
        recordFinishCancelled_[trackIndex] != recordFinishRequested_[trackIndex]) {
        error = "REC completion is already pending; do not resend."; return false;
    }
    const bool oneShotApplied = nativeLoopTransportAppliedOneShot_[trackIndex].load(std::memory_order_acquire);
    // REC ACTION is global while 1SHOT is per-track. Engineering policy: keep
    // the completed take and enter PLAY when this track cannot legally enter DUB.
    const bool reverseApplied = nativeLoopTransportAppliedReverse_[trackIndex].load(std::memory_order_acquire);
    const bool finishAsDub = recordActionDubRequested_ && !oneShotApplied && !reverseApplied;
    if (finishAsDub && !recordingMirrorReserved_[trackIndex].load(std::memory_order_acquire)) {
        error = "REC->DUB has no reserved snapshot; recording unchanged."; return false;
    }
    if (recordFinishRequested_[trackIndex] >= kMaximumSafeProjectContentRevision) { error = "REC completion revision exhausted."; return false; }
    const auto revision = recordFinishRequested_[trackIndex] + 1U;
    const bool provenanceValid = provenanceBpm.has_value() && std::isfinite(*provenanceBpm) &&
        *provenanceBpm >= 40.0 && *provenanceBpm <= 300.0 &&
        provenanceRevision <= kMaximumSafeProjectContentRevision;
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    if (!commandQueue_.push({CommandType::FinishRecording, finishAsDub, static_cast<std::uint8_t>(trackIndex), revision,
                             provenanceValid ? *provenanceBpm : 0.0, provenanceRevision, provenanceValid})) {
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed); error = "Command queue is full."; return false;
    }
    recordFinishRequested_[trackIndex] = revision;
    if (acceptedRevision) *acceptedRevision = revision;
    advanceProjectRevision(projectContentRevision_); error.clear(); return true;
}

bool NativeAudioCore::stopTrack(std::size_t trackIndex, std::string& error, std::optional<double> provenanceBpm,
                                std::uint64_t provenanceRevision, std::uint64_t* requestedRevision) {
    return queueTrackCommand(CommandType::StopRecordOrPlayback, trackIndex, error, provenanceBpm, provenanceRevision,
                             requestedRevision);
}

bool NativeAudioCore::emergencyStopTrack(std::size_t trackIndex, std::string& error,
                                         std::optional<double> provenanceBpm,
                                         std::uint64_t provenanceRevision,
                                         std::uint64_t* requestedRevision) {
    return queueTrackCommand(CommandType::StopRecordOrPlayback, trackIndex, error, provenanceBpm,
                             provenanceRevision, requestedRevision, true);
}

bool NativeAudioCore::scheduleNativeRhythmRecordOrStop(
    std::size_t trackIndex, NativeScheduledLoopAction action, std::uint64_t absoluteFrame,
    std::uint64_t expectedPhaseEpoch, std::uint64_t expectedSettingsRevision,
    std::uint64_t* requestedRevision, std::string& error,
    std::uint64_t intentIdHigh, std::uint64_t intentIdLow, std::uint64_t expectedRequestRevision) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (requestedRevision != nullptr) *requestedRevision = 0U;
    if (trackIndex >= kNativeTrackCount ||
        (action != NativeScheduledLoopAction::Record && action != NativeScheduledLoopAction::Stop &&
         action != NativeScheduledLoopAction::Play)) {
        error = "Native scheduled REC/STOP/PLAY request is invalid."; return false;
    }
    if (!nativeLoopSync_[trackIndex].load(std::memory_order_acquire) ||
        !nativeRhythmConfig_.enabled || !nativeRhythmPhaseAvailable_.load(std::memory_order_acquire)) {
        error = "Native Rhythm scheduling requires LOOP SYNC ON and an active Native Rhythm phase."; return false;
    }
    if (nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Wait for the scheduled Native REC/STOP callback acknowledgement before changing this track.";
        return false;
    }
    if (pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U || commandQueue_.size() != 0U) {
        error = "Native scheduled REC/STOP requires an idle track and no pending track command.";
        return false;
    }
    // Read the published state only after acquiring a zero pending count. The
    // callback publishes trackStates_ before releasing its pending reservation.
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U || commandQueue_.size() != 0U ||
        nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Native scheduled REC/STOP requires a stable track-command boundary.";
        return false;
    }
    std::uint64_t recordedFirstMeasureFrames = 0U;
    bool phaseStable = false;
    std::uint64_t phaseSnapshotRevision = 0U;
    const auto phase = readNativeRhythmPhase(phaseStable, phaseSnapshotRevision);
    const auto settingsRevision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
    if (!engineRunning_.load(std::memory_order_acquire) || !phaseStable || !phase.available ||
        phase.epoch != expectedPhaseEpoch || settingsRevision != expectedSettingsRevision ||
        !nativeTempoAppliedValid_.load(std::memory_order_acquire) || phaseSnapshotRevision == 0U ||
        absoluteFrame != phase.nextMeasureFrame || absoluteFrame <= phase.sampleFrame) {
        error = "Native Rhythm phase changed or the requested frame is not its next measure boundary."; return false;
    }
    if (action == NativeScheduledLoopAction::Record) {
        if (phase.measureOrdinal >= std::numeric_limits<std::uint64_t>::max() - 1U || !currentConfig_) {
            error = "Native Rhythm measure ordinal is exhausted; synchronized recording was not submitted.";
            return false;
        }
        const auto firstRecordedMeasureOrdinal = phase.measureOrdinal + 1U;
        std::uint64_t firstRecordedMeasureStart = 0U;
        std::uint64_t firstRecordedMeasureEnd = 0U;
        if (!nativeRhythmMeasureBoundaryFrame(phase.originFrame, firstRecordedMeasureOrdinal,
                currentConfig_->sampleRate, nativeRhythmConfig_.bpm, phase.meterNumerator,
                phase.meterDenominator, firstRecordedMeasureStart) ||
            !nativeRhythmMeasureBoundaryFrame(phase.originFrame, firstRecordedMeasureOrdinal + 1U,
                currentConfig_->sampleRate, nativeRhythmConfig_.bpm, phase.meterNumerator,
                phase.meterDenominator, firstRecordedMeasureEnd) ||
            firstRecordedMeasureStart != absoluteFrame || firstRecordedMeasureEnd <= firstRecordedMeasureStart) {
            error = "Native Rhythm could not prove the first captured measure's cumulative frame boundaries.";
            return false;
        }
        recordedFirstMeasureFrames = firstRecordedMeasureEnd - firstRecordedMeasureStart;
    }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        commandQueue_.size() != 0U || pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U ||
        nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire) ||
        nativeLoopTransportPendingCommands_[trackIndex].load(std::memory_order_acquire) != 0U ||
        historyPinRequestGeneration_.load(std::memory_order_acquire) != 0U ||
        loopSnapshotRequested_.load(std::memory_order_acquire)) {
        error = "Native scheduled REC/STOP requires an idle track and no pending Memory/history operation."; return false;
    }
    const bool oneShot = nativeLoopTransportAppliedOneShot_[trackIndex].load(std::memory_order_acquire);
    const bool reverse = nativeLoopTransportAppliedReverse_[trackIndex].load(std::memory_order_acquire);
    if (oneShot || reverse) {
        error = "Native LOOP SYNC scheduling is unavailable with 1SHOT or REVERSE."; return false;
    }
    if (action == NativeScheduledLoopAction::Play) {
        const auto provenance = readTrackPhaseProvenance(trackIndex);
        const auto contentRevision = trackContentRevision_[trackIndex].load(std::memory_order_acquire);
        const auto loopFrames = nativeTrackLoopLengthSamples_[trackIndex].load(std::memory_order_acquire);
        if (!currentConfig_ || !provenance.verified || provenance.contentRevision != contentRevision ||
            provenance.pcmFrames != loopFrames || provenance.sampleRate != currentConfig_->sampleRate) {
            error = "Synchronized PLAY requires verified Native Rhythm provenance for this exact PCM revision.";
            return false;
        }
    }
    if ((action == NativeScheduledLoopAction::Record && (state != LooperState::Empty || recordActionDubRequested_)) ||
        (action == NativeScheduledLoopAction::Stop && state != LooperState::Recording) ||
        (action == NativeScheduledLoopAction::Play && state != LooperState::Stopped)) {
        error = action == NativeScheduledLoopAction::Record
            ? "Scheduled REC requires an empty track and REC ACTION set to REC->PLAY."
            : action == NativeScheduledLoopAction::Stop ? "Scheduled STOP requires an actively recording track."
            : "Scheduled PLAY requires a stopped Native Rhythm LOOP SYNC track.";
        return false;
    }
    if (action == NativeScheduledLoopAction::Play) {
        const auto loopFrames = nativeTrackLoopLengthSamples_[trackIndex].load(std::memory_order_acquire);
        if (!currentConfig_ || phase.meterNumerator == 0U || phase.meterDenominator == 0U || loopFrames == 0U) {
            error = "Synchronized PLAY requires a finalized loop and a valid Rhythm measure length."; return false;
        }
        const auto provenance = readTrackPhaseProvenance(trackIndex);
        const std::uint64_t stepCountNumerator = static_cast<std::uint64_t>(phase.meterNumerator) * 16U;
        if (stepCountNumerator % phase.meterDenominator != 0U || !std::isfinite(nativeRhythmConfig_.bpm) ||
            nativeRhythmConfig_.bpm <= 0.0 || provenance.measureCount == 0U ||
            phase.measureOrdinal == std::numeric_limits<std::uint64_t>::max()) {
            error = "Native LOOP SYNC PLAY requires verified measure-count provenance and a valid current Rhythm meter.";
            return false;
        }
        const auto startMeasureOrdinal = phase.measureOrdinal + 1U;
        if (provenance.measureCount > std::numeric_limits<std::uint64_t>::max() - startMeasureOrdinal) {
            error = "Native LOOP SYNC measure-count provenance exceeds the current Rhythm timeline."; return false;
        }
        const auto endMeasureOrdinal = startMeasureOrdinal + provenance.measureCount;
        std::uint64_t expectedStartFrame = 0U;
        std::uint64_t expectedEndFrame = 0U;
        if (!nativeRhythmMeasureBoundaryFrame(phase.originFrame, startMeasureOrdinal, currentConfig_->sampleRate,
                nativeRhythmConfig_.bpm, phase.meterNumerator, phase.meterDenominator, expectedStartFrame) ||
            !nativeRhythmMeasureBoundaryFrame(phase.originFrame, endMeasureOrdinal, currentConfig_->sampleRate,
                nativeRhythmConfig_.bpm, phase.meterNumerator, phase.meterDenominator, expectedEndFrame) ||
            expectedStartFrame != absoluteFrame ||
            expectedEndFrame <= expectedStartFrame || expectedEndFrame - expectedStartFrame != loopFrames) {
            error = "Native LOOP SYNC PLAY phase provenance does not span the current Rhythm measure boundaries.";
            return false;
        }
    }
    if (action == NativeScheduledLoopAction::Record && !recordQuantizeMeasure_.load(std::memory_order_acquire)) {
        error = "Native Rhythm LOOP SYNC recording requires REC QUANTIZE MEASURE; OFF is unsupported.";
        return false;
    }
    if (action == NativeScheduledLoopAction::Stop && !recordQuantizeMeasure_.load(std::memory_order_acquire)) {
        error = "Native Rhythm LOOP SYNC stop requires REC QUANTIZE MEASURE; OFF is unsupported.";
        return false;
    }
    if ((action == NativeScheduledLoopAction::Record || action == NativeScheduledLoopAction::Stop) &&
        phase.measureOrdinal == std::numeric_limits<std::uint64_t>::max()) {
        error = "Native Rhythm measure ordinal is exhausted; synchronized recording was not submitted.";
        return false;
    }
    if (action == NativeScheduledLoopAction::Record) {
        const auto requestedBounce = nativeBounceRequestedSnapshot_.load(std::memory_order_acquire);
        const auto appliedBounce = nativeBounceAppliedSnapshot_.load(std::memory_order_acquire);
        if (requestedBounce != appliedBounce || (requestedBounce & kNativeBounceSwitchMask) != 0U) {
            error = "Scheduled REC is unavailable while Native Bounce is enabled or pending.";
            return false;
        }
    }
    const auto current = nativeLoopFrameScheduler_.status(trackIndex);
    if (expectedRequestRevision != std::numeric_limits<std::uint64_t>::max() &&
        current.requestedRevision != expectedRequestRevision) {
        error = "Native Rhythm schedule revision changed since the status baseline; refresh status before retrying.";
        return false;
    }
    if (current.requestedRevision >= kMaximumSafeProjectContentRevision) {
        error = "Native scheduled REC/STOP revision exhausted."; return false;
    }
    const auto revision = current.requestedRevision + 1U;
    NativeScheduledLoopRequest requestValue{};
    requestValue.revision = revision;
    requestValue.absoluteFrame = absoluteFrame;
    requestValue.phaseEpoch = expectedPhaseEpoch;
    requestValue.settingsRevision = expectedSettingsRevision;
    requestValue.trackIndex = static_cast<std::uint8_t>(trackIndex);
    requestValue.action = action;
    requestValue.intentIdHigh = intentIdHigh;
    requestValue.intentIdLow = intentIdLow;
    if (action == NativeScheduledLoopAction::Record || action == NativeScheduledLoopAction::Stop) {
        requestValue.measureOrdinal = phase.measureOrdinal + 1U;
        requestValue.firstMeasureFrames = recordedFirstMeasureFrames;
    }
    // Reserve all track-side accounting before publishing to the SPSC queue:
    // the callback may consume the request immediately after the release store.
    nativeScheduledLoopRevision_[trackIndex].store(revision, std::memory_order_release);
    nativeScheduledLoopPending_[trackIndex].store(true, std::memory_order_release);
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    if (action == NativeScheduledLoopAction::Record) recordStartPending_[trackIndex].store(true, std::memory_order_release);
    if (!nativeLoopFrameScheduler_.request(requestValue)) {
        if (action == NativeScheduledLoopAction::Record) recordStartPending_[trackIndex].store(false, std::memory_order_release);
        nativeScheduledLoopPending_[trackIndex].store(false, std::memory_order_release);
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        error = "Native scheduled REC/STOP queue rejected the request."; return false;
    }
    if (action == NativeScheduledLoopAction::Record) {
        markEligibleAfterOverdub_[trackIndex].store(false, std::memory_order_release);
        markCandidateBytes_[trackIndex].store(0U, std::memory_order_release);
        invalidateTrackMarkLocked(trackIndex);
    }
    if (requestedRevision != nullptr) *requestedRevision = revision;
    advanceProjectRevision(projectContentRevision_);
    error.clear();
    return true;
}

bool NativeAudioCore::cancelNativeScheduledLoop(std::size_t trackIndex, std::uint64_t revision,
                                                std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount || !nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire) ||
        nativeScheduledLoopRevision_[trackIndex].load(std::memory_order_acquire) != revision ||
        !nativeLoopFrameScheduler_.cancel(trackIndex, revision)) {
        error = "Native scheduled REC/STOP request is no longer cancellable."; return false;
    }
    error.clear();
    return true;
}

bool NativeAudioCore::scheduleNativeTrackTransportBatch(
    std::uint8_t trackMask, NativeScheduledLoopAction action, std::uint64_t expectedSampleFrame,
    std::uint64_t absoluteFrame, const std::array<LooperState, kNativeTrackCount>& expectedStates,
    const std::array<std::uint64_t, kNativeTrackCount>& expectedScheduleRevisions,
    const std::array<std::uint64_t, kNativeTrackCount>& expectedStopRevisions,
    const std::array<double, kNativeTrackCount>& provenanceBpm,
    const std::array<std::uint64_t, kNativeTrackCount>& provenanceRevisions,
    std::uint8_t provenanceMask, std::uint64_t intentIdHigh, std::uint64_t intentIdLow,
    std::string& error, std::uint64_t* batchId,
    std::array<std::uint64_t, kNativeTrackCount>* acceptedRevisions) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (batchId != nullptr) *batchId = 0U;
    if (acceptedRevisions != nullptr) acceptedRevisions->fill(0U);
    constexpr auto allTracksMask = static_cast<std::uint8_t>((1U << kNativeTrackCount) - 1U);
    if ((trackMask & static_cast<std::uint8_t>(~allTracksMask)) != 0U ||
        (provenanceMask & static_cast<std::uint8_t>(~allTracksMask)) != 0U ||
        (action != NativeScheduledLoopAction::Play && action != NativeScheduledLoopAction::Stop) ||
        intentIdHigh == 0U && intentIdLow == 0U || absoluteFrame <= expectedSampleFrame ||
        absoluteFrame == std::numeric_limits<std::uint64_t>::max()) {
        error = "Native transport batch requires a valid PLAY/STOP action, frame, host intent, and five-track mask.";
        return false;
    }
    const auto currentSampleFrame = publishedCallbackFrameCursor_.load(std::memory_order_acquire);
    if (!engineRunning_.load(std::memory_order_acquire) ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        commandQueue_.size() != 0U || historyPinRequestGeneration_.load(std::memory_order_acquire) != 0U ||
        loopSnapshotRequested_.load(std::memory_order_acquire) ||
        expectedSampleFrame > currentSampleFrame || absoluteFrame <= currentSampleFrame) {
        error = "Native transport batch frame/status baseline is stale or a track/history boundary is pending; refresh status before retrying.";
        return false;
    }

    std::uint8_t derivedMask = 0U;
    std::array<std::uint64_t, kNativeTrackCount> oldScheduleRevisions{};
    std::array<std::uint64_t, kNativeTrackCount> newStopRevisions{};
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (nativeScheduledLoopPending_[track].load(std::memory_order_acquire) ||
            pendingTrackStateCommands_[track].load(std::memory_order_acquire) != 0U ||
            nativeLoopTransportPendingCommands_[track].load(std::memory_order_acquire) != 0U) {
            error = "Native transport batch requires all five tracks to have no pending state or transport command.";
            return false;
        }
        const auto state = static_cast<LooperState>(trackStates_[track].load(std::memory_order_acquire));
        if (state != expectedStates[track]) {
            error = "Native transport batch all-track state baseline changed; no track was scheduled.";
            return false;
        }
        const auto loopFrames = nativeTrackLoopLengthSamples_[track].load(std::memory_order_acquire);
        const bool selected = action == NativeScheduledLoopAction::Play
            ? state == LooperState::Stopped && loopFrames > 0U
            : state == LooperState::Recording || state == LooperState::Playing || state == LooperState::Overdubbing;
        if (selected) derivedMask = static_cast<std::uint8_t>(derivedMask | (1U << track));
    }
    const auto& settings = rc505SettingsRing_[rc505Requested_.load(std::memory_order_acquire) % rc505SettingsRing_.size()];
    derivedMask = static_cast<std::uint8_t>(Rc505Transport::allMask(settings,
        action == NativeScheduledLoopAction::Play, derivedMask));
    if (derivedMask != trackMask) {
        error = "Native transport batch selection does not match the current state of all five tracks; no track was scheduled.";
        return false;
    }
    if (trackMask == 0U) {
        error = "Native transport batch has no eligible tracks."; return false;
    }

    const auto phaseEpoch = nativeRhythmPhaseEpoch_.load(std::memory_order_acquire);
    const auto settingsRevision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
    const auto newBatchId = nativeScheduledBatchNextId_.fetch_add(1U, std::memory_order_acq_rel);
    if (newBatchId == 0U || newBatchId >= kMaximumSafeProjectContentRevision) {
        error = "Native transport batch identity exhausted.";
        return false;
    }
    std::array<NativeScheduledLoopRequest, kNativeTrackCount> requests{};
    std::array<std::uint64_t, kNativeTrackCount> oldStopRevisions{};
    std::array<std::size_t, kNativeTrackCount> selectedTracks{};
    std::size_t requestCount = 0U;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if ((trackMask & static_cast<std::uint8_t>(1U << track)) == 0U) continue;
        const auto current = nativeLoopFrameScheduler_.status(track);
        if (current.requestedRevision != expectedScheduleRevisions[track] ||
            current.requestedRevision >= kMaximumSafeProjectContentRevision) {
            error = "Native transport batch schedule revision changed or is exhausted; refresh status before retrying.";
            return false;
        }
        oldScheduleRevisions[track] = current.requestedRevision;
        auto& request = requests[requestCount];
        request.revision = current.requestedRevision + 1U;
        request.absoluteFrame = absoluteFrame;
        request.phaseEpoch = phaseEpoch;
        request.settingsRevision = settingsRevision;
        request.trackIndex = static_cast<std::uint8_t>(track);
        request.action = action;
        request.intentIdHigh = intentIdHigh;
        request.intentIdLow = intentIdLow;
        request.batchId = newBatchId;
        request.batchMask = trackMask;
        for (std::size_t fencedTrack = 0U; fencedTrack < kNativeTrackCount; ++fencedTrack)
            request.batchExpectedStates[fencedTrack] = static_cast<std::uint8_t>(expectedStates[fencedTrack]);
        if (action == NativeScheduledLoopAction::Stop) {
            if (recordStopRequested_[track] != expectedStopRevisions[track] ||
                recordStopRequested_[track] >= kMaximumSafeProjectContentRevision) {
                error = "Native STOP revision changed or is exhausted; refresh status before retrying.";
                return false;
            }
            oldStopRevisions[track] = recordStopRequested_[track];
            newStopRevisions[track] = recordStopRequested_[track] + 1U;
            request.stopRevision = newStopRevisions[track];
            if (expectedStates[track] == LooperState::Recording) {
                const auto bit = static_cast<std::uint8_t>(1U << track);
                if ((provenanceMask & bit) == 0U || !std::isfinite(provenanceBpm[track]) ||
                    provenanceBpm[track] < 40.0 || provenanceBpm[track] > 300.0 ||
                    provenanceRevisions[track] > kMaximumSafeProjectContentRevision) {
                    error = "Native ALL STOP includes a recording track without a valid per-track tempo token; no track was scheduled.";
                    return false;
                }
                request.provenanceValid = true;
                request.provenanceBpm = provenanceBpm[track];
                request.provenanceRevision = provenanceRevisions[track];
            }
        }
        selectedTracks[requestCount] = track;
        ++requestCount;
    }

    for (std::size_t i = 0U; i < requestCount; ++i) {
        const auto track = selectedTracks[i];
        nativeScheduledLoopRevision_[track].store(requests[i].revision, std::memory_order_release);
        nativeScheduledLoopPending_[track].store(true, std::memory_order_release);
        pendingTrackStateCommands_[track].fetch_add(1U, std::memory_order_acq_rel);
        if (action == NativeScheduledLoopAction::Stop) recordStopRequested_[track] = newStopRevisions[track];
    }
    if (!nativeLoopFrameScheduler_.requestBatch(requests, requestCount)) {
        for (std::size_t i = 0U; i < requestCount; ++i) {
            const auto track = selectedTracks[i];
            nativeScheduledLoopRevision_[track].store(oldScheduleRevisions[track], std::memory_order_release);
            nativeScheduledLoopPending_[track].store(false, std::memory_order_release);
            pendingTrackStateCommands_[track].fetch_sub(1U, std::memory_order_acq_rel);
            if (action == NativeScheduledLoopAction::Stop) recordStopRequested_[track] = oldStopRevisions[track];
        }
        error = "Native transport batch was rejected before any member was published.";
        return false;
    }
    if (batchId != nullptr) *batchId = newBatchId;
    if (acceptedRevisions != nullptr) {
        for (std::size_t i = 0U; i < requestCount; ++i)
            (*acceptedRevisions)[selectedTracks[i]] = requests[i].revision;
    }
    advanceProjectRevision(projectContentRevision_);
    error.clear();
    return true;
}

bool NativeAudioCore::cancelNativeScheduledTrackTransportBatch(
    std::uint64_t batchId, std::uint8_t trackMask, std::uint64_t intentIdHigh,
    std::uint64_t intentIdLow, const std::array<std::uint64_t, kNativeTrackCount>& revisions,
    std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        !nativeLoopFrameScheduler_.cancelBatch(batchId, trackMask, intentIdHigh, intentIdLow, revisions)) {
        error = "Native transport batch is no longer atomically cancellable.";
        return false;
    }
    error.clear();
    return true;
}

bool NativeAudioCore::getNativeScheduledTrackTransportBatchReceipt(
    std::uint64_t batchId, std::uint8_t trackMask, std::uint64_t intentIdHigh,
    std::uint64_t intentIdLow,
    const std::array<std::uint64_t, kNativeTrackCount>& revisions,
    NativeScheduledLoopBatchReceipt& receipt) const noexcept {
    return nativeLoopFrameScheduler_.readBatchReceipt(
        batchId, trackMask, intentIdHigh, intentIdLow, revisions, receipt);
}

bool NativeAudioCore::confirmTrackTempoProvenance(std::size_t trackIndex, std::uint64_t expectedContentRevision,
                                                   double bpm, std::uint64_t tempoRevision, std::string& error,
                                                   std::uint64_t* requestedRevision,
                                                   std::uint64_t expectedStopRevision) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (requestedRevision != nullptr) *requestedRevision = 0U;
    if (trackIndex >= kNativeTrackCount || !std::isfinite(bpm) || bpm < 40.0 || bpm > 300.0 ||
        tempoRevision > kMaximumSafeProjectContentRevision || expectedContentRevision > kMaximumSafeProjectContentRevision ||
        expectedStopRevision > kMaximumSafeProjectContentRevision) {
        error = "Native REC tempo confirmation token is invalid."; return false;
    }
    if (!engineRunning_.load(std::memory_order_acquire) ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        commandQueue_.size() != 0U || pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Native REC tempo confirmation requires a running, idle track-command boundary."; return false;
    }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Wait for the scheduled Native REC/STOP callback acknowledgement before changing this track.";
        return false;
    }
    if ((state != LooperState::Stopped && state != LooperState::Playing && state != LooperState::Overdubbing) ||
        trackContentRevision_[trackIndex].load(std::memory_order_acquire) != expectedContentRevision) {
        error = "Native REC tempo confirmation track revision changed; provenance remains unknown."; return false;
    }
    if (recordTempoConfirmRequested_[trackIndex] >= kMaximumSafeProjectContentRevision) {
        error = "Native REC tempo confirmation revision exhausted."; return false;
    }
    const auto revision = recordTempoConfirmRequested_[trackIndex] + 1U;
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    finalizeFirstTempoLocked();
    const bool estimate = firstTakeEstimate_[trackIndex].load(std::memory_order_acquire) > 0.0 &&
        nativeTempoRequestedRevision_ < kMaximumSafeProjectContentRevision &&
        nativeRhythmConfigRevision_ < kMaximumSafeProjectContentRevision &&
        nativeTempoRequestedRevision_ == nativeTempoAppliedRevision_.load(std::memory_order_acquire) &&
        nativeRhythmCommandQueue_.size() == 0U && !firstTempoConfirmationPending_.exchange(true, std::memory_order_acq_rel);
    const Command command{CommandType::ConfirmRecordTempoProvenance, estimate,
        static_cast<std::uint8_t>(trackIndex), revision, bpm, tempoRevision, true, expectedContentRevision, expectedStopRevision};
    if (!commandQueue_.push(command)) {
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed);
        if (estimate) firstTempoConfirmationPending_.store(false, std::memory_order_release);
        error = "Native command queue is full; REC tempo remains unknown."; return false;
    }
    recordTempoConfirmRequested_[trackIndex] = revision;
    if (requestedRevision != nullptr) *requestedRevision = revision;
    error.clear(); return true;
}

bool NativeAudioCore::playTrack(std::size_t trackIndex, std::string& error) {
    return queueTrackCommand(CommandType::Play, trackIndex, error);
}

bool NativeAudioCore::toggleTrackOverdub(std::size_t trackIndex, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "A Native project import is pending; wait for its generation before changing tracks.";
        return false;
    }
    if (trackIndex >= kNativeTrackCount) { error = "Native track index must be between 0 and 4."; return false; }
    if (!engineRunning_.load(std::memory_order_acquire)) { error = "Engine is not running."; return false; }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (rc505PendingStopMode_[trackIndex].load(std::memory_order_acquire) != 0) {
        error = "Wait for the pending fade or loop end before overdubbing."; return false;
    }
    if (nativeLoopTransportPendingCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for Native loop transport callback acknowledgement before changing overdub state.";
        return false;
    }
    if (pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for queued Native track state transition before changing overdub state.";
        return false;
    }
    if (state == LooperState::Playing && (nativeLoopTransportAppliedOneShot_[trackIndex].load(std::memory_order_acquire) ||
        nativeLoopTransportAppliedReverse_[trackIndex].load(std::memory_order_acquire))) {
        error = "Native 1SHOT or REVERSE playback cannot be overdubbed.";
        return false;
    }
    reclaimInactiveHistoryPcmLocked();
    if (state == LooperState::Playing) {
        if (nativeDubModeRequestedRevision_[trackIndex].load(std::memory_order_acquire) !=
            nativeDubModeAppliedRevision_[trackIndex].load(std::memory_order_acquire)) {
            error = "Wait for Native DUB MODE callback acknowledgement before starting an overdub.";
            return false;
        }
        if (commandQueue_.size() != 0U) {
            error = "Wait for queued Native track commands to finish before starting an overdub.";
            return false;
        }
        std::size_t frames = 0U;
        unsigned int sampleRate = 0U;
        if (!getTrackSnapshotMetadata(trackIndex, frames, sampleRate, error) || frames == 0U ||
            frames > std::numeric_limits<std::size_t>::max() / (2U * sizeof(float))) {
            historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
            return false;
        }
        const std::uint64_t bytes = static_cast<std::uint64_t>(frames) * 2U * sizeof(float);
        const auto retained = historyRetainedBytes_.load(std::memory_order_acquire);
        const auto ownBytes = historyPcmBytes_[trackIndex].load(std::memory_order_acquire);
        if (bytes > kNativeHistoryBudgetBytes || retained - std::min(retained, ownBytes) > kNativeHistoryBudgetBytes - bytes) {
            historyFailure_[trackIndex].store(NativeHistoryFailure::BudgetExceeded, std::memory_order_release);
            error = "Overdub refused: preserving this loop would exceed the shared 512 MiB Native history budget.";
            return false;
        }
        const bool discardedPriorPcmHistory = ownBytes != 0U || !historyPcm_[trackIndex].empty();
        std::vector<float>().swap(historyPcm_[trackIndex]);
        historyPcmBytes_[trackIndex].store(0U, std::memory_order_release);
        historyPcmActive_[trackIndex].store(false, std::memory_order_release);
        historyRetainedBytes_.fetch_sub(std::min(retained, ownBytes), std::memory_order_acq_rel);
        if (!captureTrackSnapshot(trackIndex, historyPcm_[trackIndex], sampleRate, error, frames) ||
            historyPcm_[trackIndex].size() != frames * 2U) {
            std::vector<float>().swap(historyPcm_[trackIndex]);
            overdubSnapshotReady_[trackIndex].store(false, std::memory_order_release);
            overdubSnapshotFrames_[trackIndex].store(0U, std::memory_order_relaxed);
            if (discardedPriorPcmHistory) {
                historyCanUndo_[trackIndex].store(false, std::memory_order_release);
                historyCanRedo_[trackIndex].store(false, std::memory_order_release);
            }
            historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
            error = "Overdub refused: a stable pre-overdub PCM snapshot could not be prepared.";
            return false;
        }
        historyPcmBytes_[trackIndex].store(bytes, std::memory_order_release);
        historyRetainedBytes_.fetch_add(bytes, std::memory_order_acq_rel);
        overdubSnapshotFrames_[trackIndex].store(frames, std::memory_order_relaxed);
        overdubSnapshotReady_[trackIndex].store(true, std::memory_order_release);
        historyFailure_[trackIndex].store(NativeHistoryFailure::None, std::memory_order_release);
    } else if (state != LooperState::Overdubbing || !overdubSnapshotReady_[trackIndex].load(std::memory_order_acquire)) {
        historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
        error = "Overdub requires a playing loop and a prepared, budgeted pre-overdub snapshot.";
        return false;
    }
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    if (!commandQueue_.push({CommandType::ToggleOverdub, false, static_cast<std::uint8_t>(trackIndex)})) {
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        if (state == LooperState::Playing && overdubSnapshotReady_[trackIndex].load(std::memory_order_acquire)) {
            const auto bytes = historyPcmBytes_[trackIndex].exchange(0U, std::memory_order_acq_rel);
            historyRetainedBytes_.fetch_sub(bytes, std::memory_order_acq_rel);
            std::vector<float>().swap(historyPcm_[trackIndex]);
            overdubSnapshotReady_[trackIndex].store(false, std::memory_order_release);
            overdubSnapshotFrames_[trackIndex].store(0U, std::memory_order_relaxed);
            historyPcmActive_[trackIndex].store(false, std::memory_order_release);
            historyCanUndo_[trackIndex].store(false, std::memory_order_release);
            historyCanRedo_[trackIndex].store(false, std::memory_order_release);
            historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Overdub refused: the Native command queue is full; no new undo step is available.";
            return false;
        }
        telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
        error = "Command queue is full.";
        return false;
    }
    if (state == LooperState::Playing) {
        historyCanUndo_[trackIndex].store(false, std::memory_order_release);
        historyCanRedo_[trackIndex].store(false, std::memory_order_release);
    }
    return true;
}

bool NativeAudioCore::clearTrack(std::size_t trackIndex, std::string& error) {
    return queueTrackCommand(CommandType::Clear, trackIndex, error);
}

std::string NativeAudioCore::trackMarkUnavailableReasonLocked(std::size_t trackIndex) const {
    if (trackIndex >= kNativeTrackCount) return "invalidTrack";
    if (markBusy_[trackIndex].load(std::memory_order_acquire)) return "busy";
    if (markPcmBytes_[trackIndex].load(std::memory_order_acquire) != 0U) return "none";
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        commandQueue_.size() != 0U) return "busy";
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (state == LooperState::Empty) return "emptyTrack";
    if (state == LooperState::Recording) return "recording";
    if (state == LooperState::Overdubbing) return "overdubbing";
    if (state != LooperState::Stopped && state != LooperState::Playing) return "trackUnavailable";
    if (!markEligibleAfterOverdub_[trackIndex].load(std::memory_order_acquire)) return "noCommittedOverdub";
    if (!engineRunning_.load(std::memory_order_acquire)) return "engineStopped";
    const auto bytes = markCandidateBytes_[trackIndex].load(std::memory_order_acquire);
    const auto retained = historyRetainedBytes_.load(std::memory_order_acquire);
    if (bytes == 0U || bytes > kNativeHistoryBudgetBytes || retained > kNativeHistoryBudgetBytes - bytes) {
        return "budgetExceeded";
    }
    return "none";
}

void NativeAudioCore::invalidateTrackMarkLocked(std::size_t trackIndex) noexcept {
    if (trackIndex >= kNativeTrackCount) return;
    const auto bytes = markPcmBytes_[trackIndex].exchange(0U, std::memory_order_acq_rel);
    if (!markPcm_[trackIndex].empty()) std::vector<float>().swap(markPcm_[trackIndex]);
    if (bytes != 0U) historyRetainedBytes_.fetch_sub(bytes, std::memory_order_acq_rel);
}

bool NativeAudioCore::setTrackMark(std::size_t trackIndex, std::uint64_t generation, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount) { error = "Native track index must be between 0 and 4."; return false; }
    if (generation == 0U || generation != markRequestedGeneration_[trackIndex].load(std::memory_order_acquire) + 1U) {
        error = "Native MARK SET generation must be the next positive per-track generation.";
        return false;
    }
    markRequestedGeneration_[trackIndex].store(generation, std::memory_order_release);
    markBusy_[trackIndex].store(true, std::memory_order_release);
    const auto finishFailure = [this, trackIndex, &error](const char* message) {
        markBusy_[trackIndex].store(false, std::memory_order_release);
        error = message;
        return false;
    };
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        !engineRunning_.load(std::memory_order_acquire) || commandQueue_.size() != 0U ||
        pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U ||
        nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        return finishFailure("Native MARK SET requires an idle, running host with no queued track commands.");
    }
    if (markPcmBytes_[trackIndex].load(std::memory_order_acquire) != 0U) {
        return finishFailure("A Native MARK already exists; clear it before setting another mark.");
    }
    if (!markEligibleAfterOverdub_[trackIndex].load(std::memory_order_acquire)) {
        return finishFailure("Native MARK SET requires a committed overdub in the current recording lineage.");
    }
    const auto initialState = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (initialState == LooperState::Empty || initialState == LooperState::Recording ||
        initialState == LooperState::Overdubbing) {
        return finishFailure("Native MARK SET requires a stable finalized track outside recording or overdubbing.");
    }
    if (initialState != LooperState::Stopped && initialState != LooperState::Playing) {
        return finishFailure("Native MARK SET is unavailable for the current track state.");
    }

    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    const auto pinGeneration = historyPinNextGeneration_.fetch_add(1U, std::memory_order_acq_rel) + 1U;
    historyPinTrackIndex_.store(trackIndex, std::memory_order_relaxed);
    historyPinCancelledGeneration_.store(0U, std::memory_order_relaxed);
    historyPinRequestedPurpose_.store(HistoryPinPurpose::ReadOnlyMark,std::memory_order_relaxed);
    historyPinRequestGeneration_.store(pinGeneration, std::memory_order_release);
    const auto pinDeadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
    while (historyPinAcknowledgedGeneration_.load(std::memory_order_acquire) != pinGeneration) {
        if (std::chrono::steady_clock::now() >= pinDeadline) {
            historyPinCancelledGeneration_.store(pinGeneration, std::memory_order_release);
            historyPinRequestGeneration_.store(0U, std::memory_order_release);
            return finishFailure("Native MARK SET could not synchronize with the callback; no mark was created.");
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    const auto releasePin = [this, pinGeneration]() {
        historyPinReleaseGeneration_.store(pinGeneration, std::memory_order_relaxed);
        historyPinRequestGeneration_.store(0U, std::memory_order_release);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
        while (historyPinReleasedGeneration_.load(std::memory_order_acquire) != pinGeneration &&
               std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return historyPinReleasedGeneration_.load(std::memory_order_acquire) == pinGeneration;
    };
    if (historyPinAcknowledgedTrackIndex_.load(std::memory_order_acquire) != trackIndex) {
        (void)releasePin();
        return finishFailure("Native MARK SET callback pin acknowledged the wrong track; no mark was created.");
    }
    if (historyPinAcknowledgedPurpose_.load(std::memory_order_acquire) != HistoryPinPurpose::ReadOnlyMark) {
        (void)releasePin();
        return finishFailure("Native MARK SET could not acquire a read-only finalized playback pin.");
    }
    auto& track = looperForTrack(trackIndex);
    const auto pinnedState = track.state();
    if ((pinnedState != LooperState::Stopped && pinnedState != LooperState::Playing) ||
        !markEligibleAfterOverdub_[trackIndex].load(std::memory_order_acquire) || commandQueue_.size() != 0U ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        (void)releasePin();
        return finishFailure("Native MARK SET track state changed before the callback pin; no mark was created.");
    }
    const auto frameCount64 = track.loopLengthSamples();
    if (frameCount64 == 0U || frameCount64 > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max() / 2U) ||
        frameCount64 > std::numeric_limits<std::uint64_t>::max() / (2U * sizeof(float))) {
        (void)releasePin();
        return finishFailure("Native MARK SET requires a non-empty finalized stereo loop.");
    }
    const auto frameCount = static_cast<std::size_t>(frameCount64);
    const auto bytes = frameCount64 * 2U * sizeof(float);
    const auto retained = historyRetainedBytes_.load(std::memory_order_acquire);
    // Admission includes undo PCM and any accepted pending reservations. This
    // check happens before candidate allocation/copy so MARK cannot overrun
    // the existing 512 MiB aggregate history ledger.
    if (bytes > kNativeHistoryBudgetBytes || retained > kNativeHistoryBudgetBytes - bytes) {
        (void)releasePin();
        return finishFailure("Native MARK SET refused: the shared 512 MiB history budget would be exceeded.");
    }
    std::vector<float> candidate;
    try {
        candidate.resize(frameCount * 2U);
    } catch (const std::exception&) {
        (void)releasePin();
        return finishFailure("Native MARK SET could not allocate its independent stereo snapshot.");
    }
    std::size_t copiedFrames = 0U;
    if (!track.copyFinalizedStereoLoopSnapshot(candidate.data(), frameCount, copiedFrames) || copiedFrames != frameCount) {
        (void)releasePin();
        return finishFailure("Native MARK SET could not copy a stable finalized stereo snapshot.");
    }
    if (!releasePin()) {
        return finishFailure("Native MARK SET snapshot was copied, but the callback has not acknowledged releasing its pin; no mark was committed.");
    }
    markPcm_[trackIndex] = std::move(candidate);
    markPcmBytes_[trackIndex].store(bytes, std::memory_order_release);
    historyRetainedBytes_.fetch_add(bytes, std::memory_order_acq_rel);
    markAppliedGeneration_[trackIndex].store(generation, std::memory_order_release);
    markBusy_[trackIndex].store(false, std::memory_order_release);
    error.clear();
    return true;
}

bool NativeAudioCore::clearTrackMark(std::size_t trackIndex, std::uint64_t generation, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (trackIndex >= kNativeTrackCount) { error = "Native track index must be between 0 and 4."; return false; }
    if (generation == 0U || generation != markRequestedGeneration_[trackIndex].load(std::memory_order_acquire) + 1U) {
        error = "Native MARK CLEAR generation must be the next positive per-track generation.";
        return false;
    }
    markRequestedGeneration_[trackIndex].store(generation, std::memory_order_release);
    markBusy_[trackIndex].store(true, std::memory_order_release);
    if (markPcmBytes_[trackIndex].load(std::memory_order_acquire) == 0U) {
        markBusy_[trackIndex].store(false, std::memory_order_release);
        error = "No Native MARK is available to clear.";
        return false;
    }
    invalidateTrackMarkLocked(trackIndex);
    markAppliedGeneration_[trackIndex].store(generation, std::memory_order_release);
    markBusy_[trackIndex].store(false, std::memory_order_release);
    error.clear();
    return true;
}

void NativeAudioCore::reclaimInactiveHistoryPcmLocked() noexcept {
    for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
        if (!recordingMirrorReserved_[i].load(std::memory_order_acquire)) {
            const auto frames = recordingShadowCompactFrames_[i].exchange(0U, std::memory_order_acq_rel);
            const auto bytes = static_cast<std::uint64_t>(frames) * 2U * sizeof(float);
            const auto owned = historyPcmBytes_[i].load(std::memory_order_acquire);
            const auto retained = historyRetainedBytes_.load(std::memory_order_acquire);
            if (frames != 0U && bytes < owned &&
                (overdubSnapshotReady_[i].load(std::memory_order_acquire) || historyPcmActive_[i].load(std::memory_order_acquire)) &&
                historyPcm_[i].size() >= frames * 2U && retained <= kNativeHistoryBudgetBytes - bytes) {
                // Callback detached the mirror before release-publishing frames.
                // Compact on the control thread and include temporary peak PCM
                // in the same ledger; a failed compaction retains the full buffer.
                historyRetainedBytes_.fetch_add(bytes, std::memory_order_acq_rel);
                try {
                    std::vector<float> compact(historyPcm_[i].begin(), historyPcm_[i].begin() + static_cast<std::ptrdiff_t>(frames * 2U));
                    historyPcm_[i].swap(compact);
                    std::vector<float>().swap(compact); // Reclaim the old full-capacity shadow before releasing its bytes.
                    historyPcmBytes_[i].store(bytes, std::memory_order_release);
                    historyRetainedBytes_.fetch_sub(owned, std::memory_order_acq_rel);
                } catch (const std::exception&) {
                    historyRetainedBytes_.fetch_sub(bytes, std::memory_order_acq_rel);
                }
            }
        }
        if (recordingMirrorReserved_[i].load(std::memory_order_acquire) ||
            overdubSnapshotReady_[i].load(std::memory_order_acquire) ||
            historyPcmActive_[i].load(std::memory_order_acquire)) continue;
        const auto bytes = historyPcmBytes_[i].exchange(0U, std::memory_order_acq_rel);
        if (!historyPcm_[i].empty()) std::vector<float>().swap(historyPcm_[i]);
        if (bytes != 0U) historyRetainedBytes_.fetch_sub(bytes, std::memory_order_acq_rel);
    }
}

bool NativeAudioCore::queueTrackCommand(CommandType type, std::size_t trackIndex, std::string& error,
                                        std::optional<double> provenanceBpm, std::uint64_t provenanceRevision,
                                        std::uint64_t* requestedRevision, bool emergencySynchronizedStop) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (requestedRevision != nullptr) *requestedRevision = 0U;
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "A Native project import is pending; wait for its generation status before changing tracks.";
        return false;
    }
    reclaimInactiveHistoryPcmLocked();
    if (trackIndex >= kNativeTrackCount) {
        error = "Native track index must be between 0 and 4.";
        return false;
    }
    if (!engineRunning_.load(std::memory_order_acquire)) {
        error = "Engine is not running.";
        return false;
    }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (type == CommandType::Record && state == LooperState::Empty &&
        (nativeAutoRecEnabledRequested_.load(std::memory_order_acquire) ||
         nativeAutoRecEnabledApplied_.load(std::memory_order_acquire) ||
         nativeAutoRecRequestedRevision_.load(std::memory_order_acquire) != nativeAutoRecAppliedRevision_.load(std::memory_order_acquire))) {
        error = "Use the host-bound AUTO REC arm endpoint when AUTO REC is enabled or its settings are pending.";
        return false;
    }
    std::uint64_t emergencyPhaseEpoch = 0U;
    std::uint64_t emergencyPhaseAvailabilityGeneration = 0U;
    std::uint64_t emergencySettingsRevision = 0U;
    if (emergencySynchronizedStop &&
        (type != CommandType::StopRecordOrPlayback || !nativeLoopSync_[trackIndex].load(std::memory_order_acquire) ||
         state != LooperState::Recording || nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire) ||
         pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U || commandQueue_.size() != 0U)) {
        error = "PCM-preserving emergency STOP requires a stable Native LOOP SYNC recording with no pending schedule or track command.";
        return false;
    }
    if (emergencySynchronizedStop) {
        bool phaseStable = false;
        std::uint64_t ignoredSnapshotRevision = 0U;
        const auto phase = readNativeRhythmPhase(phaseStable, ignoredSnapshotRevision);
        emergencyPhaseAvailabilityGeneration = nativeRhythmPhaseAvailabilityGeneration_.load(std::memory_order_acquire);
        emergencySettingsRevision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
        emergencyPhaseEpoch = phase.epoch;
        if (!phaseStable || phase.available || emergencyPhaseEpoch == 0U ||
            emergencyPhaseAvailabilityGeneration == 0U || !nativeTempoAppliedValid_.load(std::memory_order_acquire)) {
            error = "PCM-preserving emergency STOP requires a stable unavailable Native Rhythm phase; use the scheduled measure STOP while phase is available.";
            return false;
        }
    }
    if (nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        bool cancelled = false;
        if (type == CommandType::Clear) {
            // Do not leave an older ALL or legacy rhythm request armed after
            // clearing a phrase. A batch is cancelled as one fenced request.
            const auto request = nativeLoopFrameScheduler_.status(trackIndex);
            if (request.batchId != 0U) {
                std::array<std::uint64_t, kNativeTrackCount> revisions{};
                for (std::size_t i = 0; i < kNativeTrackCount; ++i)
                    if (request.batchMask & (1U << i))
                        revisions[i] = nativeScheduledLoopRevision_[i].load(std::memory_order_acquire);
                cancelled = nativeLoopFrameScheduler_.cancelBatch(request.batchId, request.batchMask,
                    request.intentIdHigh, request.intentIdLow, revisions);
            } else {
                cancelled = nativeLoopFrameScheduler_.cancel(trackIndex, request.requestedRevision);
            }
        }
        if (!cancelled) {
            error = "Wait for the scheduled Native REC/STOP callback acknowledgement before changing this track.";
            return false;
        }
    }
    if ((type == CommandType::Play || type == CommandType::Record) &&
        rc505PendingFrame_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "An RC-505 transition is already scheduled for this track."; return false;
    }
    if (type != CommandType::StopRecordOrPlayback && type != CommandType::Clear &&
        nativeLoopTransportPendingCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for Native loop transport callback acknowledgement before changing track state.";
        return false;
    }
    if (type == CommandType::Clear && emergencyStopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Clear is blocked until the PCM-preserving emergency STOP callback ACK is terminal.";
        return false;
    }
    const bool starting = type == CommandType::Record && state == LooperState::Empty;
    if (type == CommandType::StopRecordOrPlayback && recordStopRequested_[trackIndex] >= kMaximumSafeProjectContentRevision) {
        error = "Native STOP revision exhausted."; return false;
    }
    const auto stopRevision = type == CommandType::StopRecordOrPlayback ? recordStopRequested_[trackIndex] + 1U : 0U;
    if (starting && recordStartPending_[trackIndex].load(std::memory_order_acquire)) { error = "Record start is already pending."; return false; }
    bool reserved = false;
    const bool oneShotApplied = nativeLoopTransportAppliedOneShot_[trackIndex].load(std::memory_order_acquire);
    const bool reverseApplied = nativeLoopTransportAppliedReverse_[trackIndex].load(std::memory_order_acquire);
    if (type == CommandType::Record && state == LooperState::Empty && recordActionDubRequested_ && !oneShotApplied && !reverseApplied) {
        if (commandQueue_.size() != 0U || recordingMirrorReserved_[trackIndex].load(std::memory_order_acquire)) {
            error = "Wait for pending recording commands."; return false;
        }
        const auto frames = looperForTrack(trackIndex).capacityFrames();
        const auto bytes = static_cast<std::uint64_t>(frames) * 2U * sizeof(float);
        const auto retained = historyRetainedBytes_.load(std::memory_order_acquire);
        if (frames == 0U || bytes > kNativeHistoryBudgetBytes || retained > kNativeHistoryBudgetBytes - bytes) {
            error = "REC->DUB refused: shadow PCM exceeds history budget; loops unchanged."; return false;
        }
        try { historyPcm_[trackIndex].assign(frames * 2U, 0.0f); }
        catch (const std::exception&) { error = "REC->DUB shadow allocation failed; loops unchanged."; return false; }
        historyPcmBytes_[trackIndex].store(bytes, std::memory_order_release);
        historyRetainedBytes_.fetch_add(bytes, std::memory_order_acq_rel);
        recordingMirrorReserved_[trackIndex].store(true, std::memory_order_release); reserved = true;
    }
    if (starting) recordStartPending_[trackIndex].store(true, std::memory_order_release);
    pendingTrackStateCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
    if (emergencySynchronizedStop) {
        emergencyStopPending_[trackIndex].store(true, std::memory_order_release);
        emergencyStopRevision_[trackIndex].store(stopRevision, std::memory_order_release);
        recordStopCancelledRevision_[trackIndex].store(0U, std::memory_order_release);
    }
    if (type == CommandType::StopRecordOrPlayback) recordStopRequested_[trackIndex] = stopRevision;
    const bool provenanceValid = provenanceBpm.has_value() && std::isfinite(*provenanceBpm) &&
        *provenanceBpm >= 40.0 && *provenanceBpm <= 300.0 &&
        provenanceRevision <= kMaximumSafeProjectContentRevision;
    Command command{type, false, static_cast<std::uint8_t>(trackIndex), stopRevision,
                    provenanceValid ? *provenanceBpm : 0.0, provenanceRevision, provenanceValid};
    command.emergencyPhaseEpoch = emergencyPhaseEpoch;
    command.emergencyPhaseAvailabilityGeneration = emergencyPhaseAvailabilityGeneration;
    command.emergencySettingsRevision = emergencySettingsRevision;
    if (type == CommandType::StopRecordOrPlayback || type == CommandType::Clear) {
        const auto autoRecGeneration = nativeAutoRecArmGeneration_[trackIndex].load(std::memory_order_acquire);
        if (autoRecGeneration != 0U) {
            auto expectedGeneration = autoRecGeneration;
            if (nativeAutoRecArmGeneration_[trackIndex].compare_exchange_strong(expectedGeneration, 0U,
                    std::memory_order_acq_rel, std::memory_order_acquire))
                nativeAutoRecCancelApplied_[trackIndex].store(autoRecGeneration, std::memory_order_release);
        }
    }
    if (!commandQueue_.push(command)) {
        pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
        if (type == CommandType::StopRecordOrPlayback) recordStopRequested_[trackIndex] = stopRevision - 1U;
        if (starting) recordStartPending_[trackIndex].store(false, std::memory_order_release);
        if (emergencySynchronizedStop) emergencyStopPending_[trackIndex].store(false, std::memory_order_release);
        telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
        if (reserved) {
            recordingMirrorReserved_[trackIndex].store(false, std::memory_order_release);
            reclaimInactiveHistoryPcmLocked();
        }
        error = "Command queue is full.";
        return false;
    }
    if (type == CommandType::StopRecordOrPlayback && requestedRevision != nullptr) *requestedRevision = stopRevision;
    if (type == CommandType::Clear || (type == CommandType::Record && state == LooperState::Empty)) {
        invalidateTrackMarkLocked(trackIndex);
        if (type == CommandType::Record) {
            markEligibleAfterOverdub_[trackIndex].store(false, std::memory_order_release);
            markCandidateBytes_[trackIndex].store(0U, std::memory_order_release);
        }
    }
    return true;
}

bool NativeAudioCore::stopRecordOrPlayback(std::string& error) {
    return stopTrack(0U, error);
}

bool NativeAudioCore::play(std::string& error) {
    return playTrack(0U, error);
}

bool NativeAudioCore::toggleOverdub(std::string& error) {
    return toggleTrackOverdub(0U, error);
}

bool NativeAudioCore::clear(std::string& error) {
    return clearTrack(0U, error);
}

bool NativeAudioCore::setPanelValue(unsigned int index, int value, std::uint64_t expected, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (!engineRunning_.load(std::memory_order_acquire) || outputChannels_ != 2U ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Panel DSP requires active stereo audio and no project transfer.";
        return false;
    }
    if (expected != panelRequested_.load(std::memory_order_acquire) ||
        expected != panelApplied_.load(std::memory_order_acquire)) {
        error = "Panel DSP update pending or stale.";
        return false;
    }
    if (index >= panelNext_.size()) { error = "Unknown panel DSP control."; return false; }
    auto next = panelNext_;
    next[index] = value;
    if (!rc505panel::valid(next)) { error = "Panel DSP value out of range."; return false; }
    panelPrevious_ = panelNext_;
    panelNext_ = next;
    panelRequested_.store(expected + 1U, std::memory_order_release);
    return true;
}

bool NativeAudioCore::setMixerInputMute(bool muted, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (!engineRunning_.load(std::memory_order_acquire) ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Mixer input is unavailable while audio is stopped or a project is being applied.";
        return false;
    }
    mixerInputMuteRequested_.store(muted, std::memory_order_release);
    return true;
}

bool NativeAudioCore::setMonitoring(bool enabled, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (!engineRunning_.load(std::memory_order_acquire)) {
        looper_.applyCommand({CommandType::SetMonitoring, enabled});
    } else if (!commandQueue_.push({CommandType::SetMonitoring, enabled})) {
        telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed);
        error = "Command queue is full.";
        return false;
    }
    currentConfig_->monitoringEnabled = enabled;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

NativeAudioCore::MidiSnapshot NativeAudioCore::midiSnapshot() const noexcept {
    return {engineRunning_.load(std::memory_order_acquire), midiRunning_.load(std::memory_order_acquire),
            midiBpm_.load(std::memory_order_acquire), midiBeats_.load(std::memory_order_acquire)};
}

bool NativeAudioCore::setMidiTempo(double bpm) noexcept {
    if (!std::isfinite(bpm) || (bpm != 0.0 && (bpm < 40.0 || bpm > 300.0))) return false;
    midiTempo_.store(bpm, std::memory_order_release);
    return true;
}

bool NativeAudioCore::applyMidiTransport(bool start, bool withTracks) noexcept {
    if (!engineRunning_.load(std::memory_order_acquire) ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) return false;
    return midiCommands_.push(static_cast<unsigned>((start ? 1U : 0U) | (withTracks ? 2U : 0U)));
}

void NativeAudioCore::applyMidiAtCallback() noexcept {
    if (nativeRhythmEngine_.config().bpm != rc505Bpm_)
        (void)nativeRhythmEngine_.setTempoPreservingPhase(rc505Bpm_, rc505Frame_);
    unsigned command = 0U;
    for (unsigned n = 0; n < 16 && midiCommands_.pop(command); ++n) {
        const bool start = (command & 1U) != 0;
        if (start && !rc505RhythmEnabled_) rc505Clock_.anchor(rc505Frame_);
        auto config = nativeRhythmEngine_.config();
        config.enabled = start;
        if (!nativeRhythmEngine_.setConfig(config, rc505Frame_)) continue;
        rc505RhythmEnabled_ = start;
        midiRhythmOverride_.store(start ? 1 : 0, std::memory_order_release);
        if (!(command & 2U)) continue;
        unsigned eligible = 0U;
        for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
            const auto state = looperForTrack(i).state();
            if (start ? state == LooperState::Stopped : state == LooperState::Playing ||
                state == LooperState::Overdubbing || state == LooperState::Recording || rc505Clock_.pending(i))
                eligible |= 1U << i;
        }
        const auto mask = Rc505Transport::allMask(rc505Runtime_, start, eligible);
        for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
            if (!(mask & (1U << i))) continue;
            auto& loop = looperForTrack(i);
            if (!start && loop.stopPending()) continue; // repeated FC is not a panel double-tap
            cancelRc505Command(i);
            applyTrackCommandAtCallback({start ? CommandType::Play : CommandType::StopRecordOrPlayback,
                                         false, static_cast<std::uint8_t>(i)});
        }
    }
}

void NativeAudioCore::configureRc505Track(std::size_t i) noexcept {
    const double original = originalTempoFromBits(originalTempoBpmBits_[i].load(std::memory_order_acquire)).value_or(0.0);
    const double referenceBeat = hasRc505Reference(i) ? rc505Clock_.referenceBeat(rc505Frame_) : -1.0;
    (void)configureRc505Playback(looperForTrack(i), rc505Runtime_, i, rc505Rate_, rc505Bpm_,
                                rc505BeatsPerBar_, original, referenceBeat);
}

bool NativeAudioCore::hasRc505Reference(std::size_t track) const noexcept {
    // F8 carries rate, not a bar position. Only a running rhythm (including
    // an explicit MIDI Start) or an existing synced phrase supplies a grid.
    if (rc505RhythmEnabled_) return true;
    for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
        if (i == track || historyPinSuppressesPlayback(i)) continue;
        if (looperForTrack(i).loopLengthSamples() && rc505Runtime_.tracks[i].loopSync) return true;
    }
    return false;
}

bool NativeAudioCore::isUnreferencedFirstTake(std::size_t track) const noexcept {
    if (rc505RhythmEnabled_ || midiTempo_.load(std::memory_order_acquire) > 0.0 ||
        rc505Clock_.autoFinishFrame(track)) return false;
    for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
        if (i != track && (historyPinSuppressesPlayback(i) || looperForTrack(i).state() != LooperState::Empty ||
                          rc505Clock_.pending(i))) return false;
    }
    return true;
}

// Only the first free phrase may establish a tempo. Its original speed and
// the live clock must switch together, after the exact JS token was verified.
void NativeAudioCore::adoptConfirmedFirstTempo(std::size_t i, double bpm) noexcept {
    rc505Clock_.adoptFirstBpm(i, looperForTrack(i).loopLengthSamples(), bpm, firstTakeEnd_[i]);
    rc505Bpm_ = bpm;
    (void)nativeRhythmEngine_.setTempoPreservingPhase(bpm, rc505Frame_);
    const auto sync = [bpm](NativeEffectBank& bank) noexcept {
        for (std::size_t n = 0; n < NativeEffectBank::kSlotCount; ++n) {
            auto* processor = bank.processor(static_cast<NativeEffectSlot>(n));
            if (!processor) continue;
            const auto id = processor->stableId();
            std::size_t count = 0;
            (void)nativeEffectOfficialParameters(id, count);
            if (count) (void)processor->setParameter("official_bpm", static_cast<float>(bpm));
            if (id == "beat_repeat" || id == "reverse_reverb" || id == "auto_riff")
                (void)processor->setParameter("bpm", static_cast<float>(bpm));
        }
    };
    sync(nativeInputFxBank_);
    sync(outputStage_->trackFxBank());
    for (auto& bank : nativePerTrackFxBanks_) sync(bank);
    nativeTempoAppliedBpmBits_.store(originalTempoBits(bpm), std::memory_order_release);
    nativeTempoAppliedRevision_.fetch_add(1U, std::memory_order_release);
}

// All other tempo changes are requested by the control owner first. Only a
// callback-confirmed first take can advance the applied generation ahead of it.
void NativeAudioCore::finalizeFirstTempoLocked() noexcept {
    const auto revision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
    if (revision <= nativeTempoRequestedRevision_) return;
    nativeRhythmConfig_.bpm = originalTempoFromBits(nativeTempoAppliedBpmBits_.load(std::memory_order_acquire))
        .value_or(nativeRhythmConfig_.bpm);
    nativeTempoRequestedRevision_ = revision;
    ++nativeRhythmConfigRevision_;
    nativeTempoIntentHigh_ = nativeTempoIntentLow_ = 0U;
    nativeRhythmConfigIntentHigh_ = nativeRhythmConfigIntentLow_ = 0U;
}

void NativeAudioCore::prepareRc505Callback() noexcept {
    rc505Frame_ = callbackFrameCursor_;
    const auto revision = rc505Requested_.load(std::memory_order_acquire);
    if (revision != rc505RuntimeRevision_) {
        rc505Runtime_ = rc505SettingsRing_[revision % rc505SettingsRing_.size()];
        rc505RuntimeRevision_ = revision;
    }
    const double external = midiTempo_.load(std::memory_order_acquire);
    const double internal = originalTempoFromBits(nativeTempoAppliedBpmBits_.load(std::memory_order_acquire)).value_or(120.0);
    rc505Bpm_ = external > 0.0 ? external : internal;
    rc505BeatsPerBar_ = 4.0 * nativeRhythmEngine_.meterNumerator() / std::max(1U, nativeRhythmEngine_.meterDenominator());
    const bool reset = rc505Rate_ != currentConfig_->sampleRate;
    if (reset) {
        rc505Rate_ = currentConfig_->sampleRate;
        rc505Clock_.reset(rc505Rate_, rc505Bpm_, rc505BeatsPerBar_, rc505Frame_);
        rc505CapacityFrame_.fill(0U);
    } else {
        rc505Clock_.setTempo(rc505Bpm_, rc505BeatsPerBar_, rc505Frame_);
    }
    if (!rc505RhythmEnabled_ && nativeRhythmEngine_.enabled()) rc505Clock_.anchor(rc505Frame_);
    rc505RhythmEnabled_ = nativeRhythmEngine_.enabled();
    for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
        auto& loop = looperForTrack(i);
        const bool restored = rc505HistoryRestored_[i].exchange(false, std::memory_order_acq_rel);
        if (reset || restored) {
            const double original = originalTempoFromBits(originalTempoBpmBits_[i].load(std::memory_order_acquire)).value_or(0.0);
            (void)rc505Clock_.restore(i, loop.loopLengthSamples(), original, rc505Runtime_.tracks[i].measure == 0);
        }
        configureRc505Track(i);
    }
    applyMidiAtCallback();
    for (std::size_t i = 0; i < kNativeTrackCount; ++i)
        if (firstTakeEligible_[i] && !isUnreferencedFirstTake(i)) firstTakeEligible_[i] = false;
}

void NativeAudioCore::cancelRc505Command(std::size_t track) noexcept {
    if (!rc505Clock_.pending(track)) return;
    const auto& command = rc505Commands_[track];
    if (command.type == CommandType::Record) {
        recordStartPending_[track].store(false, std::memory_order_release);
        recordingMirrorReserved_[track].store(false, std::memory_order_release);
    } else if (command.type == CommandType::FinishRecording) {
        recordFinishCancelled_[track].store(command.revision, std::memory_order_release);
    } else if (command.type == CommandType::StopRecordOrPlayback) {
        recordStopCancelledRevision_[track].store(command.revision, std::memory_order_release);
    }
    rc505Clock_.cancel(1U << track);
    pendingTrackStateCommands_[track].fetch_sub(1U, std::memory_order_acq_rel);
}

std::uint64_t NativeAudioCore::rc505StartFrame(std::size_t i, std::uint64_t now, bool record) const noexcept {
    std::uint64_t singleEnd = 0U;
    const auto others = Rc505Transport::singleStopMask(rc505Runtime_, i, 31U);
    for (std::size_t j = 0; j < kNativeTrackCount; ++j) {
        if (!(others & (1U << j)) || historyPinSuppressesPlayback(j)) continue;
        const auto& current = looperForTrack(j);
        const auto meta = current.metadata();
        if (meta.state == LooperState::Playing || meta.state == LooperState::Overdubbing) {
            const auto remaining = meta.finalizedFrames - meta.playhead;
            singleEnd = now + static_cast<std::uint64_t>(std::ceil(remaining / current.tempoRatio()));
            break;
        }
        if (meta.state == LooperState::Recording) {
            singleEnd = std::max(now, rc505Clock_.autoFinishFrame(j));
            break;
        }
    }
    const bool reference = hasRc505Reference(i);
    return record ? rc505Clock_.recordStartFrame(rc505Runtime_, i, now,
                        recordQuantizeMeasure_.load(std::memory_order_acquire), reference, singleEnd)
                  : rc505Clock_.startFrame(rc505Runtime_, i, now, reference, singleEnd);
}

void NativeAudioCore::dispatchRc505Command(const Command& command) noexcept {
    const auto i = command.trackIndex;
    if (i >= kNativeTrackCount) return;
    const auto state = looperForTrack(i).state();
    const bool record = command.type == CommandType::Record && state == LooperState::Empty;
    const bool play = command.type == CommandType::Play && state == LooperState::Stopped;
    const bool stop = command.type == CommandType::StopRecordOrPlayback;
    const bool finish = command.type == CommandType::FinishRecording;
    const bool quantize = recordQuantizeMeasure_.load(std::memory_order_acquire);
    const auto now = rc505Frame_;
    auto target = now;
    const bool repeatStop = stop && rc505Clock_.pending(i) &&
        rc505Commands_[i].type == CommandType::StopRecordOrPlayback;
    if (stop || command.type == CommandType::Clear) cancelRc505Command(i);
    if (record || play) {
        target = rc505StartFrame(i, now, record);
    } else if ((finish || stop) && state == LooperState::Recording && !repeatStop &&
               !command.autoRecStopGuard && !command.emergencyPhaseAvailabilityGeneration) {
        target = rc505Clock_.finishFrame(rc505Runtime_, i, now, quantize, hasRc505Reference(i));
    }
    if ((record || play || finish) && rc505Clock_.pending(i)) {
        if (finish) recordFinishCancelled_[i].store(command.revision, std::memory_order_release);
        return;
    }
    if (target > now && rc505Clock_.schedule(1U << i, static_cast<std::uint32_t>(command.type), target, command.revision)) {
        rc505Commands_[i] = command;
        // Transfer one producer fence to the scheduled event. The ordinary
        // queue-pop fence is released at the end of the enclosing callback.
        pendingTrackStateCommands_[i].fetch_add(1U, std::memory_order_acq_rel);
        return;
    }
    applyTrackCommandAtCallback(command);
}

void NativeAudioCore::executeRc505Boundary(std::uint64_t frame) noexcept {
    rc505Frame_ = frame;
    Rc505TransportEvent event;
    while (rc505Clock_.popDue(frame, event)) {
        for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
            if (!(event.mask & (1U << i))) continue;
            const auto& command = rc505Commands_[i];
            const auto state = looperForTrack(i).state();
            const bool valid = command.type == CommandType::Record ? state == LooperState::Empty :
                command.type == CommandType::Play ? state == LooperState::Stopped : state == LooperState::Recording;
            if (valid) applyTrackCommandAtCallback(command);
            else if (command.type == CommandType::FinishRecording)
                recordFinishCancelled_[i].store(command.revision, std::memory_order_release);
            else if (command.type == CommandType::StopRecordOrPlayback)
                recordStopCancelledRevision_[i].store(command.revision, std::memory_order_release);
            rc505Clock_.acknowledge(event, frame, valid);
            pendingTrackStateCommands_[i].fetch_sub(1U, std::memory_order_acq_rel);
        }
    }
    for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
        const auto end = rc505Clock_.autoFinishFrame(i);
        if ((!end || end > frame) && (!rc505CapacityFrame_[i] || rc505CapacityFrame_[i] > frame)) continue;
        rc505CapacityFrame_[i] = 0U;
        if (looperForTrack(i).state() != LooperState::Recording) {
            rc505Clock_.clear(i);
            continue;
        }
        // Capacity limits and fixed MEASURE are real recording completions.
        // Preserve any earlier user action and its receipt, including STOP.
        if (rc505Clock_.pending(i)) {
            const auto command = rc505Commands_[i];
            rc505Clock_.cancel(1U << i);
            applyTrackCommandAtCallback(command);
            pendingTrackStateCommands_[i].fetch_sub(1U, std::memory_order_acq_rel);
        } else {
            const bool dub = recordActionDubApplied_.load(std::memory_order_acquire) &&
                recordingMirrorReserved_[i].load(std::memory_order_acquire);
            const auto bpm = originalTempoFromBits(recordingTempoStartBpmBits_[i]);
            Command finish{CommandType::FinishRecording, dub, static_cast<std::uint8_t>(i), 0U,
                           bpm.value_or(0.0), recordingTempoStartRevision_[i], recordingTempoStartValid_[i]};
            applyTrackCommandAtCallback(finish);
        }
    }
}

void NativeAudioCore::applyScheduledTrackCommand(void* context) noexcept {
    auto* const scheduled = static_cast<ScheduledTrackCommandContext*>(context);
    if (scheduled != nullptr && scheduled->core != nullptr) {
        scheduled->core->applyTrackCommandAtCallback(scheduled->command);
        const auto state = scheduled->core->looperForTrack(scheduled->command.trackIndex).state();
        scheduled->applied = scheduled->command.type == CommandType::Record ? state == LooperState::Recording :
            scheduled->command.type == CommandType::StopRecordOrPlayback ?
                (state == LooperState::Stopped || state == LooperState::Empty ||
                 scheduled->core->looperForTrack(scheduled->command.trackIndex).stopPending()) : state == LooperState::Playing;
    }
}

void NativeAudioCore::applyTrackCommandAtCallback(const Command& command) noexcept {
    if (command.type == CommandType::SetRecordAction) {
        recordActionDubApplied_.store(command.boolValue, std::memory_order_release);
        recordActionAppliedRevision_.store(command.revision, std::memory_order_release); return;
    }
    if (command.trackIndex >= kNativeTrackCount) return;
    const std::size_t index = command.trackIndex;
    if (command.autoRecStopGuard) {
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
        if (const auto hook = autoRecBeforeStopGuardTestHook_.load(std::memory_order_acquire))
            hook(autoRecBeforeStopGuardTestContext_.load(std::memory_order_acquire), index);
#endif
        const bool matches = command.type == CommandType::StopRecordOrPlayback &&
            command.expectedStopRevision != 0U &&
            nativeAutoRecStopRequestedRevisions_[index].load(std::memory_order_acquire) == command.expectedStopRevision &&
            nativeAutoRecTriggerApplied_[index].load(std::memory_order_acquire) == command.autoRecArmRevision &&
            nativeAutoRecArmRequested_[index].load(std::memory_order_acquire) == command.autoRecArmRevision &&
            nativeAutoRecTriggerContentRevision_[index].load(std::memory_order_acquire) == command.expectedContentRevision &&
            trackContentRevision_[index].load(std::memory_order_acquire) == command.expectedContentRevision &&
            looperForTrack(index).state() == LooperState::Recording;
        if (!matches) {
            nativeAutoRecStopRejectedRevisions_[index].store(command.expectedStopRevision, std::memory_order_release);
            return;
        }
    }
    if (command.emergencyPhaseAvailabilityGeneration != 0U) {
        bool phaseStable = false;
        std::uint64_t ignoredSnapshotRevision = 0U;
        const auto phase = readNativeRhythmPhase(phaseStable, ignoredSnapshotRevision);
        if (!phaseStable || phase.available || phase.epoch != command.emergencyPhaseEpoch ||
            nativeRhythmPhaseAvailabilityGeneration_.load(std::memory_order_acquire) !=
                command.emergencyPhaseAvailabilityGeneration ||
            !nativeTempoAppliedValid_.load(std::memory_order_acquire) ||
            nativeTempoAppliedRevision_.load(std::memory_order_acquire) != command.emergencySettingsRevision) {
            recordStopRuntimeGeneration_[index] = command.revision;
            recordStopCommittedRuntimeRevision_[index] = 0U;
            recordStopCancelledRevision_[index].store(command.revision, std::memory_order_release);
            return;
        }
    }
    auto& track = looperForTrack(index);
    const LoopMetadata before = track.metadata();
    const bool starting = (command.type == CommandType::Record && before.state == LooperState::Empty) ||
        (command.type == CommandType::Play && before.state == LooperState::Stopped && before.finalizedFrames != 0U);
    if (starting) {
        if (!hasRc505Reference(index)) rc505Clock_.anchor(rc505Frame_);
        configureRc505Track(index);
        const auto others = Rc505Transport::singleStopMask(rc505Runtime_, index, 31U);
        for (std::size_t j = 0; j < kNativeTrackCount; ++j) {
            if (!(others & (1U << j)) || historyPinSuppressesPlayback(j)) continue;
            auto& previous = looperForTrack(j);
            if (previous.state() == LooperState::Empty || previous.state() == LooperState::Stopped) continue;
            // SINGLE exchanges the two tracks at the same sample.
            cancelRc505Command(j);
            previous.setPlaybackModes(false, 0, 0U, 0U);
            applyTrackCommandAtCallback({CommandType::StopRecordOrPlayback, false, static_cast<std::uint8_t>(j)});
            configureRc505Track(j);
        }
    }
    const auto phaseBeforeCommand = readTrackPhaseProvenance(index);
    const std::uint64_t originalTempoBefore = originalTempoBpmBits_[index].load(std::memory_order_acquire);
    track.applyCommand(command);
    const LoopMetadata after = track.metadata();
    if (command.type == CommandType::Record && starting && after.state == LooperState::Recording) {
        (void)rc505Clock_.recordStarted(rc505Runtime_, index, rc505Frame_, track.capacityFrames());
        rc505CapacityFrame_[index] = rc505Frame_ + track.capacityFrames();
    } else if (command.type == CommandType::Clear || (before.state == LooperState::Recording && after.state == LooperState::Empty)) {
        rc505Clock_.clear(index);
        rc505CapacityFrame_[index] = 0U;
    } else if (before.state == LooperState::Recording && after.state != LooperState::Recording) {
        rc505Clock_.recordFinished(rc505Runtime_, index, rc505Frame_);
        rc505CapacityFrame_[index] = 0U;
    }
    const auto contributesPitchPlayback = [this](std::size_t trackIndex, LooperState state) noexcept {
        return !historyPinSuppressesPlayback(trackIndex) &&
            (state == LooperState::Playing || state == LooperState::Overdubbing);
    };
    bool pitchSourceMembershipChanged = false;
    if (nativePitchRuntimeEnabled_ && nativePitchRuntimeTrackId_ == 0U) {
        bool hadSharedPlaybackSource = false;
        bool hasSharedPlaybackSource = false;
        for (std::size_t trackIndex = 0U; trackIndex < kNativeTrackCount; ++trackIndex) {
            const auto state = trackIndex == index ? before.state : looperForTrack(trackIndex).state();
            hadSharedPlaybackSource = hadSharedPlaybackSource || contributesPitchPlayback(trackIndex, state);
            const auto nextState = trackIndex == index ? after.state : state;
            hasSharedPlaybackSource = hasSharedPlaybackSource || contributesPitchPlayback(trackIndex, nextState);
        }
        pitchSourceMembershipChanged = hadSharedPlaybackSource != hasSharedPlaybackSource;
    } else if (nativePitchRuntimeEnabled_ && nativePitchRuntimeTrackId_ == index + 1U) {
        pitchSourceMembershipChanged = contributesPitchPlayback(index, before.state) !=
            contributesPitchPlayback(index, after.state);
    }
    bool pitchSharedSoloSourceRestarted = false;
    if (nativePitchRuntimeEnabled_ && nativePitchRuntimeTrackId_ == 0U &&
        command.type == CommandType::Play && before.state == LooperState::Playing &&
        after.state == LooperState::Playing && track.loopTransportConfig().oneShot &&
        contributesPitchPlayback(index, before.state)) {
        pitchSharedSoloSourceRestarted = true;
        for (std::size_t trackIndex = 0U; trackIndex < kNativeTrackCount; ++trackIndex) {
            if (trackIndex == index) continue;
            if (contributesPitchPlayback(trackIndex, looperForTrack(trackIndex).state())) {
                pitchSharedSoloSourceRestarted = false;
                break;
            }
        }
    }
    const bool pitchSourceRestarted = nativePitchRuntimeEnabled_ &&
        nativePitchRuntimeTrackId_ == index + 1U &&
        command.type == CommandType::Play &&
        before.state == LooperState::Playing && after.state == LooperState::Playing &&
        track.loopTransportConfig().oneShot;
    if (pitchSourceMembershipChanged || pitchSourceRestarted || pitchSharedSoloSourceRestarted) {
        // LIVE_MONO and LIVE_POLY keep streaming state for the selected source.
        // A selected source resets when it enters/leaves playback or a
        // one-shot restarts. The shared target-0 mix resets when the whole mix
        // enters/leaves playback, plus a solo one-shot restart; a member
        // stopping/restarting cannot interrupt another member's pitch state.
        nativePitchProcessor_->reset();
        nativePolyPitchProcessor_->reset();
    }
    bool tempoProvenanceConfirmed = false;
    if (command.type == CommandType::ConfirmRecordTempoProvenance) {
        const auto requestedBpmBits = originalTempoBits(command.provenanceValid
            ? std::optional<double>(command.provenanceBpm) : std::nullopt);
        const auto nativeBpmBits = nativeTempoAppliedBpmBits_.load(std::memory_order_acquire);
        tempoProvenanceConfirmed = command.provenanceValid && recordingTempoCandidateValid_[index] &&
            (after.state == LooperState::Stopped || after.state == LooperState::Playing || after.state == LooperState::Overdubbing) &&
            trackContentRevision_[index].load(std::memory_order_acquire) == command.expectedContentRevision &&
            command.provenanceRevision == recordingTempoCandidateRevision_[index] &&
            requestedBpmBits == recordingTempoCandidateBpmBits_[index] &&
            nativeTempoAppliedValid_.load(std::memory_order_acquire) &&
            nativeTempoAppliedRevision_.load(std::memory_order_acquire) == recordingTempoCandidateNativeRevision_[index] &&
            nativeBpmBits == recordingTempoCandidateBpmBits_[index] &&
            command.expectedStopRevision == recordingTempoCandidateStopRevision_[index];
        if (tempoProvenanceConfirmed) {
            const auto estimate = firstTakeEstimate_[index].exchange(0.0, std::memory_order_acq_rel);
            if (command.boolValue && estimate > 0.0 && firstTakeEligible_[index] &&
                isUnreferencedFirstTake(index) && estimate != rc505Bpm_) {
                adoptConfirmedFirstTempo(index, estimate);
                recordingTempoCandidateBpmBits_[index] = originalTempoBits(estimate);
            }
            // The client token authenticates the Memory tempo, not the MIDI clock.
            if (capturedMidiTempo_[index] > 0)
                recordingTempoCandidateBpmBits_[index] = originalTempoBits(capturedMidiTempo_[index]);
            firstTakeEligible_[index] = false;
            originalTempoBpmBits_[index].store(recordingTempoCandidateBpmBits_[index], std::memory_order_release);
            recordingTempoCandidateValid_[index] = false;
        }
    }
    if (command.type == CommandType::Record && before.state == LooperState::Empty && after.state == LooperState::Recording) {
        originalTempoBpmBits_[index].store(0U, std::memory_order_release);
        firstTakeEligible_[index] = isUnreferencedFirstTake(index);
        recordingMidiClock_[index] = midiTempo_.load(std::memory_order_acquire) > 0;
        capturedMidiTempo_[index] = 0;
        firstTakeEstimate_[index].store(0.0, std::memory_order_release);
        recordingTempoStartRevision_[index] = command.provenanceRevision;
        recordingTempoStartBpmBits_[index] = originalTempoBits(command.provenanceValid
            ? std::optional<double>(command.provenanceBpm) : std::nullopt);
        recordingTempoStartNativeRevision_[index] = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
        recordingTempoCandidateValid_[index] = false;
        const auto appliedBpmBits = nativeTempoAppliedBpmBits_.load(std::memory_order_acquire);
        recordingTempoStartValid_[index] = command.provenanceValid &&
            nativeTempoAppliedValid_.load(std::memory_order_acquire) &&
            appliedBpmBits == recordingTempoStartBpmBits_[index];
    } else if (command.type == CommandType::Clear && after.state == LooperState::Empty) {
        firstTakeEligible_[index] = false;
        firstTakeEstimate_[index].store(0.0, std::memory_order_release);
        originalTempoBpmBits_[index].store(0U, std::memory_order_release);
        recordingTempoCandidateValid_[index] = false;
    }
    const bool committedTake =
        (command.type == CommandType::FinishRecording && before.state == LooperState::Recording && after.state != LooperState::Recording) ||
        (command.type == CommandType::StopRecordOrPlayback && before.state == LooperState::Recording && after.state != LooperState::Recording);
    if (command.type == CommandType::StopRecordOrPlayback && command.revision != 0U) {
        recordStopRuntimeGeneration_[index] = command.revision;
        recordStopCommittedRuntimeRevision_[index] =
            committedTake && after.state == LooperState::Stopped ? command.revision : 0U;
    }
    if (committedTake) {
        capturedMidiTempo_[index] = recordingMidiClock_[index]
            ? rc505Clock_.capturedBpm(index, after.finalizedFrames, rc505Frame_) : 0.0;
        const auto appliedBpmBits = nativeTempoAppliedBpmBits_.load(std::memory_order_acquire);
        const bool tempoUnchanged = recordingTempoStartValid_[index] && command.provenanceValid &&
            command.provenanceRevision == recordingTempoStartRevision_[index] &&
            originalTempoBits(std::optional<double>(command.provenanceBpm)) == recordingTempoStartBpmBits_[index] &&
            nativeTempoAppliedRevision_.load(std::memory_order_acquire) == recordingTempoStartNativeRevision_[index] &&
            nativeTempoAppliedValid_.load(std::memory_order_acquire) &&
            recordingTempoStartBpmBits_[index] == appliedBpmBits;
        // A valid candidate is staged privately. Metadata remains null until
        // the JS Transport revision is rechecked after callback ACK.
        firstTakeEnd_[index] = rc505Frame_;
        const bool freeTake = tempoUnchanged && firstTakeEligible_[index] && isUnreferencedFirstTake(index) &&
            after.finalizedFrames > 0U && after.finalizedFrames < track.capacityFrames();
        const auto estimate = freeTake ? rc505EstimateFirstBpm(after.finalizedFrames, rc505Rate_, rc505BeatsPerBar_) : 0.0;
        firstTakeEstimate_[index].store(estimate, std::memory_order_release);
        firstTakeEligible_[index] = estimate > 0.0;
        recordingTempoCandidateValid_[index] = tempoUnchanged;
        recordingTempoCandidateBpmBits_[index] = tempoUnchanged
            ? originalTempoBits(std::optional<double>(command.provenanceBpm)) : 0U;
        recordingTempoCandidateRevision_[index] = command.provenanceRevision;
        recordingTempoCandidateNativeRevision_[index] = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
        recordingTempoCandidateStopRevision_[index] = command.type == CommandType::StopRecordOrPlayback
            ? command.revision : 0U;
        originalTempoBpmBits_[index].store(0U, std::memory_order_release);
    }
    if (command.type == CommandType::FinishRecording && !command.revision && committedTake &&
        (recordingTempoCandidateValid_[index] || capturedMidiTempo_[index] > 0)) {
        // A fixed-length take has no later client acknowledgement.
        if (capturedMidiTempo_[index] > 0)
            recordingTempoCandidateBpmBits_[index] = originalTempoBits(capturedMidiTempo_[index]);
        originalTempoBpmBits_[index].store(recordingTempoCandidateBpmBits_[index], std::memory_order_release);
        recordingTempoCandidateValid_[index] = false;
    }
    if (tempoProvenanceConfirmed || committedTake || command.type == CommandType::Clear) configureRc505Track(index);
    const std::uint64_t originalTempoAfter = originalTempoBpmBits_[index].load(std::memory_order_acquire);
    if (command.type == CommandType::Record && before.state == LooperState::Empty && after.state == LooperState::Recording &&
        recordingMirrorReserved_[index].load(std::memory_order_acquire)) {
        track.setRecordingMirror(historyPcm_[index].data(), historyPcm_[index].size() / 2U);
    }
    if (command.type == CommandType::FinishRecording && before.state == LooperState::Recording && after.state != LooperState::Recording) {
        recordingHistoryPending_[index] = false;
        if (after.state == LooperState::Overdubbing) {
            pendingOverdubBefore_[index] = after; pendingOverdubBefore_[index].state = LooperState::Playing;
            overdubSnapshotFrames_[index].store(after.finalizedFrames, std::memory_order_release);
            overdubSnapshotReady_[index].store(true, std::memory_order_release);
            recordingShadowCompactFrames_[index].store(after.finalizedFrames, std::memory_order_release);
        }
        recordingMirrorReserved_[index].store(false, std::memory_order_release);
        if (command.revision) recordFinishRuntimeGeneration_[index] = command.revision;
    } else if ((command.type == CommandType::StopRecordOrPlayback || command.type == CommandType::Clear) && before.state == LooperState::Recording) {
        recordingMirrorReserved_[index].store(false, std::memory_order_release);
    }
    const bool changesContent =
        (command.type == CommandType::FinishRecording && before.state == LooperState::Recording && after.state != LooperState::Recording) ||
        (command.type == CommandType::Record && before.state == LooperState::Empty && after.state == LooperState::Recording) ||
        (command.type == CommandType::StopRecordOrPlayback &&
            ((before.state == LooperState::Recording && after.state != LooperState::Recording) ||
             (before.state == LooperState::Overdubbing && after.state != LooperState::Overdubbing))) ||
        (command.type == CommandType::ToggleOverdub &&
            ((before.state == LooperState::Playing && after.state == LooperState::Overdubbing) ||
             (before.state == LooperState::Overdubbing && after.state == LooperState::Playing))) ||
        tempoProvenanceConfirmed ||
        (command.type == CommandType::Clear && before.state != LooperState::Empty);
    // A project import also replaces per-track playback state and resets the
    // playhead. Capture explicit user Play/Stop transitions in the project
    // epoch so a delayed decode cannot silently undo an action made later.
    // Natural playhead advancement does not change this epoch.
    const bool changesImportableTrackState =
        (command.type == CommandType::Play && before.state != after.state) ||
        (command.type == CommandType::StopRecordOrPlayback && before.state == LooperState::Playing &&
         (after.state != LooperState::Playing || track.stopPending()));
    if (changesContent) {
        if (!tempoProvenanceConfirmed) writeTrackPhaseProvenance(index, {});
        advanceProjectRevision(trackContentRevision_[index]);
        if (tempoProvenanceConfirmed && phaseBeforeCommand.verified) {
            auto rebound = phaseBeforeCommand;
            rebound.contentRevision = trackContentRevision_[index].load(std::memory_order_acquire);
            writeTrackPhaseProvenance(index, rebound);
        }
    }
    if (changesContent || changesImportableTrackState) {
        advanceProjectRevision(projectContentRevision_);
    }
    auto& history = historyRecords_[index];
    if (tempoProvenanceConfirmed && history.valid) {
        if (history.applied) history.beforeOriginalTempoBits = recordingTempoCandidateBpmBits_[index];
        else history.afterOriginalTempoBits = recordingTempoCandidateBpmBits_[index];
    }
    const auto publish = [this, index, &history, &phaseBeforeCommand](HistoryKind kind, const LoopMetadata& oldMeta,
                                                  const LoopMetadata& newMeta, std::size_t frames,
                                                  std::uint64_t oldOriginalTempo, std::uint64_t newOriginalTempo) noexcept {
        history.before = oldMeta;
        history.after = newMeta;
        history.beforeOriginalTempoBits = oldOriginalTempo;
        history.afterOriginalTempoBits = newOriginalTempo;
        history.beforePhaseProvenance = phaseBeforeCommand;
        history.afterPhaseProvenance = readTrackPhaseProvenance(index);
        history.kind = kind;
        history.valid = true;
        history.applied = false;
        history.pcmFrames = frames;
        historyPcmActive_[index].store(kind == HistoryKind::Pcm, std::memory_order_release);
        historyCanRedo_[index].store(false, std::memory_order_release);
        historyCanUndo_[index].store(true, std::memory_order_release);
        historyFailure_[index].store(NativeHistoryFailure::None, std::memory_order_release);
    };

    if (command.type == CommandType::Record && before.state == LooperState::Empty && after.state == LooperState::Recording) {
        markEligibleAfterOverdub_[index].store(false, std::memory_order_release);
        markCandidateBytes_[index].store(0U, std::memory_order_release);
        history.valid = false;
        recordingHistoryPending_[index] = true;
        historyPcmActive_[index].store(false, std::memory_order_release);
        historyCanUndo_[index].store(false, std::memory_order_release);
        historyCanRedo_[index].store(false, std::memory_order_release);
    } else if (command.type == CommandType::FinishRecording && before.state == LooperState::Recording && after.state == LooperState::Playing) {
        publish(HistoryKind::Metadata, LoopMetadata{LooperState::Empty, 0U, 0U, 0U}, after, 0U,
                originalTempoBefore, originalTempoAfter);
    } else if (command.type == CommandType::StopRecordOrPlayback && before.state == LooperState::Recording &&
               after.state == LooperState::Stopped && recordingHistoryPending_[index]) {
        recordingHistoryPending_[index] = false;
        publish(HistoryKind::Metadata, LoopMetadata{LooperState::Empty, 0U, 0U, 0U}, after, 0U,
                originalTempoBefore, originalTempoAfter);
    } else if (command.type == CommandType::StopRecordOrPlayback && before.state == LooperState::Overdubbing &&
               after.state != LooperState::Overdubbing && overdubSnapshotReady_[index].load(std::memory_order_acquire)) {
        const auto frames = overdubSnapshotFrames_[index].load(std::memory_order_acquire);
        publish(HistoryKind::Pcm, pendingOverdubBefore_[index], after, frames,
                originalTempoBefore, originalTempoAfter);
        markCandidateBytes_[index].store(frames <= std::numeric_limits<std::uint64_t>::max() / (2U * sizeof(float))
            ? static_cast<std::uint64_t>(frames) * 2U * sizeof(float) : 0U, std::memory_order_release);
        markEligibleAfterOverdub_[index].store(true, std::memory_order_release);
        overdubSnapshotReady_[index].store(false, std::memory_order_release);
    } else if (command.type == CommandType::Clear && after.state == LooperState::Empty) {
        markEligibleAfterOverdub_[index].store(false, std::memory_order_release);
        markCandidateBytes_[index].store(0U, std::memory_order_release);
        overdubSnapshotReady_[index].store(false, std::memory_order_release);
        recordingHistoryPending_[index] = false;
        if (before.finalizedFrames > 0U) {
            publish(HistoryKind::Metadata, before, after, 0U, originalTempoBefore, originalTempoAfter);
        } else {
            history.valid = false;
            historyCanUndo_[index].store(false, std::memory_order_release);
            historyCanRedo_[index].store(false, std::memory_order_release);
            historyPcmActive_[index].store(false, std::memory_order_release);
        }
    } else if (command.type == CommandType::ToggleOverdub && before.state == LooperState::Playing &&
               after.state == LooperState::Overdubbing) {
        pendingOverdubBefore_[index] = before;
        historyCanUndo_[index].store(false, std::memory_order_release);
        historyCanRedo_[index].store(false, std::memory_order_release);
    } else if (command.type == CommandType::ToggleOverdub && before.state == LooperState::Overdubbing &&
               after.state == LooperState::Playing && overdubSnapshotReady_[index].load(std::memory_order_acquire)) {
        const auto frames = overdubSnapshotFrames_[index].load(std::memory_order_acquire);
        publish(HistoryKind::Pcm, pendingOverdubBefore_[index], after, frames,
                originalTempoBefore, originalTempoAfter);
        markCandidateBytes_[index].store(frames <= std::numeric_limits<std::uint64_t>::max() / (2U * sizeof(float))
            ? static_cast<std::uint64_t>(frames) * 2U * sizeof(float) : 0U, std::memory_order_release);
        markEligibleAfterOverdub_[index].store(true, std::memory_order_release);
        overdubSnapshotReady_[index].store(false, std::memory_order_release);
    }
    // Publish only after provenance, content revision, phase and history have
    // been updated. Status readers acquire applied before reading these fields.
    if (command.type == CommandType::ConfirmRecordTempoProvenance) {
        recordTempoConfirmAccepted_[index].store(tempoProvenanceConfirmed ? command.revision : 0U, std::memory_order_release);
        recordTempoConfirmApplied_[index].store(command.revision, std::memory_order_release);
        if (command.boolValue) firstTempoConfirmationPending_.store(false, std::memory_order_release);
    }
    if (command.autoRecStopGuard && command.type == CommandType::StopRecordOrPlayback &&
        committedTake && after.state == LooperState::Stopped) {
        nativeAutoRecStopAppliedContentRevisions_[index].store(
            trackContentRevision_[index].load(std::memory_order_acquire), std::memory_order_relaxed);
        nativeAutoRecStopAppliedRevisions_[index].store(command.expectedStopRevision, std::memory_order_release);
    } else if (command.autoRecStopGuard) {
        nativeAutoRecStopRejectedRevisions_[index].store(command.expectedStopRevision, std::memory_order_release);
    }
}

bool NativeAudioCore::undoTrack(std::size_t trackIndex, std::string& error) {
    return restoreTrackHistory(trackIndex, false, error);
}

bool NativeAudioCore::redoTrack(std::size_t trackIndex, std::string& error) {
    return restoreTrackHistory(trackIndex, true, error);
}

bool NativeAudioCore::restoreTrackHistory(std::size_t trackIndex, bool redo, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    // Serialize against control-side stream/configuration changes as well as
    // command producers. Lock ordering is producer -> control everywhere that
    // needs both, so the callback pin can safely protect direct LooperCore
    // metadata/PCM mutation below.
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native project import generation before using track history.";
        return false;
    }
    reclaimInactiveHistoryPcmLocked();
    if (trackIndex >= kNativeTrackCount) { error = "Native track index must be between 0 and 4."; return false; }
    if (!engineRunning_.load(std::memory_order_acquire)) { error = "Engine is not running."; return false; }
    if (commandQueue_.size() != 0U || pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U ||
        nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
        error = "Wait for queued Native track commands to finish before undo or redo."; return false;
    }
    const bool available = redo ? historyCanRedo_[trackIndex].load(std::memory_order_acquire)
                                : historyCanUndo_[trackIndex].load(std::memory_order_acquire);
    if (!available) {
        historyFailure_[trackIndex].store(redo ? NativeHistoryFailure::NoRedo : NativeHistoryFailure::NoUndo,
                                          std::memory_order_release);
        error = redo ? "No Native redo step is available for this track." : "No Native undo step is available for this track.";
        return false;
    }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (state != LooperState::Stopped && state != LooperState::Empty) {
        historyFailure_[trackIndex].store(NativeHistoryFailure::TrackMustBeStopped, std::memory_order_release);
        error = "Stop this Native track before undo or redo.";
        return false;
    }
    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    const auto pinGeneration = historyPinNextGeneration_.fetch_add(1U, std::memory_order_acq_rel) + 1U;
    historyPinTrackIndex_.store(trackIndex, std::memory_order_relaxed);
    historyPinCancelledGeneration_.store(0U, std::memory_order_relaxed);
    historyPinRequestedPurpose_.store(HistoryPinPurpose::ExclusiveRestore,std::memory_order_relaxed);
    historyPinRequestGeneration_.store(pinGeneration, std::memory_order_release);
    constexpr auto pinTimeout = std::chrono::milliseconds(1000);
    const auto pinDeadline = std::chrono::steady_clock::now() + pinTimeout;
    while (historyPinAcknowledgedGeneration_.load(std::memory_order_acquire) != pinGeneration) {
        if (std::chrono::steady_clock::now() >= pinDeadline) {
            historyPinCancelledGeneration_.store(pinGeneration, std::memory_order_release);
            historyPinRequestGeneration_.store(0U, std::memory_order_release);
            error = "Native history restore could not synchronize with the callback; no PCM was changed.";
            historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    const auto unpin = [this, pinGeneration]() {
        historyPinReleaseGeneration_.store(pinGeneration, std::memory_order_relaxed);
        historyPinRequestGeneration_.store(0U, std::memory_order_release);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
        while (historyPinReleasedGeneration_.load(std::memory_order_acquire) != pinGeneration &&
               std::chrono::steady_clock::now() < deadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return historyPinReleasedGeneration_.load(std::memory_order_acquire) == pinGeneration;
    };
    auto& history = historyRecords_[trackIndex];
    auto& track = looperForTrack(trackIndex);
    if (historyPinAcknowledgedTrackIndex_.load(std::memory_order_acquire) != trackIndex) {
        (void)unpin();
        error = "Native history callback pin acknowledged the wrong track; no PCM was changed.";
        return false;
    }
    const bool stillAvailable = redo ? historyCanRedo_[trackIndex].load(std::memory_order_acquire)
                                     : historyCanUndo_[trackIndex].load(std::memory_order_acquire);
    const auto pinnedState = track.state();
    if (!stillAvailable || !history.valid || commandQueue_.size() != 0U ||
        (pinnedState != LooperState::Stopped && pinnedState != LooperState::Empty)) {
        (void)unpin();
        historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
        error = "Native history changed before the callback pin; no PCM was modified.";
        return false;
    }
    const LoopMetadata destination = redo ? history.after : history.before;
    const auto destinationOriginalTempo = redo ? history.afterOriginalTempoBits : history.beforeOriginalTempoBits;
    if (history.kind != HistoryKind::Pcm && !historyPcm_[trackIndex].empty()) {
        historyRetainedBytes_.fetch_sub(historyPcmBytes_[trackIndex].exchange(0U, std::memory_order_acq_rel), std::memory_order_acq_rel);
        std::vector<float>().swap(historyPcm_[trackIndex]);
        historyPcmActive_[trackIndex].store(false, std::memory_order_release);
    }
    if (history.kind == HistoryKind::Pcm) {
        if (history.pcmFrames == 0U || historyPcm_[trackIndex].size() < history.pcmFrames * 2U ||
            !track.exchangeFinalizedStereoSamples(historyPcm_[trackIndex].data(), history.pcmFrames)) {
            error = "Native PCM history no longer matches the finalized track; undo or redo was refused.";
            historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
            (void)unpin();
            return false;
        }
    }
    // A history restore never resumes sound implicitly. Empty remains Empty;
    // every non-empty historical loop is restored stopped at its head.
    LoopMetadata safeDestination = destination;
    safeDestination.state = destination.finalizedFrames == 0U ? LooperState::Empty : LooperState::Stopped;
    safeDestination.playhead = 0U;
    track.restoreMetadata(safeDestination);
    nativeTrackLoopLengthSamples_[trackIndex].store(track.loopLengthSamples(), std::memory_order_release);
    trackProgress_[trackIndex].store(0.0f, std::memory_order_release);
    rc505HistoryRestored_[trackIndex].store(true, std::memory_order_release);
    originalTempoBpmBits_[trackIndex].store(destinationOriginalTempo, std::memory_order_release);
    history.applied = redo;
    historyCanUndo_[trackIndex].store(redo, std::memory_order_release);
    historyCanRedo_[trackIndex].store(!redo, std::memory_order_release);
    historyFailure_[trackIndex].store(NativeHistoryFailure::None, std::memory_order_release);
    trackStates_[trackIndex].store(static_cast<int>(safeDestination.state), std::memory_order_release);
    advanceProjectRevision(trackContentRevision_[trackIndex]);
    auto restoredPhase = redo ? history.afterPhaseProvenance : history.beforePhaseProvenance;
    if (!restoredPhase.verified || destination.finalizedFrames == 0U ||
        restoredPhase.pcmFrames != track.loopLengthSamples()) {
        restoredPhase = {};
    } else {
        restoredPhase.contentRevision = trackContentRevision_[trackIndex].load(std::memory_order_acquire);
    }
    writeTrackPhaseProvenance(trackIndex, restoredPhase);
    advanceProjectRevision(projectContentRevision_);
    if (!unpin()) {
        historyFailure_[trackIndex].store(NativeHistoryFailure::SnapshotUnavailable, std::memory_order_release);
        error = "History was restored, but the callback has not yet acknowledged releasing its track pin.";
    }
    return true;
}

bool NativeAudioCore::setOutputLowPassEnabled(bool enabled, std::string& error) {
    return setOutputEffectEnabled(NativeOutputEffect::LowPass, enabled, error);
}

bool NativeAudioCore::setOutputHighPassEnabled(bool enabled, std::string& error) {
    return setOutputEffectEnabled(NativeOutputEffect::HighPass, enabled, error);
}

bool NativeAudioCore::setNativeReverbConfig(const NativeReverbConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (!std::isfinite(config.wetMix) || !std::isfinite(config.rt60Seconds) ||
        !std::isfinite(config.dampingCutoffHz) ||
        config.wetMix < 0.0f || config.wetMix > 1.0f ||
        config.rt60Seconds < 0.1f || config.rt60Seconds > 20.0f ||
        config.dampingCutoffHz < 500.0f || config.dampingCutoffHz > 20000.0f) {
        error = "Native FDN16 reverb requires wetMix 0..1, rt60Seconds 0.1..20, and dampingCutoffHz 500..20000.";
        return false;
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!nativeReverbCommandQueue_.push({config})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native reverb command queue is full.";
            return false;
        }
    } else if (outputStage_->sampleRate() != 0U && !outputStage_->setReverbConfig(config, 0U)) {
        error = "Unable to apply the native FDN16 reverb configuration.";
        return false;
    }
    nativeReverbConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeFractionalDelayConfig(const NativeFractionalDelayConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.slot != NativeTrackOutputSlot::A) {
        error = "Only Native output slot A is active; slots B-D are not implemented.";
        return false;
    }
    if (config.algorithm != NativeFractionalDelayAlgorithm::Lagrange4 ||
        !std::isfinite(config.delayMs) || !std::isfinite(config.wetMix) || !std::isfinite(config.feedback) ||
        config.delayMs < 10.0f || config.delayMs > 2000.0f ||
        config.wetMix < 0.0f || config.wetMix > 1.0f ||
        config.feedback < 0.0f || config.feedback > 0.95f) {
        error = "Native fractional delay requires algorithm lagrange4, delayMs 10-2000, wetMix 0-1, and feedback 0-0.95.";
        return false;
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!nativeFractionalDelayCommandQueue_.push({config})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native fractional-delay command queue is full.";
            return false;
        }
    } else if (outputStage_->sampleRate() != 0U && !outputStage_->setFractionalDelayConfig(config, 0U)) {
        error = "Unable to apply the Native fractional-delay configuration.";
        return false;
    }
    nativeFractionalDelayConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeCompressorConfig(const NativeCompressorConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.slot != NativeTrackOutputSlot::A) {
        error = "Only Native output slot A is active; slots B-D are not implemented.";
        return false;
    }
    if (config.algorithm != NativeCompressorAlgorithm::PeakCompressor ||
        !std::isfinite(config.thresholdDb) || !std::isfinite(config.ratio) ||
        !std::isfinite(config.attackMs) || !std::isfinite(config.releaseMs) ||
        !std::isfinite(config.wetMix) || !std::isfinite(config.makeupDb) ||
        config.thresholdDb < -60.0f || config.thresholdDb > 0.0f ||
        config.ratio < 1.0f || config.ratio > 20.0f ||
        config.attackMs < 0.1f || config.attackMs > 200.0f ||
        config.releaseMs < 5.0f || config.releaseMs > 2000.0f ||
        config.wetMix < 0.0f || config.wetMix > 1.0f ||
        config.makeupDb < -12.0f || config.makeupDb > 12.0f) {
        error = "Native peak compressor requires thresholdDb -60 to 0, ratio 1 to 20, attackMs 0.1 to 200, releaseMs 5 to 2000, wetMix 0 to 1, and makeupDb -12 to 12.";
        return false;
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!nativeCompressorCommandQueue_.push({config})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native compressor command queue is full.";
            return false;
        }
    } else if (outputStage_->sampleRate() != 0U && !outputStage_->setCompressorConfig(config, 0U)) {
        error = "Unable to apply the Native peak-compressor configuration.";
        return false;
    }
    nativeCompressorConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeChorusConfig(const NativeChorusConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.slot != NativeTrackOutputSlot::A) {
        error = "Only Native output slot A is active; slots B-D are not implemented.";
        return false;
    }
    if (config.algorithm != NativeChorusAlgorithm::StereoLfoLagrange4 ||
        !std::isfinite(config.rateHz) || !std::isfinite(config.depthMs) ||
        !std::isfinite(config.feedback) || !std::isfinite(config.wetMix) ||
        config.rateHz < 0.1f || config.rateHz > 8.0f ||
        config.depthMs < 0.0f || config.depthMs > 25.0f ||
        config.feedback < 0.0f || config.feedback > 0.95f ||
        config.wetMix < 0.0f || config.wetMix > 1.0f) {
        error = "Native stereo chorus requires rateHz 0.1-8, depthMs 0-25, feedback 0-0.95, and wetMix 0-1.";
        return false;
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!nativeChorusCommandQueue_.push({config})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native chorus command queue is full.";
            return false;
        }
    } else if (outputStage_->sampleRate() != 0U && !outputStage_->setChorusConfig(config, 0U)) {
        error = "Unable to apply the Native stereo-chorus configuration.";
        return false;
    }
    nativeChorusConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativePhaserConfig(const NativePhaserConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.slot != NativeTrackOutputSlot::A) {
        error = "Only Native output slot A is active; slots B-D are not implemented.";
        return false;
    }
    if (config.algorithm != NativePhaserAlgorithm::AllpassSweep ||
        (config.stages != 4U && config.stages != 8U && config.stages != 12U) ||
        !std::isfinite(config.rateHz) || !std::isfinite(config.depth) ||
        !std::isfinite(config.feedback) || !std::isfinite(config.wetMix) ||
        config.rateHz < 0.05f || config.rateHz > 10.0f ||
        config.depth < 0.0f || config.depth > 1.0f ||
        config.feedback < -0.9f || config.feedback > 0.9f ||
        config.wetMix < 0.0f || config.wetMix > 1.0f) {
        error = "Native allpass-sweep phaser requires stages 4, 8, or 12, rateHz 0.05-10, depth 0-1, feedback -0.9 to 0.9, and wetMix 0-1.";
        return false;
    }

    if (engineRunning_.load(std::memory_order_acquire)) {
        if (!nativePhaserCommandQueue_.push({config})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native phaser command queue is full.";
            return false;
        }
    } else if (outputStage_->sampleRate() != 0U && !outputStage_->setPhaserConfig(config, 0U)) {
        error = "Unable to apply the Native allpass-sweep phaser configuration.";
        return false;
    }
    nativePhaserConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeCatalogSlot(
    NativeEffectSlot slot,
    const std::string& effectId,
    const std::map<std::string, float>& parameters,
    bool bypassed,
    std::string& error,
    NativeCatalogFxPath path,
    std::uint8_t trackId,
    bool replaceParameters
) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing FX."; return false;
    }
    const bool accepted = configureNativeCatalogSlotLocked(slot, effectId, parameters, bypassed, error, path, trackId, replaceParameters);
    if (accepted) advanceProjectRevision(projectContentRevision_);
    return accepted;
}

NativeSharedFxBankResult NativeAudioCore::setNativeSharedFxBank(NativeCatalogFxPath path,
    const NativeSharedFxBankSlots& slots, const NativeSharedFxBankRevisions& expected,
    std::string& error, std::optional<NativeEffectSlot> liveReplacementSlot) {
    using Result = NativeSharedFxBankResult;
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before applying an FX bank.";
        return Result::Rejected;
    }
    if (path != NativeCatalogFxPath::Input && path != NativeCatalogFxPath::Track) {
        error = "Native FX bank path must be input or track.";
        return Result::Rejected;
    }
    const auto index = path == NativeCatalogFxPath::Input ? 0U : 1U;
    auto& bank = index == 0U ? nativeInputFxBank_ : outputStage_->trackFxBank();
    auto& bypass = index == 0U ? nativeInputCatalogSlotBypassed_ : nativeCatalogSlotBypassed_;
    auto& variants = index == 0U ? nativeInputOfficialVariants_ : nativeTrackOfficialVariants_;
    auto& authored = nativeCatalogAuthoredParameters_[index];
    auto& revisions = nativeSharedSlotRevision_[index];
    auto& published = nativeSharedFxPublished_[index];
    if (revisions != expected || (engineRunning_.load(std::memory_order_acquire) && nativeCatalogFxCommandQueue_.size() != 0U)) {
        error = "Live FX changed or is awaiting callback confirmation. Refresh the bank before applying it.";
        return Result::Rejected;
    }
    NativePreparedSharedFxBank prepared;
    prepared.path = path;
    NativeSharedFxBankSlots normalized = slots;
    const bool running = engineRunning_.load(std::memory_order_acquire);
    bool requiresRestart = !currentConfig_;
    for (std::size_t slot = 0U; running && slot < normalized.size(); ++slot) {
        const auto previous = bank.effectId(static_cast<NativeEffectSlot>(slot));
        const auto& next = normalized[slot].effectId;
        const bool exclusiveSlotEdit = liveReplacementSlot == static_cast<NativeEffectSlot>(slot) &&
            supportsLiveSharedCatalogReplacement(previous, next);
        requiresRestart = requiresRestart ||
            (previous != next && !exclusiveSlotEdit && !supportsLiveSharedFxTypeChange(previous, next));
    }
    const auto rate = currentConfig_ ? currentConfig_->sampleRate : 48000U;
    if (!requiresRestart && !prepared.candidate.prepare(rate)) {
        error = "Unable to prepare the entire Native FX bank at the current sample rate.";
        return Result::Rejected;
    }
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& saved = slots[i];
        auto& next = normalized[i];
        const auto slot = static_cast<NativeEffectSlot>(i);
        next.parameters.erase("official_bpm");
        next.parameters.erase("official_quarter_notes_per_measure");
        if (saved.effectId.empty()) {
            if (!saved.parameters.empty() || saved.bypassed) {
                error = "An empty Native FX bank slot cannot have controls or bypass state.";
                return Result::Rejected;
            }
        }
        prepared.changed[i] = bank.effectId(slot) != saved.effectId || authored[i] != next.parameters || bypass[i] != saved.bypassed;
        if (!prepared.changed[i]) continue;
        if (revisions[i] >= kMaximumSafeProjectContentRevision) {
            error = "Native FX bank slot revision reached its supported limit.";
            return Result::Rejected;
        }
        if (saved.effectId.empty()) continue;
        const auto effectId = std::string_view(saved.effectId);
        const auto* descriptor = findNativeEffectDescriptor(effectId);
        const bool trackOnly = effectId == "beat_scatter" || effectId == "beat_repeat" ||
            effectId == "beat_shift" || effectId == "vinyl_flick";
        const bool hasOfficialControl = std::any_of(saved.parameters.begin(), saved.parameters.end(), [](const auto& entry) {
            return entry.first.compare(0U, 9U, "official_") == 0;
        });
        if (!descriptor || (index == 0U ? !descriptor->inputAvailable : !descriptor->trackAvailable) ||
            (trackOnly && hasOfficialControl && (index != 1U || i != 0U)) ||
            (!requiresRestart && !prepared.candidate.setEffect(slot, effectId))) {
            error = "Unsupported or unpreparable Native FX bank slot: " + saved.effectId;
            return Result::Rejected;
        }
        if (auto* processor = prepared.candidate.processor(slot)) {
            processor->attachVocoderCarriers();
            if (index == 1U && i == 0U) processor->attachSourceTransport();
            const auto* pattern = nativeRhythmPatternByIndex(nativeRhythmConfig_.patternIndex);
            const auto quarterNotes = pattern ? static_cast<float>(pattern->meterNumerator) * 4.0f /
                static_cast<float>(pattern->meterDenominator) : 4.0f;
            (void)processor->setTempoBpm(static_cast<float>(nativeRhythmConfig_.bpm));
            (void)processor->setQuarterNotesPerMeasure(quarterNotes);
            if ((effectId == "beat_repeat" || effectId == "reverse_reverb" || effectId == "auto_riff") &&
                saved.parameters.find("bpm") == saved.parameters.end() &&
                !prepared.candidate.setParameter(slot, "bpm", static_cast<float>(nativeRhythmConfig_.bpm))) {
                error = "Unable to synchronize the Native FX bank with the current tempo.";
                return Result::Rejected;
            }
        }
        unsigned int variant = 0U;
        if (const auto it = next.parameters.find("official_variant"); it != next.parameters.end()) {
            if ((effectId != "tape_echo" && effectId != "roll") || (it->second != 1.0f && it->second != 2.0f) ||
                (!requiresRestart && !prepared.candidate.setParameter(slot, it->first, it->second))) {
                error = "Unsupported Native FX bank variant.";
                return Result::Rejected;
            }
            variant = static_cast<unsigned int>(it->second);
        }
        const auto domain = nativeEffectOfficialDomainId(effectId, variant);
        for (const auto& [name, value] : next.parameters) {
            if (name == "official_variant") continue;
            const auto* parameter = findNativeEffectParameter(effectId, name);
            if (!parameter) parameter = findNativeEffectLegacyParameter(effectId, name);
            if (!parameter || !std::isfinite(value) || value < parameter->minimum || value > parameter->maximum ||
                (parameter->discrete && (parameter->discreteValueCount == 0U ||
                    std::none_of(parameter->discreteValues, parameter->discreteValues + parameter->discreteValueCount,
                        [value](float allowed) { return allowed == value; }))) ||
                (name.compare(0U, 9U, "official_") == 0 && !official::validParameter(domain, name, value)) ||
                (!requiresRestart && !prepared.candidate.setParameter(slot, name, value))) {
                error = "Invalid Native FX bank parameter '" + name + "' for " + saved.effectId + ".";
                return Result::Rejected;
            }
        }
        if (!requiresRestart && !prepared.candidate.setBypassed(slot, saved.bypassed)) {
            error = "Unable to prepare Native FX bank bypass.";
            return Result::Rejected;
        }
    }
    if (requiresRestart) {
        error.clear();
        return Result::NeedsRestart;
    }
    if (std::none_of(prepared.changed.begin(), prepared.changed.end(), [](bool changed) { return changed; })) {
        error.clear();
        return Result::Applied;
    }
    if (running) {
        // Keep the graph readers and other FX control writers out through the
        // callback handoff. The callback neither waits nor frees processors.
        if (deskFx_) {
            const auto* pattern = nativeRhythmPatternByIndex(nativeRhythmConfig_.patternIndex);
            const auto quarters = pattern ? static_cast<float>(pattern->meterNumerator) * 4.0f /
                static_cast<float>(pattern->meterDenominator) : 4.0f;
            prepared.candidateRoutes = std::make_unique<DeskRouteFx>();
            prepared.candidateRoutes->configure(*currentConfig_->audioRoutes);
            if (!prepared.candidateRoutes->prepare(index, normalized, rate,
                    static_cast<float>(nativeRhythmConfig_.bpm), quarters, &prepared.changed)) {
                error = "Unable to prepare the route FX bank.";
                return Result::Rejected;
            }
        }
        nativePendingSharedFxBank_.store(&prepared, std::memory_order_release);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(400);
        while (!prepared.applied.load(std::memory_order_acquire)) {
            if (std::chrono::steady_clock::now() >= deadline) {
                auto* expectedPending = &prepared;
                if (nativePendingSharedFxBank_.compare_exchange_strong(expectedPending, nullptr, std::memory_order_acq_rel)) {
                    error = "Native FX bank callback did not acknowledge the change; all four current slots were retained.";
                    return Result::Rejected;
                }
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
    } else {
        bank.swapPreparedSlots(prepared.candidate, prepared.changed);
        applyOfficialSourceTransports();
    }
    for (std::size_t i = 0; i < normalized.size(); ++i) {
        if (!prepared.changed[i]) continue;
        bypass[i] = normalized[i].bypassed;
        const auto variant = normalized[i].parameters.find("official_variant");
        variants[i] = variant == normalized[i].parameters.end() ? 0U : static_cast<unsigned int>(variant->second);
        authored[i].swap(normalized[i].parameters);
        published[i].appliedBypassed.store(bypass[i], std::memory_order_release);
        if (!running) published[i].processingFaulted.store(false, std::memory_order_release);
        published[i].controlFaultRevision.store(0U, std::memory_order_release);
        published[i].appliedRevision.store(++revisions[i], std::memory_order_release);
    }
    advanceProjectRevision(projectContentRevision_);
    error.clear();
    return Result::Applied;
}

bool NativeAudioCore::setNativeTrackFxApply(
    std::size_t trackId,
    bool enabled,
    std::uint64_t& requestedRevision,
    std::string& error
) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing FX gates."; return false;
    }
    if (trackId < 1U || trackId > kNativeTrackCount) {
        error = "Native Track FX apply requires a track ID between 1 and 5.";
        return false;
    }
    if (!engineRunning_.load(std::memory_order_acquire)) {
        error = "Native Track FX apply requires a running engine so the audio callback can acknowledge the route change.";
        return false;
    }
    const std::size_t index = trackId - 1U;
    if (nativeTrackFxApplyRequestedRevision_[index] >= NativeAudioCore::kMaximumSafeProjectContentRevision) {
        error = "Native Track FX apply revision reached its supported limit.";
        return false;
    }
    const auto nextRevision = nativeTrackFxApplyRequestedRevision_[index] + 1U;
    if (!nativeTrackFxApplyCommandQueue_.push({static_cast<std::uint8_t>(index), enabled, nextRevision})) {
        telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
        error = "Native Track FX apply command queue is full.";
        return false;
    }
    nativeTrackFxApplyRequested_[index] = enabled;
    nativeTrackFxApplyRequestedRevision_[index] = nextRevision;
    requestedRevision = nextRevision;
    advanceProjectRevision(projectContentRevision_);
    error.clear();
    return true;
}

bool NativeAudioCore::queueNativeOscVocMidiEvent(
    NativeCatalogFxPath path,
    NativeEffectSlot slot,
    bool noteOn,
    int channel,
    int note,
    int velocity,
    std::uint64_t absoluteFrame,
    std::string& error,
    std::uint8_t trackId
) {
    return queueNativeCatalogMidiEvent("osc_voc_m", path, slot, noteOn, channel,
                                       note, velocity, absoluteFrame, error, trackId);
}

bool NativeAudioCore::queueNativeCatalogMidiEvent(
    std::string_view effectId,
    NativeCatalogFxPath path,
    NativeEffectSlot slot,
    bool noteOn,
    int channel,
    int note,
    int velocity,
    std::uint64_t absoluteFrame,
    std::string& error,
    std::uint8_t trackId
) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory transaction before MIDI events."; return false;
    }

    if (effectId != "osc_voc_m" && effectId != "hrm_auto_m") {
        error = "Native catalog MIDI effect must be 'osc_voc_m' or 'hrm_auto_m'.";
        return false;
    }
    if (path != NativeCatalogFxPath::Input && path != NativeCatalogFxPath::Track) {
        error = "Native catalog MIDI path must be 'input' or 'track'.";
        return false;
    }
    if (static_cast<std::size_t>(slot) >= NativeEffectBank::kSlotCount) {
        error = "Native catalog MIDI slot must be A, B, C, or D.";
        return false;
    }
    if (!engineRunning_.load(std::memory_order_acquire)) {
        error = "Native catalog MIDI events require a running Native engine.";
        return false;
    }
    if (trackId > kNativeTrackCount || (path == NativeCatalogFxPath::Input && trackId != 0U)) {
        error = "Native catalog trackId must be 0 for Input or 0-5 for Track (0 is the shared bank).";
        return false;
    }
    auto& bank = path == NativeCatalogFxPath::Input ? nativeInputFxBank_
        : trackId == 0U ? outputStage_->trackFxBank() : nativePerTrackFxBanks_[trackId - 1U];
    auto* selectedProcessor = bank.processor(slot);
    if (selectedProcessor == nullptr || selectedProcessor->stableId() != effectId) {
        error = "The requested Native MIDI effect slot is not selected on that path.";
        return false;
    }
    auto* oscVocProcessor = effectId == "osc_voc_m"
        ? dynamic_cast<NativeOscVocProcessor*>(selectedProcessor) : nullptr;
    auto* hrmAutoProcessor = effectId == "hrm_auto_m"
        ? dynamic_cast<NativeHrmAutoProcessor*>(selectedProcessor) : nullptr;
    if (oscVocProcessor == nullptr && hrmAutoProcessor == nullptr) {
        error = "The requested Native MIDI effect processor is not wired.";
        return false;
    }
    const auto currentProcessorFrame = [&]() noexcept {
        return oscVocProcessor != nullptr ? oscVocProcessor->currentFrame() : hrmAutoProcessor->currentFrame();
    };
    const auto overflowCount = [&]() noexcept {
        return oscVocProcessor != nullptr ? oscVocProcessor->overflowEventCount() : hrmAutoProcessor->overflowEventCount();
    };
    const auto lateCount = [&]() noexcept {
        return oscVocProcessor != nullptr ? oscVocProcessor->lateEventCount() : hrmAutoProcessor->lateEventCount();
    };
    const auto rejectedCount = [&]() noexcept {
        return oscVocProcessor != nullptr ? oscVocProcessor->rejectedEventCount() : hrmAutoProcessor->rejectedEventCount();
    };
    const auto recordRejected = [&]() noexcept {
        if (oscVocProcessor != nullptr) oscVocProcessor->recordRejectedEvent();
        else hrmAutoProcessor->recordRejectedEvent();
    };
    const auto recordLate = [&]() noexcept {
        if (oscVocProcessor != nullptr) oscVocProcessor->recordLateEvent();
        else hrmAutoProcessor->recordLateEvent();
    };
    if (channel < 1 || channel > 16 || note < 0 || note > 127 ||
        velocity < 0 || velocity > 127 ||
        absoluteFrame == std::numeric_limits<std::uint64_t>::max()) {
        recordRejected();
        error = "Native catalog MIDI channel, note, velocity, or frame is outside its supported range.";
        return false;
    }

    const auto currentFrame = std::max(
        publishedCallbackFrameCursor_.load(std::memory_order_acquire),
        currentProcessorFrame());
    // HRM AUTO synchronizes its sample clock at each callback boundary. If a
    // slot is selected while the engine is already running, it may lag the
    // global frame briefly; future events are still safe because the next
    // callback advances its clock before processing.
    if (oscVocProcessor != nullptr && currentProcessorFrame() < currentFrame) {
        // This path did not process the latest callback block (for example,
        // an oversized input block was dropped). Reject until the callback
        // synchronizes its local clock, rather than enqueueing an event that
        // would fire late when this slot next runs.
        recordLate();
        error = "Native MIDI event path sample clock is behind the engine; retry at a future sample frame.";
        return false;
    }
    if (absoluteFrame < currentFrame) {
        recordLate();
        error = "Native catalog MIDI event frame is late; use the current or a future sample frame.";
        return false;
    }
    const auto lateBefore = lateCount();
    const auto overflowBefore = overflowCount();
    const auto rejectedBefore = rejectedCount();
    const bool queued = oscVocProcessor != nullptr
        ? (noteOn
            ? oscVocProcessor->queueNoteOn(channel - 1, note, velocity, absoluteFrame)
            : oscVocProcessor->queueNoteOff(channel - 1, note, absoluteFrame))
        : hrmAutoProcessor->queueMidiEvent(noteOn, channel, note, velocity, absoluteFrame);
    if (queued && deskFx_ && trackId == 0U) {
        bool accepted = true;
        deskFx_->visit(path == NativeCatalogFxPath::Input ? 0U : 1U, [&](NativeEffectBank& group) {
            auto* clone = group.processor(slot);
            if (auto* voc = dynamic_cast<NativeOscVocProcessor*>(clone))
                accepted &= noteOn ? voc->queueNoteOn(channel - 1, note, velocity, absoluteFrame)
                                   : voc->queueNoteOff(channel - 1, note, absoluteFrame);
            else if (auto* hrm = dynamic_cast<NativeHrmAutoProcessor*>(clone))
                accepted &= hrm->queueMidiEvent(noteOn, channel, note, velocity, absoluteFrame);
            else accepted = false;
        });
        if (!accepted) { error = "A Native route MIDI processor rejected the event."; return false; }
    }
    if (!queued) {
        const auto statusFrame = currentProcessorFrame();
        if (lateCount() != lateBefore || absoluteFrame < statusFrame ||
            absoluteFrame < publishedCallbackFrameCursor_.load(std::memory_order_acquire)) {
            error = "Native catalog MIDI event frame is late; use the current or a future sample frame.";
        } else if (overflowCount() != overflowBefore) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native catalog MIDI event queue is full.";
        } else if (rejectedCount() != rejectedBefore) {
            error = "Native catalog MIDI event was rejected for its configured channel or timestamp order.";
        } else {
            error = "Native catalog MIDI event was rejected; timestamps must be nondecreasing.";
        }
        return false;
    }
    error.clear();
    return true;
}

bool NativeAudioCore::configureNativeCatalogSlotLocked(
    NativeEffectSlot slot,
    const std::string& effectId,
    const std::map<std::string, float>& parameters,
    bool bypassed,
    std::string& error,
    NativeCatalogFxPath path,
    std::uint8_t trackId,
    bool replaceParameters
) {
    const auto slotIndex = static_cast<std::size_t>(slot);
    if (slotIndex >= NativeEffectBank::kSlotCount) {
        error = "Native catalog FX slot must be A, B, C, or D.";
        return false;
    }
    if (path != NativeCatalogFxPath::Input && path != NativeCatalogFxPath::Track) {
        error = "Native catalog FX path must be 'input' or 'track'.";
        return false;
    }
    if (trackId > kNativeTrackCount || (path == NativeCatalogFxPath::Input && trackId != 0U)) {
        error = "Native catalog trackId must be 0 for Input or 0-5 for Track (0 is the shared bank).";
        return false;
    }
    auto& bank = path == NativeCatalogFxPath::Input ? nativeInputFxBank_
        : trackId == 0U ? outputStage_->trackFxBank() : nativePerTrackFxBanks_[trackId - 1U];
    auto& bypassedSlots = path == NativeCatalogFxPath::Input
        ? nativeInputCatalogSlotBypassed_
        : trackId == 0U ? nativeCatalogSlotBypassed_ : nativePerTrackSlotBypassed_[trackId - 1U];
    auto& officialVariants = path == NativeCatalogFxPath::Input ? nativeInputOfficialVariants_
        : trackId == 0U ? nativeTrackOfficialVariants_ : nativePerTrackOfficialVariants_[trackId - 1U];
    auto& authored = nativeCatalogAuthoredParameters_[path == NativeCatalogFxPath::Input ? 0U :
        trackId == 0U ? 1U : static_cast<std::size_t>(trackId) + 1U][slotIndex];
    auto& published = trackId != 0U ? nativePerTrackFxPublished_[trackId - 1U][slotIndex]
        : nativeSharedFxPublished_[path == NativeCatalogFxPath::Input ? 0U : 1U][slotIndex];
    auto& requestedRevision = trackId != 0U ? nativePerTrackSlotRevision_[trackId - 1U][slotIndex]
        : nativeSharedSlotRevision_[path == NativeCatalogFxPath::Input ? 0U : 1U][slotIndex];
    if (effectId.empty()) {
        if (!parameters.empty()) {
            error = "Clearing a Native catalog FX slot cannot include parameters.";
            return false;
        }
        if (engineRunning_.load(std::memory_order_acquire)) {
            error = "Stop Native audio before clearing or replacing a catalog FX slot.";
            return false;
        }
        if (!bank.clearSlot(slot)) {
            error = "Unable to clear the requested Native catalog FX slot.";
            return false;
        }
        bypassedSlots[slotIndex] = false;
        officialVariants[slotIndex] = 0U;
        authored.clear();
        applyOfficialSourceTransports();
        published.appliedBypassed.store(false, std::memory_order_release);
        published.processingFaulted.store(false, std::memory_order_release);
        published.appliedRevision.store(++requestedRevision, std::memory_order_release);
        return true;
    }

    const std::string_view stableId(effectId);
    const bool officialTrackOnly = stableId == "beat_scatter" || stableId == "beat_repeat" ||
        stableId == "beat_shift" || stableId == "vinyl_flick";
    const bool hasOfficialControl = std::any_of(parameters.begin(), parameters.end(), [](const auto& entry) {
        return entry.first.compare(0U, 9U, "official_") == 0;
    });
    if (officialTrackOnly && hasOfficialControl && (path != NativeCatalogFxPath::Track || slot != NativeEffectSlot::A)) {
        error = "Official BEAT SCATTER/REPEAT/SHIFT and VINYL FLICK controls require Track FX slot A in MULTI mode.";
        return false;
    }
    if (trackId != 0U && (stableId == "beat_shift" || stableId == "vinyl_flick")) {
        error = "Source-aware BEAT SHIFT/VINYL FLICK cannot occupy ordered per-track A-D insert slots. Use the separate experimental pre-insert loop-transport route.";
        return false;
    }
    const auto* effectDescriptor = findNativeEffectDescriptor(stableId);
    if (effectDescriptor == nullptr) {
        error = "Unknown or unimplemented Native catalog FX ID: " + effectId;
        return false;
    }
    if ((path == NativeCatalogFxPath::Input && !effectDescriptor->inputAvailable) ||
        (path == NativeCatalogFxPath::Track && !effectDescriptor->trackAvailable)) {
        error = "Native catalog FX " + effectId + " is not available on the requested " +
            (path == NativeCatalogFxPath::Input ? std::string("input") : std::string("track")) + " path.";
        return false;
    }
    if (trackId != 0U && !nativeEffectSupportsPerTrackInsert(stableId)) {
        error = "Native catalog FX " + effectId + " is not available in ordered per-track A-D insert slots.";
        return false;
    }
    unsigned int selectedVariant = !replaceParameters && bank.effectId(slot) == stableId ? officialVariants[slotIndex] : 0U;
    const auto variantEntry = parameters.find("official_variant");
    if (variantEntry != parameters.end()) {
        if ((stableId != "tape_echo" && stableId != "roll") ||
            (variantEntry->second != 1.0f && variantEntry->second != 2.0f)) {
            error = "Native official_variant must explicitly select supported branch 1 or 2.";
            return false;
        }
        selectedVariant = static_cast<unsigned int>(variantEntry->second);
    }
    if (replaceParameters && engineRunning_.load(std::memory_order_acquire) && bank.effectId(slot) == stableId) {
        const bool changingVariant = variantEntry != parameters.end() && selectedVariant != officialVariants[slotIndex];
        for (const auto& [key, ignoredValue] : authored) {
            (void)ignoredValue;
            if (changingVariant && key.compare(0U, 9U, "official_") == 0) continue;
            if (parameters.find(key) == parameters.end()) {
                error = "requiresRestart: Stop Native audio before removing/resetting catalog parameter '" + key + "'.";
                return false;
            }
        }
    }
    const auto officialDomainId = nativeEffectOfficialDomainId(stableId, selectedVariant);
    for (const auto& [parameterId, value] : parameters) {
        const auto* descriptor = findNativeEffectParameter(stableId, std::string_view(parameterId));
        const auto* legacyAlias = findNativeEffectLegacyParameter(stableId, std::string_view(parameterId));
        const auto* acceptedDescriptor = descriptor != nullptr ? descriptor : legacyAlias;
        const bool invalidValue = !std::isfinite(value) || acceptedDescriptor == nullptr ||
            value < acceptedDescriptor->minimum || value > acceptedDescriptor->maximum;
        if (invalidValue) {
            error = "Invalid Native catalog FX parameter '" + parameterId + "' for " + effectId + ".";
            return false;
        }
        if (parameterId.substr(0, 9) == "official_" && parameterId != "official_bpm" &&
            parameterId != "official_quarter_notes_per_measure" && parameterId != "official_variant" &&
            !official::validParameter(officialDomainId, parameterId, value)) {
            error = "Invalid Native official domain value for parameter '" + parameterId + "'.";
            return false;
        }
        if (acceptedDescriptor->discrete) {
            bool supported = false;
            for (std::size_t index = 0U; index < acceptedDescriptor->discreteValueCount; ++index) {
                supported = supported || value == acceptedDescriptor->discreteValues[index];
            }
            if (!supported) {
                error = "Unsupported discrete Native catalog FX value for parameter '" + parameterId + "'.";
                return false;
            }
        }
    }

    std::array<std::pair<std::string_view, float>, 256U> orderedParameters{};
    if (parameters.size() > orderedParameters.size()) { error = "Too many Native FX controls."; return false; }
    std::size_t orderedCount = 0U;
    if (variantEntry != parameters.end()) orderedParameters[orderedCount++] = {variantEntry->first, variantEntry->second};
    for (const auto& [key, value] : parameters) {
        if (key != "official_variant") orderedParameters[orderedCount++] = {key, value};
    }

    // Allocate the prospective control-thread snapshot before any queue or DSP
    // mutation. Committing it after acceptance is a noexcept map swap.
    std::map<std::string, float> nextAuthored;
    try {
        if (!replaceParameters && engineRunning_.load(std::memory_order_acquire)) nextAuthored = authored;
        if (variantEntry != parameters.end() && selectedVariant != officialVariants[slotIndex]) {
            for (auto entry = nextAuthored.begin(); entry != nextAuthored.end();) {
                if (entry->first.compare(0U, 9U, "official_") == 0) entry = nextAuthored.erase(entry);
                else ++entry;
            }
        }
        for (const auto& [key, value] : parameters) {
            if (key != "official_bpm" && key != "official_quarter_notes_per_measure") nextAuthored[key] = value;
        }
        if (selectedVariant != 0U) nextAuthored["official_variant"] = static_cast<float>(selectedVariant);
    } catch (const std::exception&) {
        error = "Not enough memory to prepare the Native catalog parameter snapshot.";
        return false;
    }
    if (engineRunning_.load(std::memory_order_acquire)) {
        if (bank.effectId(slot) != stableId) {
            error = "Stop Native audio before changing the FX type in a catalog slot; live parameter edits require the currently selected effect.";
            return false;
        }
        const std::size_t requiredCommands = parameters.size() + 1U;
        constexpr std::size_t kUsableQueueCapacity = 63U;
        if (nativeCatalogFxCommandQueue_.size() + requiredCommands > kUsableQueueCapacity) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native catalog FX command queue is full.";
            return false;
        }
        const std::uint64_t revision = ++requestedRevision;
        for (std::size_t orderedIndex = 0U; orderedIndex < orderedCount; ++orderedIndex) {
        const auto& [parameterId, value] = orderedParameters[orderedIndex];
            std::size_t officialCount = 0U;
            const auto* officialParameters = nativeEffectOfficialParameters(stableId, officialCount);
            const auto parameterCount = effectDescriptor->parameterCount + officialCount;
            std::size_t parameterIndex = parameterId == "official_bpm" ? kOfficialTempoParameterIndex :
                parameterId == "official_quarter_notes_per_measure" ? kOfficialMeterParameterIndex :
                findNativeEffectLegacyParameter(stableId, parameterId) != nullptr
                    ? static_cast<std::size_t>(kLegacyFilterQParameterIndex) : 0U;
            if (parameterIndex != kLegacyFilterQParameterIndex && parameterIndex != kOfficialTempoParameterIndex &&
                parameterIndex != kOfficialMeterParameterIndex) {
                for (; parameterIndex < parameterCount; ++parameterIndex) {
                    const auto& candidate = parameterIndex < effectDescriptor->parameterCount
                        ? effectDescriptor->parameters[parameterIndex]
                        : officialParameters[parameterIndex - effectDescriptor->parameterCount];
                    if (candidate.id == std::string_view(parameterId)) break;
                }
            }
            if ((parameterIndex >= parameterCount && parameterIndex != kLegacyFilterQParameterIndex &&
                parameterIndex != kOfficialTempoParameterIndex && parameterIndex != kOfficialMeterParameterIndex) ||
                parameterCount >= kOfficialMeterParameterIndex ||
                parameterIndex > 255U) {
                error = "Unable to queue a Native catalog FX parameter update.";
                return false;
            }
            if (!nativeCatalogFxCommandQueue_.push({
                    NativeCatalogFxCommand::Type::SetParameter,
                    path,
                    slot,
                    static_cast<std::uint8_t>(parameterIndex),
                    value,
                    trackId,
                    revision
                })) {
                telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
                error = "Unable to queue a Native catalog FX parameter update.";
                return false;
            }
        }
        if (!nativeCatalogFxCommandQueue_.push({
                NativeCatalogFxCommand::Type::SetBypassed,
                path,
                slot,
                0U,
                bypassed ? 1.0f : 0.0f,
                trackId,
                revision
            })) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Unable to queue a Native catalog FX bypass update.";
            return false;
        }
        bypassedSlots[slotIndex] = bypassed;
        officialVariants[slotIndex] = selectedVariant;
        authored.swap(nextAuthored);
        return true;
    }

    if (trackId != 0U && (!currentConfig_ ||
        (bank.sampleRate() != currentConfig_->sampleRate && !bank.prepare(currentConfig_->sampleRate)))) {
        error = "Configure Native audio before preparing a per-track catalog bank.";
        return false;
    }
    if (!bank.setEffect(slot, stableId)) {
        error = "Unable to instantiate Native catalog FX " + effectId + ".";
        return false;
    }
    if (auto* selectedProcessor = bank.processor(slot)) {
        selectedProcessor->attachVocoderCarriers();
        if (path == NativeCatalogFxPath::Track && trackId == 0U && slot == NativeEffectSlot::A)
            selectedProcessor->attachSourceTransport();
        (void)selectedProcessor->setTempoBpm(static_cast<float>(nativeRhythmConfig_.bpm));
    }
    if (selectedVariant != 0U && !bank.setParameter(slot, "official_variant", static_cast<float>(selectedVariant), 1U)) {
        error = "Unable to initialize selected Native official variant.";
        (void)bank.clearSlot(slot); officialVariants[slotIndex] = 0U;
        return false;
    }
    for (std::size_t orderedIndex = 0U; orderedIndex < orderedCount; ++orderedIndex) {
        const auto& [parameterId, value] = orderedParameters[orderedIndex];
        if (!bank.setParameter(slot, std::string_view(parameterId), value)) {
            error = "Unable to set Native catalog FX parameter '" + std::string(parameterId) + "'.";
            (void)bank.clearSlot(slot);
            return false;
        }
    }
    if (stableId == "beat_repeat" && parameters.find("bpm") == parameters.end() &&
        !bank.setParameter(slot, "bpm", static_cast<float>(nativeRhythmConfig_.bpm), 0U)) {
        error = "Unable to initialize Native Beat Repeat from the current rhythm transport BPM.";
        (void)bank.clearSlot(slot);
        return false;
    }
    if (stableId == "reverse_reverb" && parameters.find("bpm") == parameters.end() &&
        !bank.setParameter(slot, "bpm", static_cast<float>(nativeRhythmConfig_.bpm), 0U)) {
        error = "Unable to initialize Native Reverse Reverb from the current rhythm transport BPM.";
        (void)bank.clearSlot(slot);
        return false;
    }
    if (stableId == "auto_riff" && parameters.find("bpm") == parameters.end() &&
        !bank.setParameter(slot, "bpm", static_cast<float>(nativeRhythmConfig_.bpm), 0U)) {
        error = "Unable to initialize Native AUTO RIFF from the current rhythm transport BPM.";
        (void)bank.clearSlot(slot);
        return false;
    }
    if (!bank.setBypassed(slot, bypassed)) {
        error = "Unable to set Native catalog FX bypass state.";
        (void)bank.clearSlot(slot);
        return false;
    }
    bypassedSlots[slotIndex] = bypassed;
    officialVariants[slotIndex] = selectedVariant;
    authored.swap(nextAuthored);
    applyOfficialSourceTransports();
    published.appliedBypassed.store(bypassed, std::memory_order_release);
    published.processingFaulted.store(false, std::memory_order_release);
    published.appliedRevision.store(++requestedRevision, std::memory_order_release);
    return true;
}

bool NativeAudioCore::setNativeAutoPanConfig(const NativeAutoPanConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.slot != NativeTrackOutputSlot::A) {
        error = "Native AUTO PAN compatibility route maps to catalog slot A; use the catalog slots endpoint for A-D routing.";
        return false;
    }
    const bool validWaveform = config.waveform == NativeAutoPanWaveform::Sine ||
        config.waveform == NativeAutoPanWaveform::Triangle ||
        config.waveform == NativeAutoPanWaveform::Square;
    if (config.algorithm != NativeAutoPanAlgorithm::EqualPowerMidSideLfo || !validWaveform ||
        !std::isfinite(config.rateHz) || !std::isfinite(config.depth) || !std::isfinite(config.wetMix) ||
        config.rateHz < 0.05f || config.rateHz > 20.0f ||
        config.depth < 0.0f || config.depth > 1.0f ||
        config.wetMix < 0.0f || config.wetMix > 1.0f) {
        error = "Native equal-power AUTO PAN requires rateHz 0.05-20, depth 0-1, a sine/triangle/square waveform, and wetMix 0-1.";
        return false;
    }
    const std::map<std::string, float> parameters{
        {"rate_hz", config.rateHz},
        {"depth", config.depth},
        {"waveform", static_cast<float>(config.waveform)},
        {"wet_mix", config.wetMix},
    };
    if (!configureNativeCatalogSlotLocked(
            NativeEffectSlot::A,
            "auto_pan",
            parameters,
            !config.enabled,
            error,
            NativeCatalogFxPath::Track)) {
        return false;
    }
    nativeAutoPanConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativePitchConfig(const NativePitchConfig& config, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    if (config.mode != NativePitchMode::LiveMonoKeepPitch &&
        config.mode != NativePitchMode::LivePolyPhaseVocoder) {
        error = "Native pitch mode is unsupported.";
        return false;
    }
    if (config.trackId > kNativeTrackCount) {
        error = "Native pitch trackId must be 0 (global) or a track ID from 1 to 5.";
        return false;
    }
    if (!std::isfinite(config.semitones) || config.semitones < -12.0f || config.semitones > 12.0f) {
        error = "Native pitch semitones must be between -12 and +12.";
        return false;
    }

    if (!engineRunning_.load(std::memory_order_acquire)) {
        if (config.mode == NativePitchMode::LivePolyPhaseVocoder) {
            if (!nativePolyPitchProcessor_->prepared() && !nativePolyPitchProcessor_->prepare(
                    currentConfig_->sampleRate, config.semitones)) {
                error = "Unable to prepare the Native LIVE_POLY Signalsmith processor for this sample rate.";
                return false;
            }
        } else if (!nativePitchProcessor_->prepared() && !nativePitchProcessor_->prepare(
                currentConfig_->sampleRate, 70.0f, 1200.0f, config.semitones)) {
            error = "Unable to prepare the Native LIVE_MONO pitch processor for this sample rate.";
            return false;
        }
        const bool resetProcessor = config.enabled != nativePitchConfig_.enabled ||
            config.trackId != nativePitchConfig_.trackId ||
            config.reversePlayback != nativePitchConfig_.reversePlayback ||
            config.mode != nativePitchConfig_.mode;
        const bool selectedShiftUpdated = config.mode == NativePitchMode::LivePolyPhaseVocoder
            ? nativePolyPitchProcessor_->setSemitones(config.semitones)
            : nativePitchProcessor_->setSemitones(config.semitones);
        if (!selectedShiftUpdated) {
            error = config.mode == NativePitchMode::LivePolyPhaseVocoder
                ? "Unable to set the Native LIVE_POLY pitch shift."
                : "Unable to set the Native LIVE_MONO pitch shift.";
            return false;
        }
        if (nativePitchProcessor_->prepared()) (void)nativePitchProcessor_->setSemitones(config.semitones);
        if (nativePolyPitchProcessor_->prepared()) (void)nativePolyPitchProcessor_->setSemitones(config.semitones);
        if (resetProcessor) {
            nativePitchProcessor_->reset();
            nativePolyPitchProcessor_->reset();
        }
        nativePitchRuntimeEnabled_ = config.enabled;
        nativePitchRuntimeTrackId_ = config.trackId;
        nativePitchRuntimeMode_ = config.mode;
        nativePitchRuntimeReverse_ = config.reversePlayback;
        nativePitchConfig_ = config;
        applyOfficialSourceTransports();
        nativePitchActive_.store(false, std::memory_order_release);
        nativePitchVoiced_.store(config.mode == NativePitchMode::LiveMonoKeepPitch && nativePitchProcessor_->voiced(), std::memory_order_release);
        nativePitchFrequencyHz_.store(config.mode == NativePitchMode::LiveMonoKeepPitch ? nativePitchProcessor_->frequencyHz() : 0.0f, std::memory_order_release);
        nativePitchConfidence_.store(config.mode == NativePitchMode::LiveMonoKeepPitch ? nativePitchProcessor_->confidence() : 0.0f, std::memory_order_release);
        nativePitchFallbackReason_.store(NativePitchFallbackReason::NotRequested, std::memory_order_release);
        advanceProjectRevision(projectContentRevision_);
    return true;
    }

    const bool requestedModePrepared = config.mode == NativePitchMode::LivePolyPhaseVocoder
        ? nativePolyPitchProcessor_->prepared()
        : nativePitchProcessor_->prepared();
    if (!requestedModePrepared) {
        error = "The requested Native pitch mode was not prepared before the audio stream started.";
        return false;
    }

    const bool resetProcessor = config.enabled != nativePitchConfig_.enabled ||
        config.trackId != nativePitchConfig_.trackId ||
        config.reversePlayback != nativePitchConfig_.reversePlayback ||
        config.mode != nativePitchConfig_.mode;
    if (!nativePitchCommandQueue_.push({config, resetProcessor})) {
        telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
        error = "Native pitch command queue is full.";
        return false;
    }
    if (resetProcessor) {
        // Do not report the previous target as active in the request ACK while
        // the callback-boundary route change is still queued.
        nativePitchActive_.store(false, std::memory_order_release);
        nativePitchVoiced_.store(false, std::memory_order_release);
        nativePitchFrequencyHz_.store(0.0f, std::memory_order_release);
        nativePitchConfidence_.store(0.0f, std::memory_order_release);
        nativePitchFallbackReason_.store(NativePitchFallbackReason::NotRequested, std::memory_order_release);
    }
    nativePitchConfig_ = config;
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeLoopTransport(
    std::size_t trackIndex,
    const LoopTransportConfig& config,
    std::string& error,
    std::uint64_t* acceptedRevision,
    std::optional<std::uint64_t> expectedRevision
) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (trackIndex >= kNativeTrackCount) {
        error = "Native loop transport track index must be between 0 and 4.";
        return false;
    }
    if (expectedRevision && nativeLoopTransportRequestedRevision_[trackIndex] != *expectedRevision) {
        error = "Native loop transport settings changed concurrently; refresh before applying REVERSE.";
        return false;
    }
    if (!LooperCore::validLoopTransportConfig(config)) {
        error = "Native loop transport configuration is outside the supported Beat Shift/Vinyl Flick ranges.";
        return false;
    }
    // The callback consumes track commands before loop-transport updates.
    // Do not accept a later route request behind a queued state transition.
    bool pendingTrackState = false;
    for (const auto& pending : pendingTrackStateCommands_) {
        pendingTrackState = pendingTrackState || pending.load(std::memory_order_acquire) != 0U;
    }
    if (commandQueue_.size() != 0U || pendingTrackState) {
        error = "Wait for queued Native track commands before changing loop transport.";
        return false;
    }
    if (config.mode == LoopTransportMode::VinylFlick &&
        looperForTrack(trackIndex).sampleRate() < 8000U) {
        error = "Native Vinyl Flick requires a loop sample rate of at least 8000 Hz.";
        return false;
    }
    const auto currentState = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if ((config.oneShot != nativeMemoryLoopTransportSettings_[trackIndex].oneShot ||
         config.reverse != nativeMemoryLoopTransportSettings_[trackIndex].reverse) &&
        (recordStartPending_[trackIndex].load(std::memory_order_acquire) ||
         currentState == LooperState::Recording || currentState == LooperState::Playing ||
         currentState == LooperState::Overdubbing)) {
        error = "Stop the track before changing Native 1SHOT or REVERSE.";
        return false;
    }
    if (nativeLoopTransportRequestedRevision_[trackIndex] >= kMaximumSafeProjectContentRevision) {
        error = "Native loop transport revision exhausted.";
        return false;
    }
    const auto revision = nativeLoopTransportRequestedRevision_[trackIndex] + 1U;
    if (engineRunning_.load(std::memory_order_acquire)) {
        nativeLoopTransportPendingCommands_[trackIndex].fetch_add(1U, std::memory_order_acq_rel);
        if (!nativeLoopTransportCommandQueue_.push({trackIndex, config, revision})) {
            nativeLoopTransportPendingCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native loop transport command queue is full.";
            return false;
        }
    } else {
        nativeBaseLoopTransportConfigs_[trackIndex] = config;
        if (!looperForTrack(trackIndex).setLoopTransportConfig(config)) {
            error = "Native loop transport could not be applied.";
            return false;
        }
        nativeLoopTransportRuntimeRevision_[trackIndex] = revision;
        nativeLoopTransportAppliedRevision_[trackIndex].store(revision, std::memory_order_release);
        nativeLoopTransportAppliedOneShot_[trackIndex].store(config.oneShot, std::memory_order_release);
        nativeLoopTransportAppliedReverse_[trackIndex].store(config.reverse, std::memory_order_release);
        nativeLoopTransportFaultRevision_[trackIndex].store(0U, std::memory_order_release);
        applyOfficialSourceTransports();
    }
    nativeMemoryLoopTransportSettings_[trackIndex] = config;
    nativeLoopTransportRequestedRevision_[trackIndex] = revision;
    nativeLoopTransportFaultRevision_[trackIndex].store(0U, std::memory_order_release);
    if (acceptedRevision != nullptr) *acceptedRevision = revision;
    error.clear();
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeDubMode(std::size_t trackIndex, NativeDubMode mode,
    std::uint64_t& requestedRevision, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing DUB MODE.";
        return false;
    }
    if (trackIndex >= kNativeTrackCount) {
        error = "Native DUB MODE track index must be between 0 and 4.";
        return false;
    }
    if (mode != NativeDubMode::Overdub && mode != NativeDubMode::Replace1 && mode != NativeDubMode::Replace2) {
        error = "Native DUB MODE must be OVERDUB, REPLACE1, or REPLACE2.";
        return false;
    }
    const auto state = static_cast<LooperState>(trackStates_[trackIndex].load(std::memory_order_acquire));
    if (recordStartPending_[trackIndex].load(std::memory_order_acquire) || state == LooperState::Recording ||
        state == LooperState::Overdubbing) {
        error = "Finish recording or overdubbing before changing Native DUB MODE.";
        return false;
    }
    if (commandQueue_.size() != 0U || pendingTrackStateCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for queued Native track commands before changing DUB MODE.";
        return false;
    }
    if (nativeLoopTransportPendingCommands_[trackIndex].load(std::memory_order_acquire) != 0U) {
        error = "Wait for Native loop transport callback acknowledgement before changing DUB MODE.";
        return false;
    }
    const auto previousRevision = nativeDubModeRequestedRevision_[trackIndex].load(std::memory_order_relaxed);
    if (previousRevision >= kMaximumSafeProjectContentRevision) {
        error = "Native DUB MODE revision exhausted.";
        return false;
    }
    const auto revision = previousRevision + 1U;
    if (engineRunning_.load(std::memory_order_acquire)) {
        const auto previousMode = nativeTrackRequestedDubModes_[trackIndex].load(std::memory_order_relaxed);
        nativeTrackRequestedDubModes_[trackIndex].store(mode, std::memory_order_release);
        nativeDubModeRequestedRevision_[trackIndex].store(revision, std::memory_order_release);
        if (!nativeDubModeCommandQueue_.push({trackIndex, mode, revision})) {
            nativeTrackRequestedDubModes_[trackIndex].store(previousMode, std::memory_order_release);
            nativeDubModeRequestedRevision_[trackIndex].store(previousRevision, std::memory_order_release);
            telemetryControlQueueReject_.fetch_add(1U, std::memory_order_relaxed);
            error = "Native DUB MODE command queue is full.";
            return false;
        }
        nativeMemoryDubModeSettings_[trackIndex] = mode;
    } else {
        if (!looperForTrack(trackIndex).setDubMode(mode)) {
            error = "Native DUB MODE was rejected by the track looper.";
            return false;
        }
        nativeTrackDubModes_[trackIndex].store(mode, std::memory_order_release);
        nativeTrackRequestedDubModes_[trackIndex].store(mode, std::memory_order_release);
        nativeDubModeRequestedRevision_[trackIndex].store(revision, std::memory_order_release);
        nativeDubModeAppliedRevision_[trackIndex].store(revision, std::memory_order_release);
        nativeMemoryDubModeSettings_[trackIndex] = mode;
    }
    requestedRevision = revision;
    error.clear();
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeTrackPan(std::size_t track, int pan, std::uint64_t expected, std::uint64_t& accepted, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (track >= kNativeTrackCount || pan < -50 || pan > 50) { error = "Invalid Native PAN."; return false; }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle || loopSnapshotRequested_.load(std::memory_order_acquire) || loopSnapshotReleaseRequested_.load(std::memory_order_acquire)) { error = "Wait for Memory transaction or snapshot."; return false; }
    if (!engineRunning_.load(std::memory_order_acquire)) { error = "Native PAN requires a running audio engine for callback acknowledgement."; return false; }
    const auto revision = nativePanRequestedRevision_[track].load(std::memory_order_acquire);
    if (expected != revision || nativePanAppliedRevision_[track].load(std::memory_order_acquire) != revision) { error = "Native PAN revision conflict or callback pending."; return false; }
    if (revision >= kMaximumSafeProjectContentRevision) { error = "Native PAN revision exhausted."; return false; }
    nativeTrackRequestedPans_[track].store(pan, std::memory_order_relaxed);
    nativeMemoryTrackPans_[track] = pan;
    nativePanRequestedRevision_[track].store(revision + 1U, std::memory_order_release);
    accepted = revision + 1U; advanceProjectRevision(projectContentRevision_); error.clear(); return true;
}
void NativeAudioCore::applyNativeTrackPans() noexcept {
    constexpr float halfPi = 1.57079632679489661923f;
    for (std::size_t track = 0; track < kNativeTrackCount; ++track) {
        const auto revision = nativePanRequestedRevision_[track].load(std::memory_order_acquire);
        if (revision == nativePanAppliedRevision_[track].load(std::memory_order_relaxed)) continue;
        const int pan = nativeTrackRequestedPans_[track].load(std::memory_order_relaxed);
        const float angle = static_cast<float>(std::abs(pan)) / 50.0f * halfPi;
        nativePanCos_[track] = pan == -50 || pan == 50 ? 0.0f : std::cos(angle);
        nativePanSin_[track] = pan == -50 || pan == 50 ? 1.0f : std::sin(angle);
        nativePanAppliedSequence_[track].fetch_add(1U, std::memory_order_acq_rel);
        nativeTrackPans_[track].store(pan, std::memory_order_relaxed);
        nativePanAppliedRevision_[track].store(revision, std::memory_order_relaxed);
        nativePanAppliedSequence_[track].fetch_add(1U, std::memory_order_release);
    }
}

void NativeAudioCore::applyNativeDubModeCommands() noexcept {
    NativeDubModeCommand command{};
    while (nativeDubModeCommandQueue_.pop(command)) {
        if (command.trackIndex >= kNativeTrackCount) continue;
        auto& pending = pendingNativeDubModeCommands_[command.trackIndex];
        if (!pendingNativeDubModeCommandValid_[command.trackIndex] || command.revision >= pending.revision) {
            pending = command;
            pendingNativeDubModeCommandValid_[command.trackIndex] = true;
        }
    }

    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (!pendingNativeDubModeCommandValid_[track]) continue;
        const auto state = looperForTrack(track).state();
        if (recordStartPending_[track].load(std::memory_order_acquire) ||
            state == LooperState::Recording || state == LooperState::Overdubbing) continue;

        const auto& pending = pendingNativeDubModeCommands_[track];
        if (!looperForTrack(track).setDubMode(pending.mode)) continue;
        nativeTrackDubModes_[track].store(pending.mode, std::memory_order_release);
        nativeDubModeAppliedRevision_[track].store(pending.revision, std::memory_order_release);
        pendingNativeDubModeCommandValid_[track] = false;
    }
}

bool NativeAudioCore::setNativeBounceSettings(const NativeBounceSettings& settings, std::string& error,
    std::uint64_t* acceptedRevision) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing Bounce."; return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto state = static_cast<LooperState>(trackStates_[track].load(std::memory_order_acquire));
        if (recordStartPending_[track].load(std::memory_order_acquire) ||
            state == LooperState::Recording || state == LooperState::Overdubbing) {
            error = "Finish recording and overdubbing before changing Native Bounce."; return false;
        }
    }
    const auto currentSnapshot = nativeBounceRequestedSnapshot_.load(std::memory_order_relaxed);
    const auto revision = nativeBounceSnapshotRevision(currentSnapshot);
    if (revision >= kMaximumSafeProjectContentRevision) {
        error = "Native Bounce revision exhausted."; return false;
    }
    const auto requestedSnapshot = encodeNativeBounceSnapshot(settings, revision + 1U);
    nativeBounceRequestedSnapshot_.store(requestedSnapshot, std::memory_order_release);
    if (acceptedRevision != nullptr) *acceptedRevision = revision + 1U;
    if (!engineRunning_.load(std::memory_order_acquire)) {
        nativeBounceRuntime_ = settings;
        nativeBounceAppliedSnapshot_.store(requestedSnapshot, std::memory_order_release);
    }
    error.clear();
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setOutputEffectEnabled(NativeOutputEffect effect, bool enabled, std::string& error) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }

    if (!engineRunning_.load(std::memory_order_acquire)) {
        outputStage_->setEffectEnabled(effect, enabled, 0);
        switch (effect) {
        case NativeOutputEffect::LowPass:
            outputLowPassEnabled_.store(enabled, std::memory_order_release);
            break;
        case NativeOutputEffect::HighPass:
            outputHighPassEnabled_.store(enabled, std::memory_order_release);
            break;
        }
        advanceProjectRevision(projectContentRevision_);
    return true;
    }

    if (!outputStageCommandQueue_.push({effect, enabled})) {
        telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
        error = "Output DSP command queue is full.";
        return false;
    }
    switch (effect) {
    case NativeOutputEffect::LowPass:
        outputLowPassEnabled_.store(enabled, std::memory_order_release);
        break;
    case NativeOutputEffect::HighPass:
        outputHighPassEnabled_.store(enabled, std::memory_order_release);
        break;
    }
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::setNativeRhythmConfig(const NativeRhythmConfig& config, std::string& error,
    std::optional<std::uint64_t> expectedTempoRevision, std::optional<std::uint64_t> expectedConfigRevision, std::uint64_t intentHigh,
    std::uint64_t intentLow, std::uint64_t* acceptedTempoRevision) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (acceptedTempoRevision) *acceptedTempoRevision = 0U;
    if (firstTempoConfirmationPending_.load(std::memory_order_acquire)) {
        error = "Wait for first-take tempo confirmation before editing rhythm."; return false;
    }
    finalizeFirstTempoLocked();
    if (nativeRhythmConfigRevision_ >= kMaximumSafeProjectContentRevision ||
        (expectedTempoRevision && (!expectedConfigRevision || *expectedConfigRevision != nativeRhythmConfigRevision_ ||
          *expectedTempoRevision != nativeTempoRequestedRevision_ || (intentHigh == 0U && intentLow == 0U)))) {
        error = "Native rhythm tempo request generation changed or intent is invalid; no request was submitted."; return false;
    }
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for pending Memory/project transaction before editing settings."; return false;
    }
    if (hasActiveSynchronizedRecordingLocked()) {
        error = "Native Rhythm phase cannot change during a Native LOOP SYNC recording; finish it with measure STOP or PCM-preserving emergency STOP first.";
        return false;
    }

    if (!currentConfig_) {
        error = "Engine has not been configured yet.";
        return false;
    }
    const bool validVariation = config.variation == NativeRhythmVariation::A ||
        config.variation == NativeRhythmVariation::B ||
        config.variation == NativeRhythmVariation::C ||
        config.variation == NativeRhythmVariation::D;
    const bool validSection = config.section == NativeRhythmSection::Main ||
        config.section == NativeRhythmSection::Intro ||
        config.section == NativeRhythmSection::Ending ||
        config.section == NativeRhythmSection::Fill;
    const bool validQuantizeGrid = config.quantizeGrid == NativeRhythmQuantizeGrid::Sixteenth ||
        config.quantizeGrid == NativeRhythmQuantizeGrid::Eighth ||
        config.quantizeGrid == NativeRhythmQuantizeGrid::Quarter;
    if (!std::isfinite(config.bpm) || config.bpm < 40.0 || config.bpm > 300.0 ||
        config.kitIndex < 1U || config.kitIndex > 16U || !validVariation || !validSection ||
        !validQuantizeGrid || config.swingPercent < 50U || config.swingPercent > 75U || config.volume > 100U ||
        nativeRhythmPatternByIndex(config.patternIndex) == nullptr) {
        error = "Native rhythm requires BPM 40-300, kit 1-16, pattern 1-240, variation A-D, section main/intro/ending/fill, swing 50-75, quantize 1/16|1/8|1/4, and volume 0-100.";
        return false;
    }

    // Some effects expose both legacy and official tempo APIs. Preserve the
    // legacy rhythm sync while updating the additive official namespace.
    std::array<NativeCatalogFxCommand, (kNativeTrackCount + 2U) * NativeEffectBank::kSlotCount * 2U> tempoCommands{};
    std::size_t count = 0U;
    const auto collectTempoCommands = [&](const NativeEffectBank& bank, NativeCatalogFxPath path, std::uint8_t trackId) {
        for (std::size_t slotIndex = 0U; slotIndex < NativeEffectBank::kSlotCount; ++slotIndex) {
            const auto slot = static_cast<NativeEffectSlot>(slotIndex);
            const auto id = bank.effectId(slot);
            std::size_t officialCount = 0U;
            (void)nativeEffectOfficialParameters(id, officialCount);
            if (officialCount != 0U) {
                tempoCommands[count++] = {NativeCatalogFxCommand::Type::SetParameter, path, slot,
                    kOfficialTempoParameterIndex, static_cast<float>(config.bpm), trackId};
            }
            if (id != "beat_repeat" && id != "reverse_reverb" && id != "auto_riff") continue;
            const auto* descriptor = findNativeEffectDescriptor(id);
            if (descriptor == nullptr) return false;
            std::size_t parameter = 0U;
            while (parameter < descriptor->parameterCount && descriptor->parameters[parameter].id != "bpm") ++parameter;
            if (parameter >= descriptor->parameterCount || parameter > 255U) return false;
            tempoCommands[count++] = {NativeCatalogFxCommand::Type::SetParameter, path, slot,
                static_cast<std::uint8_t>(parameter), static_cast<float>(config.bpm), trackId};
        }
        return true;
    };
    bool valid = collectTempoCommands(nativeInputFxBank_, NativeCatalogFxPath::Input, 0U) &&
        collectTempoCommands(outputStage_->trackFxBank(), NativeCatalogFxPath::Track, 0U);
    for (std::size_t track = 0U; track < kNativeTrackCount && valid; ++track) {
        valid = collectTempoCommands(nativePerTrackFxBanks_[track], NativeCatalogFxPath::Track,
            static_cast<std::uint8_t>(track + 1U));
    }
    if (!valid) {
        error = "Native tempo-based FX descriptor is unavailable for tempo synchronization.";
        return false;
    }
    const bool tempoChanged = config.bpm != nativeRhythmConfig_.bpm;
    if (tempoChanged && nativeTempoRequestedRevision_ >= kMaximumSafeProjectContentRevision) {
        error = "Native tempo revision exhausted.";
        return false;
    }
    const auto tempoRevision = nativeTempoRequestedRevision_ + (tempoChanged ? 1U : 0U);
    if (engineRunning_.load(std::memory_order_acquire)) {
        if (nativeCatalogFxCommandQueue_.size() + count > 63U || nativeRhythmCommandQueue_.size() >= 15U) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            error = "Native catalog FX command queue is full while synchronizing tempo-based catalog FX.";
            return false;
        }
        (void)nativeRhythmCommandQueue_.push({config, tempoRevision});
        for (std::size_t index = 0U; index < count; ++index) (void)nativeCatalogFxCommandQueue_.push(tempoCommands[index]);
    } else {
        if (nativeRhythmEngine_.sampleRate() != 0U && !nativeRhythmEngine_.setConfig(config, callbackFrameCursor_)) {
            error = "Unable to apply the native rhythm configuration.";
            return false;
        }
        for (std::size_t index = 0U; index < count; ++index) {
            const auto& command = tempoCommands[index];
            auto& bank = command.path == NativeCatalogFxPath::Input ? nativeInputFxBank_
                : command.trackId == 0U ? outputStage_->trackFxBank() : nativePerTrackFxBanks_[command.trackId - 1U];
            if (!bank.setParameter(command.slot,
                command.parameterIndex == kOfficialTempoParameterIndex ? "official_bpm" :
                command.parameterIndex == kOfficialMeterParameterIndex ? "official_quarter_notes_per_measure" : "bpm",
                command.value, 0U)) {
                error = "Unable to synchronize Native catalog FX with rhythm BPM.";
                return false;
            }
        }
    }
    nativeTempoRequestedRevision_ = tempoRevision;
    ++nativeRhythmConfigRevision_;
    nativeRhythmConfigIntentHigh_ = expectedTempoRevision ? intentHigh : 0U;
    nativeRhythmConfigIntentLow_ = expectedTempoRevision ? intentLow : 0U;
    if (tempoChanged) {
        nativeTempoIntentHigh_ = expectedTempoRevision ? intentHigh : 0U;
        nativeTempoIntentLow_ = expectedTempoRevision ? intentLow : 0U;
    }
    if (acceptedTempoRevision) *acceptedTempoRevision = tempoRevision;
    nativeRhythmConfig_ = config;
    if (!engineRunning_.load(std::memory_order_acquire)) {
        nativeTempoAppliedBpmBits_.store(originalTempoBits(config.bpm), std::memory_order_release);
        nativeTempoAppliedRevision_.store(nativeTempoRequestedRevision_, std::memory_order_release);
        nativeTempoAppliedValid_.store(true, std::memory_order_release);
    }
    advanceProjectRevision(projectContentRevision_);
    return true;
}

bool NativeAudioCore::captureLoopSnapshot(
    std::vector<float>& samples,
    unsigned int& sampleRate,
    std::string& error
) {
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    samples.clear();
    sampleRate = 0U;

    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native project import generation before exporting a project snapshot.";
        return false;
    }
    for (std::size_t track = 0; track < kNativeTrackCount; ++track)
        if (nativePanRequestedRevision_[track].load(std::memory_order_acquire) != nativePanAppliedRevision_[track].load(std::memory_order_acquire)) { error = "Wait for Native PAN callback acknowledgement before snapshot."; return false; }

    if (!currentConfig_ || !engineRunning_.load(std::memory_order_acquire)) {
        error = "Native HQ WAV export requires a running audio engine.";
        return false;
    }

    const auto previousGeneration = loopSnapshotRequestGeneration_.load(std::memory_order_acquire);
    if (previousGeneration != 0U) {
        loopSnapshotReleaseGeneration_.store(previousGeneration, std::memory_order_relaxed);
        loopSnapshotReleaseAcknowledged_.store(false, std::memory_order_relaxed);
        loopSnapshotReleaseRequested_.store(true, std::memory_order_release);
        loopSnapshotRequested_.store(false, std::memory_order_release);
        const auto releaseDeadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1000);
        while (loopSnapshotReleasedGeneration_.load(std::memory_order_acquire) != previousGeneration) {
            if (std::chrono::steady_clock::now() >= releaseDeadline) {
                error = "Native HQ WAV export could not release the previous callback snapshot pin.";
                return false;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
    }

    loopSnapshotAcknowledged_.store(false, std::memory_order_relaxed);
    loopSnapshotEligible_.store(false, std::memory_order_relaxed);
    loopSnapshotState_.store(LooperState::Empty, std::memory_order_relaxed);
    loopSnapshotTrackIndex_.store(0U, std::memory_order_relaxed);
    const auto requestGeneration = loopSnapshotNextGeneration_.fetch_add(1U, std::memory_order_acq_rel) + 1U;
    loopSnapshotRequestGeneration_.store(requestGeneration, std::memory_order_relaxed);
    loopSnapshotCancelledGeneration_.store(0U, std::memory_order_relaxed);
    loopSnapshotRequested_.store(true, std::memory_order_release);

    constexpr auto snapshotTimeout = std::chrono::milliseconds(1000);
    const auto deadline = std::chrono::steady_clock::now() + snapshotTimeout;
    while (loopSnapshotAcknowledgedGeneration_.load(std::memory_order_acquire) != requestGeneration) {
        if (std::chrono::steady_clock::now() >= deadline) {
            loopSnapshotCancelledGeneration_.store(requestGeneration, std::memory_order_release);
            loopSnapshotRequested_.store(false, std::memory_order_release);
            error = "Native HQ WAV export could not synchronize with the audio callback.";
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    const auto snapshotState = loopSnapshotState_.load(std::memory_order_acquire);
    if (snapshotState == LooperState::Empty) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Native HQ WAV export requires a finalized, non-empty loop.";
        return false;
    }
    if (!loopSnapshotEligible_.load(std::memory_order_acquire)) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Stop recording or overdubbing before exporting a Native HQ WAV.";
        return false;
    }

    const auto frameCount64 = looper_.loopLengthSamples();
    if (frameCount64 == 0U || frameCount64 > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max())) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Native HQ WAV export requires a finalized, non-empty loop.";
        return false;
    }

    const auto frameCount = static_cast<std::size_t>(frameCount64);
    try {
        samples.resize(frameCount);
    } catch (const std::exception&) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        samples.clear();
        error = "Not enough memory to copy the Native loop for HQ WAV export.";
        return false;
    }

    std::size_t copiedFrames = 0U;
    if (!looper_.copyFinalizedLoopSnapshot(samples.data(), samples.size(), copiedFrames) ||
        copiedFrames != frameCount) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        samples.clear();
        error = "Native loop changed before its HQ WAV snapshot could be copied.";
        return false;
    }

    sampleRate = currentConfig_->sampleRate;
    loopSnapshotRequested_.store(false, std::memory_order_release);
    return true;
}

bool NativeAudioCore::captureTrackSnapshot(
    std::size_t trackIndex,
    std::vector<float>& interleavedStereo,
    unsigned int& sampleRate,
    std::string& error,
    std::size_t maximumFrameCount,
    std::uint64_t* contentRevision
) {
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    interleavedStereo.clear();
    sampleRate = 0U;
    if (contentRevision != nullptr) *contentRevision = 0U;
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native project import generation before exporting a project snapshot.";
        return false;
    }
    for (std::size_t track = 0; track < kNativeTrackCount; ++track)
        if (nativePanRequestedRevision_[track].load(std::memory_order_acquire) != nativePanAppliedRevision_[track].load(std::memory_order_acquire)) { error = "Wait for Native PAN callback acknowledgement before snapshot."; return false; }
    if (trackIndex >= kNativeTrackCount) {
        error = "Native track index must be between 0 and 4.";
        return false;
    }
    if (!currentConfig_ || !engineRunning_.load(std::memory_order_acquire)) {
        error = "Native track export requires a running audio engine.";
        return false;
    }

    // The previous callback pin may still be held even after its control-side
    // copy returned. A fresh release acknowledgement prevents a new request
    // for another track from reusing that old callback's track/state snapshot.
    const auto oldGeneration = loopSnapshotRequestGeneration_.load(std::memory_order_acquire);
    loopSnapshotReleaseGeneration_.store(oldGeneration, std::memory_order_relaxed);
    loopSnapshotReleaseAcknowledged_.store(false, std::memory_order_relaxed);
    loopSnapshotReleaseRequested_.store(true, std::memory_order_release);
    loopSnapshotRequested_.store(false, std::memory_order_release);
    constexpr auto releaseTimeout = std::chrono::milliseconds(1000);
    const auto releaseDeadline = std::chrono::steady_clock::now() + releaseTimeout;
    while (loopSnapshotReleasedGeneration_.load(std::memory_order_acquire) != oldGeneration) {
        if (std::chrono::steady_clock::now() >= releaseDeadline) {
            error = "Native track export could not release the previous callback snapshot pin.";
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    loopSnapshotTrackIndex_.store(trackIndex, std::memory_order_relaxed);
    const auto requestGeneration = loopSnapshotNextGeneration_.fetch_add(1U, std::memory_order_acq_rel) + 1U;
    loopSnapshotRequestGeneration_.store(requestGeneration, std::memory_order_relaxed);
    loopSnapshotCancelledGeneration_.store(0U, std::memory_order_relaxed);
    loopSnapshotAcknowledged_.store(false, std::memory_order_relaxed);
    loopSnapshotEligible_.store(false, std::memory_order_relaxed);
    loopSnapshotState_.store(LooperState::Empty, std::memory_order_relaxed);
    loopSnapshotRequested_.store(true, std::memory_order_release);
    constexpr auto snapshotTimeout = std::chrono::milliseconds(1000);
    const auto deadline = std::chrono::steady_clock::now() + snapshotTimeout;
    while (loopSnapshotAcknowledgedGeneration_.load(std::memory_order_acquire) != requestGeneration) {
        if (std::chrono::steady_clock::now() >= deadline) {
            loopSnapshotCancelledGeneration_.store(requestGeneration, std::memory_order_release);
            loopSnapshotRequested_.store(false, std::memory_order_release);
            error = "Native track export could not synchronize with the audio callback.";
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    const auto snapshotState = loopSnapshotState_.load(std::memory_order_acquire);
    if (snapshotState == LooperState::Empty) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Native track export requires a finalized, non-empty loop.";
        return false;
    }
    if (!loopSnapshotEligible_.load(std::memory_order_acquire)) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Stop recording or overdubbing before exporting a Native track.";
        return false;
    }
    const auto capturedRevision = loopSnapshotContentRevision_.load(std::memory_order_acquire);

    const auto& track = looperForTrack(trackIndex);
    const auto frameCount64 = track.loopLengthSamples();
    if (frameCount64 == 0U || frameCount64 > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max() / 2U)) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Native track export requires a finalized, non-empty loop.";
        return false;
    }
    const auto frameCount = static_cast<std::size_t>(frameCount64);
    if (frameCount > maximumFrameCount) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        error = "Native HQ WAV export exceeds its admitted memory budget; the loop was not changed.";
        return false;
    }
    try {
        interleavedStereo.resize(frameCount * 2U);
    } catch (const std::exception&) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        interleavedStereo.clear();
        error = "Not enough memory to copy the Native stereo track for export.";
        return false;
    }
    std::size_t copiedFrames = 0U;
    if (!track.copyFinalizedStereoLoopSnapshot(interleavedStereo.data(), frameCount, copiedFrames) || copiedFrames != frameCount) {
        loopSnapshotRequested_.store(false, std::memory_order_release);
        interleavedStereo.clear();
        error = "Native track changed before its stereo snapshot could be copied.";
        return false;
    }
    sampleRate = currentConfig_->sampleRate;
    if (contentRevision != nullptr) *contentRevision = capturedRevision;
    loopSnapshotRequested_.store(false, std::memory_order_release);
    return true;
}

bool NativeAudioCore::getTrackSnapshotMetadata(
    std::size_t trackIndex,
    std::size_t& frameCount,
    unsigned int& sampleRate,
    std::string& error,
    std::uint64_t* contentRevision,
    std::optional<double>* originalTempoBpm
) {
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    frameCount = 0U;
    sampleRate = 0U;
    if (contentRevision != nullptr) *contentRevision = 0U;
    if (originalTempoBpm != nullptr) originalTempoBpm->reset();
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle) {
        error = "Wait for the pending Native project import generation before exporting project metadata.";
        return false;
    }
    if (trackIndex >= kNativeTrackCount) {
        error = "Native track index must be between 0 and 4.";
        return false;
    }
    if (!currentConfig_ || !engineRunning_.load(std::memory_order_acquire)) {
        error = "Native track export requires a running audio engine.";
        return false;
    }

    const auto oldGeneration = loopSnapshotRequestGeneration_.load(std::memory_order_acquire);
    loopSnapshotReleaseGeneration_.store(oldGeneration, std::memory_order_relaxed);
    loopSnapshotReleaseAcknowledged_.store(false, std::memory_order_relaxed);
    loopSnapshotReleaseRequested_.store(true, std::memory_order_release);
    loopSnapshotRequested_.store(false, std::memory_order_release);
    constexpr auto releaseTimeout = std::chrono::milliseconds(1000);
    const auto releaseDeadline = std::chrono::steady_clock::now() + releaseTimeout;
    while (loopSnapshotReleasedGeneration_.load(std::memory_order_acquire) != oldGeneration) {
        if (std::chrono::steady_clock::now() >= releaseDeadline) {
            error = "Native track metadata could not release the previous callback snapshot pin.";
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    loopSnapshotTrackIndex_.store(trackIndex, std::memory_order_relaxed);
    const auto requestGeneration = loopSnapshotNextGeneration_.fetch_add(1U, std::memory_order_acq_rel) + 1U;
    loopSnapshotRequestGeneration_.store(requestGeneration, std::memory_order_relaxed);
    loopSnapshotCancelledGeneration_.store(0U, std::memory_order_relaxed);
    loopSnapshotAcknowledged_.store(false, std::memory_order_relaxed);
    loopSnapshotEligible_.store(false, std::memory_order_relaxed);
    loopSnapshotState_.store(LooperState::Empty, std::memory_order_relaxed);
    loopSnapshotRequested_.store(true, std::memory_order_release);
    const auto cancelSnapshot = [this]() {
        loopSnapshotRequested_.store(false, std::memory_order_release);
    };
    constexpr auto snapshotTimeout = std::chrono::milliseconds(1000);
    const auto deadline = std::chrono::steady_clock::now() + snapshotTimeout;
    while (loopSnapshotAcknowledgedGeneration_.load(std::memory_order_acquire) != requestGeneration) {
        if (std::chrono::steady_clock::now() >= deadline) {
            loopSnapshotCancelledGeneration_.store(requestGeneration, std::memory_order_release);
            cancelSnapshot();
            error = "Native track metadata could not synchronize with the audio callback.";
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    const auto snapshotState = loopSnapshotState_.load(std::memory_order_acquire);
    if (snapshotState == LooperState::Empty) {
        cancelSnapshot();
        error = "Native track export requires a finalized, non-empty loop.";
        return false;
    }
    if (!loopSnapshotEligible_.load(std::memory_order_acquire)) {
        cancelSnapshot();
        error = "Stop recording or overdubbing before exporting a Native track.";
        return false;
    }

    const auto frameCount64 = looperForTrack(trackIndex).loopLengthSamples();
    if (frameCount64 == 0U ||
        frameCount64 > static_cast<std::uint64_t>(std::numeric_limits<std::size_t>::max() / 2U)) {
        cancelSnapshot();
        error = "Native track export requires a finalized, non-empty loop.";
        return false;
    }
    frameCount = static_cast<std::size_t>(frameCount64);
    sampleRate = currentConfig_->sampleRate;
    if (contentRevision != nullptr) *contentRevision = loopSnapshotContentRevision_.load(std::memory_order_acquire);
    if (originalTempoBpm != nullptr) {
        *originalTempoBpm = originalTempoFromBits(loopSnapshotOriginalTempoBits_.load(std::memory_order_acquire));
    }
    cancelSnapshot();
    return true;
}

bool NativeAudioCore::beginProjectArchiveImport(
    DecodedProjectArchive&& archive,
    std::uint64_t encodedBytes,
    std::uint64_t expectedProjectContentRevision,
    std::uint64_t& generation,
    std::string& error,
    std::unique_ptr<NativeMemorySettings> memory
) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    std::lock_guard<std::mutex> snapshotLock(loopSnapshotMutex_);
    generation = 0U;
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Idle ||
        projectImportTransaction_) {
        error = "Another Native project import is pending; wait for its generation to finish.";
        return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto requested = nativeAutoRecArmRequested_[track].load(std::memory_order_acquire);
        const auto applied = nativeAutoRecArmApplied_[track].load(std::memory_order_acquire);
        const auto cancelled = nativeAutoRecCancelApplied_[track].load(std::memory_order_acquire);
        const auto triggered = nativeAutoRecTriggerApplied_[track].load(std::memory_order_acquire);
        if (nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire) != 0U ||
            (requested > applied && cancelled < requested) ||
            (requested != 0U && cancelled != requested && triggered != requested)) {
            error = "Cancel or resolve every Native AUTO REC arm before importing a Memory.";
            return false;
        }
    }
    if (nativeAutoRecRequestedRevision_.load(std::memory_order_acquire) !=
        nativeAutoRecAppliedRevision_.load(std::memory_order_acquire)) {
        error = "Wait for the pending AUTO REC settings callback acknowledgement before importing a Memory.";
        return false;
    }
    if (nativeAutoRecRequestedRevision_.load(std::memory_order_acquire) >= kMaximumSafeProjectContentRevision) {
        error = "AUTO REC settings revision exhausted; Memory import cannot publish a safe revision.";
        return false;
    }
    finalizeFirstTempoLocked();
    const auto currentProjectRevision = projectContentRevision_.load(std::memory_order_acquire);
    if (currentProjectRevision >= kMaximumSafeProjectContentRevision) {
        error = "Native project load was refused because the host project revision reached the safe JSON integer limit; restart the Native host before importing a project.";
        return false;
    }
    if (currentProjectRevision != expectedProjectContentRevision) {
        error = "Native project load was canceled because loop PCM or history changed while the archive was being read; all current tracks were preserved. Retry the load.";
        return false;
    }
    if (memory && ((memory->rc505SettingsIncluded && !rc505Valid(memory->rc505Settings)) ||
                   rc505Requested_.load(std::memory_order_acquire) >= kMaximumSafeProjectContentRevision)) {
        error = "Invalid or exhausted RC-505 settings revision in Memory import."; return false;
    }
    if ((archive.version != 1U && archive.version != 2U) || encodedBytes < kProjectArchiveHeaderBytes || encodedBytes > kProjectArchiveMaxBytes) {
        error = "Native project import archive version or encoded size is unsupported.";
        return false;
    }
    if (!currentConfig_ || !engineRunning_.load(std::memory_order_acquire)) {
        error = "Native project import requires a running audio engine so the five-track commit can be acknowledged at a callback boundary.";
        return false;
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (nativeScheduledLoopPending_[track].load(std::memory_order_acquire) ||
            pendingTrackStateCommands_[track].load(std::memory_order_acquire) != 0U) {
            error = "Wait for scheduled Native REC/STOP callback acknowledgement before importing a project.";
            return false;
        }
        if (nativePanRequestedRevision_[track].load(std::memory_order_acquire) != nativePanAppliedRevision_[track].load(std::memory_order_acquire)) { error = "Wait for pending Native PAN callback acknowledgement before importing a project."; return false; }
        if (nativeDubModeRequestedRevision_[track].load(std::memory_order_acquire) !=
            nativeDubModeAppliedRevision_[track].load(std::memory_order_acquire)) {
            error = "Wait for pending Native DUB MODE callback acknowledgement before importing a project.";
            return false;
        }
    }
    if (commandQueue_.size() != 0U || nativeDubModeCommandQueue_.size() != 0U || loopSnapshotRequested_.load(std::memory_order_acquire) ||
        loopSnapshotReleaseRequested_.load(std::memory_order_acquire) ||
        historyPinRequestGeneration_.load(std::memory_order_acquire) != 0U ||
        historyPinReleaseGeneration_.load(std::memory_order_acquire) !=
            historyPinReleasedGeneration_.load(std::memory_order_acquire)) {
        error = "Wait for pending Native track commands or snapshots to finish before importing a project.";
        return false;
    }

    const auto sampleRate = currentConfig_->sampleRate;
    const auto capacityFrames = looper_.capacityFrames();
    if (sampleRate == 0U || capacityFrames == 0U || looper_.channels() != 2U ||
        nativeLooperPreallocatedBytes_ == 0U) {
        error = "Native loop storage is not prepared for five stereo tracks.";
        return false;
    }

    std::uint64_t decodedPcmBytes = 0U;
    std::uint64_t describedPayloadBytes = 0U;
    for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
        const auto& track = archive.tracks[index];
        if (!track) continue;
        if ((archive.version == 1U && track->originalTempoBpm.has_value()) ||
            (track->originalTempoBpm.has_value() && (!std::isfinite(*track->originalTempoBpm) ||
             *track->originalTempoBpm < 40.0 || *track->originalTempoBpm > 300.0))) {
            error = "Native project import track original tempo is incompatible with its archive version or outside 40..300 BPM.";
            return false;
        }
        if (track->sampleRate != sampleRate || track->frameCount == 0U ||
            track->frameCount > capacityFrames || (track->channels != 1U && track->channels != 2U) ||
            track->frameCount > std::numeric_limits<std::uint64_t>::max() / track->channels ||
            track->frameCount * track->channels > std::numeric_limits<std::uint64_t>::max() / sizeof(float)) {
            error = "Native import requires every non-empty track to match the running sample rate, stereo storage capacity, and supported channel format; no resampling is performed.";
            return false;
        }
        const auto expectedSamples = track->frameCount * track->channels;
        if (expectedSamples != track->pcm.size()) {
            error = "Native project import PCM length does not match its validated track metadata.";
            return false;
        }
        const auto trackBytes = expectedSamples * sizeof(float);
        if (track->pcm.capacity() > std::numeric_limits<std::uint64_t>::max() / sizeof(float)) {
            error = "Native project import decoded PCM allocation estimate overflowed.";
            return false;
        }
        const auto trackAllocationBytes = static_cast<std::uint64_t>(track->pcm.capacity()) * sizeof(float);
        if (decodedPcmBytes > std::numeric_limits<std::uint64_t>::max() - trackAllocationBytes ||
            describedPayloadBytes > std::numeric_limits<std::uint64_t>::max() - trackBytes) {
            error = "Native project import PCM byte count overflowed.";
            return false;
        }
        decodedPcmBytes += trackAllocationBytes;
        describedPayloadBytes += trackBytes;
    }
    if (describedPayloadBytes != archive.payloadByteLength) {
        error = "Native project import payload length does not match its decoded tracks.";
        return false;
    }
    if (archive.transport.masterTrackId) {
        const auto masterIndex = static_cast<std::size_t>(*archive.transport.masterTrackId - 1U);
        if (masterIndex >= kNativeTrackCount || !archive.tracks[masterIndex] ||
            archive.tracks[masterIndex]->frameCount != archive.transport.masterLoopLengthSamples) {
            error = "Native project import master-loop metadata does not match the referenced PCM track.";
            return false;
        }
    } else if (archive.transport.masterLoopLengthSamples != 0U) {
        error = "Native project import has loop timing without a master track.";
        return false;
    }

    if (capacityFrames > std::numeric_limits<std::uint64_t>::max() / (2U * sizeof(float)) ||
        capacityFrames * 2U * sizeof(float) > std::numeric_limits<std::uint64_t>::max() / kNativeTrackCount) {
        error = "Native project import capacity estimate overflowed.";
        return false;
    }
    const std::uint64_t candidateStorageBytes =
        static_cast<std::uint64_t>(capacityFrames) * 2U * sizeof(float) * kNativeTrackCount;
    // Peak estimate includes the current primary stores, all five candidate
    // full-capacity stores, the received archive body, decoder-owned PCM,
    // retained undo PCM, and a fixed process/allocator margin. It is an
    // admission estimate rather than an operating-system RSS hard limit.
    // Semantic Memory stages 28 complete processors, a full post-stage and
    // both pitch paths. Reserve a conservative 1 GiB graph allowance in the
    // admission estimate in addition to the existing PCM/archive accounting.
    // All factories remain exception-safe if opaque allocator overhead exceeds
    // this estimate; the incumbent is retained on every preparation failure.
    std::uint64_t peakEstimate = (memory ? 1088ULL : 64ULL) * 1024ULL * 1024ULL;
    const std::array<std::uint64_t, 5U> peakParts{{
        nativeLooperPreallocatedBytes_, candidateStorageBytes, encodedBytes,
        decodedPcmBytes, historyRetainedBytes_.load(std::memory_order_acquire)
    }};
    for (const auto part : peakParts) {
        if (peakEstimate > std::numeric_limits<std::uint64_t>::max() - part) {
            error = "Native project import peak-memory estimate overflowed.";
            return false;
        }
        peakEstimate += part;
    }
    if (peakEstimate > kNativeProjectImportPeakBudgetBytes) {
        error = "Native project import exceeds the 3 GiB transaction peak estimate (current loops + full-capacity candidates + archive + decoded PCM + undo history). Reduce loop size or clear unavailable undo history before retrying.";
        return false;
    }

    std::unique_ptr<ProjectImportTransaction> transaction;
    try {
        transaction = std::make_unique<ProjectImportTransaction>();
    } catch (const std::bad_alloc&) {
        error = "Native project import could not allocate its transaction record; the current project was not changed.";
        return false;
    }
    if (memory) {
        transaction->autoRecEnabled = memory->autoRecIncluded ? memory->autoRecEnabled : false;
        transaction->autoRecSensitivity = memory->autoRecIncluded ? memory->autoRecSensitivity : 50U;
        const float db = -12.0f - static_cast<float>(transaction->autoRecSensitivity - 1U) * (48.0f / 99.0f);
        transaction->autoRecThresholdLinear = std::pow(10.0f, db / 20.0f);
    }
    if (memory) {
        if (nativeTrackFxApplyCommandQueue_.size() != 0U || nativeCatalogFxCommandQueue_.size() != 0U || nativeLoopTransportCommandQueue_.size() != 0U || nativeDubModeCommandQueue_.size() != 0U ||
            nativeRhythmCommandQueue_.size() != 0U || outputStageCommandQueue_.size() != 0U ||
            nativeReverbCommandQueue_.size() != 0U || nativeFractionalDelayCommandQueue_.size() != 0U ||
            nativeCompressorCommandQueue_.size() != 0U || nativeChorusCommandQueue_.size() != 0U ||
            nativePhaserCommandQueue_.size() != 0U || nativePitchCommandQueue_.size() != 0U) {
            error = "Wait for queued FX/rhythm/source settings before preparing Memory."; return false;
        }
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            const auto requested = nativeLoopTransportRequestedRevision_[track];
            const auto applied = nativeLoopTransportAppliedRevision_[track].load(std::memory_order_acquire);
            const auto fault = nativeLoopTransportFaultRevision_[track].load(std::memory_order_acquire);
            if (requested != applied || (requested != 0U && fault == requested)) {
                error = "Wait for all five Native loop transport settings to be callback-applied before preparing Memory.";
                return false;
            }
        }
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            const auto state = static_cast<LooperState>(trackStates_[track].load(std::memory_order_acquire));
            if (state != LooperState::Stopped && state != LooperState::Empty) {
                error = "Stop all five tracks before replacing Memory."; return false;
            }
        }
        // Candidate preparation never touches an incumbent processor. The same
        // objects retain the old graph after the callback swap, until its ACK.
        try {
            if (memory->recordActionIncluded && recordActionAppliedRevision_.load(std::memory_order_acquire) >= kMaximumSafeProjectContentRevision) {
                error = "Memory REC ACTION revision exhausted."; return false;
            }
            if (std::any_of(memory->mixerLevels.begin(), memory->mixerLevels.end(), [](unsigned int value) { return value > 200U; })) {
                error = "Memory mixer levels must be 0..200."; return false;
            }
            NativeRhythmEngine rhythmValidator;
            if (!rhythmValidator.prepare(sampleRate) || !rhythmValidator.setConfig(memory->rhythm, 0U) ||
                memory->rhythm.bpm != archive.bpm) {
                error = "Invalid Memory rhythm settings or mismatched tempo.";
                return false;
            }
            for (const auto& config : memory->loopTransports) {
                if (!LooperCore::validLoopTransportConfig(config)) {
                    error = "Invalid Memory loop transport settings.";
                    return false;
                }
            }
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if (memory->trackPans[track] < -50 || memory->trackPans[track] > 50 || nativePanRequestedRevision_[track].load(std::memory_order_acquire) >= kMaximumSafeProjectContentRevision) { error = "Invalid or exhausted Memory PAN."; return false; }
                const auto mode = memory->dubModes[track];
                if (mode != NativeDubMode::Overdub && mode != NativeDubMode::Replace1 && mode != NativeDubMode::Replace2) {
                    error = "Invalid Memory DUB MODE setting.";
                    return false;
                }
                if (nativeDubModeRequestedRevision_[track].load(std::memory_order_acquire) >= kMaximumSafeProjectContentRevision) {
                    error = "Native DUB MODE revision exhausted; Memory was not prepared.";
                    return false;
                }
            }
            for (std::size_t bankIndex = 0U; bankIndex < memory->banks.size(); ++bankIndex) {
                auto& candidate = transaction->candidateFxBanks[bankIndex];
                if (!candidate.prepare(sampleRate)) { error = "Unable to prepare Memory FX bank."; return false; }
                for (std::size_t slotIndex = 0U; slotIndex < NativeEffectBank::kSlotCount; ++slotIndex) {
                    const auto& saved = memory->banks[bankIndex][slotIndex];
                    const auto slot = static_cast<NativeEffectSlot>(slotIndex);
                    if (saved.effectId.empty()) {
                        if (!saved.parameters.empty()) { error = "Empty Memory FX slot has parameters."; return false; }
                        continue;
                    }
                    const bool sourceEffect = saved.effectId == "beat_shift" || saved.effectId == "vinyl_flick";
                    const bool trackOnly = sourceEffect || saved.effectId == "beat_repeat" || saved.effectId == "beat_scatter";
                    const bool official = std::any_of(saved.parameters.begin(), saved.parameters.end(), [](const auto& entry) {
                        return entry.first.compare(0U, 9U, "official_") == 0;
                    });
                    if ((sourceEffect && bankIndex >= 2U) || (trackOnly && official && (bankIndex == 0U || slotIndex != 0U))) {
                        error = "Memory FX source-aware routing is unsupported."; return false;
                    }
                    if (!candidate.setEffect(slot, saved.effectId)) { error = "Unknown or unpreparable Memory FX type."; return false; }
                    auto* processor = candidate.processor(slot);
                    processor->attachVocoderCarriers();
                    if (bankIndex == 1U && slotIndex == 0U) processor->attachSourceTransport();
                    if (!processor->setTempoBpm(static_cast<float>(archive.bpm)) ||
                        !processor->setQuarterNotesPerMeasure(static_cast<float>(archive.transport.timeSignatureNumerator) * 4.0f /
                            static_cast<float>(archive.transport.timeSignatureDenominator))) {
                        error = "Invalid Memory FX clock."; return false;
                    }
                    const auto variant = saved.parameters.find("official_variant");
                    if (variant != saved.parameters.end() && !candidate.setParameter(slot, variant->first, variant->second, 0U)) {
                        error = "Invalid Memory FX variant."; return false;
                    }
                    for (const auto& [key, value] : saved.parameters) {
                        if (key == "official_variant") continue;
                        if (!std::isfinite(value) || !candidate.setParameter(slot, key, value, 0U)) {
                            error = "Invalid Memory FX parameter: " + key; return false;
                        }
                    }
                    if (!candidate.setBypassed(slot, saved.bypassed, 0U)) { error = "Invalid Memory FX bypass."; return false; }
                }
            }
            if (deskFx_) {
                transaction->candidateRoutes = std::make_unique<DeskRouteFx>();
                auto& candidate = *transaction->candidateRoutes;
                candidate.configure(*currentConfig_->audioRoutes);
                const float quarterNotes = static_cast<float>(archive.transport.timeSignatureNumerator) * 4.0f /
                    static_cast<float>(archive.transport.timeSignatureDenominator);
                for (unsigned path = 0; path < 2; ++path)
                    if (!candidate.prepare(path, memory->banks[path], sampleRate, static_cast<float>(archive.bpm), quarterNotes)) {
                        error = "Unable to prepare Memory route effects."; return false;
                    }
            }
        } catch (const std::exception&) {
            error = "Unable to allocate complete Memory FX candidate; incumbent retained.";
            return false;
        }
        try {
            transaction->candidateOutputStage = std::make_unique<NativeOutputStage>();
            auto& output = *transaction->candidateOutputStage;
            if (!output.prepare(sampleRate) || !output.setReverbConfig(memory->reverb, 0U) ||
                !output.setFractionalDelayConfig(memory->delay, 0U) || !output.setCompressorConfig(memory->compressor, 0U) ||
                !output.setChorusConfig(memory->chorus, 0U) || !output.setPhaserConfig(memory->phaser, 0U)) {
                error = "Invalid Memory output DSP settings."; return false;
            }
            output.setLowPassEnabled(memory->lowPass, 0U);
            output.setHighPassEnabled(memory->highPass, 0U);
            output.trackFxBank().swapPrepared(transaction->candidateFxBanks[1U]);
            const auto& pitch = memory->pitch;
            if (pitch.trackId > kNativeTrackCount || !std::isfinite(pitch.semitones) || pitch.semitones < -12.0f || pitch.semitones > 12.0f ||
                (pitch.mode != NativePitchMode::LiveMonoKeepPitch && pitch.mode != NativePitchMode::LivePolyPhaseVocoder)) {
                error = "Invalid Memory pitch configuration."; return false;
            }
            transaction->candidatePitch = std::make_unique<NativePitchProcessor>();
            transaction->candidatePolyPitch = std::make_unique<NativePolyPitchProcessor>();
            if (!transaction->candidatePitch->prepare(sampleRate, 70.0f, 1200.0f) ||
                !transaction->candidatePolyPitch->prepare(sampleRate) ||
                !transaction->candidatePitch->setSemitones(pitch.semitones) ||
                !transaction->candidatePolyPitch->setSemitones(pitch.semitones)) {
                error = "Unable to prepare complete Memory pitch graph."; return false;
            }
        } catch (const std::exception&) {
            error = "Unable to allocate complete Memory output/pitch graph."; return false;
        }
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            if (nativeTrackFxApplyRequestedRevision_[track] >= kMaximumSafeProjectContentRevision) {
                error = "Memory FX gate revision is exhausted."; return false;
            }
            transaction->gateRevisions[track] = nativeTrackFxApplyRequestedRevision_[track] + 1U;
        }
        transaction->memory = std::move(memory);
    }
    const auto capacitySamples = capacityFrames * 2U;
    try {
        for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
            auto& destination = transaction->candidateStereoStorage[index];
            destination.assign(capacitySamples, 0.0f);
            const auto& source = archive.tracks[index];
            if (!source) {
                transaction->frameCounts[index] = 0U;
                transaction->candidateOriginalTempoBits[index] = 0U;
                continue;
            }
            transaction->candidateOriginalTempoBits[index] =
                originalTempoBits(archive.version >= 2U ? source->originalTempoBpm : std::nullopt);
            const auto frames = static_cast<std::size_t>(source->frameCount);
            transaction->frameCounts[index] = frames;
            if (source->channels == 2U) {
                std::copy(source->pcm.begin(), source->pcm.end(), destination.begin());
            } else {
                for (std::size_t frame = 0U; frame < frames; ++frame) {
                    destination[frame * 2U] = source->pcm[frame];
                    destination[(frame * 2U) + 1U] = source->pcm[frame];
                }
            }
        }
    } catch (const std::bad_alloc&) {
        error = "Native project import could not allocate all five candidate loop stores; the current project was not changed.";
        return false;
    } catch (const std::length_error&) {
        error = "Native project import candidate storage size is unsupported; the current project was not changed.";
        return false;
    }

    if (projectImportNextGeneration_ == std::numeric_limits<std::uint64_t>::max()) {
        error = "Native project import generation counter is exhausted.";
        return false;
    }
    transaction->generation = ++projectImportNextGeneration_;
    generation = transaction->generation;
    transaction->expectedProjectContentRevision = expectedProjectContentRevision;
    projectImportLastError_.clear();
    projectImportCancelledByCallback_.store(false, std::memory_order_release);
    projectImportTransaction_ = std::move(transaction);
    projectImportActiveGeneration_.store(generation, std::memory_order_relaxed);
    projectImportCommittedContentRevision_.store(0U, std::memory_order_relaxed);
    projectImportTransactionPointer_.store(projectImportTransaction_.get(), std::memory_order_release);
    projectImportState_.store(projectImportTransaction_->memory ? NativeProjectImportState::Prepared : NativeProjectImportState::Pending, std::memory_order_release);
    error.clear();
    return true;
}

bool NativeAudioCore::commitPreparedMemory(std::uint64_t generation, std::string& error) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (!projectImportTransaction_ || !projectImportTransaction_->memory ||
        projectImportActiveGeneration_.load(std::memory_order_acquire) != generation ||
        projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Prepared) {
        error = "Prepared Memory generation was not found."; return false;
    }
    if (projectContentRevision_.load(std::memory_order_acquire) != projectImportTransaction_->expectedProjectContentRevision) {
        error = "Memory changed before commit."; return false;
    }
    if (nativeBounceSnapshotRevision(nativeBounceRequestedSnapshot_.load(std::memory_order_acquire)) >= kMaximumSafeProjectContentRevision) {
        error = "Native Bounce revision exhausted; Memory was not committed."; return false;
    }
    projectImportState_.store(NativeProjectImportState::Pending, std::memory_order_release);
    error.clear(); return true;
}

void NativeAudioCore::finalizeProjectImportLocked() {
    const auto state = projectImportState_.load(std::memory_order_acquire);
    if (state != NativeProjectImportState::Committed && state != NativeProjectImportState::Cancelled) return;
    projectImportLastGeneration_ = projectImportActiveGeneration_.load(std::memory_order_acquire);
    projectImportLastState_ = state;
    projectImportLastContentRevision_ = state == NativeProjectImportState::Committed
        ? projectImportCommittedContentRevision_.load(std::memory_order_acquire) : 0U;
    if (state == NativeProjectImportState::Cancelled &&
        projectImportCancelledByCallback_.load(std::memory_order_acquire)) {
        projectImportLastError_ = "Native project import was rejected at the callback boundary because loop PCM/history changed after load preparation, a track entered record/overdub, or a loop-store invariant changed; all five prior tracks were preserved.";
    }
    if (state == NativeProjectImportState::Committed) {
        if (projectImportTransaction_->memory) {
            auto& memory = *projectImportTransaction_->memory;
            // The release ACK means the callback no longer reads incumbent
            // processors. Publish control maps here; no map/string work in DSP.
            for (std::size_t bank = 0U; bank < memory.banks.size(); ++bank) {
                for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
                    const auto variant = memory.banks[bank][slot].parameters.find("official_variant");
                    auto& variants = bank == 0U ? nativeInputOfficialVariants_ : bank == 1U ? nativeTrackOfficialVariants_ : nativePerTrackOfficialVariants_[bank - 2U];
                    variants[slot] = variant == memory.banks[bank][slot].parameters.end() ? 0U : static_cast<unsigned int>(variant->second);
                    nativeCatalogAuthoredParameters_[bank][slot].swap(memory.banks[bank][slot].parameters);
                }
            }
            if (memory.recordActionIncluded) {
                recordActionDubRequested_ = memory.recordActionDub;
                recordActionRequestedRevision_ = recordActionAppliedRevision_.load(std::memory_order_acquire);
            }
            if (memory.recordQuantizeIncluded) recordQuantizeMeasure_.store(memory.recordQuantizeMeasure, std::memory_order_release);
            const auto revision = rc505Requested_.load(std::memory_order_acquire) + 1U;
            auto& settings = rc505SettingsRing_[revision % rc505SettingsRing_.size()];
            settings = memory.rc505SettingsIncluded ? memory.rc505Settings : Rc505Settings{};
            for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
                if (!memory.rc505SettingsIncluded && memory.loopSyncIncluded && memory.loopSync[i]) {
                    settings.tracks[i].loopSync = 1;
                    settings.tracks[i].loopMode = 1;
                }
                nativeLoopSync_[i].store(settings.tracks[i].loopSync != 0, std::memory_order_release);
            }
            rc505Requested_.store(revision, std::memory_order_release);
            rc505Applied_.store(revision, std::memory_order_release);
            if (memory.rhythm.bpm != nativeRhythmConfig_.bpm &&
                nativeTempoRequestedRevision_ < kMaximumSafeProjectContentRevision) ++nativeTempoRequestedRevision_;
            if (memory.rhythm.bpm != nativeRhythmConfig_.bpm) {
                nativeTempoIntentHigh_ = 0U;
                nativeTempoIntentLow_ = 0U;
            }
            if (nativeRhythmConfigRevision_ < kMaximumSafeProjectContentRevision) ++nativeRhythmConfigRevision_;
            nativeRhythmConfigIntentHigh_ = 0U;
            nativeRhythmConfigIntentLow_ = 0U;
            nativeRhythmConfig_ = memory.rhythm;
            nativeMemoryLoopTransportSettings_ = memory.loopTransports;
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if (nativeLoopTransportRequestedRevision_[track] < kMaximumSafeProjectContentRevision) {
                    ++nativeLoopTransportRequestedRevision_[track];
                }
                nativeLoopTransportRuntimeRevision_[track] = nativeLoopTransportRequestedRevision_[track];
                nativeLoopTransportAppliedRevision_[track].store(nativeLoopTransportRuntimeRevision_[track], std::memory_order_release);
                nativeLoopTransportFaultRevision_[track].store(0U, std::memory_order_release);
            }
            nativeMemoryDubModeSettings_ = memory.dubModes;
            nativeMemoryTrackPans_ = memory.trackPans;
            const auto bounceRevision = nativeBounceSnapshotRevision(nativeBounceRequestedSnapshot_.load(std::memory_order_relaxed)) + 1U;
            nativeBounceRequestedSnapshot_.store(encodeNativeBounceSnapshot(memory.bounce, bounceRevision), std::memory_order_release);
            nativeReverbConfig_ = memory.reverb;
            nativeFractionalDelayConfig_ = memory.delay;
            nativeCompressorConfig_ = memory.compressor;
            nativeChorusConfig_ = memory.chorus;
            nativePhaserConfig_ = memory.phaser;
            nativeAutoPanConfig_ = memory.autoPan;
            nativePitchConfig_ = memory.pitch;
            nativeTrackFxApplyRequested_ = memory.trackFxApply;
            nativeTrackFxApplyRequestedRevision_ = projectImportTransaction_->gateRevisions;
        }
        // History arrays stay allocated until the callback has acknowledged
        // its full-bank swap. Reclaim them now, on this control thread only.
        for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
            historyRecords_[index] = {};
            invalidateTrackMarkLocked(index);
            markEligibleAfterOverdub_[index].store(false, std::memory_order_release);
            markCandidateBytes_[index].store(0U, std::memory_order_release);
            recordingHistoryPending_[index] = false;
            overdubSnapshotReady_[index].store(false, std::memory_order_release);
            overdubSnapshotFrames_[index].store(0U, std::memory_order_release);
            historyCanUndo_[index].store(false, std::memory_order_release);
            historyCanRedo_[index].store(false, std::memory_order_release);
            historyPcmActive_[index].store(false, std::memory_order_release);
            historyFailure_[index].store(NativeHistoryFailure::None, std::memory_order_release);
            pendingOverdubBefore_[index] = {};
        }
        reclaimInactiveHistoryPcmLocked();
    }
    projectImportHistory_[projectImportLastGeneration_] = NativeProjectImportStatus{
        true, projectImportLastGeneration_, projectImportLastState_, projectImportLastError_, projectImportLastContentRevision_};
    projectImportTransactionPointer_.store(nullptr, std::memory_order_release);
    projectImportTransaction_.reset();
    projectImportActiveGeneration_.store(0U, std::memory_order_release);
    projectImportState_.store(NativeProjectImportState::Idle, std::memory_order_release);
    projectImportCancelledByCallback_.store(false, std::memory_order_release);
}

NativeProjectImportStatus NativeAudioCore::getProjectArchiveImportStatus(std::uint64_t generation) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    const auto activeGeneration = projectImportActiveGeneration_.load(std::memory_order_acquire);
    auto state = projectImportState_.load(std::memory_order_acquire);
    if (activeGeneration == generation &&
        (state == NativeProjectImportState::Committed || state == NativeProjectImportState::Cancelled)) {
        finalizeProjectImportLocked();
        state = projectImportLastState_;
        const auto remembered = projectImportHistory_.find(generation);
        if (remembered != projectImportHistory_.end()) return remembered->second;
        return {true, generation, state, projectImportLastError_, projectImportLastContentRevision_};
    }
    if (activeGeneration == generation &&
        (state == NativeProjectImportState::Prepared || state == NativeProjectImportState::Pending || state == NativeProjectImportState::Claimed)) {
        return {true, generation, state, {}};
    }
    if (projectImportLastGeneration_ == generation) {
        return {true, generation, projectImportLastState_, projectImportLastError_, projectImportLastContentRevision_};
    }
    const auto remembered = projectImportHistory_.find(generation);
    if (remembered != projectImportHistory_.end()) return remembered->second;
    return {};
}

bool NativeAudioCore::cancelProjectArchiveImport(
    std::uint64_t generation,
    NativeProjectImportStatus& status,
    std::string& error
) {
    std::lock_guard<std::mutex> producerLock(commandProducerMutex_);
    std::lock_guard<std::mutex> controlLock(controlMutex_);
    if (projectImportActiveGeneration_.load(std::memory_order_acquire) != generation ||
        !projectImportTransaction_) {
        status = projectImportLastGeneration_ == generation
            ? NativeProjectImportStatus{true, generation, projectImportLastState_, projectImportLastError_}
            : NativeProjectImportStatus{};
        error = !status.found ? "Native project import generation was not found."
            : status.state == NativeProjectImportState::Cancelled ? std::string{}
            : "Native project import is no longer pending and cannot be cancelled.";
        return status.found && status.state == NativeProjectImportState::Cancelled;
    }
    auto expected = projectImportState_.load(std::memory_order_acquire);
    if ((expected == NativeProjectImportState::Prepared || expected == NativeProjectImportState::Pending) && projectImportState_.compare_exchange_strong(
            expected, NativeProjectImportState::Cancelled, std::memory_order_acq_rel)) {
        error.clear();
        projectImportLastError_ = "Native project import was cancelled before the audio callback claimed it; existing project state was preserved.";
        finalizeProjectImportLocked();
        status = {true, generation, NativeProjectImportState::Cancelled, projectImportLastError_};
        return true;
    }
    status = {true, generation, expected, {}};
    if (expected == NativeProjectImportState::Claimed) {
        error = "The audio callback already claimed this import generation; it cannot be cancelled or freed until the callback reports completion.";
        return false;
    }
    error = "Native project import is no longer pending.";
    return false;
}

DeviceCatalog NativeAudioCore::buildCatalog() const {
    DeviceCatalog catalog;
    catalog.bufferOptions = {64, 128, 256, 512, 1024};

    for (const auto api : compiledApis()) {
        const auto backend = api == RtAudio::WINDOWS_ASIO ? Backend::Asio : Backend::Wasapi;
        const auto backendKey = backendToString(backend);

        try {
            RtAudio audio(api);
            const auto ids = audio.getDeviceIds();
            const auto defaultInputId = audio.getDefaultInputDevice();
            const auto defaultOutputId = audio.getDefaultOutputDevice();

            catalog.backends.push_back(backendKey);

            for (const auto deviceId : ids) {
                const auto info = audio.getDeviceInfo(deviceId);
                DeviceDescriptor descriptor;
                descriptor.id = makeDeviceId(backendKey, deviceId);
                descriptor.name = info.name;
                descriptor.sampleRates = info.sampleRates;
                descriptor.maxInputChannels = info.inputChannels;
                descriptor.maxOutputChannels = info.outputChannels;

                if (info.inputChannels > 0) {
                    descriptor.isDefault = deviceId == defaultInputId;
                    catalog.inputsByBackend[backendKey].push_back(descriptor);
                    if (descriptor.isDefault) {
                        catalog.defaultInputIdByBackend[backendKey] = descriptor.id;
                    }
                }

                if (info.outputChannels > 0) {
                    descriptor.isDefault = deviceId == defaultOutputId;
                    catalog.outputsByBackend[backendKey].push_back(descriptor);
                    if (descriptor.isDefault) {
                        catalog.defaultOutputIdByBackend[backendKey] = descriptor.id;
                    }
                }
            }
        } catch (...) {
        }
    }

    return catalog;
}

std::vector<RtAudio::Api> NativeAudioCore::compiledApis() const {
    std::vector<RtAudio::Api> apis{RtAudio::WINDOWS_WASAPI};
#ifdef RTAUDIO_API_ASIO
    apis.push_back(RtAudio::WINDOWS_ASIO);
#endif
    return apis;
}

bool NativeAudioCore::ensureAudioInstanceLocked(std::unique_ptr<RtAudio>& instance, Backend backend, std::string& error) {
    const auto desiredApi = toRtAudioApi(backend);
    if (!instance || instance->getCurrentApi() != desiredApi) {
        instance = std::make_unique<RtAudio>(desiredApi);
    }
    if (!instance) {
        error = "Failed to create RtAudio instance.";
        return false;
    }
    return true;
}

bool NativeAudioCore::prepareDeskFx(const std::vector<DeskAudioRoute>& routes, DeskRouteFx& graph) {
    graph.configure(routes);
    const auto* pattern = nativeRhythmPatternByIndex(nativeRhythmConfig_.patternIndex);
    const auto quarters = pattern ? static_cast<float>(pattern->meterNumerator) * 4.0f /
        static_cast<float>(pattern->meterDenominator) : 4.0f;
    for (unsigned path = 0; path < 2; ++path) {
        const auto& bank = path ? outputStage_->trackFxBank() : nativeInputFxBank_;
        NativeSharedFxBankSlots slots;
        for (std::size_t i = 0; i < slots.size(); ++i) {
            auto& slot = slots[i];
            slot.effectId = bank.effectId(static_cast<NativeEffectSlot>(i));
            slot.parameters = nativeCatalogAuthoredParameters_[path][i];
            slot.bypassed = path ? nativeCatalogSlotBypassed_[i] : nativeInputCatalogSlotBypassed_[i];
        }
        if (!graph.prepare(path, slots, currentConfig_->sampleRate, static_cast<float>(nativeRhythmConfig_.bpm), quarters))
            return false;
    }
    return true;
}

bool NativeAudioCore::validateConfigLocked(EngineConfig& config, std::string& error) const {
    if (config.audioRoutes) {
        if (config.sampleRate < 8000U || config.sampleRate > LooperCore::kMaximumSampleRate ||
            config.bufferFrames > kMaxCallbackFrames || config.audioRoutes->size() > 32U) {
            error = "Invalid audio route format or count."; return false;
        }
        std::string asio;
        std::vector<std::string> ports;
        for (const auto& r : *config.audioRoutes) {
            unsigned id = 0U;
            if (r.portId.empty() || std::find(ports.begin(), ports.end(), r.portId) != ports.end() ||
                (r.backend != "ASIO" && r.backend != "WASAPI") ||
                !parseDeviceId(r.deviceId, id) || makeDeviceId(r.backend, id) != r.deviceId ||
                r.channel < 1U || r.channel > 1024U || (r.channelCount != 1U && r.channelCount != 2U) ||
                !std::isfinite(r.gain) || r.gain < 0.0f || r.gain > 2.0f ||
                r.sides == 0U || r.sides > 3U || r.tracks > 31U) {
                error = "Invalid audio route for port " + r.portId; return false;
            }
            ports.push_back(r.portId);
            if (r.connected && r.backend == "ASIO") {
                if (!asio.empty() && asio != r.deviceId) {
                    error = "ASIO routes must share one driver. Additional WASAPI devices are supported."; return false;
                }
                asio = r.deviceId;
            }
        }
        return true;
    }
    const auto backendKey = backendToString(config.backend);
    const auto inputsIt = deviceCatalog_.inputsByBackend.find(backendKey);
    const auto outputBackend = config.outputBackend.value_or(config.backend);
    const auto outputBackendKey = backendToString(outputBackend);
    const auto outputsIt = deviceCatalog_.outputsByBackend.find(outputBackendKey);

    if (inputsIt == deviceCatalog_.inputsByBackend.end() || inputsIt->second.empty()) {
        error = backendKey + " has no available input devices.";
        return false;
    }
    if (outputsIt == deviceCatalog_.outputsByBackend.end() || outputsIt->second.empty()) {
        error = outputBackendKey + " has no available output devices.";
        return false;
    }

    if (config.inputDeviceId.empty()) {
        const auto defaultInput = deviceCatalog_.defaultInputIdByBackend.find(backendKey);
        config.inputDeviceId = defaultInput != deviceCatalog_.defaultInputIdByBackend.end()
            ? defaultInput->second
            : inputsIt->second.front().id;
    }
    if (config.outputDeviceId.empty()) {
        const auto defaultOutput = deviceCatalog_.defaultOutputIdByBackend.find(outputBackendKey);
        config.outputDeviceId = defaultOutput != deviceCatalog_.defaultOutputIdByBackend.end()
            ? defaultOutput->second
            : outputsIt->second.front().id;
    }

    const auto* inputDevice = findDeviceLocked(inputsIt->second, config.inputDeviceId);
    const auto* outputDevice = findDeviceLocked(outputsIt->second, config.outputDeviceId);
    if (!inputDevice) {
        error = "Input device not found for backend " + backendKey + ".";
        return false;
    }
    if (!outputDevice) {
        error = "Output device not found for backend " + outputBackendKey + ".";
        return false;
    }

    if ((!config.inputDeviceName.empty() && config.inputDeviceName != inputDevice->name) ||
        (!config.outputDeviceName.empty() && config.outputDeviceName != outputDevice->name)) {
        error = "An audio device changed since it was selected. Refresh devices and select it again.";
        return false;
    }
    if (config.backend == Backend::Asio && outputBackend == Backend::Asio &&
        config.inputDeviceId != config.outputDeviceId) {
        error = "ASIO input and output must use the same driver.";
        return false;
    }
    const auto validChannels = [](unsigned int first, unsigned int count, unsigned int available) {
        return first > 0U && first <= available && (count == 1U || count == 2U) &&
            count <= available - first + 1U;
    };
    if (config.inputChannelCount == 0U) config.inputChannelCount = std::min(2U, inputDevice->maxInputChannels);
    if (config.outputChannelCount == 0U) config.outputChannelCount = std::min(2U, outputDevice->maxOutputChannels);
    if (!validChannels(config.inputChannel, config.inputChannelCount, inputDevice->maxInputChannels) ||
        !validChannels(config.outputChannel, config.outputChannelCount, outputDevice->maxOutputChannels)) {
        error = "The selected channel is outside the input or output device's available range.";
        return false;
    }

    const auto inputHasRate = std::find(inputDevice->sampleRates.begin(), inputDevice->sampleRates.end(), config.sampleRate) != inputDevice->sampleRates.end();
    const auto outputHasRate = std::find(outputDevice->sampleRates.begin(), outputDevice->sampleRates.end(), config.sampleRate) != outputDevice->sampleRates.end();
    if (!inputHasRate || !outputHasRate) {
        std::ostringstream message;
        message << "Requested sample rate " << config.sampleRate << " is not supported by both selected devices.";
        error = message.str();
        return false;
    }

    if (config.sampleRate == 0U || config.sampleRate > LooperCore::kMaximumSampleRate) {
        error = "sampleRate must be in the supported 1–192000 Hz loop-storage range.";
        return false;
    }

    if (config.bufferFrames > kMaxCallbackFrames) {
        error = "Requested buffer is larger than the Native callback limit.";
        return false;
    }

    return true;
}

bool NativeAudioCore::openStreamLocked(std::string& error) {
    if (!currentConfig_) {
        error = "Engine has not been configured.";
        return false;
    }

    closeStreamLocked();

    unsigned int inputDeviceId = 0;
    unsigned int outputDeviceId = 0;
    if (!currentConfig_->audioRoutes && (!parseDeviceId(currentConfig_->inputDeviceId, inputDeviceId) ||
        !parseDeviceId(currentConfig_->outputDeviceId, outputDeviceId))) {
        error = "Invalid device id.";
        return false;
    }

    const auto outputBackend = currentConfig_->outputBackend.value_or(currentConfig_->backend);
    const bool split = currentConfig_->backend != Backend::Asio || outputBackend != Backend::Asio;
    inputChannels_ = currentConfig_->inputChannelCount;
    deviceOutputChannels_ = currentConfig_->outputChannelCount;

    RtAudio::StreamParameters inputParams{};
    inputParams.deviceId = inputDeviceId;
    inputParams.nChannels = inputChannels_;
    inputParams.firstChannel = currentConfig_->inputChannel - 1U;

    RtAudio::StreamParameters outputParams{};
    outputParams.deviceId = outputDeviceId;
    outputParams.nChannels = deviceOutputChannels_;
    outputParams.firstChannel = currentConfig_->outputChannel - 1U;

    unsigned int bufferFrames = currentConfig_->bufferFrames;
    const auto requestedFramesFor = [bufferFrames](Backend backend) {
        return bufferFrames == 0U && backend == Backend::Wasapi ? 128U : bufferFrames;
    };
    RtAudio::StreamOptions options;
    options.flags = RTAUDIO_SCHEDULE_REALTIME | RTAUDIO_MINIMIZE_LATENCY;

    if (!prepareLoopStorageLocked(currentConfig_->sampleRate, currentConfig_->nativeLooperStorageBudgetBytes, error)) return false;
    looper_.applyCommand({CommandType::SetMonitoring, currentConfig_->monitoringEnabled});
    if (!panelProcessor_.prepare(currentConfig_->sampleRate)) {
        error = "Panel DSP preparation failed.";
        return false;
    }
    if (!outputStage_->prepare(currentConfig_->sampleRate)) {
        error = "Unable to prepare the native output DSP stage for the configured sample rate.";
        return false;
    }
    if (!nativeInputFxBank_.prepare(currentConfig_->sampleRate)) {
        error = "Unable to prepare the Native input FX bank for the configured sample rate.";
        return false;
    }
    // Only the two physical A-D banks need a playable default. Prepare it
    // before callbacks start, never replacing an existing processor or preset.
    for (const auto path : {NativeCatalogFxPath::Input, NativeCatalogFxPath::Track}) {
        const auto& bank = path == NativeCatalogFxPath::Input ? nativeInputFxBank_ : outputStage_->trackFxBank();
        for (std::size_t i = 0; i < NativeEffectBank::kSlotCount; ++i) {
            const auto slot = static_cast<NativeEffectSlot>(i);
            if (!bank.effectId(slot).empty()) continue;
            if (!configureNativeCatalogSlotLocked(slot, "filter.lpf", {{"official_cutoff", 50.0f}},
                                                   true, error, path, 0U, true)) return false;
        }
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (!nativePerTrackFxBanks_[track].prepare(currentConfig_->sampleRate)) {
            error = "Unable to prepare Native per-track FX bank " + std::to_string(track + 1U) + ".";
            return false;
        }
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            if (auto* processor = nativePerTrackFxBanks_[track].processor(static_cast<NativeEffectSlot>(slot))) {
                processor->setBypassed(nativePerTrackSlotBypassed_[track][slot]);
                nativePerTrackFxPublished_[track][slot].appliedBypassed.store(processor->isBypassed(), std::memory_order_release);
                nativePerTrackFxPublished_[track][slot].processingFaulted.store(false, std::memory_order_release);
            }
        }
    }
    outputStage_->setLowPassEnabled(outputLowPassEnabled_.load(std::memory_order_acquire));
    outputStage_->setHighPassEnabled(outputHighPassEnabled_.load(std::memory_order_acquire));
    if (!nativeRhythmEngine_.prepare(currentConfig_->sampleRate) ||
        !nativeRhythmEngine_.setConfig(nativeRhythmConfig_, 0)) {
        error = "Unable to prepare the native clean-room rhythm stage for the configured sample rate.";
        return false;
    }
    nativeTempoAppliedBpmBits_.store(originalTempoBits(nativeRhythmConfig_.bpm), std::memory_order_release);
    nativeTempoAppliedRevision_.store(nativeTempoRequestedRevision_, std::memory_order_release);
    nativeTempoAppliedValid_.store(true, std::memory_order_release);
    if (!outputStage_->setReverbConfig(nativeReverbConfig_)) {
        error = "Unable to prepare the native FDN16 reverb configuration.";
        return false;
    }
    if (!outputStage_->setFractionalDelayConfig(nativeFractionalDelayConfig_)) {
        error = "Unable to prepare the Native fractional-delay configuration.";
        return false;
    }
    if (!outputStage_->setCompressorConfig(nativeCompressorConfig_)) {
        error = "Unable to prepare the Native peak-compressor configuration.";
        return false;
    }
    if (!outputStage_->setChorusConfig(nativeChorusConfig_)) {
        error = "Unable to prepare the Native stereo-chorus configuration.";
        return false;
    }
    if (!outputStage_->setPhaserConfig(nativePhaserConfig_)) {
        error = "Unable to prepare the Native allpass-sweep phaser configuration.";
        return false;
    }
    resetRuntimeStateLocked();

    if (currentConfig_->audioRoutes) {
        inputChannels_ = deviceOutputChannels_ = 2U;
        callbackExecutionState_.store(0U, std::memory_order_release);
        try {
            deskStreams_ = std::make_unique<NativeRouteStreams>();
            deskMatrix_ = &deskStreams_->matrix;
            deskFx_ = std::make_unique<DeskRouteFx>();
            if (!prepareDeskFx(*currentConfig_->audioRoutes, *deskFx_)) {
                error = "Unable to prepare Native route effects.";
                closeStreamLocked();
                return false;
            }
            if (!deskStreams_->start(*currentConfig_, &NativeAudioCore::audioCallback, this, error)) {
                closeStreamLocked(); return false;
            }
            inputBufferFrames_ = outputBufferFrames_ = deskStreams_->quantum();
            if (deskStreams_->hasHardware()) markHardwareStreamOpened();
        } catch (const std::exception& e) {
            error = e.what(); closeStreamLocked(); return false;
        }
        engineRunning_.store(true, std::memory_order_release);
        return true;
    }
    if (split) {
        if (!ensureAudioInstanceLocked(audio_, outputBackend, error) ||
            !ensureAudioInstanceLocked(captureAudio_, currentConfig_->backend, error)) {
            return false;
        }

        unsigned int outputBufferFrames = requestedFramesFor(outputBackend);
        const auto openOutputResult = audio_->openStream(
            &outputParams,
            nullptr,
            RTAUDIO_FLOAT32,
            currentConfig_->sampleRate,
            &outputBufferFrames,
            &NativeAudioCore::outputAudioCallback,
            this,
            &options
        );
        if (openOutputResult != RTAUDIO_NO_ERROR) {
            error = audio_->getErrorText();
            closeStreamLocked();
            return false;
        }
        if (outputBufferFrames > kMaxCallbackFrames) {
            error = "Output buffer is larger than the native MVP callback limit.";
            closeStreamLocked();
            return false;
        }

        unsigned int inputBufferFrames = requestedFramesFor(currentConfig_->backend);
        const auto openInputResult = captureAudio_->openStream(
            nullptr,
            &inputParams,
            RTAUDIO_FLOAT32,
            currentConfig_->sampleRate,
            &inputBufferFrames,
            &NativeAudioCore::inputAudioCallback,
            this,
            &options
        );
        if (openInputResult != RTAUDIO_NO_ERROR) {
            error = captureAudio_->getErrorText();
            closeStreamLocked();
            return false;
        }
        if (inputBufferFrames > kMaxCallbackFrames) {
            error = "Input buffer is larger than the native MVP callback limit.";
            closeStreamLocked();
            return false;
        }
        inputBufferFrames_ = inputBufferFrames;
        outputBufferFrames_ = outputBufferFrames;

        callbackExecutionState_.store(0U, std::memory_order_release);
        markHardwareStreamOpened();
        const auto priorRenderCallbacks = telemetryCallbacksByKind_[2].load(std::memory_order_relaxed);
        const auto startOutputResult = audio_->startStream();
        if (startOutputResult != RTAUDIO_NO_ERROR) {
            error = audio_->getErrorText();
            closeStreamLocked();
            return false;
        }

        // RtAudio starts WASAPI asynchronously. Wait for actual render
        // service before advancing the looper or filling the split FIFO.
        // A cold WASAPI endpoint can take over two seconds to wake. Bound
        // this device-only phase separately from the live callback check.
        const auto renderStartup = outputBackend == Backend::Wasapi
            ? std::chrono::milliseconds(3500) : std::chrono::milliseconds(500);
        const auto renderDeadline = std::chrono::steady_clock::now() + renderStartup;
        while (telemetryCallbacksByKind_[2].load(std::memory_order_relaxed) == priorRenderCallbacks) {
            if (!audio_->isStreamRunning() || std::chrono::steady_clock::now() >= renderDeadline) {
                error = "Native output did not deliver a callback: " + currentConfig_->outputDeviceName;
                if (!audio_->isStreamRunning() && !audio_->getErrorText().empty()) {
                    error += " (" + audio_->getErrorText() + ")";
                }
                closeStreamLocked();
                return false;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }

        markHardwareStreamOpened();
        const auto startInputResult = captureAudio_->startStream();
        if (startInputResult != RTAUDIO_NO_ERROR) {
            error = captureAudio_->getErrorText();
            closeStreamLocked();
            return false;
        }

    } else {
        if (!ensureAudioInstanceLocked(audio_, currentConfig_->backend, error)) {
            return false;
        }

        const auto openResult = audio_->openStream(
            &outputParams,
            &inputParams,
            RTAUDIO_FLOAT32,
            currentConfig_->sampleRate,
            &bufferFrames,
            &NativeAudioCore::audioCallback,
            this,
            &options
        );
        if (openResult != RTAUDIO_NO_ERROR) {
            error = audio_->getErrorText();
            closeStreamLocked();
            return false;
        }
        if (bufferFrames > kMaxCallbackFrames) {
            error = "Duplex buffer is larger than the native MVP callback limit.";
            closeStreamLocked();
            return false;
        }

        inputBufferFrames_ = bufferFrames;
        outputBufferFrames_ = bufferFrames;
        callbackExecutionState_.store(0U, std::memory_order_release);
        markHardwareStreamOpened();
        const auto startResult = audio_->startStream();
        if (startResult != RTAUDIO_NO_ERROR) {
            error = audio_->getErrorText();
            closeStreamLocked();
            return false;
        }
    }

    constexpr auto callbackStartTimeout = std::chrono::milliseconds(500);
    constexpr auto callbackPollStep = std::chrono::milliseconds(20);
    const auto callbacksStarted = [&] {
        return callbackTicks_.load(std::memory_order_acquire) > 0 &&
            (!split || renderPrimed_.load(std::memory_order_acquire));
    };
    for (auto waited = std::chrono::milliseconds(0); !callbacksStarted() && waited < callbackStartTimeout;
         waited += callbackPollStep) {
        std::this_thread::sleep_for(callbackPollStep);
    }
    if (!callbacksStarted()) {
        error = "The selected input and output opened, but did not deliver audio callbacks.";
        closeStreamLocked();
        updateLastErrorLocked(error);
        return false;
    }

    engineRunning_.store(true, std::memory_order_release);
    lastError_.clear();
    return true;
}

void NativeAudioCore::closeStreamLocked() noexcept {
    callbackExecutionState_.fetch_or(kCallbackGateClosed, std::memory_order_acq_rel);
    deskStreams_.reset();
    deskMatrix_ = nullptr;
    deskFx_.reset();
    const auto closeDevice = [](RtAudio* stream) noexcept {
        if (!stream) return;
        // RtAudio's ASIO stop and abort both wait indefinitely for drain
        // callbacks. A device that has stopped calling back can never signal
        // that event. ASIO close stops the driver directly without the drain.
        if (stream->getCurrentApi() != RtAudio::WINDOWS_ASIO && stream->isStreamRunning()) stream->stopStream();
        if (stream->isStreamOpen()) stream->closeStream();
    };
    closeDevice(captureAudio_.get());
    closeDevice(audio_.get());
    // RtAudio stop/close waits on the backend thread; this explicit count also
    // fences callback bodies across APIs before callback-owned state is reset.
    while ((callbackExecutionState_.load(std::memory_order_acquire) & kCallbackGateCountMask) != 0U) {
        std::this_thread::yield();
    }
    // The stream is closed and no callback can still access the SPSC queues
    // or callback-owned scheduler state. A callback already in flight may
    // have consumed and acknowledged a command while close was waiting.
    captureAudio_.reset();
    audio_.reset();
    inputBufferFrames_ = 0U;
    outputBufferFrames_ = 0U;
    outputQueue_.clear();
    commandQueue_.clear();
    hardwareStreamOpened_.store(false,std::memory_order_release);
    engineRunning_.store(false, std::memory_order_release);
    nativeLoopFrameScheduler_.cancelAllStopped();
    firstTempoConfirmationPending_.store(false, std::memory_order_release);
    finalizeFirstTempoLocked();
    midiCommands_.clear();
    midiRunning_.store(false, std::memory_order_release);
    midiRhythmOverride_.store(-1, std::memory_order_release);
    rc505Rate_ = 0U;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        cancelRc505Command(track);
        rc505PendingFrame_[track].store(0U, std::memory_order_release);
        rc505NextStartFrame_[track].store(0U, std::memory_order_release);
    }
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        nativeScheduledLoopPending_[track].store(false, std::memory_order_release);
        nativeScheduledLoopRevision_[track].store(0U, std::memory_order_release);
        recordStartPending_[track].store(false, std::memory_order_release);
        pendingTrackStateCommands_[track].store(0U, std::memory_order_release);
    }
    for (auto& status : nativeVocoderCarrierStatuses_) status.store(NativeVocoderCarrierStatus::NotRequested, std::memory_order_release);
    outputStageCommandQueue_.clear();
    nativeReverbCommandQueue_.clear();
    nativeFractionalDelayCommandQueue_.clear();
    nativeCompressorCommandQueue_.clear();
    nativeChorusCommandQueue_.clear();
    nativePhaserCommandQueue_.clear();
    applyNativeCatalogFxCommands();
    nativeCatalogFxCommandQueue_.clear();
    NativeTrackFxApplyCommand interruptedFxApply;
    while (nativeTrackFxApplyCommandQueue_.pop(interruptedFxApply)) {
        if (interruptedFxApply.trackIndex < kNativeTrackCount) {
            nativeTrackFxApplyFaultRevision_[interruptedFxApply.trackIndex].store(
                interruptedFxApply.revision, std::memory_order_release);
        }
    }
    nativePitchCommandQueue_.clear();
    nativeRhythmCommandQueue_.clear();
}

void NativeAudioCore::resetRuntimeStateLocked() noexcept {
    recordActionDubApplied_.store(recordActionDubRequested_, std::memory_order_release);
    recordActionAppliedRevision_.store(recordActionRequestedRevision_, std::memory_order_release);
    telemetryRuntimeResetCount_.fetch_add(1U,std::memory_order_relaxed);
    for (auto& status : nativeVocoderCarrierStatuses_) status.store(NativeVocoderCarrierStatus::NotRequested, std::memory_order_release);
    commandQueue_.clear();
    for (auto& pending : pendingTrackStateCommands_) pending.store(0U, std::memory_order_release);
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const auto generation = nativeAutoRecArmGeneration_[track].exchange(0U, std::memory_order_acq_rel);
        if (generation != 0U) nativeAutoRecCancelApplied_[track].store(generation, std::memory_order_release);
        recordStartPending_[track].store(false, std::memory_order_release);
        if (recordFinishApplied_[track].load(std::memory_order_acquire) != recordFinishRequested_[track]) recordFinishCancelled_[track] = recordFinishRequested_[track];
        if (recordingMirrorReserved_[track].load(std::memory_order_acquire) && looperForTrack(track).state() != LooperState::Recording) {
            looperForTrack(track).setRecordingMirror(nullptr, 0U);
            recordingMirrorReserved_[track].store(false, std::memory_order_release);
        }
    }
    reclaimInactiveHistoryPcmLocked();
    outputStageCommandQueue_.clear();
    nativeReverbCommandQueue_.clear();
    nativeFractionalDelayCommandQueue_.clear();
    nativeCompressorCommandQueue_.clear();
    nativeChorusCommandQueue_.clear();
    nativePhaserCommandQueue_.clear();
    nativeCatalogFxCommandQueue_.clear();
    nativeTrackFxApplyCommandQueue_.clear();
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        nativeTrackFxApplyRuntime_[track] = nativeTrackFxApplyApplied_[track].load(std::memory_order_acquire);
        nativeTrackFxApplyRuntimeRevision_[track] = nativeTrackFxApplyAppliedRevision_[track].load(std::memory_order_acquire);
        const auto requestedRevision = nativeTrackFxApplyRequestedRevision_[track];
        const auto appliedRevision = nativeTrackFxApplyAppliedRevision_[track].load(std::memory_order_acquire);
        if (requestedRevision > appliedRevision && !nativeTrackFxApplyCommandQueue_.push({
                static_cast<std::uint8_t>(track), nativeTrackFxApplyRequested_[track], requestedRevision})) {
            telemetryControlQueueReject_.fetch_add(1U,std::memory_order_relaxed);
            nativeTrackFxApplyFaultRevision_[track].store(requestedRevision, std::memory_order_release);
        }
    }
    nativePitchCommandQueue_.clear();
    nativeRhythmCommandQueue_.clear();
    outputQueue_.clear();
    nativePitchProcessor_->reset();
    nativePolyPitchProcessor_->reset();
    (void)nativePitchProcessor_->setSemitones(nativePitchConfig_.semitones);
    (void)nativePolyPitchProcessor_->setSemitones(nativePitchConfig_.semitones);
    nativePitchRuntimeEnabled_ = nativePitchConfig_.enabled;
    nativePitchRuntimeTrackId_ = nativePitchConfig_.trackId;
    nativePitchRuntimeMode_ = nativePitchConfig_.mode;
    nativePitchRuntimeReverse_ = nativePitchConfig_.reversePlayback;
    nativePitchActive_.store(false, std::memory_order_release);
    nativePitchVoiced_.store(false, std::memory_order_release);
    nativePitchFrequencyHz_.store(0.0f, std::memory_order_release);
    nativePitchConfidence_.store(0.0f, std::memory_order_release);
    nativePitchFallbackReason_.store(NativePitchFallbackReason::NotRequested, std::memory_order_release);
    rc505Rate_ = 0U;
    callbackFrameCursor_ = 0;
    publishedCallbackFrameCursor_.store(0U, std::memory_order_release);
    publishNativeRhythmPhase(0U, false);
    loopSnapshotRequested_.store(false, std::memory_order_release);
    loopSnapshotAcknowledged_.store(false, std::memory_order_release);
    loopSnapshotReleaseRequested_.store(false, std::memory_order_release);
    loopSnapshotReleaseAcknowledged_.store(true, std::memory_order_release);
    loopSnapshotEligible_.store(false, std::memory_order_release);
    loopSnapshotState_.store(LooperState::Empty, std::memory_order_release);
    loopSnapshotPinned_ = false;
    looperState_.store(static_cast<int>(LooperState::Empty), std::memory_order_release);
    loopProgress_.store(0.0f, std::memory_order_release);
    for (auto& pair : mixerPeaks_) for (auto& peak : pair) peak.store(0.0f, std::memory_order_relaxed);
    inputPeak_.store(0.0f, std::memory_order_release);
    outputPeak_.store(0.0f, std::memory_order_release);
    xrunsOrDropouts_.store(0, std::memory_order_release);
    callbackTicks_.store(0, std::memory_order_release);
    renderPrimed_.store(false, std::memory_order_release);
}

void NativeAudioCore::applyOutputStageCommands() noexcept {
    NativeOutputEffectCommand command;
    while (outputStageCommandQueue_.pop(command)) {
        outputStage_->setEffectEnabled(command.effect, command.enabled);
    }
}

void NativeAudioCore::applyNativeReverbCommands() noexcept {
    NativeReverbCommand command;
    while (nativeReverbCommandQueue_.pop(command)) {
        (void)outputStage_->setReverbConfig(command.config);
    }
}

void NativeAudioCore::applyNativeFractionalDelayCommands() noexcept {
    NativeFractionalDelayCommand command;
    while (nativeFractionalDelayCommandQueue_.pop(command)) {
        (void)outputStage_->setFractionalDelayConfig(command.config);
    }
}

void NativeAudioCore::applyNativeCompressorCommands() noexcept {
    NativeCompressorCommand command;
    while (nativeCompressorCommandQueue_.pop(command)) {
        (void)outputStage_->setCompressorConfig(command.config);
    }
}

void NativeAudioCore::applyNativeChorusCommands() noexcept {
    NativeChorusCommand command;
    while (nativeChorusCommandQueue_.pop(command)) {
        (void)outputStage_->setChorusConfig(command.config);
    }
}

void NativeAudioCore::applyNativePhaserCommands() noexcept {
    NativePhaserCommand command;
    while (nativePhaserCommandQueue_.pop(command)) {
        (void)outputStage_->setPhaserConfig(command.config);
    }
}

void NativeAudioCore::applyNativeCatalogFxCommands() noexcept {
    NativeCatalogFxCommand command;
    while (nativeCatalogFxCommandQueue_.pop(command)) {
        if (command.trackId > kNativeTrackCount ||
            (command.path != NativeCatalogFxPath::Input && command.path != NativeCatalogFxPath::Track) ||
            (command.path == NativeCatalogFxPath::Input && command.trackId != 0U)) {
            nativeCatalogControlFaultCount_.fetch_add(1U, std::memory_order_relaxed);
            continue;
        }
        auto& bank = command.path == NativeCatalogFxPath::Input ? nativeInputFxBank_
            : command.trackId == 0U ? outputStage_->trackFxBank() : nativePerTrackFxBanks_[command.trackId - 1U];
        if (static_cast<std::size_t>(command.slot) >= NativeEffectBank::kSlotCount) continue;
        auto& published = command.trackId != 0U
            ? nativePerTrackFxPublished_[command.trackId - 1U][static_cast<std::size_t>(command.slot)]
            : nativeSharedFxPublished_[command.path == NativeCatalogFxPath::Input ? 0U : 1U][static_cast<std::size_t>(command.slot)];
        auto* processor = bank.processor(command.slot);
        bool applied = processor != nullptr;
        if (processor != nullptr && command.type == NativeCatalogFxCommand::Type::SetBypassed) {
            processor->setBypassed(command.value >= 0.5f);
            if (deskFx_ && command.trackId == 0) deskFx_->visit(command.path == NativeCatalogFxPath::Input ? 0U : 1U,
                [&](NativeEffectBank& copy) { applied &= copy.setBypassed(command.slot, command.value >= 0.5f); });
            published.appliedBypassed.store(processor->isBypassed(), std::memory_order_release);
            if (published.controlFaultRevision.load(std::memory_order_relaxed) != command.revision) {
                published.appliedRevision.store(command.revision, std::memory_order_release);
            }
        } else if (processor != nullptr && command.type == NativeCatalogFxCommand::Type::SetParameter) {
            const auto* descriptor = findNativeEffectDescriptor(processor->stableId());
            const auto set = [&](std::string_view id) {
                bool ok = processor->setParameter(id, command.value);
                if (deskFx_ && command.trackId == 0) deskFx_->visit(command.path == NativeCatalogFxPath::Input ? 0U : 1U,
                    [&](NativeEffectBank& copy) { ok &= copy.setParameter(command.slot, id, command.value); });
                return ok;
            };
            if (command.parameterIndex == kLegacyFilterQParameterIndex) {
                applied = descriptor != nullptr && findNativeEffectLegacyParameter(processor->stableId(), "q") != nullptr &&
                    set("q");
            } else if (command.parameterIndex == kOfficialTempoParameterIndex) {
                applied = set("official_bpm");
            } else if (command.parameterIndex == kOfficialMeterParameterIndex) {
                applied = set("official_quarter_notes_per_measure");
            } else {
                std::size_t officialCount = 0U;
                const auto* officialParameters = nativeEffectOfficialParameters(processor->stableId(), officialCount);
                if (descriptor != nullptr && command.parameterIndex < descriptor->parameterCount) {
                    applied = set(descriptor->parameters[command.parameterIndex].id);
                } else if (descriptor != nullptr && command.parameterIndex - descriptor->parameterCount < officialCount) {
                    applied = set(officialParameters[command.parameterIndex - descriptor->parameterCount].id);
                } else applied = false;
            }
        } else {
            applied = false;
        }
        if (!applied) {
            nativeCatalogControlFaultCount_.fetch_add(1U, std::memory_order_relaxed);
            published.controlFaultRevision.store(command.revision, std::memory_order_release);
        }
    }
}

void NativeAudioCore::applyNativeSharedFxBankAtCallback() noexcept {
    if (nativePendingSharedFxBank_.load(std::memory_order_relaxed) == nullptr) return;
    auto* change = nativePendingSharedFxBank_.exchange(nullptr, std::memory_order_acq_rel);
    if (change == nullptr) return;
    const auto index = change->path == NativeCatalogFxPath::Input ? 0U : 1U;
    auto& bank = index == 0U ? nativeInputFxBank_ : outputStage_->trackFxBank();
    bank.swapPreparedSlots(change->candidate, change->changed);
    if (change->candidateRoutes) deskFx_->swapSlots(index, *change->candidateRoutes, change->changed);
    for (std::size_t slot = 0; slot < change->changed.size(); ++slot) {
        if (change->changed[slot]) nativeSharedFxPublished_[index][slot].processingFaulted.store(false, std::memory_order_relaxed);
    }
    // The old processors remain owned by the control-side candidate.
    change->applied.store(true, std::memory_order_release);
}

void NativeAudioCore::applyNativeTrackFxApplyCommands() noexcept {
    NativeTrackFxApplyCommand command;
    while (nativeTrackFxApplyCommandQueue_.pop(command)) {
        if (command.trackIndex >= kNativeTrackCount || command.revision == 0U) {
            if (command.trackIndex < kNativeTrackCount) {
                nativeTrackFxApplyFaultRevision_[command.trackIndex].store(command.revision, std::memory_order_release);
            }
            continue;
        }
        const bool changed = nativeTrackFxApplyRuntime_[command.trackIndex] != command.enabled;
        nativeTrackFxApplyRuntime_[command.trackIndex] = command.enabled;
        if (changed) nativeTrackFxApplySemanticRevision_[command.trackIndex].fetch_add(1U, std::memory_order_acq_rel);
        nativeTrackFxApplyRuntimeRevision_[command.trackIndex] = command.revision;
        nativeTrackFxApplyFaultRevision_[command.trackIndex].store(0U, std::memory_order_release);
    }
}

namespace {

void synchronizeOscVocSlotClocks(NativeEffectBank& bank, std::uint64_t frame) noexcept {
    for (std::size_t index = 0U; index < NativeEffectBank::kSlotCount; ++index) {
        auto* processor = dynamic_cast<NativeOscVocProcessor*>(
            bank.processor(static_cast<NativeEffectSlot>(index)));
        if (processor != nullptr && processor->currentFrame() < frame) {
            (void)processor->synchronizeFrame(frame);
        }
    }
}

void synchronizeHrmAutoSlotClocks(NativeEffectBank& bank, std::uint64_t frame) noexcept {
    for (std::size_t index = 0U; index < NativeEffectBank::kSlotCount; ++index) {
        auto* processor = dynamic_cast<NativeHrmAutoProcessor*>(
            bank.processor(static_cast<NativeEffectSlot>(index)));
        if (processor != nullptr && processor->currentFrame() < frame) {
            (void)processor->synchronizeFrame(frame);
        }
    }
}

} // namespace

void NativeAudioCore::publishSharedCatalogProcessingFaults(std::size_t bankIndex, bool bufferAvailable) noexcept {
    const auto& bank = bankIndex == 0U ? nativeInputFxBank_ : outputStage_->trackFxBank();
    for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
        const auto* processor = bank.processor(static_cast<NativeEffectSlot>(slot));
        const bool faulted = processor != nullptr &&
            (!bufferAvailable || processor->sampleRate() == 0U || processor->processingFaulted());
        nativeSharedFxPublished_[bankIndex][slot].processingFaulted.store(faulted, std::memory_order_release);
    }
}

const float* NativeAudioCore::processInputFxForCallback(
    const float* inputInterleaved,
    unsigned int frames,
    unsigned int* processedChannelsOut
) noexcept {
    if (processedChannelsOut != nullptr) *processedChannelsOut = inputChannels_;
    if (inputInterleaved == nullptr || !nativeInputFxBank_.hasEffects() ||
        inputChannels_ == 0U || inputChannels_ > 2U || frames > kMaxCallbackFrames) {
        publishSharedCatalogProcessingFaults(0U);
        return inputInterleaved;
    }
    bool monoStereoRoute = false;
    if (inputChannels_ == 1U) {
        for (std::size_t slotIndex = 0U; slotIndex < NativeEffectBank::kSlotCount; ++slotIndex) {
            const auto slot = static_cast<NativeEffectSlot>(slotIndex);
            // Keep a mono source stereo through the whole serial bank whenever
            // MANUAL PAN or any explicitly opted-in official effect is present.
            // Official spatial parameters need two channels even for mono input.
            // Tempo-only broadcasts and legacy processors keep their old route;
            // bypass ramps retain stereo shape until the processor is removed.
            const auto* processor = nativeInputFxBank_.processor(slot);
            monoStereoRoute = monoStereoRoute || nativeInputFxBank_.effectId(slot) == "manual_pan" ||
                (processor != nullptr && processor->officialParametersActive());
        }
    }
    const unsigned int processedChannels = monoStereoRoute ? 2U : inputChannels_;
    if (monoStereoRoute) {
        for (unsigned int frame = 0U; frame < frames; ++frame) {
            const float sample = inputInterleaved[frame];
            nativeInputFxScratch_[static_cast<std::size_t>(frame) * 2U] = sample;
            nativeInputFxScratch_[static_cast<std::size_t>(frame) * 2U + 1U] = sample;
        }
    } else {
        const std::size_t sampleCount = static_cast<std::size_t>(frames) * inputChannels_;
        std::copy_n(inputInterleaved, sampleCount, nativeInputFxScratch_.data());
    }
    nativeInputFxBank_.processInPlaceNoPeak(nativeInputFxScratch_.data(), frames, processedChannels);
    publishSharedCatalogProcessingFaults(0U);
    if (processedChannelsOut != nullptr) *processedChannelsOut = processedChannels;
    return nativeInputFxScratch_.data();
}

void NativeAudioCore::applyNativeRhythmCommands() noexcept {
    NativeRhythmCommand command;
    while (nativeRhythmCommandQueue_.pop(command)) {
        auto live = command.config;
        const double external = midiTempo_.load(std::memory_order_acquire);
        if (external > 0.0) live.bpm = external;
        // Explicit Memory tempo edits establish a fresh integer-frame epoch
        // for legacy /rhythm-schedule. Incoming clock updates use the separate
        // phase-preserving path in applyMidiAtCallback.
        if (external > 0.0 && nativeRhythmEngine_.config().bpm != live.bpm)
            (void)nativeRhythmEngine_.setTempoPreservingPhase(live.bpm, callbackFrameCursor_);
        const auto epoch = nativeRhythmEngine_.phaseEpoch();
        if (nativeRhythmEngine_.setConfig(live, callbackFrameCursor_)) {
            if (live.enabled && epoch != nativeRhythmEngine_.phaseEpoch()) rc505RhythmEnabled_ = false;
            midiRhythmOverride_.store(-1, std::memory_order_release);
            nativeTempoAppliedBpmBits_.store(originalTempoBits(command.config.bpm), std::memory_order_release);
            nativeTempoAppliedRevision_.store(command.tempoRevision, std::memory_order_release);
            nativeTempoAppliedValid_.store(true, std::memory_order_release);
        }
    }
}

void NativeAudioCore::publishNativeRhythmPhase(std::uint64_t sampleFrame, bool allowAvailable) noexcept {
    auto phase = nativeRhythmEngine_.phaseSnapshotAt(sampleFrame);
    phase.available = phase.available && allowAvailable;
    auto sequence = nativeRhythmPhaseSnapshotSequence_.load(std::memory_order_relaxed);
    if (sequence > std::numeric_limits<std::uint64_t>::max() - 2U) sequence = 0U;
    // Pair this release fence with the reader's acquire fence: seeing any new
    // payload then also orders the odd marker before the reader's second seq load.
    nativeRhythmPhaseSnapshotSequence_.store(sequence + 1U, std::memory_order_relaxed);
    std::atomic_thread_fence(std::memory_order_release);
    const bool priorAvailable = nativeRhythmPhaseAvailable_.load(std::memory_order_relaxed);
    if (priorAvailable != phase.available) {
        nativeRhythmPhaseAvailabilityGeneration_.fetch_add(1U, std::memory_order_relaxed);
    }
    nativeRhythmPhaseAvailable_.store(phase.available, std::memory_order_relaxed);
    nativeRhythmPhaseEpoch_.store(phase.epoch, std::memory_order_relaxed);
    nativeRhythmPhaseSampleFrame_.store(phase.sampleFrame, std::memory_order_relaxed);
    nativeRhythmPhaseOriginFrame_.store(phase.originFrame, std::memory_order_relaxed);
    nativeRhythmPhaseMeasureOrdinal_.store(phase.measureOrdinal, std::memory_order_relaxed);
    nativeRhythmPhaseMeasureStartFrame_.store(phase.measureStartFrame, std::memory_order_relaxed);
    nativeRhythmPhaseNextMeasureFrame_.store(phase.nextMeasureFrame, std::memory_order_relaxed);
    nativeRhythmPhaseMeterNumerator_.store(phase.meterNumerator, std::memory_order_relaxed);
    nativeRhythmPhaseMeterDenominator_.store(phase.meterDenominator, std::memory_order_relaxed);
    nativeRhythmPhaseSnapshotSequence_.store(sequence + 2U, std::memory_order_release);
}

NativeRhythmPhaseSnapshot NativeAudioCore::readNativeRhythmPhase(bool& stable,
        std::uint64_t& snapshotRevision) const noexcept {
    stable = false;
    snapshotRevision = 0U;
    NativeRhythmPhaseSnapshot phase{};
    // A bounded seqlock read keeps UI/status readers from waiting on the audio
    // callback. If it races repeated callback publications, report unavailable.
    for (unsigned int attempt = 0U; attempt < 4U; ++attempt) {
        const auto before = nativeRhythmPhaseSnapshotSequence_.load(std::memory_order_acquire);
        if ((before & 1U) != 0U) continue;
        phase.available = nativeRhythmPhaseAvailable_.load(std::memory_order_relaxed);
        phase.epoch = nativeRhythmPhaseEpoch_.load(std::memory_order_relaxed);
        phase.sampleFrame = nativeRhythmPhaseSampleFrame_.load(std::memory_order_relaxed);
        phase.originFrame = nativeRhythmPhaseOriginFrame_.load(std::memory_order_relaxed);
        phase.measureOrdinal = nativeRhythmPhaseMeasureOrdinal_.load(std::memory_order_relaxed);
        phase.measureStartFrame = nativeRhythmPhaseMeasureStartFrame_.load(std::memory_order_relaxed);
        phase.nextMeasureFrame = nativeRhythmPhaseNextMeasureFrame_.load(std::memory_order_relaxed);
        phase.meterNumerator = nativeRhythmPhaseMeterNumerator_.load(std::memory_order_relaxed);
        phase.meterDenominator = nativeRhythmPhaseMeterDenominator_.load(std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_acquire);
        // If a payload read observed this writer's relaxed stores, this acquire
        // fence synchronizes with its release fence and makes the odd sequence
        // visible to the following sequence load.
        const auto after = nativeRhythmPhaseSnapshotSequence_.load(std::memory_order_relaxed);
        if (before == after && (after & 1U) == 0U) {
            stable = true;
            snapshotRevision = after / 2U;
            return phase;
        }
    }
    phase.available = false;
    return phase;
}

void NativeAudioCore::applyNativePitchCommands() noexcept {
    NativePitchCommand command;
    while (nativePitchCommandQueue_.pop(command)) {
        if (command.resetProcessor) {
            nativePitchProcessor_->reset();
            nativePolyPitchProcessor_->reset();
        }
        (void)nativePitchProcessor_->setSemitones(command.config.semitones);
        (void)nativePolyPitchProcessor_->setSemitones(command.config.semitones);
        nativePitchRuntimeEnabled_ = command.config.enabled;
        nativePitchRuntimeTrackId_ = command.config.trackId;
        nativePitchRuntimeMode_ = command.config.mode;
        nativePitchRuntimeReverse_ = command.config.reversePlayback;
    }
}

void NativeAudioCore::applyNativeLoopTransportCommands() noexcept {
    NativeLoopTransportCommand command;
    std::array<std::uint32_t, kNativeTrackCount> appliedCommands{};
    while (nativeLoopTransportCommandQueue_.pop(command)) {
        if (command.trackIndex >= kNativeTrackCount) continue;
        ++appliedCommands[command.trackIndex];
        auto& looper = looperForTrack(command.trackIndex);
        if (!looper.setLoopTransportConfig(command.config)) {
            nativeLoopTransportFaultRevision_[command.trackIndex].store(command.revision, std::memory_order_release);
            continue;
        }
        nativeBaseLoopTransportConfigs_[command.trackIndex] = command.config;
        nativeLoopTransportRuntimeRevision_[command.trackIndex] = command.revision;
        nativeLoopTransportAppliedRevision_[command.trackIndex].store(command.revision, std::memory_order_release);
        nativeLoopTransportAppliedOneShot_[command.trackIndex].store(command.config.oneShot, std::memory_order_release);
        nativeLoopTransportAppliedReverse_[command.trackIndex].store(command.config.reverse, std::memory_order_release);
        nativeLoopTransportFaultRevision_[command.trackIndex].store(0U, std::memory_order_release);
    }
    applyOfficialSourceTransports();
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        if (appliedCommands[track] != 0U) {
            nativeLoopTransportPendingCommands_[track].fetch_sub(appliedCommands[track], std::memory_order_acq_rel);
        }
    }
}

void NativeAudioCore::prepareVocoderCarriers(unsigned int frames) noexcept {
    std::array<bool, kNativeTrackCount> requested{};
    const auto visitProcessors = [&](auto visit) {
        const auto visitBank = [&](NativeEffectBank& bank) {
            for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
                if (auto* processor = bank.processor(static_cast<NativeEffectSlot>(slot))) visit(*processor);
            }
        };
        visitBank(nativeInputFxBank_); visitBank(outputStage_->trackFxBank());
        for (auto& bank : nativePerTrackFxBanks_) visitBank(bank);
        if (deskFx_) for (unsigned path = 0; path < 2; ++path) deskFx_->visit(path, visitBank);
    };
    visitProcessors([&](NativeEffectProcessor& processor) {
        const auto track = processor.vocoderCarrierTrack();
        if (track >= 1U && track <= kNativeTrackCount) requested[track - 1U] = true;
    });
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        auto status = NativeVocoderCarrierStatus::NotRequested;
        if (requested[track]) {
            const auto& source = looperForTrack(track);
            const bool pitchConflict = (nativePitchRuntimeEnabled_ || nativePitchRuntimeReverse_) &&
                (nativePitchRuntimeTrackId_ == 0U || nativePitchRuntimeTrackId_ == track + 1U);
            if (frames > kMaxCallbackFrames || frames == 0U) status = NativeVocoderCarrierStatus::BufferUnavailable;
            else if (historyPinSuppressesPlayback(track)) status = NativeVocoderCarrierStatus::HistoryPinned;
            else if (source.state() == LooperState::Recording) status = NativeVocoderCarrierStatus::UnsupportedRecording;
            else if (source.state() == LooperState::Overdubbing) status = NativeVocoderCarrierStatus::UnsupportedOverdubbing;
            else if (source.loopLengthSamples() == 0U) status = NativeVocoderCarrierStatus::Empty;
            else if (source.state() != LooperState::Playing) status = NativeVocoderCarrierStatus::Stopped;
            else if (pitchConflict) status = NativeVocoderCarrierStatus::UnsupportedPitchProcessing;
            else status = source.previewPlayback(nativeVocoderCarrierScratch_[track].data(), frames, 2U, kMaxCallbackFrames)
                ? NativeVocoderCarrierStatus::Ready : NativeVocoderCarrierStatus::BufferUnavailable;
        }
        nativeVocoderCarrierStatuses_[track].store(status, std::memory_order_release);
    }
    visitProcessors([&](NativeEffectProcessor& processor) {
        const auto track = processor.vocoderCarrierTrack();
        if (track >= 1U && track <= kNativeTrackCount) {
            const auto index = track - 1U;
            const bool ready = nativeVocoderCarrierStatuses_[index].load(std::memory_order_relaxed) == NativeVocoderCarrierStatus::Ready;
            processor.bindVocoderCarrierBlock(nativeVocoderCarrierScratch_[index].data(), frames, ready);
        }
    });
}

void NativeAudioCore::applyOfficialSourceTransports() noexcept {
    LoopTransportConfig overlay;
    const auto* source = outputStage_->trackFxBank().processor(NativeEffectSlot::A);
    const bool requested = source != nullptr && source->officialSourceTransport(overlay);
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        const bool pitchTarget = (nativePitchRuntimeEnabled_ || nativePitchRuntimeReverse_) &&
            (nativePitchRuntimeTrackId_ == 0U || nativePitchRuntimeTrackId_ == track + 1U);
        nativeOfficialSourcePitchConflict_[track] = requested && pitchTarget;
        auto config = requested && !pitchTarget ? overlay : nativeBaseLoopTransportConfigs_[track];
        if (requested && !pitchTarget) {
            config.oneShot = nativeBaseLoopTransportConfigs_[track].oneShot;
            config.reverse = nativeBaseLoopTransportConfigs_[track].reverse;
        }
        if (looperForTrack(track).setLoopTransportConfig(config)) {
            nativeLoopTransportAppliedOneShot_[track].store(config.oneShot, std::memory_order_release);
            nativeLoopTransportAppliedReverse_[track].store(config.reverse, std::memory_order_release);
        }
        trackLoopTransportStatus_[track].store(nativeOfficialSourcePitchConflict_[track]
            ? LoopTransportStatus::UnsupportedPitchProcessing : looperForTrack(track).loopTransportStatus(), std::memory_order_release);
    }
}

LooperCore& NativeAudioCore::looperForTrack(std::size_t trackIndex) noexcept {
    return trackIndex == 0U || trackIndex >= kNativeTrackCount
        ? looper_
        : additionalLoopers_[trackIndex - 1U];
}

const LooperCore& NativeAudioCore::looperForTrack(std::size_t trackIndex) const noexcept {
    return trackIndex == 0U || trackIndex >= kNativeTrackCount
        ? looper_
        : additionalLoopers_[trackIndex - 1U];
}

ProcessStats NativeAudioCore::processNativeTracksForCallback(
    const float* rawInputInterleaved,
    float* outputInterleaved,
    unsigned int frames,
    unsigned int rawInputChannels,
    NativePitchRouteDecision* pitchRouteDecision
) noexcept {
    ProcessStats stats{};
    const auto autoRecSettingsRevision = nativeAutoRecRequestedRevision_.load(std::memory_order_acquire);
    if (autoRecSettingsRevision != nativeAutoRecAppliedRevision_.load(std::memory_order_acquire)) {
        nativeAutoRecEnabledApplied_.store(nativeAutoRecEnabledRequested_.load(std::memory_order_relaxed), std::memory_order_release);
        nativeAutoRecSensitivityApplied_.store(nativeAutoRecSensitivityRequested_.load(std::memory_order_relaxed), std::memory_order_release);
        nativeAutoRecThresholdLinear_.store(nativeAutoRecThresholdRequested_.load(std::memory_order_relaxed), std::memory_order_release);
        nativeAutoRecAppliedRevision_.store(autoRecSettingsRevision, std::memory_order_release);
    }
    stats.state = static_cast<LooperState>(trackStates_[0U].load(std::memory_order_acquire));
    if (outputInterleaved == nullptr || frames > kMaxCallbackFrames || outputChannels_ == 0U || outputChannels_ > 2U) {
        publishSharedCatalogProcessingFaults(1U, false);
        if (pitchRouteDecision != nullptr) *pitchRouteDecision = {false, NativePitchFallbackReason::PlaybackBufferUnavailable};
        return stats;
    }
    std::array<std::array<float, 2>, 10> peaks{};
    const auto observe = [&peaks](std::size_t bus, std::size_t sample, float value) noexcept {
        auto& peak = peaks[bus][sample & 1U];
        if (std::isfinite(value)) peak = std::max(peak, std::fabs(value));
    };
    const float loopGain = mixerLoopLevel_.load(std::memory_order_acquire) / 100.0f;
    const float inputGain = mixerInputLevel_.load(std::memory_order_acquire) / 100.0f;
    const auto panelRevision = panelRequested_.load(std::memory_order_acquire);
    const bool panelUpdated = frames > 0U && panelRevision != panelApplied_.load(std::memory_order_relaxed)
        && panelProcessor_.set(panelNext_);
    const bool inputMuted = mixerInputMuteRequested_.load(std::memory_order_acquire);
    if (rawInputInterleaved != nullptr && rawInputChannels > 0U && rawInputChannels <= 2U) {
        // One selected capture feed before input FX and the per-track bypass split.
        // Never modify driver-owned samples. Keep unity on the zero-copy path.
        if (inputGain != 1.0f) {
            auto& trimmed = nativeSegmentBuffers_->trimmedInput;
            for (std::size_t i = 0; i < static_cast<std::size_t>(frames) * rawInputChannels; ++i)
                trimmed[i] = rawInputInterleaved[i] * inputGain;
            rawInputInterleaved = trimmed.data();
        }
        if (panelProcessor_.inputActive()) {
            // Expand mono only inside the scratch block; downstream channel
            // count and recording layout remain those selected by the user.
            auto& scratch = nativeSegmentBuffers_->panelInput;
            for (std::size_t i = 0; i < frames; ++i) {
                scratch[i * 2U] = rawInputInterleaved[i * rawInputChannels];
                scratch[i * 2U + 1U] = rawInputInterleaved[i * rawInputChannels + rawInputChannels - 1U];
            }
            panelProcessor_.processInput(scratch.data(), frames);
            if (rawInputChannels == 1U)
                for (std::size_t i = 0; i < frames; ++i) scratch[i] = scratch[i * 2U];
            rawInputInterleaved = scratch.data();
        }
        for (std::size_t i = 0; i < static_cast<std::size_t>(frames) * rawInputChannels; ++i)
            observe(0, i, rawInputInterleaved[i]);
        if (inputMuted) {
            // Keep the pre-mute meter alive. Feed silence to raw recording, auto-rec,
            // processed capture and monitoring; do not touch loop playback or tails.
            static constexpr std::array<float, kMaxCallbackFrames * 2U> silence{};
            rawInputInterleaved = silence.data();
        }
    }
    std::array<NativeScheduledLoopEvent, kNativeTrackCount> scheduledEvents{};
    const std::uint8_t blockedTrackMask = historyPinnedTrackIndex_ < kNativeTrackCount
        ? static_cast<std::uint8_t>(1U << historyPinnedTrackIndex_) : static_cast<std::uint8_t>(0U);
    const auto scheduledEventCount = frames > 0U
        ? nativeLoopFrameScheduler_.collectDue(callbackFrameCursor_, frames,
            nativeRhythmEngine_.phaseEpoch(),
            nativeTempoAppliedRevision_.load(std::memory_order_acquire), scheduledEvents, blockedTrackMask)
        : 0U;
    for (auto& bank : nativePerTrackFxBanks_) {
        synchronizeOscVocSlotClocks(bank, callbackFrameCursor_);
        synchronizeHrmAutoSlotClocks(bank, callbackFrameCursor_);
    }
    if (deskFx_) for (unsigned path = 0; path < 2; ++path) deskFx_->visit(path, [&](NativeEffectBank& bank) {
        synchronizeOscVocSlotClocks(bank, callbackFrameCursor_);
        synchronizeHrmAutoSlotClocks(bank, callbackFrameCursor_);
    });
    NativeEffectBank* const trackFx = &outputStage_->trackFxBank();
    const bool trackFxActive = trackFx->hasEffects();
    NativePitchProcessor* const monoProcessor = nativePitchRuntimeMode_ == NativePitchMode::LivePolyPhaseVocoder
        ? nullptr : nativePitchProcessor_.get();
    NativePolyPitchProcessor* const polyProcessor = nativePitchRuntimeMode_ == NativePitchMode::LivePolyPhaseVocoder
        ? nativePolyPitchProcessor_.get() : nullptr;
    const bool processorPrepared = monoProcessor != nullptr ? monoProcessor->prepared() : polyProcessor->prepared();
    const unsigned int pitchLatency = monoProcessor != nullptr ? monoProcessor->latencySamples() : polyProcessor->latencySamples();
    NativePitchRouteDecision pitchRoute{};
    float* const playbackBus = outputStage_->playbackOnlyScratch();
    const bool playbackBufferAvailable = playbackBus != nullptr && frames <= NativeOutputStage::kMaxProcessFrames;

    std::array<float, 7> mixerGain{};
    for (std::size_t i = 0U; i < mixerGain.size(); ++i) mixerGain[i] = mixerLevels_[i].load(std::memory_order_acquire) / 100.0f;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        mixerGain[track + 2U] *= trackFaderLevels_[track].load(std::memory_order_acquire) / 100.0f;
    }
    const std::size_t sampleCount = static_cast<std::size_t>(frames) * outputChannels_;
    std::fill_n(outputInterleaved, sampleCount, 0.0f);
    if (playbackBufferAvailable) std::fill_n(playbackBus, sampleCount, 0.0f);
    if (playbackBufferAvailable) std::fill_n(nativeTrackDryPlaybackScratch_.data(), sampleCount, 0.0f);
    const auto requestedBounceSnapshot = nativeBounceRequestedSnapshot_.load(std::memory_order_acquire);
    if (requestedBounceSnapshot != nativeBounceAppliedSnapshot_.load(std::memory_order_relaxed)) {
        nativeBounceRuntime_ = decodeNativeBounceSettings(requestedBounceSnapshot);
        nativeBounceAppliedSnapshot_.store(requestedBounceSnapshot, std::memory_order_release);
    }
    const bool bouncePrepared = playbackBufferAvailable && nativeBounceRuntime_.bounceSw;
    // Advance the complete audio graph over shared event intervals; control
    // settings are captured once at the enclosing callback boundary.
    std::array<ProcessStats, kNativeTrackCount> segmentedStats{};
    std::array<float, kNativeTrackCount> segmentTrackPeaks{};
    std::array<double, kNativeTrackCount> segmentTrackSquares{};
    std::array<bool, kNativeTrackCount> eventDone{};
    std::array<bool, kNativeTrackCount> eventApplied{};
    std::array<std::uint64_t, kNativeTrackCount> eventContentRevision{};
    bool anyAutoRecArmed = false;
    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        std::fill_n(nativeSegmentBuffers_->mix[track].data(), sampleCount, 0.0f);
        std::fill_n(nativeSegmentBuffers_->playback[track].data(), sampleCount, 0.0f);
        const auto armGeneration = nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire);
        if (armGeneration != 0U) {
            if (!nativeAutoRecEnabledApplied_.load(std::memory_order_acquire) ||
                looperForTrack(track).state() != LooperState::Empty) {
                auto expectedGeneration = armGeneration;
                if (nativeAutoRecArmGeneration_[track].compare_exchange_strong(expectedGeneration, 0U,
                        std::memory_order_acq_rel, std::memory_order_acquire))
                    nativeAutoRecCancelApplied_[track].store(armGeneration, std::memory_order_release);
            } else {
                nativeAutoRecArmApplied_[track].store(armGeneration, std::memory_order_release);
                anyAutoRecArmed = true;
            }
        }
    }
    unsigned int segmentStart = 0U;
    bool skipAutoRecAtBoundaryFrame = false;
    while (segmentStart < frames) {
        unsigned int boundary = frames;
        if (!loopSnapshotPinned_ && historyPinnedTrackIndex_ == kNativeTrackCount) {
            auto next = rc505Clock_.nextFrame(callbackFrameCursor_ + frames);
            for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
                const auto end = rc505Clock_.autoFinishFrame(i);
                if (end) next = std::min(next, end);
                if (rc505CapacityFrame_[i]) next = std::min(next, rc505CapacityFrame_[i]);
            }
            boundary = static_cast<unsigned int>(std::max(next, callbackFrameCursor_ + segmentStart) - callbackFrameCursor_);
        }
        unsigned int autoRecTriggerOffset = frames;
        std::uint8_t autoRecTriggerMask = 0U;
        std::array<std::uint64_t, kNativeTrackCount> autoRecTriggerGenerations{};
        const unsigned int autoRecScanStart = segmentStart + (skipAutoRecAtBoundaryFrame ? 1U : 0U);
        skipAutoRecAtBoundaryFrame = false;
        if (anyAutoRecArmed && rawInputInterleaved != nullptr && rawInputChannels > 0U &&
            nativeAutoRecEnabledApplied_.load(std::memory_order_acquire)) {
            const float threshold = nativeAutoRecThresholdLinear_.load(std::memory_order_acquire);
            for (unsigned int frame = autoRecScanStart; frame < frames; ++frame) {
                std::uint8_t hitMask = 0U;
                for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                    const auto generation = nativeAutoRecArmGeneration_[track].load(std::memory_order_acquire);
                    if (!(rc505Runtime_.tracks[track].inputMask & 63) || generation == 0U || nativeAutoRecArmApplied_[track].load(std::memory_order_acquire) != generation) continue;
                    const auto offset = static_cast<std::size_t>(frame) * rawInputChannels;
                    float peak = 0.0f;
                    for (unsigned int channel = 0U; channel < rawInputChannels; ++channel) {
                        const float sample = deskMatrix_ && !inputMuted
                            ? deskMatrix_->records[track][offset + channel] : rawInputInterleaved[offset + channel];
                        if (std::isfinite(sample)) peak = std::max(peak, std::fabs(sample));
                    }
                    if (peak >= threshold) {
                        hitMask |= static_cast<std::uint8_t>(1U << track);
                        autoRecTriggerGenerations[track] = generation;
                    }
                }
                if (hitMask != 0U) {
                    autoRecTriggerOffset = frame;
                    autoRecTriggerMask = hitMask;
                    break;
                }
            }
        }
        boundary = std::min(boundary, autoRecTriggerOffset);
        for (std::size_t i = 0U; i < scheduledEventCount; ++i)
            if (!eventDone[i]) boundary = std::min(boundary, scheduledEvents[i].frameOffset);
        if (autoRecTriggerOffset != boundary) autoRecTriggerMask = 0U;
        const unsigned int segmentFrames = boundary - segmentStart;
        if (segmentFrames > 0U) {
            // Carrier readiness and every input/track effect advance on this
            // exact interval, after prior boundary commands have committed.
            prepareVocoderCarriers(segmentFrames);
            const float* segmentRaw = rawInputInterleaved != nullptr
                ? rawInputInterleaved + static_cast<std::size_t>(segmentStart) * rawInputChannels : nullptr;
            unsigned int segmentProcessedChannels = rawInputChannels;
            const float* segmentProcessed = processInputFxForCallback(segmentRaw, segmentFrames, &segmentProcessedChannels);
            if (deskFx_) deskFx_->processInputs(*deskMatrix_, static_cast<std::size_t>(segmentStart) * 2U,
                segmentFrames, inputMuted);
            bool pitchRequested = false;
            std::uint64_t shortest = std::numeric_limits<std::uint64_t>::max();
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if (historyPinSuppressesPlayback(track) ||
                    (nativePitchRuntimeTrackId_ != 0U && nativePitchRuntimeTrackId_ != track + 1U)) continue;
                const auto& looper = looperForTrack(track);
                const auto state = looper.state();
                if (state == LooperState::Playing || state == LooperState::Overdubbing) {
                    pitchRequested = true;
                    shortest = std::min(shortest, looper.loopLengthSamples());
                }
            }
            if (shortest == std::numeric_limits<std::uint64_t>::max()) shortest = 0U;
            auto route = decideNativePitchRoute(pitchRequested && nativePitchRuntimeEnabled_, processorPrepared,
                nativePitchRuntimeReverse_, outputChannels_, shortest, pitchLatency);
            if (route.useProcessor && !playbackBufferAvailable)
                route = {false, NativePitchFallbackReason::PlaybackBufferUnavailable};
            pitchRoute = route;
            // Generate one rhythm tap per interval. MONITOR and AUTO REC
            // retain their original hardware input; the tape feed is per track.
            std::fill_n(nativeTrackMixScratch_.data(), static_cast<std::size_t>(segmentFrames) * outputChannels_, 0.0f);
            nativeRhythmEngine_.processAdditive(nativeTrackMixScratch_.data(), segmentFrames, outputChannels_,
                callbackFrameCursor_ + segmentStart);
            if (bouncePrepared) for (std::size_t source = 0U; source < kNativeTrackCount; ++source) {
                auto* scratch = nativeBounceSourceScratch_[source].data() + static_cast<std::size_t>(segmentStart) * outputChannels_;
                std::fill_n(scratch, static_cast<std::size_t>(segmentFrames) * outputChannels_, 0.0f);
                if (nativeBounceRuntime_.bounceTrack[source] && !historyPinSuppressesPlayback(source))
                    (void)looperForTrack(source).previewPlayback(scratch, segmentFrames, outputChannels_, kMaxCallbackFrames);
            }
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if (historyPinSuppressesPlayback(track)) continue;
                const bool fxApply = nativeTrackFxApplyRuntime_[track];
                const float* input = fxApply ? segmentProcessed : segmentRaw;
                unsigned int channels = fxApply ? segmentProcessedChannels : rawInputChannels;
                if (deskMatrix_ && !inputMuted && (deskMatrix_->distinct & (1U << track))) {
                    input = deskFx_->input(*deskMatrix_, track, fxApply) + static_cast<std::size_t>(segmentStart) * 2U;
                    channels = 2U;
                }
                std::uint8_t bounceMask = 0U;
                const auto state = looperForTrack(track).state();
                if (bouncePrepared && nativeBounceRuntime_.bounceIn[track] &&
                    (state == LooperState::Recording || state == LooperState::Overdubbing)) {
                    for (std::size_t source = 0U; source < kNativeTrackCount; ++source)
                        if (source != track && nativeBounceRuntime_.bounceTrack[source])
                            bounceMask |= static_cast<std::uint8_t>(1U << source);
                }
                const int inputMask = rc505Runtime_.tracks[track].inputMask;
                const bool capture = (inputMask & 63) != 0;
                const bool recordRhythm = (inputMask & 64) != 0;
                if ((state == LooperState::Recording || state == LooperState::Overdubbing) &&
                    (bounceMask || !capture || recordRhythm) && outputChannels_ == 2U) {
                    for (unsigned int frame = 0U; frame < segmentFrames; ++frame) {
                        const auto inputOffset = static_cast<std::size_t>(frame) * channels;
                        const auto outputOffset = static_cast<std::size_t>(frame) * 2U;
                        const bool live = capture && input != nullptr && channels != 0U;
                        const float left = live ? input[inputOffset] : 0.0f;
                        const float right = live && channels > 1U ? input[inputOffset + 1U] : left;
                        nativeBounceRecordScratch_[outputOffset] = left +
                            (recordRhythm ? nativeTrackMixScratch_[outputOffset] : 0.0f);
                        nativeBounceRecordScratch_[outputOffset + 1U] = right +
                            (recordRhythm ? nativeTrackMixScratch_[outputOffset + 1U] : 0.0f);
                    }
                    for (std::size_t source = 0U; source < kNativeTrackCount; ++source) {
                        if ((bounceMask & (1U << source)) == 0U) continue;
                        const auto* sourceSamples = nativeBounceSourceScratch_[source].data() + static_cast<std::size_t>(segmentStart) * 2U;
                        for (std::size_t sample = 0U; sample < static_cast<std::size_t>(segmentFrames) * 2U; ++sample)
                            nativeBounceRecordScratch_[sample] += sourceSamples[sample];
                    }
                    input = nativeBounceRecordScratch_.data();
                    channels = 2U;
                }
                const auto offset = static_cast<std::size_t>(segmentStart) * outputChannels_;
                const float* monitor = segmentProcessed;
                const auto part = looperForTrack(track).process(input, nativeSegmentBuffers_->mix[track].data() + offset,
                    segmentFrames, channels, outputChannels_, playbackBufferAvailable ?
                        nativeSegmentBuffers_->playback[track].data() + offset : nullptr,
                    false, monitor, segmentProcessedChannels);
                const float peak = std::max(segmentedStats[track].inputPeak, part.inputPeak);
                segmentedStats[track] = part;
                segmentedStats[track].inputPeak = peak;
            }
            const auto segmentSamples = static_cast<std::size_t>(segmentFrames) * outputChannels_;
            const auto segmentOffset = static_cast<std::size_t>(segmentStart) * outputChannels_;
            float* const segmentOutput = outputInterleaved + segmentOffset;
            if (deskMatrix_ && !inputMuted && looper_.monitoringEnabled()) {
                const auto* live = deskMatrix_->customThru
                    ? deskFx_->input(*deskMatrix_, 5U, true) + segmentOffset : segmentProcessed;
                if (live) for (std::size_t i = 0; i < segmentSamples; ++i) {
                    segmentOutput[i] = live[i];
                    deskMatrix_->monitor[segmentOffset + i] = live[i] * mixerGain[1U];
                }
            }
            if (playbackBufferAvailable) {
                std::fill_n(playbackBus, segmentSamples, 0.0f);
                std::fill_n(nativeTrackDryPlaybackScratch_.data(), segmentSamples, 0.0f);
            }
            const auto processPitch = [&](float* buffer) noexcept {
                if (!nativePitchRuntimeEnabled_ || !processorPrepared || nativePitchRuntimeReverse_) return;
                float* processing = buffer;
                if (!route.useProcessor) {
                    std::copy_n(buffer, segmentSamples, nativePitchTargetProcessedScratch_.data());
                    processing = nativePitchTargetProcessedScratch_.data();
                } else {
                    std::copy_n(buffer, segmentSamples, nativePitchTargetDryScratch_.data());
                }
                const bool processed = monoProcessor != nullptr
                    ? monoProcessor->processInterleaved(processing, segmentFrames, outputChannels_)
                    : polyProcessor->processInterleaved(processing, segmentFrames, outputChannels_);
                if (!processed && route.useProcessor) {
                    std::copy_n(nativePitchTargetDryScratch_.data(), segmentSamples, buffer);
                    pitchRoute = {false, NativePitchFallbackReason::PlaybackBufferUnavailable};
                }
            };
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if (historyPinSuppressesPlayback(track)) continue;
                const auto* mix = nativeSegmentBuffers_->mix[track].data() + segmentOffset;
                auto* playback = nativeSegmentBuffers_->playback[track].data() + segmentOffset;
                if (!deskMatrix_) for (std::size_t sample = 0U; sample < segmentSamples; ++sample)
                    segmentOutput[sample] += mix[sample] - (playbackBufferAvailable ? playback[sample] : 0.0f);
                if (playbackBufferAvailable && nativePitchRuntimeTrackId_ == track + 1U) processPitch(playback);
                auto& bank = nativePerTrackFxBanks_[track];
                if (playbackBufferAvailable && bank.hasEffects())
                    bank.processInPlaceNoPeak(playback, segmentFrames, outputChannels_);
                if (playbackBufferAvailable) {
                    float* destination = nativeTrackFxApplyRuntime_[track] ? playbackBus : nativeTrackDryPlaybackScratch_.data();
                    const int pan = nativeTrackPans_[track].load(std::memory_order_relaxed);
                    if (outputChannels_ == 2U && pan != 0) {
                        const float c = nativePanCos_[track], sn = nativePanSin_[track];
                        const float gain = mixerGain[track + 2U];
                        for (std::size_t sample = 0U; sample < segmentSamples; sample += 2U) {
                            const float l = playback[sample] * gain, r = playback[sample + 1U] * gain;
                            const auto [left, right] = dsp::panStereo(l, r, pan < 0, c, sn);
                            if (deskMatrix_) {
                                deskMatrix_->stems[track][segmentOffset + sample] = left;
                                deskMatrix_->stems[track][segmentOffset + sample + 1U] = right;
                            }
                            segmentTrackPeaks[track] = std::max(segmentTrackPeaks[track], std::fabs(left));
                            segmentTrackSquares[track] += static_cast<double>(left) * left;
                            observe(5U + track, sample, left);
                            observe(5U + track, sample + 1U, right);
                            destination[sample] += left;
                            segmentTrackPeaks[track] = std::max(segmentTrackPeaks[track], std::fabs(right));
                            segmentTrackSquares[track] += static_cast<double>(right) * right;
                            destination[sample + 1U] += right;
                        }
                    } else {
                        for (std::size_t sample = 0U; sample < segmentSamples; ++sample) {
                            const float value = playback[sample] * mixerGain[track + 2U];
                            if (deskMatrix_) deskMatrix_->stems[track][segmentOffset + sample] = value;
                            segmentTrackPeaks[track] = std::max(segmentTrackPeaks[track], std::fabs(value));
                            segmentTrackSquares[track] += static_cast<double>(value) * value;
                            observe(5U + track, sample, value);
                            destination[sample] += value;
                        }
                    }
                }
            }
            if (playbackBufferAvailable) {
                if (deskFx_) deskFx_->processOutputs(*deskMatrix_, segmentOffset, segmentFrames,
                    nativeTrackFxApplyRuntime_, mixerGain[0U] * mixerGain[1U]);
                if (trackFxActive) trackFx->processInPlaceNoPeak(playbackBus, segmentFrames, outputChannels_);
                for (std::size_t sample = 0U; sample < segmentSamples; ++sample)
                    playbackBus[sample] = (playbackBus[sample] + nativeTrackDryPlaybackScratch_[sample]) * loopGain;
                if (nativePitchRuntimeTrackId_ == 0U) processPitch(playbackBus);
                for (std::size_t sample = 0U; sample < segmentSamples; ++sample)
                    segmentOutput[sample] += playbackBus[sample] * mixerGain[0U];
            }
            for (std::size_t sample = 0U; sample < segmentSamples; ++sample) {
                const float loop = playbackBufferAvailable ? playbackBus[sample] : 0.0f;
                const float rhythm = nativeTrackMixScratch_[sample];
                if (deskMatrix_) {
                    deskMatrix_->loop[segmentOffset + sample] = loop * mixerGain[0U] * mixerGain[1U];
                    deskMatrix_->rhythm[segmentOffset + sample] = rhythm * mixerGain[0U] * mixerGain[1U];
                }
                observe(1, sample, loop);
                observe(2, sample, (loop + rhythm) * mixerGain[0U]);
                observe(3, sample, rhythm);
                segmentOutput[sample] = std::max(-1.0f, std::min(1.0f,
                    segmentOutput[sample] + rhythm * mixerGain[0U]));
            }
            if (outputChannels_ == 2U) panelProcessor_.processMaster(segmentOutput, segmentFrames);
            (void)outputStage_->processInPlace(segmentOutput, segmentFrames, outputChannels_);
            for (std::size_t sample = 0U; sample < segmentSamples; ++sample) {
                segmentOutput[sample] *= mixerGain[1U];
                observe(4, sample, segmentOutput[sample]);
                stats.outputPeak = std::max(stats.outputPeak, std::fabs(segmentOutput[sample]));
            }
        }
        if (boundary == frames) break;
        rc505Frame_ = callbackFrameCursor_ + boundary;
        if (!loopSnapshotPinned_ && historyPinnedTrackIndex_ == kNativeTrackCount)
            executeRc505Boundary(rc505Frame_);
        std::array<bool, kNativeTrackCount> rejected{};
        for (std::size_t i = 0U; i < scheduledEventCount; ++i) {
            const auto& event = scheduledEvents[i];
            if (eventDone[i] || event.frameOffset != boundary || event.request.batchId == 0U) continue;
            // The all-track fence must not read an exclusively pinned looper,
            // even when that track is outside the batch mask.
            bool valid = blockedTrackMask == 0U;
            std::uint8_t eligibleMask = 0U;
            for (std::size_t track = 0U; valid && track < kNativeTrackCount; ++track) {
                const auto& looper = looperForTrack(track);
                const auto state = looper.state();
                valid = valid && static_cast<std::uint8_t>(state) == event.request.batchExpectedStates[track];
                const bool eligible = event.request.action == NativeScheduledLoopAction::Play
                    ? state == LooperState::Stopped && looper.loopLengthSamples() > 0U
                    : state == LooperState::Recording || state == LooperState::Playing || state == LooperState::Overdubbing;
                if (eligible) eligibleMask |= static_cast<std::uint8_t>(1U << track);
            }
            valid = valid && rc505Clock_.allMask(rc505Runtime_,
                event.request.action == NativeScheduledLoopAction::Play, eligibleMask) == event.request.batchMask;
            if (!valid) for (std::size_t j = 0U; j < scheduledEventCount; ++j)
                if (scheduledEvents[j].request.batchId == event.request.batchId) rejected[j] = true;
        }
        for (std::size_t i = 0U; i < scheduledEventCount; ++i) {
            const auto& event = scheduledEvents[i];
            if (eventDone[i] || event.frameOffset != boundary) continue;
            ScheduledTrackCommandContext context{};
            context.core = this;
            context.command = {event.request.action == NativeScheduledLoopAction::Record ? CommandType::Record :
                event.request.action == NativeScheduledLoopAction::Stop ? CommandType::StopRecordOrPlayback : CommandType::Play,
                false, event.request.trackIndex, event.request.stopRevision, event.request.provenanceBpm,
                event.request.provenanceRevision, event.request.provenanceValid};
            if (!rejected[i]) applyScheduledTrackCommand(&context);
            // Rhythm-grid provenance is captured at the actual command frame,
            // before later intervals can advance or change the track again.
            if (context.applied && event.request.batchId == 0U) {
                const auto trackIndex = static_cast<std::size_t>(event.request.trackIndex);
                auto& track = looperForTrack(trackIndex);
                const auto appliedFrame = callbackFrameCursor_ + boundary;
                if (event.request.action == NativeScheduledLoopAction::Record && track.state() == LooperState::Recording) {
                    scheduledRecordStartFrame_[trackIndex] = appliedFrame;
                    scheduledRecordFirstMeasureFrames_[trackIndex] = event.request.firstMeasureFrames;
                    scheduledRecordStartMeasureOrdinal_[trackIndex] = event.request.measureOrdinal;
                    scheduledRecordRhythmEpoch_[trackIndex] = event.request.phaseEpoch;
                    writeTrackPhaseProvenance(trackIndex, {});
                    historyRecords_[trackIndex].valid = false;
                    historyCanUndo_[trackIndex].store(false, std::memory_order_release);
                    historyCanRedo_[trackIndex].store(false, std::memory_order_release);
                } else if (event.request.action == NativeScheduledLoopAction::Stop && track.state() == LooperState::Stopped) {
                    const auto recordedFrames = track.loopLengthSamples();
                    const auto start = scheduledRecordStartFrame_[trackIndex];
                    const auto firstMeasureFrames = scheduledRecordFirstMeasureFrames_[trackIndex];
                    const auto startOrdinal = scheduledRecordStartMeasureOrdinal_[trackIndex];
                    const auto stopOrdinal = event.request.measureOrdinal;
                    const auto measureCount = stopOrdinal > startOrdinal ? stopOrdinal - startOrdinal : 0U;
                    const bool proven = start != 0U && appliedFrame > start && appliedFrame - start == recordedFrames &&
                        firstMeasureFrames != 0U && measureCount > 0U &&
                        scheduledRecordRhythmEpoch_[trackIndex] == event.request.phaseEpoch;
                    advanceProjectRevision(trackContentRevision_[trackIndex]);
                    advanceProjectRevision(projectContentRevision_);
                    writeTrackPhaseProvenance(trackIndex, proven
                        ? NativeTrackPhaseProvenance{true, firstMeasureFrames, start, appliedFrame,
                            scheduledRecordRhythmEpoch_[trackIndex], currentConfig_->sampleRate,
                            trackContentRevision_[trackIndex].load(std::memory_order_acquire), recordedFrames,
                            startOrdinal, stopOrdinal, measureCount} : NativeTrackPhaseProvenance{});
                    auto& history = historyRecords_[trackIndex];
                    history.before = LoopMetadata{LooperState::Empty, 0U, 0U, 0U};
                    history.after = track.metadata();
                    history.beforeOriginalTempoBits = 0U;
                    history.afterOriginalTempoBits = originalTempoBpmBits_[trackIndex].load(std::memory_order_acquire);
                    history.beforePhaseProvenance = {};
                    history.afterPhaseProvenance = readTrackPhaseProvenance(trackIndex);
                    history.kind = HistoryKind::Metadata;
                    history.valid = true;
                    history.applied = false;
                    history.pcmFrames = 0U;
                    historyPcmActive_[trackIndex].store(false, std::memory_order_release);
                    historyCanUndo_[trackIndex].store(true, std::memory_order_release);
                    historyCanRedo_[trackIndex].store(false, std::memory_order_release);
                    historyFailure_[trackIndex].store(NativeHistoryFailure::None, std::memory_order_release);
                    scheduledRecordStartFrame_[trackIndex] = 0U;
                    scheduledRecordFirstMeasureFrames_[trackIndex] = 0U;
                    scheduledRecordRhythmEpoch_[trackIndex] = 0U;
                    scheduledRecordStartMeasureOrdinal_[trackIndex] = 0U;
                } else if (event.request.action == NativeScheduledLoopAction::Play) {
                    advanceProjectRevision(projectContentRevision_);
                }
            }
            eventApplied[i] = !rejected[i] && context.applied;
            if (eventApplied[i] && event.request.action == NativeScheduledLoopAction::Stop &&
                event.request.stopRevision != 0U &&
                recordStopCommittedRuntimeRevision_[event.request.trackIndex] == event.request.stopRevision)
                eventContentRevision[i] = trackContentRevision_[event.request.trackIndex].load(std::memory_order_acquire);
            eventDone[i] = true;
        }
        if (autoRecTriggerMask != 0U) {
            for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
                if ((autoRecTriggerMask & (1U << track)) == 0U) continue;
                const auto generation = autoRecTriggerGenerations[track];
                if (generation == 0U) continue;
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
                if (const auto hook = autoRecBeforeTriggerTestHook_.load(std::memory_order_acquire))
                    hook(autoRecBeforeTriggerTestContext_.load(std::memory_order_acquire), track, generation, autoRecTriggerOffset);
#endif
                if (looperForTrack(track).state() != LooperState::Empty) {
                    auto staleGeneration = generation;
                    if (nativeAutoRecArmGeneration_[track].compare_exchange_strong(staleGeneration, 0U,
                            std::memory_order_acq_rel, std::memory_order_acquire))
                        nativeAutoRecCancelApplied_[track].store(generation, std::memory_order_release);
                    skipAutoRecAtBoundaryFrame = true;
                    continue;
                }
                auto expectedGeneration = generation;
                if (!nativeAutoRecArmGeneration_[track].compare_exchange_strong(expectedGeneration, 0U,
                        std::memory_order_acq_rel, std::memory_order_acquire)) {
                    skipAutoRecAtBoundaryFrame = true;
                    continue;
                }
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
                if (const auto hook = autoRecAfterClaimTestHook_.load(std::memory_order_acquire))
                    hook(autoRecAfterClaimTestContext_.load(std::memory_order_acquire), track, generation, autoRecTriggerOffset);
#endif
                Command trigger{};
                trigger.type = CommandType::Record;
                trigger.trackIndex = static_cast<std::uint8_t>(track);
                trigger.revision = generation;
                const auto bpmBits = nativeTempoAppliedBpmBits_.load(std::memory_order_acquire);
                std::memcpy(&trigger.provenanceBpm, &bpmBits, sizeof(bpmBits));
                trigger.provenanceRevision = nativeTempoAppliedRevision_.load(std::memory_order_acquire);
                trigger.provenanceValid = nativeTempoAppliedValid_.load(std::memory_order_acquire);
                applyTrackCommandAtCallback(trigger);
                if (looperForTrack(track).state() == LooperState::Recording) {
                    nativeAutoRecTriggerContentRevision_[track].store(
                        trackContentRevision_[track].load(std::memory_order_acquire), std::memory_order_relaxed);
                    nativeAutoRecTriggerApplied_[track].store(generation, std::memory_order_release);
                } else
                    nativeAutoRecCancelApplied_[track].store(generation, std::memory_order_release);
            }
        }
        segmentStart = boundary;
    }
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
    if (scheduledEventCount > 0U) {
        const auto hook = callbackBeforeBatchPublishTestHook_.load(std::memory_order_acquire);
        if (hook != nullptr) hook(callbackBeforeBatchPublishTestContext_.load(std::memory_order_acquire));
    }
#endif
    for (std::size_t trackIndex = 0U; trackIndex < kNativeTrackCount; ++trackIndex) {
        if (historyPinSuppressesPlayback(trackIndex)) {
            std::fill_n(nativeTrackMixScratch_.data(), sampleCount, 0.0f);
            if (playbackBufferAvailable) std::fill_n(nativeTrackPlaybackScratch_.data(), sampleCount, 0.0f);
            nativeTrackFxApplyPeak_[trackIndex].store(0.0f, std::memory_order_release);
            nativeTrackFxApplyRms_[trackIndex].store(0.0f, std::memory_order_release);
            continue;
        }
        auto& track = looperForTrack(trackIndex);
        const auto& trackStats = segmentedStats[trackIndex];
        nativeTrackLoopLengthSamples_[trackIndex].store(track.loopLengthSamples(), std::memory_order_release);
        rc505PendingStopMode_[trackIndex].store(track.pendingStopMode(), std::memory_order_release);
        const auto* event = rc505Clock_.pending(trackIndex);
        rc505PendingFrame_[trackIndex].store(event ? event->frame : 0U, std::memory_order_release);
        // ALL uses its existing absolute-frame transaction. Expose a future
        // boundary from this same clock so the client need not reconstruct it.
        const auto endFrame = callbackFrameCursor_ + frames;
        auto start = track.state() == LooperState::Stopped ? rc505StartFrame(trackIndex, endFrame, false) : 0U;
        if (start == endFrame) start = rc505StartFrame(trackIndex, endFrame + 1U, false);
        rc505NextStartFrame_[trackIndex].store(start > endFrame + 1U ? start : 0U, std::memory_order_release);
        bool dispatchedThisBlock = false;
        for (std::size_t i = 0U; i < scheduledEventCount; ++i)
            dispatchedThisBlock = dispatchedThisBlock || (eventDone[i] && scheduledEvents[i].request.trackIndex == trackIndex);
        if (!dispatchedThisBlock && nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
            const auto revision = nativeScheduledLoopRevision_[trackIndex].load(std::memory_order_acquire);
            if (nativeLoopFrameScheduler_.hasCancelledOrFaulted(trackIndex, revision)) {
                const auto requestStatus = nativeLoopFrameScheduler_.status(trackIndex);
                if (requestStatus.requestedRevision == revision && requestStatus.cancelledRevision == revision &&
                    requestStatus.stopRevision != 0U)
                    recordStopCancelledRevision_[trackIndex].store(requestStatus.stopRevision, std::memory_order_release);
                recordStartPending_[trackIndex].store(false, std::memory_order_release);
                nativeScheduledLoopPending_[trackIndex].store(false, std::memory_order_release);
                pendingTrackStateCommands_[trackIndex].fetch_sub(1U, std::memory_order_acq_rel);
            }
        }
        stats.inputPeak = std::max(stats.inputPeak, trackStats.inputPeak);
        trackStates_[trackIndex].store(static_cast<int>(trackStats.state), std::memory_order_release);
        const bool recordingTempoTokenValid = trackStats.state == LooperState::Recording &&
            recordingTempoStartValid_[trackIndex];
        nativeRecordingTempoTokenValid_[trackIndex].store(recordingTempoTokenValid, std::memory_order_release);
        nativeRecordingTempoTokenBpmBits_[trackIndex].store(recordingTempoTokenValid
            ? recordingTempoStartBpmBits_[trackIndex] : 0U, std::memory_order_release);
        nativeRecordingTempoTokenRevision_[trackIndex].store(recordingTempoTokenValid
            ? recordingTempoStartRevision_[trackIndex] : 0U, std::memory_order_release);
        if (!event && !nativeScheduledLoopPending_[trackIndex].load(std::memory_order_acquire)) {
            recordStartPending_[trackIndex].store(false, std::memory_order_release);
        }
        trackProgress_[trackIndex].store(trackStats.loopProgress, std::memory_order_release);
        trackLoopTransportStatus_[trackIndex].store(nativeOfficialSourcePitchConflict_[trackIndex]
            ? LoopTransportStatus::UnsupportedPitchProcessing : trackStats.loopTransportStatus, std::memory_order_release);
        nativeTrackFxApplyPeak_[trackIndex].store(segmentTrackPeaks[trackIndex], std::memory_order_release);
        nativeTrackFxApplyRms_[trackIndex].store(sampleCount > 0U
            ? static_cast<float>(std::sqrt(segmentTrackSquares[trackIndex] / static_cast<double>(sampleCount))) : 0.0f,
            std::memory_order_release);
        for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
            const auto* processor = nativePerTrackFxBanks_[trackIndex].processor(static_cast<NativeEffectSlot>(slot));
            const bool faulted = processor != nullptr &&
                (!playbackBufferAvailable || processor->sampleRate() == 0U || processor->processingFaulted());
            nativePerTrackFxPublished_[trackIndex][slot].processingFaulted.store(faulted, std::memory_order_release);
        }
    }

    stats.state = static_cast<LooperState>(trackStates_[0U].load(std::memory_order_acquire));
    // A short release keeps transients observable across the status polling interval.
    const float decay = std::max(0.0f, 1.0f - static_cast<float>(frames) /
        (0.16f * static_cast<float>(currentConfig_->sampleRate)));
    for (std::size_t i = 0; i < peaks.size(); ++i) {
        if ((i == 0U ? rawInputChannels : outputChannels_) == 1U)
            peaks[i][0] = peaks[i][1] = std::max(peaks[i][0], peaks[i][1]);
        for (std::size_t side = 0; side < 2U; ++side) {
            auto& target = mixerPeaks_[i][side];
            target.store(std::max(peaks[i][side], target.load(std::memory_order_relaxed) * decay),
                std::memory_order_relaxed);
        }
    }
    if (panelUpdated) panelApplied_.store(panelRevision, std::memory_order_release);
    mixerInputMuted_.store(inputMuted, std::memory_order_release);
    stats.loopProgress = trackProgress_[0U].load(std::memory_order_relaxed);
    publishSharedCatalogProcessingFaults(1U, playbackBufferAvailable);
    if (pitchRouteDecision != nullptr) *pitchRouteDecision = pitchRoute;

    // Publish only after this block has rendered both record selection and
    // playback routing. Queue acceptance alone must never light a gate LED.
    if (playbackBufferAvailable && frames > 0U) {
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            recordFinishApplied_[track].store(recordFinishRuntimeGeneration_[track], std::memory_order_release);
            recordStopApplied_[track].store(recordStopRuntimeGeneration_[track], std::memory_order_release);
            recordStopCommittedRevision_[track].store(recordStopCommittedRuntimeRevision_[track], std::memory_order_release);
            if (emergencyStopPending_[track].load(std::memory_order_acquire) &&
                emergencyStopRevision_[track].load(std::memory_order_acquire) == recordStopRuntimeGeneration_[track]) {
                emergencyStopPending_[track].store(false, std::memory_order_release);
            }
            nativeTrackFxApplyApplied_[track].store(nativeTrackFxApplyRuntime_[track], std::memory_order_release);
            nativeTrackFxApplyAppliedRevision_[track].store(nativeTrackFxApplyRuntimeRevision_[track], std::memory_order_release);
        }
    }

    bool playing = rc505RhythmEnabled_;
    for (const auto& published : trackStates_) {
        const auto state = static_cast<LooperState>(published.load(std::memory_order_relaxed));
        playing = playing || state == LooperState::Playing || state == LooperState::Overdubbing ||
            state == LooperState::Recording;
    }
    midiBeats_.store(rc505Clock_.beatAt(callbackFrameCursor_ + frames), std::memory_order_release);
    midiBpm_.store(rc505Bpm_, std::memory_order_release);
    midiRunning_.store(playing, std::memory_order_release);
    if (frames && rc505RuntimeRevision_ > rc505Applied_.load(std::memory_order_acquire))
        rc505Applied_.store(rc505RuntimeRevision_, std::memory_order_release);

    // ACK is visible only after all track and recording commit snapshots.
    // Retain every fence until the complete group has been acknowledged.
    for (std::size_t i = 0U; i < scheduledEventCount; ++i) {
        if (!eventDone[i]) continue;
        const auto& event = scheduledEvents[i];
        nativeLoopFrameScheduler_.acknowledgeApplied(event.request.trackIndex, event.request.revision,
            callbackFrameCursor_ + event.frameOffset, eventApplied[i], eventContentRevision[i]);
    }
    for (std::size_t i = 0U; i < scheduledEventCount; ++i) {
        if (!eventDone[i]) continue;
        const auto track = static_cast<std::size_t>(scheduledEvents[i].request.trackIndex);
        recordStartPending_[track].store(false, std::memory_order_release);
        nativeScheduledLoopPending_[track].store(false, std::memory_order_release);
        pendingTrackStateCommands_[track].fetch_sub(1U, std::memory_order_acq_rel);
    }

    return stats;
}

bool NativeAudioCore::processLoopSnapshotRequestAtCallback() noexcept {
    if (!loopSnapshotRequested_.load(std::memory_order_acquire)) {
        loopSnapshotPinned_ = false;
        if (loopSnapshotReleaseRequested_.exchange(false, std::memory_order_acq_rel)) {
            loopSnapshotReleasedGeneration_.store(loopSnapshotReleaseGeneration_.load(std::memory_order_acquire), std::memory_order_release);
            loopSnapshotReleaseAcknowledged_.store(true, std::memory_order_release);
        }
        return false;
    }

    const auto generation = loopSnapshotRequestGeneration_.load(std::memory_order_acquire);
    if (generation == 0U || loopSnapshotCancelledGeneration_.load(std::memory_order_acquire) == generation) {
        loopSnapshotEligible_.store(false, std::memory_order_release);
        loopSnapshotAcknowledgedGeneration_.store(generation, std::memory_order_release);
        loopSnapshotAcknowledged_.store(true, std::memory_order_release);
        return false;
    }

    if (!loopSnapshotPinned_) {
        const auto trackIndex = loopSnapshotTrackIndex_.load(std::memory_order_acquire);
        const auto state = looperForTrack(trackIndex).state();
        loopSnapshotState_.store(state, std::memory_order_release);
        loopSnapshotContentRevision_.store(
            trackIndex < kNativeTrackCount ? trackContentRevision_[trackIndex].load(std::memory_order_acquire) : 0U,
            std::memory_order_release);
        loopSnapshotOriginalTempoBits_.store(
            trackIndex < kNativeTrackCount ? originalTempoBpmBits_[trackIndex].load(std::memory_order_acquire) : 0U,
            std::memory_order_release);
        loopSnapshotPinned_ = state == LooperState::Stopped || state == LooperState::Playing;
        loopSnapshotEligible_.store(loopSnapshotPinned_, std::memory_order_release);
    } else {
        // A second request may arrive before this callback has observed the
        // previous release. The pin still protects the same immutable loop.
        loopSnapshotEligible_.store(true, std::memory_order_release);
    }

    // Publish every requested generation, including requests that arrive
    // while an earlier pin is still owned by this callback.
    loopSnapshotAcknowledgedGeneration_.store(generation, std::memory_order_release);
    loopSnapshotAcknowledged_.store(true, std::memory_order_release);
    return loopSnapshotPinned_;
}

bool NativeAudioCore::historyPinSuppressesPlayback(std::size_t trackIndex) const noexcept {
    return trackIndex == historyPinnedTrackIndex_ && historyPinnedPurpose_ != HistoryPinPurpose::ReadOnlyMark;
}

std::size_t NativeAudioCore::processHistoryPinAtCallback() noexcept {
    const auto generation = historyPinRequestGeneration_.load(std::memory_order_acquire);
    if (generation == 0U) {
        if (historyPinnedGeneration_ != 0U) {
            historyPinnedGeneration_ = 0U;
            historyPinnedTrackIndex_ = kNativeTrackCount;
            historyPinnedPurpose_ = HistoryPinPurpose::ExclusiveRestore;
            historyPinAcknowledgedPurpose_.store(HistoryPinPurpose::ExclusiveRestore,std::memory_order_release);
            historyPinTrackIndex_.store(kNativeTrackCount, std::memory_order_release);
            historyPinAcknowledgedTrackIndex_.store(kNativeTrackCount, std::memory_order_release);
            historyPinReleasedGeneration_.store(historyPinReleaseGeneration_.load(std::memory_order_acquire),
                                                std::memory_order_release);
        }
        return kNativeTrackCount;
    }
    if (historyPinCancelledGeneration_.load(std::memory_order_acquire) == generation) return kNativeTrackCount;
    if (historyPinnedGeneration_ != generation) {
        historyPinnedGeneration_ = generation;
        historyPinnedTrackIndex_ = historyPinTrackIndex_.load(std::memory_order_acquire);
        historyPinnedPurpose_ = HistoryPinPurpose::ExclusiveRestore;
        if (historyPinRequestedPurpose_.load(std::memory_order_acquire) == HistoryPinPurpose::ReadOnlyMark &&
            historyPinnedTrackIndex_ < kNativeTrackCount && commandQueue_.size() == 0U &&
            projectImportState_.load(std::memory_order_acquire) == NativeProjectImportState::Idle) {
            const auto state = looperForTrack(historyPinnedTrackIndex_).state();
            if (state == LooperState::Playing || state == LooperState::Stopped) historyPinnedPurpose_ = HistoryPinPurpose::ReadOnlyMark;
        }
    }
    historyPinAcknowledgedPurpose_.store(historyPinnedPurpose_,std::memory_order_release);
    historyPinAcknowledgedTrackIndex_.store(historyPinnedTrackIndex_, std::memory_order_release);
    historyPinAcknowledgedGeneration_.store(generation, std::memory_order_release);
    return historyPinnedTrackIndex_;
}

bool NativeAudioCore::applyProjectImportAtCallback() noexcept {
    if (projectImportState_.load(std::memory_order_acquire) != NativeProjectImportState::Pending ||
        loopSnapshotPinned_ || loopSnapshotRequested_.load(std::memory_order_acquire) ||
        historyPinnedTrackIndex_ != kNativeTrackCount || historyPinnedGeneration_ != 0U ||
        commandQueue_.size() != 0U) {
        return false;
    }

    auto expected = NativeProjectImportState::Pending;
    if (!projectImportState_.compare_exchange_strong(
            expected, NativeProjectImportState::Claimed, std::memory_order_seq_cst)) {
        return false;
    }

    if (projectGraphReaders_.load(std::memory_order_seq_cst) != 0U) {
        projectImportState_.store(NativeProjectImportState::Pending, std::memory_order_seq_cst);
        return false;
    }
    auto* const transaction = projectImportTransactionPointer_.load(std::memory_order_acquire);
    if (transaction == nullptr) {
        projectImportCancelledByCallback_.store(true, std::memory_order_release);
        projectImportState_.store(NativeProjectImportState::Cancelled, std::memory_order_release);
        return true;
    }

    // Revalidate callback-owned state immediately before swapping. A command
    // accepted before the import reservation may have entered record/overdub
    // while the control thread staged its candidates; in that case, reject the
    // whole generation and leave every current loop untouched.
    bool eligible = commandQueue_.size() == 0U;
    const auto currentProjectRevision = projectContentRevision_.load(std::memory_order_acquire);
    eligible = eligible && currentProjectRevision < kMaximumSafeProjectContentRevision &&
        currentProjectRevision == transaction->expectedProjectContentRevision;
    for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
        const auto& track = looperForTrack(index);
        const auto state = track.state();
        const auto expectedSamples = track.capacityFrames() * 2U;
        eligible = eligible && state != LooperState::Recording && state != LooperState::Overdubbing &&
            (!transaction->memory || state == LooperState::Stopped || state == LooperState::Empty) &&
            transaction->frameCounts[index] <= track.capacityFrames() &&
            transaction->candidateStereoStorage[index].size() == expectedSamples &&
            track.channels() == 2U;
        transaction->previousMetadata[index] = track.metadata();
        transaction->previousOriginalTempoBits[index] = originalTempoBpmBits_[index].load(std::memory_order_acquire);
    }
    if (!eligible) {
        projectImportCancelledByCallback_.store(true, std::memory_order_release);
        projectImportState_.store(NativeProjectImportState::Cancelled, std::memory_order_release);
        return true;
    }

    std::size_t swapped = 0U;
    for (; swapped < kNativeTrackCount; ++swapped) {
        if (!looperForTrack(swapped).swapImportedStereoStorage(
                transaction->candidateStereoStorage[swapped], transaction->frameCounts[swapped])) {
            break;
        }
    }
    if (swapped != kNativeTrackCount) {
        // This is unreachable after the preflight under current LooperCore
        // invariants. Keep an explicit full-bank rollback in case a future
        // storage contract changes, so even an invariant violation is atomic.
        while (swapped > 0U) {
            --swapped;
            (void)looperForTrack(swapped).swapImportedStereoStorage(
                transaction->candidateStereoStorage[swapped],
                static_cast<std::size_t>(transaction->previousMetadata[swapped].finalizedFrames));
            looperForTrack(swapped).restoreMetadata(transaction->previousMetadata[swapped]);
            originalTempoBpmBits_[swapped].store(transaction->previousOriginalTempoBits[swapped], std::memory_order_release);
        }
        projectImportCancelledByCallback_.store(true, std::memory_order_release);
        projectImportState_.store(NativeProjectImportState::Cancelled, std::memory_order_release);
        return true;
    }

    for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
        nativeTrackLoopLengthSamples_[track].store(looperForTrack(track).loopLengthSamples(), std::memory_order_release);
        writeTrackPhaseProvenance(track, {});
    }

    if (transaction->memory) {
    const auto autoRecSettingsRevision = nativeAutoRecRequestedRevision_.load(std::memory_order_acquire) + 1U;
    nativeAutoRecEnabledRequested_.store(transaction->autoRecEnabled, std::memory_order_relaxed);
    nativeAutoRecSensitivityRequested_.store(transaction->autoRecSensitivity, std::memory_order_relaxed);
    nativeAutoRecThresholdRequested_.store(transaction->autoRecThresholdLinear, std::memory_order_relaxed);
    nativeAutoRecRequestedRevision_.store(autoRecSettingsRevision, std::memory_order_release);
    nativeAutoRecEnabledApplied_.store(transaction->autoRecEnabled, std::memory_order_release);
    nativeAutoRecSensitivityApplied_.store(transaction->autoRecSensitivity, std::memory_order_release);
    nativeAutoRecThresholdLinear_.store(transaction->autoRecThresholdLinear, std::memory_order_release);
    nativeAutoRecAppliedRevision_.store(autoRecSettingsRevision, std::memory_order_release);
    }

    if (transaction->memory) {
        const auto& memory = *transaction->memory;
        rc505Runtime_ = memory.rc505SettingsIncluded ? memory.rc505Settings : Rc505Settings{};
        if (!memory.rc505SettingsIncluded && memory.loopSyncIncluded) {
            for (std::size_t i = 0U; i < kNativeTrackCount; ++i) {
                if (!memory.loopSync[i]) continue;
                rc505Runtime_.tracks[i].loopSync = 1;
                rc505Runtime_.tracks[i].loopMode = 1;
            }
        }
        if (memory.recordActionIncluded) {
            recordActionDubApplied_.store(memory.recordActionDub, std::memory_order_release);
            recordActionAppliedRevision_.fetch_add(1U, std::memory_order_acq_rel);
        }
        nativeInputFxBank_.swapPrepared(transaction->candidateFxBanks[0U]);
        if (transaction->candidateRoutes) deskFx_.swap(transaction->candidateRoutes);
        outputStage_.swap(transaction->candidateOutputStage);
        nativePitchProcessor_.swap(transaction->candidatePitch);
        nativePolyPitchProcessor_.swap(transaction->candidatePolyPitch);
        nativePitchRuntimeEnabled_ = memory.pitch.enabled;
        nativePitchRuntimeTrackId_ = memory.pitch.trackId;
        nativePitchRuntimeMode_ = memory.pitch.mode;
        nativePitchRuntimeReverse_ = memory.pitch.reversePlayback;
        outputLowPassEnabled_.store(memory.lowPass, std::memory_order_release);
        outputHighPassEnabled_.store(memory.highPass, std::memory_order_release);
        for (std::size_t channel = 0U; channel < memory.mixerLevels.size(); ++channel) {
            mixerLevels_[channel].store(memory.mixerLevels[channel], std::memory_order_release);
        }
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            const bool changed = nativeTrackFxApplyRuntime_[track] != memory.trackFxApply[track];
            nativeTrackFxApplyRuntime_[track] = memory.trackFxApply[track];
            nativeTrackFxApplyRuntimeRevision_[track] = transaction->gateRevisions[track];
            if (changed) nativeTrackFxApplySemanticRevision_[track].fetch_add(1U, std::memory_order_acq_rel);
            nativeTrackFxApplyFaultRevision_[track].store(0U, std::memory_order_release);
            // Applied revision is published only after this block renders.
        }
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            nativePerTrackFxBanks_[track].swapPrepared(transaction->candidateFxBanks[track + 2U]);
            nativeBaseLoopTransportConfigs_[track] = memory.loopTransports[track];
            nativeLoopTransportRuntimeRevision_[track] = nativeLoopTransportRequestedRevision_[track];
            nativeLoopTransportAppliedRevision_[track].store(nativeLoopTransportRuntimeRevision_[track], std::memory_order_release);
            nativeLoopTransportFaultRevision_[track].store(0U, std::memory_order_release);
            const auto panRevision = nativePanRequestedRevision_[track].load(std::memory_order_relaxed) + 1U;
            nativeTrackRequestedPans_[track].store(memory.trackPans[track], std::memory_order_relaxed);
            nativePanRequestedRevision_[track].store(panRevision, std::memory_order_release);
            const auto dubRevision = nativeDubModeRequestedRevision_[track].load(std::memory_order_relaxed) + 1U;
            (void)looperForTrack(track).setDubMode(memory.dubModes[track]);
            nativeTrackDubModes_[track].store(memory.dubModes[track], std::memory_order_release);
            nativeTrackRequestedDubModes_[track].store(memory.dubModes[track], std::memory_order_release);
            nativeDubModeRequestedRevision_[track].store(dubRevision, std::memory_order_release);
            nativeDubModeAppliedRevision_[track].store(dubRevision, std::memory_order_release);
        }
        applyNativeTrackPans();
        for (std::size_t bank = 0U; bank < memory.banks.size(); ++bank) {
            for (std::size_t slot = 0U; slot < NativeEffectBank::kSlotCount; ++slot) {
                const bool bypassed = memory.banks[bank][slot].bypassed;
                auto& flags = bank == 0U ? nativeInputCatalogSlotBypassed_ : bank == 1U ? nativeCatalogSlotBypassed_ : nativePerTrackSlotBypassed_[bank - 2U];
                flags[slot] = bypassed;
                auto& published = bank < 2U ? nativeSharedFxPublished_[bank][slot] : nativePerTrackFxPublished_[bank - 2U][slot];
                auto& revision = bank < 2U ? nativeSharedSlotRevision_[bank][slot] : nativePerTrackSlotRevision_[bank - 2U][slot];
                published.appliedBypassed.store(bypassed, std::memory_order_release);
                published.processingFaulted.store(false, std::memory_order_release);
                published.appliedRevision.store(++revision, std::memory_order_release);
            }
        }
        // Fully validated before publication; these fixed-storage operations
        // neither allocate nor destroy DSP objects at the callback boundary.
        midiRhythmOverride_.store(-1, std::memory_order_release);
        (void)nativeRhythmEngine_.setConfig(memory.rhythm, callbackFrameCursor_);
        nativeTempoAppliedBpmBits_.store(originalTempoBits(memory.rhythm.bpm), std::memory_order_release);
        nativeTempoAppliedRevision_.store(nativeTempoRequestedRevision_, std::memory_order_release);
        nativeTempoAppliedValid_.store(true, std::memory_order_release);
        applyOfficialSourceTransports();
    }

    rc505Rate_ = 0U;
    // PCM and its archive metadata publish in this same callback generation.
    // The callback reads preallocated integer bits only; conversion and JSON
    // work remain on control threads.
    for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
        recordingTempoCandidateValid_[index] = firstTakeEligible_[index] = false;
        firstTakeEstimate_[index].store(0.0, std::memory_order_release);
        originalTempoBpmBits_[index].store(transaction->candidateOriginalTempoBits[index], std::memory_order_release);
    }

    for (std::size_t index = 0U; index < kNativeTrackCount; ++index) {
        const auto state = transaction->frameCounts[index] == 0U ? LooperState::Empty : LooperState::Stopped;
        trackStates_[index].store(static_cast<int>(state), std::memory_order_release);
        trackProgress_[index].store(0.0f, std::memory_order_release);
        advanceProjectRevision(trackContentRevision_[index]);
        // Do not clear/destroy history buffers on the callback. The terminal
        // status is reclaimed by finalizeProjectImportLocked on the control
        // thread after this release-published acknowledgement.
        recordingHistoryPending_[index] = false;
        overdubSnapshotReady_[index].store(false, std::memory_order_release);
        overdubSnapshotFrames_[index].store(0U, std::memory_order_release);
        historyPcmActive_[index].store(false, std::memory_order_release);
        historyCanUndo_[index].store(false, std::memory_order_release);
        historyCanRedo_[index].store(false, std::memory_order_release);
        historyFailure_[index].store(NativeHistoryFailure::None, std::memory_order_release);
    }
    advanceProjectRevision(projectContentRevision_);
    projectImportCommittedContentRevision_.store(projectContentRevision_.load(std::memory_order_acquire), std::memory_order_release);
    projectImportCancelledByCallback_.store(false, std::memory_order_release);
    projectImportState_.store(NativeProjectImportState::Committed, std::memory_order_release);
    return true;
}

void NativeAudioCore::updateLastErrorLocked(const std::string& error) const {
    lastError_ = error;
}

const DeviceDescriptor* NativeAudioCore::findDeviceLocked(const std::vector<DeviceDescriptor>& devices, const std::string& id) const {
    const auto match = std::find_if(devices.begin(), devices.end(), [&id](const DeviceDescriptor& device) {
        return device.id == id;
    });
    return match == devices.end() ? nullptr : &(*match);
}

int NativeAudioCore::audioCallback(
    void* outputBuffer,
    void* inputBuffer,
    unsigned int nBufferFrames,
    double,
    RtAudioStreamStatus status,
    void* userData
) {
    auto& core = *static_cast<NativeAudioCore*>(userData);
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
    if (const auto hook = callbackBeforeEnterTestHook_.load(std::memory_order_acquire)) {
        hook(callbackBeforeEnterTestContext_.load(std::memory_order_acquire));
    }
#endif
    CallbackExecutionGuard guard(core);
    if (!guard.entered) {
        if (outputBuffer != nullptr && nBufferFrames <= kMaxCallbackFrames) {
            std::fill_n(static_cast<float*>(outputBuffer), static_cast<std::size_t>(nBufferFrames) * core.deviceOutputChannels_, 0.0f);
        }
        return 0;
    }
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
    if (const auto hook = callbackEntryTestHook_.load(std::memory_order_acquire)) {
        hook(callbackEntryTestContext_.load(std::memory_order_acquire));
    }
#endif
    if (outputBuffer == nullptr || core.deviceOutputChannels_ == 2U || nBufferFrames > kMaxCallbackFrames) {
        return core.handleAudioCallback(outputBuffer, inputBuffer, nBufferFrames, status);
    }
    auto* stereo = core.monoOutputScratch_.data();
    const auto result = core.handleAudioCallback(stereo, inputBuffer, nBufferFrames, status);
    auto* mono = static_cast<float*>(outputBuffer);
    for (unsigned int frame = 0U; frame < nBufferFrames; ++frame) {
        mono[frame] = (stereo[frame * 2U] + stereo[frame * 2U + 1U]) * 0.5f;
    }
    return result;
}

int NativeAudioCore::inputAudioCallback(
    void*,
    void* inputBuffer,
    unsigned int nBufferFrames,
    double,
    RtAudioStreamStatus status,
    void* userData
) {
    auto& core = *static_cast<NativeAudioCore*>(userData);
    CallbackExecutionGuard guard(core);
    if (!guard.entered) return 0;
    return core.handleInputAudioCallback(inputBuffer, nBufferFrames, status);
}

int NativeAudioCore::outputAudioCallback(
    void* outputBuffer,
    void*,
    unsigned int nBufferFrames,
    double,
    RtAudioStreamStatus status,
    void* userData
) {
    auto& core = *static_cast<NativeAudioCore*>(userData);
    CallbackExecutionGuard guard(core);
    if (!guard.entered) {
        if (outputBuffer != nullptr && nBufferFrames <= kMaxCallbackFrames) {
            std::fill_n(static_cast<float*>(outputBuffer), static_cast<std::size_t>(nBufferFrames) * core.deviceOutputChannels_, 0.0f);
        }
        return 0;
    }
    return core.handleOutputAudioCallback(outputBuffer, nBufferFrames, status);
}

NativeAudioCore::CallbackExecutionGuard::CallbackExecutionGuard(NativeAudioCore& owner) noexcept
    : core(owner), entered(owner.enterCallback()) {}

NativeAudioCore::CallbackExecutionGuard::~CallbackExecutionGuard() noexcept {
    if (entered) core.leaveCallback();
}

bool NativeAudioCore::enterCallback() noexcept {
    auto state = callbackExecutionState_.load(std::memory_order_acquire);
    for (;;) {
        if ((state & kCallbackGateClosed) != 0U || (state & kCallbackGateCountMask) == kCallbackGateCountMask) {
            return false;
        }
        if (callbackExecutionState_.compare_exchange_weak(state, state + 1U,
                std::memory_order_acq_rel, std::memory_order_acquire)) {
            return true;
        }
    }
}

void NativeAudioCore::leaveCallback() noexcept {
    callbackExecutionState_.fetch_sub(1U, std::memory_order_acq_rel);
}

int NativeAudioCore::handleAudioCallback(
    void* outputBuffer,
    void* inputBuffer,
    unsigned int nBufferFrames,
    RtAudioStreamStatus status
) {
    CallbackTelemetryScope telemetry(*this, 0U, outputBuffer, inputBuffer, nBufferFrames, status);
    std::array<unsigned int, kNativeTrackCount> poppedTrackCommands{};
    const auto settlePoppedTrackCommands = [this, &poppedTrackCommands]() noexcept {
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            const auto count = poppedTrackCommands[track];
            if (count == 0U) continue;
            trackStates_[track].store(static_cast<int>(looperForTrack(track).state()), std::memory_order_release);
            pendingTrackStateCommands_[track].fetch_sub(count, std::memory_order_acq_rel);
        }
    };
    if (status != 0) {
    xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
  }

    callbackTicks_.fetch_add(1, std::memory_order_acq_rel);

    (void)processHistoryPinAtCallback();
    const bool loopSnapshotPinned = processLoopSnapshotRequestAtCallback();
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) { applyNativeDubModeCommands(); applyNativeTrackPans(); }
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) {
        // Commands accepted after this boundary use the next block's settings.
        const auto count = commandQueue_.size();
        applyNativeRhythmCommands();
        prepareRc505Callback();
        Command command{};
        for (std::size_t n = 0U; n < count && commandQueue_.pop(command); ++n) {
            dispatchRc505Command(command);
            if (command.type != CommandType::SetRecordAction && command.type != CommandType::SetMonitoring &&
                command.trackIndex < kNativeTrackCount) {
                ++poppedTrackCommands[command.trackIndex];
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
                const auto hook = callbackCommandTestHook_.load(std::memory_order_acquire);
                if (hook != nullptr) hook(callbackCommandTestContext_.load(std::memory_order_acquire), command.trackIndex);
#endif
            }
        }
    }
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) {
        (void)applyProjectImportAtCallback();
    }

    applyOutputStageCommands();
    applyNativeReverbCommands();
    applyNativeFractionalDelayCommands();
    applyNativeCompressorCommands();
    applyNativeChorusCommands();
    applyNativePhaserCommands();
    applyNativeCatalogFxCommands();
    applyNativeSharedFxBankAtCallback();
    applyNativeTrackFxApplyCommands();
    applyNativePitchCommands();
    // A restore pin protects direct LooperCore metadata/sample mutation. Defer
    // queued loop-transport changes until the callback has acknowledged unpin.
    if (historyPinnedTrackIndex_ == kNativeTrackCount) applyNativeLoopTransportCommands();
    synchronizeOscVocSlotClocks(nativeInputFxBank_, callbackFrameCursor_);
    synchronizeOscVocSlotClocks(outputStage_->trackFxBank(), callbackFrameCursor_);
    synchronizeHrmAutoSlotClocks(nativeInputFxBank_, callbackFrameCursor_);
    synchronizeHrmAutoSlotClocks(outputStage_->trackFxBank(), callbackFrameCursor_);

    NativePitchRouteDecision pitchRoute{};
    auto stats = processNativeTracksForCallback(
        static_cast<const float*>(inputBuffer),
        static_cast<float*>(outputBuffer),
        nBufferFrames,
        inputChannels_,
        &pitchRoute
    );
    settlePoppedTrackCommands();
    callbackFrameCursor_ += nBufferFrames;
    publishedCallbackFrameCursor_.store(callbackFrameCursor_, std::memory_order_release);
    publishNativeRhythmPhase(callbackFrameCursor_);

    looperState_.store(static_cast<int>(stats.state), std::memory_order_release);
    loopProgress_.store(stats.loopProgress, std::memory_order_release);
    inputPeak_.store(stats.inputPeak, std::memory_order_release);
    outputPeak_.store(stats.outputPeak, std::memory_order_release);
    nativePitchActive_.store(pitchRoute.useProcessor, std::memory_order_release);
    nativePitchFallbackReason_.store(pitchRoute.fallbackReason, std::memory_order_release);
    const bool monoPitchMode = nativePitchRuntimeMode_ == NativePitchMode::LiveMonoKeepPitch;
    nativePitchVoiced_.store(monoPitchMode && nativePitchProcessor_->voiced(), std::memory_order_release);
    nativePitchFrequencyHz_.store(monoPitchMode ? nativePitchProcessor_->frequencyHz() : 0.0f, std::memory_order_release);
    nativePitchConfidence_.store(monoPitchMode ? nativePitchProcessor_->confidence() : 0.0f, std::memory_order_release);
    return 0;
}

int NativeAudioCore::handleInputAudioCallback(
    void* inputBuffer,
    unsigned int nBufferFrames,
    RtAudioStreamStatus status
) {
    CallbackTelemetryScope telemetry(*this, 1U, nullptr, inputBuffer, nBufferFrames, status);
    std::array<unsigned int, kNativeTrackCount> poppedTrackCommands{};
    const auto settlePoppedTrackCommands = [this, &poppedTrackCommands]() noexcept {
        for (std::size_t track = 0U; track < kNativeTrackCount; ++track) {
            const auto count = poppedTrackCommands[track];
            if (count == 0U) continue;
            trackStates_[track].store(static_cast<int>(looperForTrack(track).state()), std::memory_order_release);
            pendingTrackStateCommands_[track].fetch_sub(count, std::memory_order_acq_rel);
        }
    };
    if (status != 0) {
        xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
    }

    callbackTicks_.fetch_add(1, std::memory_order_acq_rel);

    (void)processHistoryPinAtCallback();
    const bool loopSnapshotPinned = processLoopSnapshotRequestAtCallback();
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) { applyNativeDubModeCommands(); applyNativeTrackPans(); }
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) {
        // Commands accepted after this boundary use the next block's settings.
        const auto count = commandQueue_.size();
        applyNativeRhythmCommands();
        prepareRc505Callback();
        Command command{};
        for (std::size_t n = 0U; n < count && commandQueue_.pop(command); ++n) {
            dispatchRc505Command(command);
            if (command.type != CommandType::SetRecordAction && command.type != CommandType::SetMonitoring &&
                command.trackIndex < kNativeTrackCount) {
                ++poppedTrackCommands[command.trackIndex];
#if defined(NATIVE_CALLBACK_NO_HARDWARE)
                const auto hook = callbackCommandTestHook_.load(std::memory_order_acquire);
                if (hook != nullptr) hook(callbackCommandTestContext_.load(std::memory_order_acquire), command.trackIndex);
#endif
            }
        }
    }
    if (!loopSnapshotPinned && historyPinnedTrackIndex_ == kNativeTrackCount) {
        (void)applyProjectImportAtCallback();
    }

    applyOutputStageCommands();
    applyNativeReverbCommands();
    applyNativeFractionalDelayCommands();
    applyNativeCompressorCommands();
    applyNativeChorusCommands();
    applyNativePhaserCommands();
    applyNativeCatalogFxCommands();
    applyNativeSharedFxBankAtCallback();
    applyNativeTrackFxApplyCommands();
    applyNativePitchCommands();
    if (historyPinnedTrackIndex_ == kNativeTrackCount) applyNativeLoopTransportCommands();
    synchronizeOscVocSlotClocks(nativeInputFxBank_, callbackFrameCursor_);
    synchronizeOscVocSlotClocks(outputStage_->trackFxBank(), callbackFrameCursor_);

    bool pitchPlaybackRequested = false;
    synchronizeHrmAutoSlotClocks(nativeInputFxBank_, callbackFrameCursor_);
    synchronizeHrmAutoSlotClocks(outputStage_->trackFxBank(), callbackFrameCursor_);
    for (std::size_t trackIndex = 0U; trackIndex < kNativeTrackCount; ++trackIndex) {
        if (historyPinSuppressesPlayback(trackIndex)) continue;
        const auto state = looperForTrack(trackIndex).state();
        pitchPlaybackRequested = pitchPlaybackRequested ||
            (state == LooperState::Playing || state == LooperState::Overdubbing);
    }
    pitchPlaybackRequested = pitchPlaybackRequested && nativePitchRuntimeEnabled_;
    NativePitchRouteDecision pitchRoute{};

    if (nBufferFrames > kMaxCallbackFrames) {
        settlePoppedTrackCommands();
        prepareVocoderCarriers(nBufferFrames); // Publish unavailable, never retain a preceding Ready tap.
        xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
        callbackFrameCursor_ += nBufferFrames;
        publishedCallbackFrameCursor_.store(callbackFrameCursor_, std::memory_order_release);
        publishNativeRhythmPhase(callbackFrameCursor_, false);
        nativePitchActive_.store(false, std::memory_order_release);
        nativePitchFallbackReason_.store(pitchPlaybackRequested
            ? NativePitchFallbackReason::PlaybackBufferUnavailable
            : NativePitchFallbackReason::NotRequested, std::memory_order_release);
        return 0;
    }

    auto* output = monoOutputScratch_.data();
    auto stats = processNativeTracksForCallback(
        static_cast<const float*>(inputBuffer),
        output,
        nBufferFrames,
        inputChannels_,
        &pitchRoute
    );
    settlePoppedTrackCommands();
    callbackFrameCursor_ += nBufferFrames;
    publishedCallbackFrameCursor_.store(callbackFrameCursor_, std::memory_order_release);
    publishNativeRhythmPhase(callbackFrameCursor_);

    if (!outputQueue_.push(output, nBufferFrames)) {
        telemetryAudioQueueOverflow_.fetch_add(1U,std::memory_order_relaxed);
        xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
    }

    looperState_.store(static_cast<int>(stats.state), std::memory_order_release);
    loopProgress_.store(stats.loopProgress, std::memory_order_release);
    inputPeak_.store(stats.inputPeak, std::memory_order_release);
    outputPeak_.store(stats.outputPeak, std::memory_order_release);
    nativePitchActive_.store(pitchRoute.useProcessor, std::memory_order_release);
    nativePitchFallbackReason_.store(pitchRoute.fallbackReason, std::memory_order_release);
    const bool monoPitchMode = nativePitchRuntimeMode_ == NativePitchMode::LiveMonoKeepPitch;
    nativePitchVoiced_.store(monoPitchMode && nativePitchProcessor_->voiced(), std::memory_order_release);
    nativePitchFrequencyHz_.store(monoPitchMode ? nativePitchProcessor_->frequencyHz() : 0.0f, std::memory_order_release);
    nativePitchConfidence_.store(monoPitchMode ? nativePitchProcessor_->confidence() : 0.0f, std::memory_order_release);
    return 0;
}

int NativeAudioCore::handleOutputAudioCallback(
    void* outputBuffer,
    unsigned int nBufferFrames,
    RtAudioStreamStatus status
) {
    CallbackTelemetryScope telemetry(*this, 2U, outputBuffer, nullptr, nBufferFrames, status);
    if (status != 0) {
        xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
    }

    auto* output = static_cast<float*>(outputBuffer);
    if (output == nullptr) {
        return 0;
    }

    const auto channels = deviceOutputChannels_;
    std::fill_n(output, static_cast<std::size_t>(nBufferFrames) * channels, 0.0f);

    if (!renderPrimed_.load(std::memory_order_acquire)) {
        const auto primeFrames = std::max(nBufferFrames, inputBufferFrames_ * 2U);
        if (outputQueue_.size() < primeFrames) return 0;
        renderPrimed_.store(true, std::memory_order_release);
    }

    if (outputQueue_.pop(output, nBufferFrames, channels) != nBufferFrames) {
        telemetryAudioQueueUnderflow_.fetch_add(1U,std::memory_order_relaxed);
        xrunsOrDropouts_.fetch_add(1, std::memory_order_acq_rel);
        renderPrimed_.store(false, std::memory_order_release);
    }
    return 0;
}

bool NativeAudioCore::SplitOutputQueue::push(const float* input, std::size_t frames) noexcept {
    const auto write = write_.load(std::memory_order_relaxed);
    const auto read = read_.load(std::memory_order_acquire);
    if (frames > kCapacity - (write - read)) return false;
    const auto offset = write % kCapacity;
    const auto first = std::min(frames, kCapacity - offset);
    std::copy_n(input, first * 2U, samples_.data() + offset * 2U);
    std::copy_n(input + first * 2U, (frames - first) * 2U, samples_.data());
    write_.store(write + frames, std::memory_order_release);
    return true;
}

std::size_t NativeAudioCore::SplitOutputQueue::pop(float* output, std::size_t frames, unsigned int channels) noexcept {
    const auto read = read_.load(std::memory_order_relaxed);
    const auto count = std::min(frames, write_.load(std::memory_order_acquire) - read);
    if (channels == 2U) {
        const auto offset = read % kCapacity;
        const auto first = std::min(count, kCapacity - offset);
        std::copy_n(samples_.data() + offset * 2U, first * 2U, output);
        std::copy_n(samples_.data(), (count - first) * 2U, output + first * 2U);
    } else {
        for (std::size_t frame = 0U; frame < count; ++frame) {
            const auto offset = ((read + frame) % kCapacity) * 2U;
            output[frame] = (samples_[offset] + samples_[offset + 1U]) * 0.5f;
        }
    }
    read_.store(read + count, std::memory_order_release);
    return count;
}

std::size_t NativeAudioCore::SplitOutputQueue::size() const noexcept {
    return write_.load(std::memory_order_acquire) - read_.load(std::memory_order_relaxed);
}

void NativeAudioCore::SplitOutputQueue::clear() noexcept {
    read_.store(0U, std::memory_order_relaxed);
    write_.store(0U, std::memory_order_relaxed);
}

} // namespace webrc::native
