#include "native_poly_pitch_processor.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <memory>

#include <emscripten/emscripten.h>

namespace {
using webrc::native::NativePolyPitchProcessor;
constexpr unsigned int kBlockFrames = 256;
// The voice's active shape occupies the first place in the legacy
// 512-point budget. The ring stores the remaining future shapes.
constexpr unsigned int kEventCapacity = 511;

struct PitchPoint {
    std::uint64_t outputFrame;
    float semitones;
    float tonalityHz;
    float formantSemitones;
    float formantBaseHz;
    bool compensatePitch;
};

struct BrowserPitch {
    NativePolyPitchProcessor engine;
    std::array<float, kBlockFrames * 2U> samples{};
    std::array<PitchPoint, kEventCapacity> points{};
    unsigned int head = 0;
    unsigned int size = 0;
    unsigned int channels = 0;

    PitchPoint& point(unsigned int offset) noexcept {
        return points[(head + offset) % kEventCapacity];
    }
};

bool validFrame(double frame) noexcept {
    return std::isfinite(frame) && frame >= 0.0 && frame <= 9007199254740991.0 && std::trunc(frame) == frame;
}

bool validRange(float value, float minimum, float maximum) noexcept {
    return std::isfinite(value) && value >= minimum && value <= maximum;
}
} // namespace

extern "C" {
EMSCRIPTEN_KEEPALIVE BrowserPitch* rc505_pitch_create(unsigned int sampleRate, unsigned int channels) {
    auto voice = std::make_unique<BrowserPitch>();
    voice->channels = channels;
    return voice->engine.prepareConnectedFx(sampleRate, channels) ? voice.release() : nullptr;
}

EMSCRIPTEN_KEEPALIVE void rc505_pitch_destroy(BrowserPitch* voice) { delete voice; }
EMSCRIPTEN_KEEPALIVE float* rc505_pitch_samples(BrowserPitch* voice) { return voice->samples.data(); }
EMSCRIPTEN_KEEPALIVE unsigned int rc505_pitch_latency(const BrowserPitch* voice) { return voice->engine.latencySamples(); }

EMSCRIPTEN_KEEPALIVE int rc505_pitch_schedule(BrowserPitch* voice, double outputFrame, float semitones, float tonalityHz,
    float formantSemitones, float formantBaseHz, bool compensation) {
    if (!voice || !validFrame(outputFrame)) return 0;
    const float nyquist = static_cast<float>(voice->engine.sampleRate()) * 0.5f;
    if (!validRange(semitones, -36.0f, 48.0f) || !validRange(tonalityHz, 0.0f, nyquist) || tonalityHz == 0.0f ||
        !validRange(formantSemitones, -12.0f, 12.0f) || !validRange(formantBaseHz, 0.0f, nyquist)) return 0;

    const auto target = static_cast<std::uint64_t>(outputFrame);
    while (voice->size > 0 && voice->point(voice->size - 1).outputFrame >= target) --voice->size;
    if (voice->size == kEventCapacity) return -1;
    voice->point(voice->size++) = {target, semitones, tonalityHz, formantSemitones, formantBaseHz, compensation};
    return 1;
}

EMSCRIPTEN_KEEPALIVE int rc505_pitch_render(BrowserPitch* voice, double inputFrame, unsigned int frames) {
    if (!voice || !validFrame(inputFrame) || frames == 0U || frames > kBlockFrames) return 0;
    const auto outputFrame = static_cast<std::uint64_t>(inputFrame) + voice->engine.outputLatencySamples();
    unsigned int offset = 0;
    while (offset < frames) {
        const auto frame = outputFrame + offset;
        const PitchPoint* nextShape = nullptr;
        // Only the latest point at or before this frame matters if a render
        // quantum was missed. Never render a backlog of obsolete changes.
        while (voice->size > 0 && voice->point(0).outputFrame <= frame) {
            nextShape = &voice->point(0);
            voice->head = (voice->head + 1U) % kEventCapacity;
            --voice->size;
        }
        if (nextShape && !voice->engine.setConnectedFxShape(nextShape->semitones, nextShape->tonalityHz,
            nextShape->formantSemitones, nextShape->formantBaseHz, nextShape->compensatePitch)) return 0;
        const auto remaining = frames - offset;
        const auto chunk = voice->size == 0 ? remaining : static_cast<unsigned int>(
            std::min<std::uint64_t>(remaining, voice->point(0).outputFrame - frame));
        if (!voice->engine.processInterleaved(voice->samples.data() + offset * voice->channels, chunk, voice->channels)) return 0;
        offset += chunk;
    }
    return 1;
}
}
