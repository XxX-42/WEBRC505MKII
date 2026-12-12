#include "native_rhythm_engine.hpp"

#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <new>
#include <string_view>

using namespace webrc::native;

namespace webrc::native {
struct NativeRhythmEngineTestAccess {
    static void setMeterForFrameMathTest(NativeRhythmEngine& engine,
            unsigned int numerator, unsigned int denominator) {
        engine.meterNumerator_ = numerator;
        engine.meterDenominator_ = denominator;
        engine.stepsPerBeat_ = 16U / denominator;
        engine.stepsPerBar_ = numerator * engine.stepsPerBeat_;
    }
    static std::uint64_t frameForStep(NativeRhythmEngine& engine, std::uint64_t stepOrdinal) {
        std::uint64_t frame = 0U;
        assert(engine.scheduledFrameForStepOrdinal(stepOrdinal, frame));
        return frame;
    }
};
} // namespace webrc::native

namespace {
bool trackingAllocations = false;
std::size_t allocationCount = 0U;
}

void* operator new(std::size_t size) {
    if (trackingAllocations) ++allocationCount;
    if (void* memory = std::malloc(size == 0U ? 1U : size)) return memory;
    throw std::bad_alloc();
}

void* operator new[](std::size_t size) {
    if (trackingAllocations) ++allocationCount;
    if (void* memory = std::malloc(size == 0U ? 1U : size)) return memory;
    throw std::bad_alloc();
}

void operator delete(void* memory) noexcept { std::free(memory); }
void operator delete[](void* memory) noexcept { std::free(memory); }
void operator delete(void* memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void* memory, std::size_t) noexcept { std::free(memory); }

namespace {

void testConfigValidationAndRoundTripNames() {
    NativeRhythmEngine engine;
    assert(!engine.prepare(0));
    assert(engine.prepare(48000));
    assert(!engine.enabled());

    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 120.0;
    config.kitIndex = 1;
    assert(engine.setConfig(config, 0));
    assert(engine.enabled());

    config.kitIndex = 17;
    assert(!engine.setConfig(config, 0));
    config.kitIndex = 1;
    config.bpm = 301.0;
    assert(!engine.setConfig(config, 0));
    config.bpm = 120.0;
    config.patternIndex = 0U;
    assert(!engine.setConfig(config, 0U));
    config.patternIndex = 241U;
    assert(!engine.setConfig(config, 0U));
    config.patternIndex = 1U;

    NativeRhythmVariation variation = NativeRhythmVariation::A;
    NativeRhythmSection section = NativeRhythmSection::Main;
    NativeRhythmQuantizeGrid quantizeGrid = NativeRhythmQuantizeGrid::Sixteenth;
    assert(nativeRhythmVariationFromString("D", variation));
    assert(variation == NativeRhythmVariation::D);
    assert(nativeRhythmSectionFromString("fill", section));
    assert(section == NativeRhythmSection::Fill);
    assert(nativeRhythmQuantizeGridFromString("1/8", quantizeGrid));
    assert(quantizeGrid == NativeRhythmQuantizeGrid::Eighth);
    assert(std::string_view(nativeRhythmQuantizeGridToString(quantizeGrid)) == "1/8");
    assert(nativeRhythmQuantizeGridFromString("1/4", quantizeGrid));
    assert(quantizeGrid == NativeRhythmQuantizeGrid::Quarter);
    assert(!nativeRhythmQuantizeGridFromString("1/32", quantizeGrid));
    assert(!nativeRhythmVariationFromString("E", variation));
    assert(!nativeRhythmSectionFromString("factory", section));

    config.bpm = 39.99;
    assert(!engine.setConfig(config, 0U));
    config.bpm = 40.0;
    assert(engine.setConfig(config, 0U));
    config.swingPercent = 49U;
    assert(!engine.setConfig(config, 0U));
    config.swingPercent = 76U;
    assert(!engine.setConfig(config, 0U));
    config.swingPercent = 50U;
    config.volume = 101U;
    assert(!engine.setConfig(config, 0U));
    config.volume = 50U;
    config.quantizeGrid = static_cast<NativeRhythmQuantizeGrid>(99U);
    assert(!engine.setConfig(config, 0U));
}

void testEmptyDisabledRendererPassesThrough() {
    NativeRhythmEngine engine;
    assert(engine.prepare(48000));
    const std::array<float, 128> initial{{
        0.3f, -0.3f, 0.2f, -0.2f, 0.1f, -0.1f, 0.0f, 0.0f,
    }};
    std::array<float, 128> output = initial;
    engine.processAdditive(output.data(), 64, 2, 1000);
    for (std::size_t index = 0; index < output.size(); ++index) {
        assert(output[index] == initial[index]);
    }
    assert(engine.activeVoiceCount() == 0);
}

void testMetadataOnlyPatternCatalogIsStableAndComplete() {
    NativeRhythmEngine availabilityEngine;
    assert(availabilityEngine.prepare(8000U));
    assert(kNativeRhythmPatternCatalog.size() == 240U);
    for (std::size_t index = 0U; index < kNativeRhythmPatternCatalog.size(); ++index) {
        const auto& metadata = kNativeRhythmPatternCatalog[index];
        const auto expectedIndex = static_cast<std::uint16_t>(index + 1U);
        std::array<char, 11U> expectedId{};
        std::array<char, 8U> expectedBeat{};
        (void)std::snprintf(expectedId.data(), expectedId.size(), "rhythm-%03u", static_cast<unsigned int>(expectedIndex));
        (void)std::snprintf(expectedBeat.data(), expectedBeat.size(), "%u/%u",
            static_cast<unsigned int>(metadata.meterNumerator), static_cast<unsigned int>(metadata.meterDenominator));
        assert(metadata.globalIndex == expectedIndex);
        assert(metadata.id == expectedId.data());
        assert(!metadata.genre.empty() && !metadata.pattern.empty());
        assert(metadata.beat == expectedBeat.data());
        assert(metadata.variationCount == 4U);
        assert(metadata.sourceSectionSupport == "supported globally");
        assert(nativeRhythmPatternByIndex(expectedIndex) == &metadata);
        assert(nativeRhythmPatternById(metadata.id) == &metadata);
        assert(metadata.meterNumerator >= 2U && metadata.meterNumerator <= 15U);
        assert(metadata.meterDenominator == 4U || metadata.meterDenominator == 8U);
        assert(16U % metadata.meterDenominator == 0U);

        NativeRhythmConfig config;
        config.patternIndex = expectedIndex;
        for (unsigned int variation = 0U; variation < 4U; ++variation) {
            config.variation = static_cast<NativeRhythmVariation>(variation);
            const bool supported = variation + 1U <= metadata.variationCount;
            assert(availabilityEngine.setConfig(config, index) == supported);
        }
    }
    assert(nativeRhythmPatternByIndex(1U)->id == "rhythm-001");
    assert(nativeRhythmPatternByIndex(240U)->id == "rhythm-240");
    assert(nativeRhythmPatternByIndex(0U) == nullptr);
    assert(nativeRhythmPatternByIndex(241U) == nullptr);
    assert(nativeRhythmPatternById("rhythm-240")->genre == "USER");
    assert(nativeRhythmPatternById("rhythm-012")->beat == "3/4");
    assert(nativeRhythmPatternById("rhythm-229")->beat == "5/8");
    assert(nativeRhythmPatternById("rhythm-000") == nullptr);
    assert(nativeRhythmPatternById("rhythm-241") == nullptr);
    assert(nativeRhythmPatternById("rhythm-240")->sourceNote ==
        "User rhythm slot; official footnote says SMF patterns can be imported with RC-505mkII Rhythm Converter.");

    // Golden FNV-1a digest covers every row's one-based ID, labels, beat/meter,
    // variation count, source section note, and source note. It is derived from
    // Browser SOURCE_RHYTHM_ROWS and guards the native metadata projection.
    std::uint32_t digest = 0x811c9dc5U;
    const auto addByte = [&digest](std::uint8_t byte) {
        digest ^= byte;
        digest *= 0x01000193U;
    };
    const auto addText = [&addByte](std::string_view text) {
        for (const char character : text) addByte(static_cast<std::uint8_t>(character));
        addByte(0xffU);
    };
    for (const auto& metadata : kNativeRhythmPatternCatalog) {
        addByte(static_cast<std::uint8_t>(metadata.globalIndex & 0xffU));
        addByte(static_cast<std::uint8_t>((metadata.globalIndex >> 8U) & 0xffU));
        addText(metadata.id);
        addText(metadata.genre);
        addText(metadata.pattern);
        addText(metadata.beat);
        addByte(metadata.meterNumerator);
        addByte(metadata.meterDenominator);
        addByte(metadata.variationCount);
        addText(metadata.sourceSectionSupport);
        addText(metadata.sourceNote);
    }
    assert(digest == 0x45dfc074U);
}

void processUntil(NativeRhythmEngine& engine, std::uint64_t& cursor, std::uint64_t endFrame) {
    std::array<float, 2U * 127U> output{};
    unsigned int nextChunk = 13U;
    while (cursor < endFrame) {
        const auto remaining = endFrame - cursor;
        const auto frames = static_cast<unsigned int>(std::min<std::uint64_t>(remaining, nextChunk));
        output.fill(0.0f);
        engine.processAdditive(output.data(), frames, 2U, cursor);
        cursor += frames;
        nextChunk = nextChunk == 13U ? 127U : 13U;
    }
}

struct RhythmTraceEvent {
    std::uint64_t frame = 0U;
    std::uint8_t instrument = 0U;
    float velocity = 0.0f;
    std::uint32_t seed = 0U;
};

struct RhythmTraceBuffer {
    std::array<RhythmTraceEvent, 64U> events{};
    std::size_t count = 0U;
    bool overflow = false;
};

void captureRhythmEvent(void* context, std::uint64_t frame, std::uint8_t instrument,
    float velocity, std::uint32_t seed) noexcept {
    auto& trace = *static_cast<RhythmTraceBuffer*>(context);
    if (trace.count == trace.events.size()) {
        trace.overflow = true;
        return;
    }
    trace.events[trace.count++] = {frame, instrument, velocity, seed};
}

RhythmTraceBuffer renderOneBarTrace(std::uint8_t kitIndex) {
    constexpr unsigned int sampleRate = 8000U;
    constexpr std::uint64_t barFrames = 6400U; // 4/4 at 300 BPM, sample-frame grid.
    NativeRhythmEngine engine;
    assert(engine.prepare(sampleRate));
    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 300.0;
    config.patternIndex = 155U;
    config.kitIndex = kitIndex;
    config.variation = NativeRhythmVariation::A;
    config.section = NativeRhythmSection::Main;
    config.swingPercent = 50U;
    config.quantizeGrid = NativeRhythmQuantizeGrid::Sixteenth;
    assert(engine.setConfig(config, 0U));
    RhythmTraceBuffer trace;
    engine.setEventTraceCallbackForTesting(captureRhythmEvent, &trace);
    std::uint64_t cursor = 0U;
    processUntil(engine, cursor, barFrames);
    assert(!trace.overflow);
    return trace;
}

void testMetalEventsAndSeedsMatchTheBrowserCleanRoomTemplate() {
    auto studio = renderOneBarTrace(1U);
    const auto metal = renderOneBarTrace(6U);
    assert(studio.count == 12U && metal.count == 12U);
    for (std::size_t index = 0U; index < studio.count; ++index) {
        assert(studio.events[index].frame == metal.events[index].frame);
        assert(studio.events[index].instrument == metal.events[index].instrument);
        assert(studio.events[index].velocity == metal.events[index].velocity);
        assert(studio.events[index].seed == metal.events[index].seed);
    }

    // Row 155 is the first METAL clean-room pattern. Its fixed A/main template
    // matches Browser's kick/ride/closed-hat/snare event positions, velocities,
    // and worklet-salted seeds. This is event-plan parity, not factory MIDI.
    constexpr std::array<std::uint64_t, 12U> frames{{
        0U, 0U, 800U, 1600U, 1600U, 2400U, 3200U, 3200U, 4000U, 4800U, 4800U, 5600U,
    }};
    constexpr std::array<std::uint8_t, 12U> instruments{{
        0U, 5U, 2U, 2U, 1U, 2U, 0U, 5U, 2U, 2U, 1U, 2U,
    }};
    constexpr std::array<float, 12U> velocities{{
        90.0f, 49.0f, 35.0f, 54.0f, 73.0f, 36.0f, 63.0f, 54.0f, 38.0f, 52.0f, 71.0f, 33.0f,
    }};
    constexpr std::array<std::uint32_t, 12U> seeds{{
        4151351748U, 1416782739U, 3627109161U, 1844465452U, 3172365118U, 161238623U,
        3559059407U, 1875873158U, 1464211603U, 2318657179U, 3073645340U, 4060337768U,
    }};

    // Normalize simultaneous events using the same stable frame/instrument
    // order as the Browser template before checking the explicit golden.
    auto ordered = metal;
    constexpr std::array<const char*, 8U> instrumentNames{{
        "kick", "snare", "closedHat", "openHat", "tom", "ride", "clap", "brush",
    }};
    std::sort(ordered.events.begin(), ordered.events.begin() + static_cast<std::ptrdiff_t>(ordered.count),
        [&instrumentNames](const RhythmTraceEvent& left, const RhythmTraceEvent& right) {
            if (left.frame != right.frame) return left.frame < right.frame;
            return std::string_view(instrumentNames[left.instrument]) < std::string_view(instrumentNames[right.instrument]);
        });
    for (std::size_t index = 0U; index < ordered.count; ++index) {
        assert(ordered.events[index].frame == frames[index]);
        assert(ordered.events[index].instrument == instruments[index]);
        assert(ordered.events[index].velocity == velocities[index]);
        assert(ordered.events[index].seed == seeds[index]);
    }
}

std::uint64_t expectedSixteenthFrame(
    std::uint64_t startFrame,
    std::uint64_t stepOrdinal,
    unsigned int sampleRate,
    double bpm
) {
    const double offset = static_cast<double>(stepOrdinal) * static_cast<double>(sampleRate) * 15.0 / bpm;
    return startFrame + static_cast<std::uint64_t>(std::floor(offset + 0.5));
}

void testMeterAwareSampleFrameScheduling() {
    constexpr unsigned int sampleRate = 44100U;
    constexpr double bpm = 127.3;
    constexpr std::uint64_t startFrame = 321U;
    NativeRhythmEngine engine;
    assert(engine.prepare(sampleRate));

    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = bpm;
    config.kitIndex = 16U;
    config.patternIndex = 12U; // 3/4: twelve sixteenth-grid steps per bar.
    config.variation = NativeRhythmVariation::B;
    config.section = NativeRhythmSection::Main;
    assert(engine.setConfig(config, startFrame));
    assert(engine.patternIndex() == 12U);
    assert(engine.patternMetadata().id == "rhythm-012");
    assert(engine.meterNumerator() == 3U && engine.meterDenominator() == 4U);
    assert(engine.stepsPerBeat() == 4U && engine.stepsPerBar() == 12U);
    assert(engine.nextScheduledStepFrame() == startFrame);

    std::uint64_t cursor = startFrame;
    for (std::uint64_t ordinal = 0U; ordinal < 24U; ++ordinal) {
        const auto expectedFrame = expectedSixteenthFrame(startFrame, ordinal, sampleRate, bpm);
        assert(engine.scheduledStepOrdinal() == ordinal);
        assert(engine.nextScheduledStepFrame() == expectedFrame);
        processUntil(engine, cursor, expectedFrame);
        assert(engine.scheduledStepOrdinal() == ordinal);
        std::array<float, 2U> onset{};
        engine.processAdditive(onset.data(), 1U, 2U, expectedFrame);
        cursor = expectedFrame + 1U;
        assert(engine.scheduledStepOrdinal() == ordinal + 1U);
        assert(engine.nextScheduledStepFrame() == expectedSixteenthFrame(startFrame, ordinal + 1U, sampleRate, bpm));
        assert(std::isfinite(onset[0]) && std::isfinite(onset[1]));
        if (ordinal == 0U || ordinal == 12U) {
            assert(std::fabs(onset[0]) + std::fabs(onset[1]) > 1.0e-6f);
        }
    }
    const auto secondBarFrame = expectedSixteenthFrame(startFrame, 24U, sampleRate, bpm);
    assert(engine.scheduledStepOrdinal() == 24U);
    assert(engine.nextScheduledStepFrame() == secondBarFrame);

    // Reconfigure at a non-zero absolute frame to an eighth-note meter. The
    // scheduler restarts at that frame and uses ten 16th-grid steps per bar.
    config.patternIndex = 229U; // 5/8
    config.section = NativeRhythmSection::Fill;
    const std::uint64_t changedAt = cursor;
    assert(engine.setConfig(config, changedAt));
    assert(engine.patternMetadata().id == "rhythm-229");
    assert(engine.meterNumerator() == 5U && engine.meterDenominator() == 8U);
    assert(engine.stepsPerBeat() == 2U && engine.stepsPerBar() == 10U);
    assert(engine.scheduledStepOrdinal() == 0U);
    assert(engine.nextScheduledStepFrame() == changedAt);

    cursor = changedAt;
    for (std::uint64_t ordinal = 0U; ordinal < 20U; ++ordinal) {
        const auto expectedFrame = expectedSixteenthFrame(changedAt, ordinal, sampleRate, bpm);
        assert(engine.scheduledStepOrdinal() == ordinal);
        assert(engine.nextScheduledStepFrame() == expectedFrame);
        processUntil(engine, cursor, expectedFrame);
        assert(engine.scheduledStepOrdinal() == ordinal);
        std::array<float, 2U> onset{};
        engine.processAdditive(onset.data(), 1U, 2U, expectedFrame);
        cursor = expectedFrame + 1U;
        assert(engine.scheduledStepOrdinal() == ordinal + 1U);
        assert(engine.nextScheduledStepFrame() == expectedSixteenthFrame(changedAt, ordinal + 1U, sampleRate, bpm));
        if (ordinal == 0U || ordinal == 10U) {
            assert(std::fabs(onset[0]) + std::fabs(onset[1]) > 1.0e-6f);
        }
    }
    const auto fifthEighthBarFrame = expectedSixteenthFrame(changedAt, 20U, sampleRate, bpm);
    assert(engine.scheduledStepOrdinal() == 20U);
    assert(engine.nextScheduledStepFrame() == fifthEighthBarFrame);

    // A config change to another pattern updates meter and resets active voices
    // and scheduling without changing the stable synthetic kit selection.
    config.patternIndex = 231U;
    config.kitIndex = 16U;
    config.variation = NativeRhythmVariation::D;
    config.section = NativeRhythmSection::Ending;
    config.enabled = false;
    const std::uint64_t disabledAt = cursor;
    assert(engine.setConfig(config, disabledAt));
    assert(!engine.enabled());
    assert(engine.patternIndex() == 231U);
    assert(engine.stepsPerBar() == 14U);
    assert(engine.activeVoiceCount() == 0U);
}

void testRhythmPhaseSnapshotAndEpochReset() {
    constexpr unsigned int sampleRate = 44100U;
    constexpr double bpm = 127.3;
    constexpr std::uint64_t origin = 321U;
    NativeRhythmEngine engine;
    assert(engine.prepare(sampleRate));
    const auto preparedEpoch = engine.phaseEpoch();
    assert(preparedEpoch != 0U);
    assert(!engine.phaseSnapshotAt(origin).available);

    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = bpm;
    config.patternIndex = 12U; // 3/4
    assert(engine.setConfig(config, origin));
    const auto firstEpoch = engine.phaseEpoch();
    assert(firstEpoch > preparedEpoch);
    const auto firstMeasure = expectedSixteenthFrame(origin, 12U, sampleRate, bpm);
    const auto secondMeasure = expectedSixteenthFrame(origin, 24U, sampleRate, bpm);
    auto phase = engine.phaseSnapshotAt(origin);
    assert(phase.available && phase.epoch == firstEpoch && phase.originFrame == origin);
    assert(phase.sampleFrame == origin && phase.measureOrdinal == 0U);
    assert(phase.measureStartFrame == origin && phase.nextMeasureFrame == firstMeasure);
    assert(phase.meterNumerator == 3U && phase.meterDenominator == 4U);
    phase = engine.phaseSnapshotAt(firstMeasure - 1U);
    assert(phase.available && phase.measureOrdinal == 0U && phase.measureStartFrame == origin);
    assert(phase.nextMeasureFrame == firstMeasure);
    phase = engine.phaseSnapshotAt(firstMeasure);
    assert(phase.available && phase.measureOrdinal == 1U && phase.measureStartFrame == firstMeasure);
    assert(phase.nextMeasureFrame == secondMeasure);

    config.volume = 37U;
    assert(engine.setConfig(config, firstMeasure + 1U));
    assert(engine.phaseEpoch() == firstEpoch); // A gain-only edit does not restart phase.

    config.patternIndex = 229U; // 5/8
    const std::uint64_t changedAt = secondMeasure + 17U;
    assert(engine.setConfig(config, changedAt));
    const auto changedEpoch = engine.phaseEpoch();
    assert(changedEpoch > firstEpoch);
    phase = engine.phaseSnapshotAt(changedAt);
    assert(phase.available && phase.epoch == changedEpoch && phase.originFrame == changedAt);
    assert(phase.measureOrdinal == 0U && phase.measureStartFrame == changedAt);
    assert(phase.nextMeasureFrame == expectedSixteenthFrame(changedAt, 10U, sampleRate, bpm));
    assert(phase.meterNumerator == 5U && phase.meterDenominator == 8U);

    engine.reset();
    assert(engine.phaseEpoch() > changedEpoch);
    phase = engine.phaseSnapshotAt(0U);
    assert(!phase.available && phase.epoch == engine.phaseEpoch());
    config.patternIndex = 231U;
    config.enabled = true;
    constexpr std::uint64_t restartedOrigin = 900000U;
    assert(engine.setConfig(config, restartedOrigin));
    assert(engine.phaseEpoch() > changedEpoch);
    phase = engine.phaseSnapshotAt(restartedOrigin);
    assert(phase.available && phase.originFrame == restartedOrigin && phase.measureOrdinal == 0U);
    assert(phase.nextMeasureFrame == expectedSixteenthFrame(restartedOrigin, 14U, sampleRate, bpm));

    // Snapshot calculation itself stays allocation-free, including the 5/8
    // fractional-BPM boundary path used by Native callback publication.
    allocationCount = 0U;
    trackingAllocations = true;
    for (std::uint64_t measure = 0U; measure < 32U; ++measure) {
        const auto boundary = expectedSixteenthFrame(restartedOrigin, measure * 14U, sampleRate, bpm);
        const auto measured = engine.phaseSnapshotAt(boundary);
        assert(measured.available && measured.measureOrdinal == measure);
        assert(measured.measureStartFrame == boundary);
    }
    trackingAllocations = false;
    assert(allocationCount == 0U);
}

void testPhaseMeasureBoundariesUseRendererRoundingOrder() {
    constexpr unsigned int sampleRate = 44100U;
    constexpr double bpm = 41.6;
    NativeRhythmEngine engine;
    assert(engine.prepare(sampleRate));
    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = bpm;
    assert(engine.setConfig(config, 0U));
    // The metadata catalog has no 3/8 row; override only the meter dimensions
    // here to exercise the known six-step rounding boundary independently of
    // catalog coverage.
    NativeRhythmEngineTestAccess::setMeterForFrameMathTest(engine, 3U, 8U);
    constexpr std::uint64_t measureOrdinal = 169U;
    constexpr std::uint64_t stepOrdinal = measureOrdinal * 6U;
    const auto expectedBoundary = expectedSixteenthFrame(0U, stepOrdinal, sampleRate, bpm);
    assert(expectedBoundary == 16124063U);
    assert(NativeRhythmEngineTestAccess::frameForStep(engine, stepOrdinal) == expectedBoundary);
    auto phase = engine.phaseSnapshotAt(expectedBoundary - 1U);
    assert(phase.available && phase.measureOrdinal == measureOrdinal - 1U);
    assert(phase.nextMeasureFrame == expectedBoundary);
    phase = engine.phaseSnapshotAt(expectedBoundary);
    assert(phase.available && phase.measureOrdinal == measureOrdinal);
    assert(phase.measureStartFrame == expectedBoundary);
    assert(phase.measureStartFrame == NativeRhythmEngineTestAccess::frameForStep(engine, stepOrdinal));
}

void testRhythmCallbackDoesNotAllocate() {
    NativeRhythmEngine engine;
    assert(engine.prepare(48000U));
    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 109.7;
    config.kitIndex = 8U;
    config.patternIndex = 231U; // 7/8 metadata, 14 sixteenth-grid steps.
    config.variation = NativeRhythmVariation::D;
    config.section = NativeRhythmSection::Fill;
    assert(engine.setConfig(config, 0U));

    std::array<float, 128U> audio{};
    const std::size_t before = allocationCount;
    trackingAllocations = true;
    for (unsigned int block = 0U; block < 128U; ++block) {
        audio.fill(0.0f);
        engine.processAdditive(audio.data(), 64U, 2U, static_cast<std::uint64_t>(block) * 64U);
    }
    trackingAllocations = false;
    assert(allocationCount == before);
}

void renderFourFourBar(
    NativeRhythmEngine& engine,
    const NativeRhythmConfig& config,
    std::array<float, 32000U>& output
) {
    assert(engine.setConfig(config, 0U));
    output.fill(0.0f);
    engine.processAdditive(output.data(), 16000U, 2U, 0U);
    float peak = 0.0f;
    for (const float sample : output) {
        assert(std::isfinite(sample));
        peak = std::max(peak, std::fabs(sample));
    }
    assert(peak > 0.0f);
}

double totalDifference(const std::array<float, 32000U>& left, const std::array<float, 32000U>& right) {
    double difference = 0.0;
    for (std::size_t index = 0U; index < left.size(); ++index) {
        difference += std::fabs(static_cast<double>(left[index]) - right[index]);
    }
    return difference;
}

void testVariationsSectionsAndSixteenSyntheticKits() {
    constexpr unsigned int sampleRate = 8000U;
    NativeRhythmEngine engine;
    assert(engine.prepare(sampleRate));
    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 120.0;
    config.kitIndex = 1U;
    config.patternIndex = 1U;

    std::array<float, 32000U> reference{};
    std::array<float, 32000U> candidate{};
    config.variation = NativeRhythmVariation::A;
    config.section = NativeRhythmSection::Main;
    renderFourFourBar(engine, config, reference);

    for (unsigned int variation = 1U; variation < 4U; ++variation) {
        config.variation = static_cast<NativeRhythmVariation>(variation);
        renderFourFourBar(engine, config, candidate);
        assert(totalDifference(reference, candidate) > 0.01);
    }

    config.variation = NativeRhythmVariation::A;
    for (unsigned int section = 1U; section < 4U; ++section) {
        config.section = static_cast<NativeRhythmSection>(section);
        renderFourFourBar(engine, config, candidate);
        assert(totalDifference(reference, candidate) > 0.01);
    }

    config.variation = NativeRhythmVariation::A;
    config.section = NativeRhythmSection::Main;
    for (std::uint8_t kitIndex = 1U; kitIndex <= 16U; ++kitIndex) {
        config.kitIndex = kitIndex;
        renderFourFourBar(engine, config, candidate);
        assert(engine.patternIndex() == 1U);
        if (kitIndex == 1U) {
            reference = candidate;
        } else {
            assert(totalDifference(reference, candidate) > 0.01);
        }
    }
}

void testSixteenKitProfilesRenderDeterministicallyInSixtyFourFrameBlocks() {
    constexpr unsigned int sampleRate = 8000;
    constexpr unsigned int frameCount = 16384;
    constexpr unsigned int channels = 2;
    NativeRhythmEngine wholeEngine;
    NativeRhythmEngine blockEngine;
    NativeRhythmEngine alternateEngine;
    assert(wholeEngine.prepare(sampleRate));
    assert(blockEngine.prepare(sampleRate));
    assert(alternateEngine.prepare(sampleRate));

    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 127.2;
    config.kitIndex = 16;
    config.variation = NativeRhythmVariation::A;
    config.section = NativeRhythmSection::Main;
    assert(wholeEngine.setConfig(config, 2048));
    assert(blockEngine.setConfig(config, 2048));

    std::array<float, frameCount * channels> whole{};
    std::array<float, frameCount * channels> blocks{};
    wholeEngine.processAdditive(whole.data(), frameCount, channels, 2048);
    for (unsigned int offset = 0; offset < frameCount; offset += 64U) {
        blockEngine.processAdditive(
            blocks.data() + static_cast<std::size_t>(offset) * channels,
            64,
            channels,
            2048U + offset
        );
    }
    assert(whole == blocks);

    config.variation = NativeRhythmVariation::D;
    config.section = NativeRhythmSection::Fill;
    assert(alternateEngine.setConfig(config, 2048));
    std::array<float, frameCount * channels> alternate{};
    for (unsigned int offset = 0; offset < frameCount; offset += 64U) {
        alternateEngine.processAdditive(
            alternate.data() + static_cast<std::size_t>(offset) * channels,
            64,
            channels,
            2048U + offset
        );
    }

    bool variationChangedAudio = false;
    bool outputIsFinite = true;
    float maximumPeak = 0.0f;
    for (std::size_t index = 0; index < whole.size(); ++index) {
        variationChangedAudio = variationChangedAudio || std::fabs(whole[index] - alternate[index]) > 1.0e-6f;
        outputIsFinite = outputIsFinite && std::isfinite(whole[index]) && std::isfinite(alternate[index]);
        maximumPeak = std::max(maximumPeak, std::max(std::fabs(whole[index]), std::fabs(alternate[index])));
    }
    assert(variationChangedAudio);
    assert(outputIsFinite);
    assert(maximumPeak < 1.0f);
    assert(wholeEngine.activeVoiceCount() > 0);
    assert(alternateEngine.activeVoiceCount() > 0);
}

void testSwingUsesAbsoluteSampleFramesAndDelaysOffbeatOnsets() {
    constexpr unsigned int sampleRate = 48000U;
    constexpr double bpm = 120.0;
    constexpr std::uint64_t baseOffbeatFrame = 12000U;
    constexpr std::uint64_t swungOffbeatFrame = 18000U;
    constexpr unsigned int frameCount = 24000U;
    NativeRhythmEngine straightEngine;
    NativeRhythmEngine swungEngine;
    assert(straightEngine.prepare(sampleRate));
    assert(swungEngine.prepare(sampleRate));

    NativeRhythmConfig straight;
    straight.enabled = true;
    straight.bpm = bpm;
    straight.kitIndex = 16U;
    straight.variation = NativeRhythmVariation::D;
    straight.patternIndex = 1U;
    straight.swingPercent = 50U;
    NativeRhythmConfig swung = straight;
    swung.swingPercent = 75U;
    assert(straightEngine.setConfig(straight, 0U));
    assert(swungEngine.setConfig(swung, 0U));

    std::array<float, frameCount * 2U> straightOutput{};
    std::array<float, frameCount * 2U> swungOutput{};
    straightEngine.processAdditive(straightOutput.data(), frameCount, 2U, 0U);
    swungEngine.processAdditive(swungOutput.data(), frameCount, 2U, 0U);

    double beforeOffbeatDifference = 0.0;
    double earlyOffbeatDifference = 0.0;
    for (std::size_t frame = 0U; frame < frameCount; ++frame) {
        const double difference = std::fabs(
            static_cast<double>(straightOutput[frame * 2U]) - static_cast<double>(swungOutput[frame * 2U])) +
            std::fabs(static_cast<double>(straightOutput[frame * 2U + 1U]) -
                static_cast<double>(swungOutput[frame * 2U + 1U]));
        if (frame < baseOffbeatFrame) beforeOffbeatDifference += difference;
        else if (frame < swungOffbeatFrame) earlyOffbeatDifference += difference;
    }
    assert(beforeOffbeatDifference == 0.0);
    assert(earlyOffbeatDifference > 1.0e-3);
    assert(swungEngine.scheduledStepOrdinal() == 4U);
}

void testQuantizeGridAndVolumeAreAppliedWithoutRealtimeAllocation() {
    constexpr unsigned int sampleRate = 48000U;
    NativeRhythmEngine fineGrid;
    NativeRhythmEngine quarterGrid;
    NativeRhythmEngine fullVolume;
    NativeRhythmEngine halfVolume;
    assert(fineGrid.prepare(sampleRate));
    assert(quarterGrid.prepare(sampleRate));
    assert(fullVolume.prepare(sampleRate));
    assert(halfVolume.prepare(sampleRate));

    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = 120.0;
    config.kitIndex = 16U;
    config.variation = NativeRhythmVariation::D;
    config.patternIndex = 1U;
    config.volume = 100U;
    assert(fineGrid.setConfig(config, 0U));
    config.quantizeGrid = NativeRhythmQuantizeGrid::Quarter;
    assert(quarterGrid.setConfig(config, 0U));
    std::array<float, 2U * 6001U> fineOutput{};
    std::array<float, 2U * 6001U> quarterOutput{};
    fineGrid.processAdditive(fineOutput.data(), 6001U, 2U, 0U);
    quarterGrid.processAdditive(quarterOutput.data(), 6001U, 2U, 0U);
    // Nearest-grid quantization preserves source events: the quarter grid has
    // queued off-grid notes at their snapped frames instead of dropping them.
    assert(quarterGrid.activeVoiceCount() > fineGrid.activeVoiceCount());

    NativeRhythmConfig volumeConfig = config;
    volumeConfig.quantizeGrid = NativeRhythmQuantizeGrid::Sixteenth;
    volumeConfig.variation = NativeRhythmVariation::A;
    volumeConfig.volume = 100U;
    assert(fullVolume.setConfig(volumeConfig, 0U));
    volumeConfig.volume = 50U;
    assert(halfVolume.setConfig(volumeConfig, 0U));
    std::array<float, 2U * 256U> fullOutput{};
    std::array<float, 2U * 256U> halfOutput{};
    fullVolume.processAdditive(fullOutput.data(), 256U, 2U, 0U);
    halfVolume.processAdditive(halfOutput.data(), 256U, 2U, 0U);
    for (std::size_t index = 0U; index < fullOutput.size(); ++index) {
        assert(std::fabs(halfOutput[index] - fullOutput[index] * 0.5f) < 1.0e-7f);
    }

    NativeRhythmEngine liveVolume;
    assert(liveVolume.prepare(sampleRate));
    volumeConfig.volume = 100U;
    assert(liveVolume.setConfig(volumeConfig, 0U));
    std::array<float, 2U> firstFrame{};
    liveVolume.processAdditive(firstFrame.data(), 1U, 2U, 0U);
    assert(liveVolume.scheduledStepOrdinal() == 1U);
    const auto voicesBeforeVolumeChange = liveVolume.activeVoiceCount();
    volumeConfig.volume = 25U;
    assert(liveVolume.setConfig(volumeConfig, 1U));
    assert(liveVolume.scheduledStepOrdinal() == 1U);
    assert(liveVolume.activeVoiceCount() == voicesBeforeVolumeChange);
}

void testTempoSlewPreservesPulseAndActiveVoices() {
    NativeRhythmEngine rhythm;
    assert(rhythm.prepare(48000U));
    NativeRhythmConfig config;
    config.enabled = true;
    config.patternIndex = 210U;
    assert(rhythm.setConfig(config, 0U));
    std::array<float, 1000> samples{};
    rhythm.processAdditive(samples.data(), 1000U, 1U, 0U);
    const auto epoch = rhythm.phaseEpoch();
    assert(!rhythm.setTempoPreservingPhase(39.0, 1000U));
    assert(rhythm.setTempoPreservingPhase(60.0, 1000U));
    assert(rhythm.config().bpm == 60.0);
    assert(rhythm.activeVoiceCount() == 1U);
    assert(rhythm.scheduledStepOrdinal() == 1U);
    assert(rhythm.nextScheduledStepFrame() == 11000U);
    assert(rhythm.phaseSnapshotAt(1000U).nextMeasureFrame == 191000U);
    for (std::uint64_t frame = 1000U; frame < 47000U; frame += 1000U) {
        rhythm.processAdditive(samples.data(), 1000U, 1U, frame);
    }
    assert(rhythm.activeVoiceCount() == 0U);
    assert(rhythm.setTempoPreservingPhase(120.0, 47000U));
    rhythm.processAdditive(samples.data(), 1U, 1U, 47000U);
    assert(rhythm.activeVoiceCount() == 1U);
    assert(rhythm.phaseSnapshotAt(47000U).nextMeasureFrame == 119000U);
    assert(rhythm.phaseEpoch() == epoch);
}

void testGuide210CatalogIndexUsesCleanRoomKickSnareClicksAtQuarterNoteFrames() {
    NativeRhythmEngine metronome;
    NativeRhythmEngine ordinaryGuide;
    assert(metronome.prepare(48000U));
    assert(ordinaryGuide.prepare(48000U));
    NativeRhythmConfig config;
    config.enabled = true;
    config.patternIndex = 210U;
    config.variation = NativeRhythmVariation::D;
    config.section = NativeRhythmSection::Fill;
    assert(metronome.setConfig(config, 0U));
    config.patternIndex = 1U;
    assert(ordinaryGuide.setConfig(config, 0U));
    std::array<float, 2U> metronomeOnset{};
    std::array<float, 2U> ordinaryOnset{};
    metronome.processAdditive(metronomeOnset.data(), 1U, 2U, 0U);
    ordinaryGuide.processAdditive(ordinaryOnset.data(), 1U, 2U, 0U);
    assert(metronome.activeVoiceCount() == 1U);
    assert(ordinaryGuide.activeVoiceCount() == 2U);

    // Row 210 is a click pattern regardless of the selected A-D variation or
    // section. At 48 kHz / 120 BPM, its quarter-note events are exactly 24,000
    // frames apart; halfway through each beat there must be no new voice.
    std::uint64_t cursor = 1U;
    std::array<float, 128U> scratch{};
    auto renderThrough = [&](std::uint64_t inclusiveFrame) {
        const std::uint64_t endFrame = inclusiveFrame + 1U;
        while (cursor < endFrame) {
            const auto frames = static_cast<unsigned int>(std::min<std::uint64_t>(
                64U, endFrame - cursor));
            std::fill_n(scratch.begin(), static_cast<std::size_t>(frames) * 2U, 0.0f);
            metronome.processAdditive(scratch.data(), frames, 2U, cursor);
            cursor += frames;
        }
    };
    assert(metronome.nextScheduledStepFrame() == 6000U);
    renderThrough(12000U);
    assert(metronome.activeVoiceCount() == 0U);
    renderThrough(24000U);
    assert(metronome.activeVoiceCount() == 1U);
    renderThrough(36000U);
    assert(metronome.activeVoiceCount() == 0U);
    renderThrough(48000U);
    assert(metronome.activeVoiceCount() == 1U);
    renderThrough(60000U);
    assert(metronome.activeVoiceCount() == 0U);
    renderThrough(72000U);
    assert(metronome.activeVoiceCount() == 1U);
}

} // namespace

int main() {
    testConfigValidationAndRoundTripNames();
    testMetadataOnlyPatternCatalogIsStableAndComplete();
    testMetalEventsAndSeedsMatchTheBrowserCleanRoomTemplate();
    testEmptyDisabledRendererPassesThrough();
    testMeterAwareSampleFrameScheduling();
    testRhythmPhaseSnapshotAndEpochReset();
    testPhaseMeasureBoundariesUseRendererRoundingOrder();
    testRhythmCallbackDoesNotAllocate();
    testVariationsSectionsAndSixteenSyntheticKits();
    testSixteenKitProfilesRenderDeterministicallyInSixtyFourFrameBlocks();
    testSwingUsesAbsoluteSampleFramesAndDelaysOffbeatOnsets();
    testQuantizeGridAndVolumeAreAppliedWithoutRealtimeAllocation();
    testGuide210CatalogIndexUsesCleanRoomKickSnareClicksAtQuarterNoteFrames();
    testTempoSlewPreservesPulseAndActiveVoices();
    return 0;
}
