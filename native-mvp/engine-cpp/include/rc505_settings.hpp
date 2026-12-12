#pragma once

#include "looper_core.hpp"
#include <array>
#include <cmath>

namespace webrc::native {

// Explicit wire order shared with src/audio/rc505Settings.ts. Never serialize
// structure padding or mutable runtime state (playhead, pending stops, etc).
struct Rc505TrackSettings {
    int startMode = 0;
    int stopMode = 0;
    int playMode = 0;
    int measure = -1;
    int loopSync = 0;
    int loopMode = 0;
    int tempoSync = 0;
    int tempoMode = 0;
    int speed = 1;
    int inputMask = 63; // physical mix, rhythm opt-in
};

struct Rc505Settings {
    std::array<Rc505TrackSettings, 5> tracks{};
    int fadeIn = 2;
    int fadeOut = 2;
    int loopLength = 0;
    int singleChange = 0;
    int speedChange = 0;
    int syncAdjust = 0;
    int allStart = 31;
    int allStop = 31;
};

using Rc505Wire = std::array<int, 58>;

inline Rc505Wire rc505Pack(const Rc505Settings& s) noexcept {
    Rc505Wire out{};
    std::size_t i = 0;
    for (const auto& t : s.tracks) {
        for (int v : {t.startMode, t.stopMode, t.playMode, t.measure, t.loopSync,
                      t.loopMode, t.tempoSync, t.tempoMode, t.speed, t.inputMask}) out[i++] = v;
    }
    for (int v : {s.fadeIn, s.fadeOut, s.loopLength, s.singleChange, s.speedChange,
                  s.syncAdjust, s.allStart, s.allStop}) out[i++] = v;
    return out;
}

inline bool rc505Valid(const Rc505Settings& s) noexcept {
    auto range = [](int v, int hi) { return v >= 0 && v <= hi; };
    auto fade = [](int v) { return (v >= -5 && v <= -2) || (v >= 1 && v <= 64); };
    for (const auto& t : s.tracks) {
        if (!range(t.startMode,1) || !range(t.stopMode,2) || !range(t.playMode,1)
            || t.measure < -5 || t.measure > 25362 || !range(t.loopSync,1)
            || !range(t.loopMode,2) || !range(t.tempoSync,1) || !range(t.tempoMode,1)
            || !range(t.speed,2) || !range(t.inputMask,127)) return false;
    }
    return fade(s.fadeIn) && fade(s.fadeOut) && range(s.loopLength,25362)
        && range(s.singleChange,2) && range(s.speedChange,1) && range(s.syncAdjust,1)
        && range(s.allStart,31) && range(s.allStop,31);
}

inline bool rc505Unpack(const Rc505Wire& w, Rc505Settings& out) noexcept {
    Rc505Settings candidate;
    std::size_t i = 0;
    for (auto& t : candidate.tracks) {
        t = {w[i],w[i+1],w[i+2],w[i+3],w[i+4],w[i+5],w[i+6],w[i+7],w[i+8],w[i+9]};
        i += 10;
    }
    candidate.fadeIn = w[50];
    candidate.fadeOut = w[51];
    candidate.loopLength = w[52];
    candidate.singleChange = w[53];
    candidate.speedChange = w[54];
    candidate.syncAdjust = w[55];
    candidate.allStart = w[56];
    candidate.allStop = w[57];
    if (!rc505Valid(candidate)) return false;
    out = candidate;
    return true;
}

// Both endpoints of a quantized take are rounded independently. The stored
// PCM can differ by up to one frame from an exact number of sixteenth notes.
// Keep the PCM intact and let the fractional reader carry the residual.
inline double rc505FractionalCorrection(std::uint64_t frames, double sampleRate,
                                       double originalBpm) noexcept {
    if (!frames || !(sampleRate > 0 && originalBpm > 0)
        || !std::isfinite(sampleRate) || !std::isfinite(originalBpm)) return 1.0;
    const double noteFrames = 15.0 * sampleRate / originalBpm;
    const double exact = std::round(double(frames) / noteFrames) * noteFrames;
    const double error = std::abs(double(frames) - exact);
    if (!(exact > 0) || error > 1.0 || error < 1e-9) return 1.0;
    return double(frames) / exact;
}

inline bool configureRc505Playback(LooperCore& loop, const Rc505Settings& s,
                                   std::size_t index, double sampleRate, double bpm,
                                   double beatsPerBar = 4, double originalBpm = 0,
                                   double referenceBeat = -1.0) noexcept {
    if (index >= s.tracks.size() || !(sampleRate > 0 && bpm > 0 && beatsPerBar > 0)
        || !std::isfinite(sampleRate) || !std::isfinite(bpm) || !std::isfinite(beatsPerBar)) return false;
    const auto& t = s.tracks[index];
    auto frames = [=](int value) {
        const double beats = value > 0 ? value * beatsPerBar : std::ldexp(1.0, value + 3);
        const double duration = sampleRate * 60.0 * beats / bpm;
        return duration >= double(UINT64_MAX) ? UINT64_MAX : static_cast<std::uint64_t>(std::round(duration));
    };
    loop.setPlaybackModes(t.startMode != 0, t.stopMode, frames(s.fadeIn), frames(s.fadeOut));
    const double speed = std::ldexp(1.0, t.speed - 1);
    double rate = speed;
    double adjustBeats = 0;
    if (t.tempoSync && originalBpm > 0 && std::isfinite(originalBpm)) {
        rate *= bpm / originalBpm;
        const auto& source = loop.loopTransportConfig();
        if (t.loopSync && !source.oneShot && source.mode == LoopTransportMode::Off) {
            rate *= rc505FractionalCorrection(loop.loopLengthSamples(), sampleRate, originalBpm);
            adjustBeats = s.syncAdjust == 0 ? beatsPerBar : 1.0;
        }
    }
    if (loop.setTempoPlayback(rate, t.tempoMode != 0, s.speedChange != 0,
                              t.speed, referenceBeat, sampleRate * 60.0 / bpm, adjustBeats)) return true;
    // Reject unsupported clock ratios without leaving the old Memory's speed
    // active. Retain the selected HALF/NORMAL/DOUBLE at the source tempo.
    loop.setTempoPlayback(speed, t.tempoMode != 0, false);
    return false;
}
} // namespace webrc::native
