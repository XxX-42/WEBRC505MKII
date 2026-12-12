#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

#include "native_rhythm_catalog.hpp"

namespace webrc::native {

enum class NativeRhythmVariation : std::uint8_t {
    A = 0,
    B,
    C,
    D,
};

enum class NativeRhythmSection : std::uint8_t {
    Main = 0,
    Intro,
    Ending,
    Fill,
};

enum class NativeRhythmQuantizeGrid : std::uint8_t {
    Sixteenth = 0,
    Eighth,
    Quarter,
};

struct NativeRhythmConfig {
    bool enabled = false;
    double bpm = 120.0;
    std::uint8_t kitIndex = 1;
    NativeRhythmVariation variation = NativeRhythmVariation::A;
    NativeRhythmSection section = NativeRhythmSection::Main;
    // Stable one-based selection into the metadata-only 240-pattern catalog.
    std::uint16_t patternIndex = 1U;
    unsigned int swingPercent = 50U;
    NativeRhythmQuantizeGrid quantizeGrid = NativeRhythmQuantizeGrid::Sixteenth;
    unsigned int volume = 50U;
};

// Read-only projection of the callback-owned Native Rhythm timeline. Frame
// bounds use the same rounded sixteenth-grid scheduler as rendered events.
struct NativeRhythmPhaseSnapshot {
    bool available = false;
    std::uint64_t epoch = 0U;
    std::uint64_t sampleFrame = 0U;
    std::uint64_t originFrame = 0U;
    std::uint64_t measureOrdinal = 0U;
    std::uint64_t measureStartFrame = 0U;
    std::uint64_t nextMeasureFrame = 0U;
    unsigned int meterNumerator = 0U;
    unsigned int meterDenominator = 0U;
};

// Clean-room procedural renderer whose meter and descriptive style cues come
// from the metadata-only Browser catalog. It never reads or reconstructs
// factory MIDI, event sequences, or samples. All DSP state is fixed-size and
// owned by the audio thread.
class NativeRhythmEngine final {
public:
    // Optional event trace for deterministic cross-runtime conformance tests.
    // The callback runs on the audio thread, so it must be noexcept and must
    // not allocate, block, or retain the instrument name pointer.
    using EventTraceCallback = void (*)(
        void* context,
        std::uint64_t frame,
        std::uint8_t instrument,
        float velocity,
        std::uint32_t seed
    ) noexcept;

    [[nodiscard]] bool prepare(unsigned int sampleRate) noexcept;
    [[nodiscard]] bool setConfig(const NativeRhythmConfig& config, std::uint64_t startFrame) noexcept;
    [[nodiscard]] bool setTempoPreservingPhase(double bpm, std::uint64_t frame) noexcept;
    [[nodiscard]] const NativeRhythmConfig& config() const noexcept { return config_; }
    void setEventTraceCallbackForTesting(EventTraceCallback callback, void* context) noexcept {
        eventTraceCallback_ = callback;
        eventTraceContext_ = context;
    }

    // Add generated drums to an already-rendered interleaved output block. This
    // operation performs no allocation, locking, I/O, or logging.
    void processAdditive(
        float* interleaved,
        unsigned int frames,
        unsigned int channels,
        std::uint64_t startFrame
    ) noexcept;

    void reset() noexcept;

    [[nodiscard]] unsigned int sampleRate() const noexcept { return sampleRate_; }
    [[nodiscard]] bool enabled() const noexcept { return config_.enabled; }
    [[nodiscard]] std::size_t activeVoiceCount() const noexcept;
    [[nodiscard]] std::uint16_t patternIndex() const noexcept { return config_.patternIndex; }
    [[nodiscard]] const NativeRhythmPatternMetadata& patternMetadata() const noexcept { return *pattern_; }
    [[nodiscard]] unsigned int meterNumerator() const noexcept { return meterNumerator_; }
    [[nodiscard]] unsigned int meterDenominator() const noexcept { return meterDenominator_; }
    [[nodiscard]] unsigned int stepsPerBeat() const noexcept { return stepsPerBeat_; }
    [[nodiscard]] unsigned int stepsPerBar() const noexcept { return stepsPerBar_; }
    [[nodiscard]] std::uint64_t nextScheduledStepFrame() const noexcept { return nextStepFrame_; }
    [[nodiscard]] std::uint64_t scheduledStepOrdinal() const noexcept { return stepOrdinal_; }
    [[nodiscard]] std::uint64_t phaseEpoch() const noexcept { return phaseEpoch_; }
    [[nodiscard]] NativeRhythmPhaseSnapshot phaseSnapshotAt(std::uint64_t sampleFrame) const noexcept;

private:
    friend struct NativeRhythmEngineTestAccess;
    enum class Instrument : std::uint8_t {
        Kick = 0,
        Snare,
        ClosedHat,
        OpenHat,
        Tom,
        Ride,
        Clap,
        Brush,
    };

    struct KitTimbre {
        float kickHz;
        float kickPitchDropHz;
        float kickDecayMs;
        float snareHz;
        float snareNoiseMix;
        float snareDecayMs;
        float hatCutoffHz;
        float hatDecayMs;
        float tomHz;
        float tomDecayMs;
        float velocityExponent;
    };

    struct Voice {
        bool active = false;
        Instrument instrument = Instrument::Kick;
        std::uint64_t startFrame = 0;
        std::uint64_t endFrame = 0;
        float amplitude = 0.0f;
        float envelope = 1.0f;
        float envelopeDecay = 1.0f;
        float phase = 0.0f;
        float secondaryPhase = 0.0f;
        float phaseIncrement = 0.0f;
        float secondaryIncrement = 0.0f;
        float pitchDropEnvelope = 1.0f;
        float pitchDropDecay = 1.0f;
        float initialHz = 0.0f;
        float settledHz = 0.0f;
        float noiseMix = 0.0f;
        float previousNoise = 0.0f;
        std::uint32_t randomState = 1;
    };

    [[nodiscard]] static bool isValidConfig(const NativeRhythmConfig& config) noexcept;
    [[nodiscard]] const KitTimbre& activeTimbre() const noexcept;
    void scheduleStep(std::uint64_t ordinal, std::uint64_t renderedFrame) noexcept;
    void startVoice(Instrument instrument, float velocity, std::uint64_t seed, std::uint64_t frame) noexcept;
    [[nodiscard]] float processVoice(Voice& voice, std::uint64_t frame) noexcept;
    [[nodiscard]] float nextNoise(Voice& voice) noexcept;
    [[nodiscard]] static std::uint32_t mixSeed(std::uint32_t value) noexcept;
    [[nodiscard]] static std::uint32_t nextRandom(std::uint32_t& state) noexcept;
    void updateNextStepFrame() noexcept;
    [[nodiscard]] bool scheduledFrameForStepOrdinal(std::uint64_t stepOrdinal,
        std::uint64_t& absoluteFrame) const noexcept;
    void advancePhaseEpoch() noexcept;

    static constexpr std::size_t kMaxVoices = 16;
    std::array<Voice, kMaxVoices> voices_{};
    NativeRhythmConfig config_{};
    const NativeRhythmPatternMetadata* pattern_ = nativeRhythmPatternByIndex(1U);
    unsigned int sampleRate_ = 0;
    unsigned int meterNumerator_ = 4U;
    unsigned int meterDenominator_ = 4U;
    unsigned int stepsPerBeat_ = 4U;
    unsigned int stepsPerBar_ = 16U;
    std::uint64_t timelineOriginFrame_ = 0;
    // Signed correction to the virtual frame of step zero. Slowing a rhythm
    // early in a session can move this projection before audio frame zero.
    double tempoOffsetFrames_ = 0.0;
    std::uint64_t stepOrdinal_ = 0;
    std::uint64_t nextStepFrame_ = 0;
    std::uint64_t phaseEpoch_ = 0U;
    std::uint32_t patternSeed_ = 0U;
    std::uint32_t eventOrdinal_ = 0U;
    std::uint64_t eventSeedBar_ = 0U;
    bool eventSeedBarInitialized_ = false;
    EventTraceCallback eventTraceCallback_ = nullptr;
    void* eventTraceContext_ = nullptr;
};

[[nodiscard]] const char* nativeRhythmVariationToString(NativeRhythmVariation variation) noexcept;
[[nodiscard]] const char* nativeRhythmSectionToString(NativeRhythmSection section) noexcept;
[[nodiscard]] const char* nativeRhythmQuantizeGridToString(NativeRhythmQuantizeGrid grid) noexcept;
[[nodiscard]] bool nativeRhythmVariationFromString(const char* raw, NativeRhythmVariation& variation) noexcept;
[[nodiscard]] bool nativeRhythmSectionFromString(const char* raw, NativeRhythmSection& section) noexcept;
[[nodiscard]] bool nativeRhythmQuantizeGridFromString(const char* raw, NativeRhythmQuantizeGrid& grid) noexcept;

} // namespace webrc::native
