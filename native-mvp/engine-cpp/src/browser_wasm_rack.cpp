#include "browser_pcm_history.hpp"
#include "dsp_primitives.hpp"
#include "looper_core.hpp"
#include "native_fx_catalog.hpp"
#include "native_hrm_auto_processor.hpp"
#include "native_osc_voc_processor.hpp"
#include "native_pitch_processor.hpp"
#include "native_poly_pitch_processor.hpp"
#include "native_rhythm_engine.hpp"
#include "native_robot_core.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <memory>
#include <optional>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

namespace {
using namespace webrc::native;
constexpr unsigned int kTracks = 5;
constexpr unsigned int kChannels = 2;
constexpr unsigned int kFrames = 256;
constexpr unsigned int kSnapshotFrames = 4096;
using Block = std::array<float, kChannels * kFrames>;

struct BrowserRhythm {
    NativeRhythmEngine engine;
    std::array<float, kFrames> output{};
    NativeRhythmPhaseSnapshot phase;
    std::optional<std::uint64_t> expectedFrame;
    bool started = false;
};

bool validFrameNumber(double value) {
    return std::isfinite(value) && value >= 0.0 && value < 9007199254740991.0 && std::trunc(value) == value;
}

struct BrowserMixer {
    // Track strip uses lane 0 in-place. Master routing uses three independent
    // stereo inputs (program, rhythm, monitor) and writes the result to lane 0.
    std::array<Block, 3U> lanes{};
    std::array<std::array<float, kFrames>, 3U> controls{};
    float currentPan = 0.0f;
    float panCos = 1.0f;
    float panSin = 0.0f;
};

struct StreamEffect {
    NativeEffectBank bank;
    NativeOscVocProcessor* oscVoc = nullptr;
    NativeHrmAutoProcessor* hrmAuto = nullptr;
    const NativeRobotCore* robot = nullptr;
    Block samples{};
    Block dry{};
    Block carrier{};
    dsp::ParameterSmoother outputMix{1.0f};
    std::array<char, 128> control{};
};

enum class PlaybackPitchMode : unsigned int { Off, Mono, Poly };
enum class PlaybackPitchStatus : unsigned int { Idle, Active, Reverse, ShortLoop, Failed };

struct PlaybackPitch {
    PlaybackPitchMode mode = PlaybackPitchMode::Off;
    std::unique_ptr<NativePitchProcessor> mono;
    std::unique_ptr<NativePolyPitchProcessor> poly;
    float minimum = 70.0f;
    float maximum = 1200.0f;
    float semitones = 0.0f;
    float tonality = 8000.0f;
    bool running = false;
    bool failed = false;

    void invalidate() { running = false; failed = false; }

    unsigned int latency() const {
        if (mode == PlaybackPitchMode::Mono && mono) return mono->latencySamples();
        if (mode == PlaybackPitchMode::Poly && poly) return poly->latencySamples();
        return 0;
    }

    // Called from AudioWorklet control messages. Allocate/prepare a candidate
    // here so configuration failure leaves the playing voice in place.
    bool configure(unsigned int rate, PlaybackPitchMode next, float shift, float low, float high, float limit) {
        const auto previous = mode;
        if (next == PlaybackPitchMode::Mono) {
            if (!mono || low != minimum || high != maximum) {
                auto candidate = std::make_unique<NativePitchProcessor>();
                if (!candidate->prepare(rate, low, high, shift)) return false;
                mono.swap(candidate);
                minimum = low;
                maximum = high;
                invalidate();
            } else if (!mono->setSemitones(shift)) return false;
        } else if (next == PlaybackPitchMode::Poly) {
            if (!std::isfinite(shift) || std::abs(shift) > 24.0f || !std::isfinite(limit) ||
                limit <= 0.0f || limit > static_cast<float>(rate) * 0.5f) return false;
            if (!poly) {
                auto candidate = std::make_unique<NativePolyPitchProcessor>();
                if (!candidate->prepare(rate, shift) || !candidate->setConnectedFxShape(shift, limit, 0.0f, 0.0f, false)) return false;
                poly.swap(candidate);
                invalidate();
            } else if (!poly->setConnectedFxShape(shift, limit, 0.0f, 0.0f, false)) return false;
            tonality = limit;
        }
        mode = next;
        if (next != PlaybackPitchMode::Off) semitones = shift;
        if (next != previous || failed) invalidate();
        return true;
    }

    bool process(float* samples, unsigned int frames) {
        if (mode == PlaybackPitchMode::Mono) {
            if (!running) mono->reset();
            return mono->processInterleaved(samples, frames, kChannels);
        }
        if (!running) poly->reset();
        return poly->processInterleaved(samples, frames, kChannels);
    }
};

struct Rack {
    enum class Grid { None, Rhythm, Master };
    struct Scheduled {
        std::uint64_t at;
        CommandType command;
        bool overdub = false;
        Grid grid = Grid::None;
        std::uint32_t epoch = 0;
        std::uint32_t settings = 0;
        unsigned int master = 0;
        std::uint64_t masterOrigin = 0;
        unsigned int bounceMask = 0;
    };
    struct TrackTiming {
        std::optional<std::uint64_t> playbackOrigin;
        std::optional<std::uint64_t> recordingStart;
        std::optional<std::uint64_t> recordingEnd;
        std::optional<Scheduled> captureGrid;
        bool exactGridSpan = false;
        bool phaseLost = false;
    };
    struct AutoRecord {
        float threshold;
        std::uint32_t settingsEpoch;
        unsigned int bounceMask;
    };
    struct InputGateChange {
        std::uint64_t frame;
        bool enabled;
    };
    std::array<std::unique_ptr<LooperCore>, kTracks> tracks;
    std::array<PlaybackPitch, kTracks> pitch;
    std::array<LoopTransportConfig, kTracks> sourceTransport{};
    std::array<bool, kTracks> pitchClearPending{};
    unsigned int sampleRate = 0;
    BrowserPcmHistory history;
    std::array<BrowserPcmHistory::Result, kTracks> historyResults{};
    std::array<std::optional<Scheduled>, kTracks> commands;
    std::array<std::optional<AutoRecord>, kTracks> autoRecord;
    std::array<std::optional<InputGateChange>, kTracks> inputGateChanges;
    std::array<std::optional<std::uint64_t>, kTracks> inputGateApplied;
    std::array<unsigned int, kTracks> captureBounceMasks{};
    std::array<TrackTiming, kTracks> timing;
    std::array<std::uint32_t, kTracks> settingsEpoch{};
    std::uint32_t rhythmEpoch = 0;
    std::uint32_t masterEpoch = 0;
    std::array<std::uint32_t, kTracks> revisions{};
    std::array<unsigned int, kTracks> importedFrames{};
    std::array<NativeEffectBank, 8> banks; // Input, shared Track, five private chains, and master.
    NativeRhythmEngine rhythm;
    std::array<float, kTracks> gain{{1, 1, 1, 1, 1}};
    std::array<float, kTracks> pan{};
    std::array<float, kTracks> panCos{{1, 1, 1, 1, 1}};
    std::array<float, kTracks> panSin{};
    std::array<bool, kTracks> applyShared{{true, true, true, true, true}};
    std::array<float, kTracks> peak{};
    std::array<float, kTracks> rms{};
    Block input{}, effectedInput{}, trackOutput{}, wet{}, output{};
    Block bounceInput{}, pitchOutput{};
    std::array<Block, kTracks> playbackTaps{};
    std::array<Block, kTracks> bounceTaps{};
    std::array<float, kSnapshotFrames * kChannels> snapshot{};
#if defined(__EMSCRIPTEN_SHARED_MEMORY__)
    // Version, followed by five loop and history descriptors.
    std::array<std::uint32_t, 1U + kTracks * 13U> recoveryPcm{{2}};
#endif
    std::array<char, 128> control{};
    std::uint64_t frame = 0;
    float master = 1;
    bool monitoring = true;

    static bool audible(LooperState state) { return state == LooperState::Playing || state == LooperState::Overdubbing; }
    static bool capturing(LooperState state) { return state == LooperState::Recording || state == LooperState::Overdubbing; }

    bool setSourceTransport(unsigned int track, const LoopTransportConfig& requested, bool oneShot, bool reverse) {
        auto effective = requested;
        effective.oneShot = oneShot;
        effective.reverse = reverse;
        // Source FX and dedicated playback pitch cannot drive the same loop.
        if (reverse || pitch[track].mode != PlaybackPitchMode::Off) effective.mode = LoopTransportMode::Off;
        if (!tracks[track]->setLoopTransportConfig(effective)) return false;
        sourceTransport[track] = requested;
        return true;
    }

    bool activeMaster(unsigned int track) const {
        if (track >= kTracks || !timing[track].playbackOrigin || !audible(tracks[track]->state())) return false;
        const auto& config = tracks[track]->loopTransportConfig();
        return !config.oneShot && !config.reverse && config.mode == LoopTransportMode::Off;
    }

    bool gridCurrent(unsigned int track, const Scheduled& event) const {
        if (event.grid == Grid::None) return true;
        if (settingsEpoch[track] != event.settings) return false;
        if (event.grid == Grid::Rhythm) return rhythmEpoch != 0 && rhythmEpoch == event.epoch;
        return rhythmEpoch == 0 && masterEpoch == event.epoch && activeMaster(event.master)
            && timing[event.master].playbackOrigin == event.masterOrigin;
    }

    void apply(unsigned int track, CommandType command, bool flag = false, const Scheduled* scheduled = nullptr) {
        auto& loop = *tracks[track];
        auto& time = timing[track];
        const auto before = loop.state();
        loop.applyCommand({command, flag});
        const auto after = loop.state();
        if (audible(before) != audible(after) ||
            (command == CommandType::Play && loop.loopTransportConfig().oneShot)) pitch[track].invalidate();
        if (command == CommandType::Clear) pitch[track].mode = PlaybackPitchMode::Off;
        if (command == CommandType::Clear) { time = {}; history.discard(track); }
        if (after == LooperState::Recording && before != after) {
            history.startRecording(track);
            time.recordingStart = frame;
            time.recordingEnd.reset();
            time.exactGridSpan = false;
            time.captureGrid = scheduled && scheduled->grid != Grid::None ? std::optional<Scheduled>(*scheduled) : std::nullopt;
        } else if (before == LooperState::Recording && after != before && command != CommandType::Clear) {
            history.finishRecording(track, loop.loopLengthSamples() != 0U, after == LooperState::Overdubbing);
            time.recordingEnd = frame;
            time.exactGridSpan = scheduled && time.captureGrid && gridCurrent(track, *time.captureGrid)
                && scheduled->grid == time.captureGrid->grid && scheduled->epoch == time.captureGrid->epoch
                && scheduled->master == time.captureGrid->master && scheduled->masterOrigin == time.captureGrid->masterOrigin
                && time.recordingStart && frame > *time.recordingStart && loop.loopLengthSamples() == frame - *time.recordingStart;
            time.captureGrid.reset();
        }
        if (after == LooperState::Overdubbing && before != after) history.startOverdub(track, loop);
        if (before == LooperState::Overdubbing && after != before && command != CommandType::Clear) history.finishOverdub(track, loop);
        if (!capturing(after)) captureBounceMasks[track] = 0U;
        else if (!capturing(before)) captureBounceMasks[track] = scheduled ? scheduled->bounceMask : 0U;
        if (audible(after) && !audible(before)) time.playbackOrigin = frame;
        if (!audible(after)) time.playbackOrigin.reset();
        ++revisions[track];
    }

    bool prepareDub(unsigned int track, const LooperCore& loop, std::size_t frames) {
        const auto& config = loop.loopTransportConfig();
        if (config.oneShot || config.reverse) return true;
        const auto result = history.reserveOverdub(track, frames);
        historyResults[track] = result;
        return result == BrowserPcmHistory::Result::Accepted;
    }

    bool prepareFinish(unsigned int track, bool overdub, std::uint64_t at) {
        if (!overdub) return true;
        const auto& loop = *tracks[track];
        const auto frames = std::min<std::uint64_t>(loop.capacityFrames(), loop.metadata().recordedFrames + at - frame);
        return prepareDub(track, loop, static_cast<std::size_t>(frames));
    }

    void historyChanged(unsigned int track, bool preserveTiming) {
        pitch[track].invalidate();
        auto& time = timing[track];
        if (!preserveTiming) time = {};
        const auto state = tracks[track]->state();
        time.playbackOrigin = audible(state) ? std::optional<std::uint64_t>(frame) : std::nullopt;
        ++revisions[track];
    }

    bool prepare(unsigned int rate, unsigned int seconds) {
        if (!seconds || seconds > LooperCore::maximumDurationSecondsForBudget(rate, kChannels, kTracks, seconds)) return false;
        sampleRate = rate;
        for (auto& track : tracks) {
            track = std::make_unique<LooperCore>(rate, 0, kChannels);
            if (!track->prepare(rate, seconds, kChannels)) return false;
            track->applyCommand({CommandType::SetMonitoring, false});
        }
        for (auto& bank : banks) if (!bank.prepare(rate)) return false;
        for (unsigned int bank = 0; bank < 2; ++bank) {
            for (unsigned int slot = 0; slot < NativeEffectBank::kSlotCount; ++slot) {
                const auto index = static_cast<NativeEffectSlot>(slot);
                if (!banks[bank].setEffect(index, "filter.lpf") || !banks[bank].setBypassed(index, true)) return false;
            }
            banks[bank].resetState();
        }
        return rhythm.prepare(rate);
    }

    PlaybackPitchStatus pitchStatus(unsigned int track) const {
        const auto& voice = pitch[track];
        const auto& loop = *tracks[track];
        if (voice.mode == PlaybackPitchMode::Off || !audible(loop.state())) return PlaybackPitchStatus::Idle;
        if (voice.failed || !voice.latency()) return PlaybackPitchStatus::Failed;
        const auto route = decideNativePitchRoute(true, true, loop.loopTransportConfig().reverse,
            kChannels, loop.loopLengthSamples(), voice.latency());
        if (route.fallbackReason == NativePitchFallbackReason::ReversePlayback) return PlaybackPitchStatus::Reverse;
        if (route.fallbackReason == NativePitchFallbackReason::LoopShorterThanLatency) return PlaybackPitchStatus::ShortLoop;
        return voice.running ? PlaybackPitchStatus::Active : PlaybackPitchStatus::Idle;
    }

    void renderTrack(unsigned int index, const float* inputSamples, float* playback, unsigned int frames) {
        auto& voice = pitch[index];
        auto& loop = *tracks[index];
        const auto& config = loop.loopTransportConfig();
        const bool eligible = audible(loop.state()) && voice.mode != PlaybackPitchMode::Off && !voice.failed
            && decideNativePitchRoute(true, voice.latency() != 0, config.reverse,
                kChannels, loop.loopLengthSamples(), voice.latency()).useProcessor;
        unsigned int pitchFrames = frames;
        if (eligible && config.oneShot) {
            const auto cursor = loop.metadata().playhead;
            const auto length = loop.loopLengthSamples();
            pitchFrames = cursor < length ? static_cast<unsigned int>(std::min<std::uint64_t>(frames, length - cursor)) : 0U;
        }
        // PCM capture, overdub and playhead changes are always owned by LooperCore.
        loop.process(inputSamples, nullptr, frames, kChannels, kChannels, playback, false);
        if (!eligible || !pitchFrames) { voice.running = false; return; }
        // Work on a scratch copy so a processor error keeps the canonical tap audible.
        std::copy_n(playback, pitchFrames * kChannels, pitchOutput.data());
        voice.failed = !voice.process(pitchOutput.data(), pitchFrames);
        voice.running = !voice.failed && audible(loop.state());
        if (!voice.failed) std::copy_n(pitchOutput.data(), pitchFrames * kChannels, playback);
    }

    void renderSegment(unsigned int offset, unsigned int frames, bool split) {
        const auto count = frames * kChannels;
        const auto* from = input.data() + offset * kChannels;
        auto* to = output.data() + offset * kChannels;
        auto* processed = effectedInput.data() + offset * kChannels;
        if (!split) {
            std::copy_n(from, count, processed);
            banks[0].processInPlaceNoPeak(processed, frames, kChannels);
            if (monitoring) std::copy_n(processed, count, to);
            else std::fill_n(to, count, 0.0f);
            std::fill_n(wet.data(), count, 0.0f);
        }
        unsigned int bounceSources = 0;
        for (unsigned int track = 0; track < kTracks; ++track) {
            if (capturing(tracks[track]->state())) bounceSources |= captureBounceMasks[track];
        }
        // Read all selected playback taps before any recording/overdub writes
        // this segment. This uses the same pre-insert source as Native Bounce.
        for (unsigned int source = 0; source < kTracks; ++source) {
            if (bounceSources & (1U << source))
                (void)tracks[source]->previewPlayback(bounceTaps[source].data(), frames, kChannels, kFrames);
        }
        for (unsigned int index = 0; index < tracks.size(); ++index) {
            const auto* source = applyShared[index] ? processed : from;
            if (const auto mask = capturing(tracks[index]->state()) ? captureBounceMasks[index] : 0U) {
                std::copy_n(source, count, bounceInput.data());
                for (unsigned int tap = 0; tap < kTracks; ++tap) {
                    if (!(mask & (1U << tap))) continue;
                    for (unsigned int sample = 0; sample < count; ++sample) bounceInput[sample] += bounceTaps[tap][sample];
                }
                source = bounceInput.data();
            }
            if (split) {
                renderTrack(index, source, playbackTaps[index].data() + offset * kChannels, frames);
                continue;
            }
            renderTrack(index, source, trackOutput.data(), frames);
            banks[index + 2].processInPlaceNoPeak(trackOutput.data(), frames, kChannels);
            auto* target = applyShared[index] ? wet.data() : to;
            float square = 0;
            peak[index] = 0;
            for (unsigned int i = 0; i < count; i += 2) {
                const float left = trackOutput[i] * gain[index];
                const float right = trackOutput[i + 1] * gain[index];
                const auto [l, r] = dsp::panStereo(left, right, pan[index] < 0, panCos[index], panSin[index]);
                target[i] += l;
                target[i + 1] += r;
                peak[index] = std::max({peak[index], std::abs(l), std::abs(r)});
                square += l * l + r * r;
            }
            rms[index] = std::sqrt(square / static_cast<float>(count));
        }
        if (!split) {
            banks[1].processInPlaceNoPeak(wet.data(), frames, kChannels);
            for (unsigned int i = 0; i < count; ++i) to[i] += wet[i];
            rhythm.processAdditive(to, frames, kChannels, frame);
            banks.back().processInPlaceNoPeak(to, frames, kChannels);
            for (unsigned int i = 0; i < count; ++i) to[i] *= master;
        }
        frame += frames;
    }

    void render(unsigned int frames, bool split = false) {
        for (unsigned int track = 0; track < kTracks; ++track) {
            if (const auto& arm = autoRecord[track]) {
                if (arm->settingsEpoch != settingsEpoch[track]) {
                    autoRecord[track].reset();
                    timing[track].phaseLost = true;
                } else {
                    for (unsigned int i = 0; i < frames; ++i) {
                        if (!(std::max(std::abs(input[i * 2U]), std::abs(input[i * 2U + 1U])) > arm->threshold)) continue;
                        commands[track] = Scheduled{frame + i, CommandType::Record};
                        commands[track]->bounceMask = arm->bounceMask;
                        autoRecord[track].reset();
                        break;
                    }
                }
            }
            const auto hadPhrase = tracks[track]->loopLengthSamples() != 0U;
            if (history.advance(track, *tracks[track], frames)) {
                const bool hasPhrase = tracks[track]->loopLengthSamples() != 0U;
                if (pitchClearPending[track] && !hasPhrase) pitch[track].mode = PlaybackPitchMode::Off;
                historyChanged(track, hadPhrase && hasPhrase);
            }
            if (!history.busy(track)) pitchClearPending[track] = false;
        }
        unsigned int offset = 0;
        while (offset < frames) {
            auto boundary = frame + frames - offset;
            for (unsigned int track = 0; track < tracks.size(); ++track) {
                auto& gate = inputGateChanges[track];
                if (gate && gate->frame <= frame) {
                    if (gate->frame == frame) {
                        applyShared[track] = gate->enabled;
                        inputGateApplied[track] = frame;
                    }
                    gate.reset();
                }
                if (gate) boundary = std::min(boundary, gate->frame);
                auto& command = commands[track];
                if (!command) continue;
                if (!gridCurrent(track, *command)) {
                    // An armed start never writes PCM against a discarded clock.
                    // An armed finish still keeps the recorded take, at this frame.
                    timing[track].phaseLost = true;
                    if (command->command != CommandType::Record) apply(track, command->command);
                    command.reset();
                } else if (command->at <= frame) {
                    apply(track, command->command, command->overdub, &*command);
                    command.reset();
                } else {
                    boundary = std::min(boundary, command->at);
                }
            }
            const auto length = static_cast<unsigned int>(boundary - frame);
            renderSegment(offset, length, split);
            offset += length;
        }
    }
};

bool validSlot(const Rack* rack, unsigned int bank, unsigned int slot) {
    return rack && bank < rack->banks.size() && slot < NativeEffectBank::kSlotCount;
}
bool validBounceMask(unsigned int track, unsigned int mask) {
    return track < kTracks && mask < (1U << kTracks) && !(mask & (1U << track));
}
bool validCommand(const Rack* rack, unsigned int track, unsigned int command) {
    return rack && track < rack->tracks.size() && command <= static_cast<unsigned int>(CommandType::FinishRecording)
        && command != static_cast<unsigned int>(CommandType::SetMonitoring);
}

bool validQuantizedCommand(const Rack* rack, unsigned int track, unsigned int command) {
    if (!validCommand(rack, track, command) || rack->commands[track] || rack->autoRecord[track] || rack->history.busy(track)) return false;
    const auto state = rack->tracks[track]->state();
    if (static_cast<CommandType>(command) == CommandType::Record) return state == LooperState::Empty;
    return static_cast<CommandType>(command) == CommandType::FinishRecording && state == LooperState::Recording;
}
} // namespace

extern "C" {
EMSCRIPTEN_KEEPALIVE BrowserRhythm* rc505_rhythm_stream_create(unsigned int sampleRate) {
    auto rhythm = std::make_unique<BrowserRhythm>();
    return rhythm->engine.prepare(sampleRate) ? rhythm.release() : nullptr;
}
EMSCRIPTEN_KEEPALIVE void rc505_rhythm_stream_destroy(BrowserRhythm* rhythm) { delete rhythm; }
EMSCRIPTEN_KEEPALIVE const float* rc505_rhythm_stream_output(const BrowserRhythm* rhythm) { return rhythm->output.data(); }
EMSCRIPTEN_KEEPALIVE int rc505_rhythm_stream_start(BrowserRhythm* rhythm, double startFrame, double bpm,
    unsigned int pattern, unsigned int kit, unsigned int variation, unsigned int section,
    unsigned int swing, unsigned int quantize) {
    if (!rhythm || !validFrameNumber(startFrame) || !std::isfinite(bpm) || bpm < 40.0 || bpm > 300.0 ||
        pattern < 1U || pattern > 240U || kit < 1U || kit > 16U || variation > 3U ||
        section > 3U || swing < 50U || swing > 75U || quantize > 2U) return 0;
    NativeRhythmConfig config;
    config.enabled = true;
    config.bpm = bpm;
    config.patternIndex = static_cast<std::uint16_t>(pattern);
    config.kitIndex = static_cast<std::uint8_t>(kit);
    config.variation = static_cast<NativeRhythmVariation>(variation);
    config.section = static_cast<NativeRhythmSection>(section);
    config.swingPercent = swing;
    config.quantizeGrid = static_cast<NativeRhythmQuantizeGrid>(quantize);
    config.volume = 100U; // The existing Browser rhythm bus owns its volume.
    const auto origin = static_cast<std::uint64_t>(startFrame);
    // Browser START and setting changes request a fresh phase even if the
    // parameters match. Native's volume-only update path remains unchanged.
    rhythm->engine.reset();
    rhythm->expectedFrame.reset();
    rhythm->started = false;
    if (!rhythm->engine.setConfig(config, origin)) return 0;
    rhythm->phase = rhythm->engine.phaseSnapshotAt(origin);
    return rhythm->phase.available ? 1 : 0;
}
EMSCRIPTEN_KEEPALIVE void rc505_rhythm_stream_stop(BrowserRhythm* rhythm) {
    rhythm->engine.reset();
    rhythm->expectedFrame.reset();
    rhythm->started = false;
    rhythm->phase = {};
}
EMSCRIPTEN_KEEPALIVE int rc505_rhythm_stream_render(BrowserRhythm* rhythm, double startFrame, unsigned int frames) {
    if (!rhythm || !validFrameNumber(startFrame) || !frames || frames > kFrames) return 0;
    std::fill_n(rhythm->output.data(), frames, 0.0f);
    if (!rhythm->engine.enabled()) return 1;
    const auto start = static_cast<std::uint64_t>(startFrame);
    const auto end = start + frames;
    const auto origin = rhythm->phase.originFrame;
    if (!rhythm->started && start > origin) {
        rc505_rhythm_stream_stop(rhythm);
        return -1;
    }
    if (rhythm->expectedFrame && *rhythm->expectedFrame != start) {
        rc505_rhythm_stream_stop(rhythm);
        return -2;
    }
    rhythm->expectedFrame = end;
    if (end <= origin) return 1;
    const bool first = !rhythm->started;
    const auto pulseStart = std::max(start, origin);
    const auto offset = static_cast<unsigned int>(pulseStart - start);
    rhythm->engine.processAdditive(rhythm->output.data() + offset, frames - offset, 1U, pulseStart);
    rhythm->started = true;
    return first ? 2 : 1;
}
EMSCRIPTEN_KEEPALIVE double rc505_rhythm_stream_epoch(const BrowserRhythm* rhythm) {
    return static_cast<double>(rhythm->engine.phaseEpoch());
}
EMSCRIPTEN_KEEPALIVE double rc505_rhythm_stream_origin(const BrowserRhythm* rhythm) {
    return static_cast<double>(rhythm->phase.originFrame);
}
EMSCRIPTEN_KEEPALIVE double rc505_rhythm_stream_next_measure(const BrowserRhythm* rhythm) {
    return static_cast<double>(rhythm->phase.nextMeasureFrame);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_rhythm_stream_steps(const BrowserRhythm* rhythm) {
    return rhythm->engine.stepsPerBar();
}

EMSCRIPTEN_KEEPALIVE BrowserMixer* rc505_mixer_create() { return new BrowserMixer(); }
EMSCRIPTEN_KEEPALIVE void rc505_mixer_destroy(BrowserMixer* mixer) { delete mixer; }
EMSCRIPTEN_KEEPALIVE float* rc505_mixer_lane(BrowserMixer* mixer, unsigned int lane) {
    return lane < mixer->lanes.size() ? mixer->lanes[lane].data() : nullptr;
}
EMSCRIPTEN_KEEPALIVE float* rc505_mixer_control(BrowserMixer* mixer, unsigned int control) {
    return control < mixer->controls.size() ? mixer->controls[control].data() : nullptr;
}
EMSCRIPTEN_KEEPALIVE int rc505_mixer_track(BrowserMixer* mixer, unsigned int frames,
    bool variableGain, bool variablePan) {
    if (!mixer || frames == 0U || frames > kFrames) return 0;
    auto& lane = mixer->lanes[0];
    const auto updatePan = [mixer](float value) {
        if (value == mixer->currentPan) return;
        mixer->currentPan = value;
        const float angle = std::fabs(value) * 1.5707963267948966f;
        mixer->panCos = std::cos(angle);
        mixer->panSin = std::sin(angle);
    };
    if (!variablePan) updatePan(mixer->controls[1][0]);
    const bool centered = !variablePan && mixer->currentPan == 0.0f;
    if (centered && !variableGain) {
        const float level = mixer->controls[0][0];
        for (unsigned int sample = 0; sample < frames * 2U; ++sample) lane[sample] *= level;
        return 1;
    }
    for (unsigned int frame = 0; frame < frames; ++frame) {
        if (variablePan) updatePan(mixer->controls[1][frame]);
        const float gain = mixer->controls[0][variableGain ? frame : 0U];
        const auto offset = frame * 2U;
        const auto [left, right] = dsp::panStereo(lane[offset] * gain, lane[offset + 1U] * gain,
            mixer->currentPan < 0, mixer->panCos, mixer->panSin);
        lane[offset] = left;
        lane[offset + 1U] = right;
    }
    return 1;
}
EMSCRIPTEN_KEEPALIVE void rc505_mixer_reset_buses(BrowserMixer* mixer, unsigned int frames) {
    if (!mixer || frames > kFrames) return;
    std::fill_n(mixer->lanes[1].data(), frames * 2U, 0.0f);
    std::fill_n(mixer->lanes[2].data(), frames * 2U, 0.0f);
}
EMSCRIPTEN_KEEPALIVE void rc505_mixer_add_bus(BrowserMixer* mixer, unsigned int frames, bool dry) {
    if (!mixer || frames > kFrames) return;
    auto& bus = mixer->lanes[dry ? 2U : 1U];
    const auto& input = mixer->lanes[0];
    for (unsigned int sample = 0U; sample < frames * 2U; ++sample) bus[sample] += input[sample];
}
EMSCRIPTEN_KEEPALIVE int rc505_mixer_master(BrowserMixer* mixer, unsigned int frames, unsigned int automationMask) {
    if (!mixer || frames == 0U || frames > kFrames) return 0;
    auto& program = mixer->lanes[0];
    const auto& rhythm = mixer->lanes[1];
    const auto& monitor = mixer->lanes[2];
    if (automationMask == 0U) {
        const float mainGain = mixer->controls[0][0];
        const float monitorGain = mixer->controls[1][0];
        const float outputGain = mixer->controls[2][0];
        // A render quantum with three constant controls uses the same gains
        // for every sample. Keep the loop contiguous for SIMD128.
        for (unsigned int sample = 0; sample < frames * 2U; ++sample) {
            program[sample] = ((program[sample] + rhythm[sample]) * mainGain
                + monitor[sample] * monitorGain) * outputGain;
        }
        return 1;
    }
    for (unsigned int frame = 0; frame < frames; ++frame) {
        const float mainGain = mixer->controls[0][automationMask & 1U ? frame : 0U];
        const float monitorGain = mixer->controls[1][automationMask & 2U ? frame : 0U];
        const float outputGain = mixer->controls[2][automationMask & 4U ? frame : 0U];
        const auto offset = frame * 2U;
        program[offset] = ((program[offset] + rhythm[offset]) * mainGain + monitor[offset] * monitorGain) * outputGain;
        program[offset + 1U] =
            ((program[offset + 1U] + rhythm[offset + 1U]) * mainGain + monitor[offset + 1U] * monitorGain) * outputGain;
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE StreamEffect* rc505_stream_create(unsigned int rate) {
    auto effect = std::make_unique<StreamEffect>();
    return effect->bank.prepare(rate) ? effect.release() : nullptr;
}
EMSCRIPTEN_KEEPALIVE void rc505_stream_destroy(StreamEffect* effect) { delete effect; }
EMSCRIPTEN_KEEPALIVE float* rc505_stream_samples(StreamEffect* effect) { return effect->samples.data(); }
EMSCRIPTEN_KEEPALIVE float* rc505_stream_carrier_samples(StreamEffect* effect) { return effect->carrier.data(); }
EMSCRIPTEN_KEEPALIVE char* rc505_stream_control(StreamEffect* effect) { return effect->control.data(); }
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_latency(StreamEffect* effect) {
    const auto* processor = effect ? effect->bank.processor(NativeEffectSlot::A) : nullptr;
    return processor ? processor->reportedLatencySamples() : 0U;
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_effect(StreamEffect* effect) {
    if (!effect->bank.setEffect(NativeEffectSlot::A, effect->control.data())) return 0;
    effect->oscVoc = dynamic_cast<NativeOscVocProcessor*>(effect->bank.processor(NativeEffectSlot::A));
    effect->hrmAuto = dynamic_cast<NativeHrmAutoProcessor*>(effect->bank.processor(NativeEffectSlot::A));
    effect->robot = robotEffectCore(effect->bank.processor(NativeEffectSlot::A));
    if (auto* selected = effect->bank.processor(NativeEffectSlot::A);
        selected && selected->stableId() == "vocoder") {
        selected->attachVocoderCarriers();
    }
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_midi_clock(StreamEffect* effect, double frame) {
    if (!effect || !validFrameNumber(frame)) return 0;
    const auto sampleFrame = static_cast<std::uint64_t>(frame);
    if (effect->hrmAuto) return effect->hrmAuto->synchronizeFrame(sampleFrame);
    return effect->oscVoc && effect->oscVoc->synchronizeFrame(sampleFrame);
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_midi_event(
    StreamEffect* effect, double frame, unsigned int type, int channel, int note, int velocity) {
    if (!effect || !validFrameNumber(frame) || channel < 1 || channel > 16) return 0;
    const auto sampleFrame = static_cast<std::uint64_t>(frame);
    if (effect->hrmAuto) {
        if (type == 1U || type == 2U) return effect->hrmAuto->queueMidiEvent(type == 1U, channel, note, velocity, sampleFrame);
        return 0;
    }
    if (!effect->oscVoc) return 0;
    switch (type) {
    case 1U: return effect->oscVoc->queueNoteOn(channel - 1, note, velocity, sampleFrame);
    case 2U: return effect->oscVoc->queueNoteOff(channel - 1, note, sampleFrame);
    case 3U: return effect->oscVoc->replacePendingWithAllNotesOff(sampleFrame);
    default: return 0;
    }
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_hrm_held(StreamEffect* effect) {
    return effect->hrmAuto ? effect->hrmAuto->heldNoteCount() : 0U;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_hrm_voices(StreamEffect* effect) {
    return effect->hrmAuto ? effect->hrmAuto->activeVoiceCount() : 0U;
}
EMSCRIPTEN_KEEPALIVE float rc505_stream_hrm_target(StreamEffect* effect, unsigned int voice) {
    return effect->hrmAuto && voice < effect->hrmAuto->activeVoiceCount() ? effect->hrmAuto->targetSemitones(voice) : -128.0f;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_robot_mode(const StreamEffect* effect) {
    return effect->robot ? static_cast<unsigned int>(effect->robot->fallbackReason()) : 0U;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_robot_tracker_latency(const StreamEffect* effect) {
    return effect->robot ? effect->robot->estimatedPitchAcquisitionFrames() : 0U;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_robot_spectral_latency(const StreamEffect* effect) {
    return effect->robot ? effect->robot->signalsmithAlgorithmLatencyFrames() : 0U;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_stream_robot_psola_latency(const StreamEffect* effect) {
    return effect->robot ? effect->robot->psolaAlgorithmLatencyFrames() : 0U;
}
EMSCRIPTEN_KEEPALIVE void rc505_stream_reset(StreamEffect* effect) {
    if (effect) effect->bank.resetState();
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_bind_carrier(StreamEffect* effect, unsigned int frames) {
    if (!effect || frames > kFrames) return 0;
    auto* processor = effect->bank.processor(NativeEffectSlot::A);
    if (!processor || processor->stableId() != "vocoder") return 0;
    processor->bindVocoderCarrierBlock(effect->carrier.data(), frames, frames != 0U);
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_parameter(StreamEffect* effect, float value, unsigned int rampFrames) {
    const auto name = std::string_view(effect->control.data());
    if (name == "output_mix") {
        if (!std::isfinite(value)) return 0;
        effect->outputMix.setTarget(std::clamp(value, 0.0f, 1.0f), rampFrames);
        return 1;
    }
    if (auto* processor = effect->bank.processor(NativeEffectSlot::A)) {
        if (name == "bpm") {
            // A tempo broadcast also drives kernels whose legacy control was
            // named bpm. This keeps old patches on the same transport clock.
            return processor->setTempoBpm(value) &&
                (findNativeEffectParameter(processor->stableId(), name) == nullptr ||
                    processor->setParameter(name, value, rampFrames));
        }
        if (name == "quarterNotesPerMeasure") return processor->setQuarterNotesPerMeasure(value);
    }
    return effect->bank.setParameter(NativeEffectSlot::A, name, value, rampFrames);
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_bypass(StreamEffect* effect, bool bypassed, unsigned int rampFrames) {
    if (!effect->bank.setBypassed(NativeEffectSlot::A, bypassed, rampFrames)) return 0;
    if (rampFrames == 0) effect->bank.resetState();
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_stream_render(StreamEffect* effect, unsigned int frames, unsigned int channels) {
    if (!effect || frames == 0 || frames > kFrames || channels == 0 || channels > kChannels) return 0;
    const bool blend = effect->outputMix.isSmoothing() || effect->outputMix.current() < 1.0f;
    if (blend) std::copy_n(effect->samples.data(), frames * channels, effect->dry.data());
    effect->bank.processInPlaceNoPeak(effect->samples.data(), frames, channels);
    if (blend) {
        for (unsigned int frame = 0; frame < frames; ++frame) {
            const float mix = effect->outputMix.next();
            for (unsigned int channel = 0; channel < channels; ++channel) {
                const auto index = frame * channels + channel;
                const float dry = effect->dry[index];
                effect->samples[index] = dry + (effect->samples[index] - dry) * mix;
            }
        }
    }
    return 1;
}
EMSCRIPTEN_KEEPALIVE Rack* rc505_create(unsigned int sampleRate, unsigned int seconds) {
    auto rack = std::make_unique<Rack>();
    return rack->prepare(sampleRate, seconds) ? rack.release() : nullptr;
}
EMSCRIPTEN_KEEPALIVE void rc505_destroy(Rack* rack) { delete rack; }
EMSCRIPTEN_KEEPALIVE float* rc505_input(Rack* rack) { return rack->input.data(); }
EMSCRIPTEN_KEEPALIVE const float* rc505_output(const Rack* rack) { return rack->output.data(); }
EMSCRIPTEN_KEEPALIVE float* rc505_processed_input(Rack* rack) { return rack->effectedInput.data(); }
EMSCRIPTEN_KEEPALIVE const float* rc505_track_output(const Rack* rack, unsigned int track) {
    return track < kTracks ? rack->playbackTaps[track].data() : nullptr;
}
EMSCRIPTEN_KEEPALIVE char* rc505_control(Rack* rack) { return rack->control.data(); }
EMSCRIPTEN_KEEPALIVE int rc505_render(Rack* rack, unsigned int frames) {
    if (!rack || frames == 0 || frames > kFrames) return 0;
    rack->render(frames);
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_render_tracks(Rack* rack, unsigned int frames) {
    if (!rack || frames == 0 || frames > kFrames) return 0;
    rack->render(frames, true);
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_command(Rack* rack, unsigned int track, unsigned int command, unsigned int bounceMask) {
    if (!validCommand(rack, track, command) || !validBounceMask(track, bounceMask)) return 0;
    const auto type = static_cast<CommandType>(command);
    auto& loop = *rack->tracks[track];
    if (rack->history.busy(track)) {
        if (type != CommandType::StopRecordOrPlayback) return 0;
        rack->history.keepStopped(track);
    }
    rack->historyResults[track] = BrowserPcmHistory::Result::Rejected;
    if (type == CommandType::ToggleOverdub && loop.state() == LooperState::Playing &&
        !rack->prepareDub(track, loop, static_cast<std::size_t>(loop.loopLengthSamples()))) return 0;
    rack->commands[track].reset();
    rack->autoRecord[track].reset();
    rack->timing[track].phaseLost = false;
    Rack::Scheduled request{rack->frame, type};
    request.bounceMask = bounceMask;
    rack->apply(track, type, false, &request);
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_finish(Rack* rack, unsigned int track, bool overdub) {
    if (!rack || track >= rack->tracks.size() || rack->tracks[track]->state() != LooperState::Recording) return 0;
    rack->historyResults[track] = BrowserPcmHistory::Result::Rejected;
    if (!rack->prepareFinish(track, overdub, rack->frame)) return 0;
    rack->commands[track].reset();
    rack->timing[track].phaseLost = false;
    rack->apply(track, CommandType::FinishRecording, overdub);
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_arm_auto_record(Rack* rack, unsigned int track, float threshold, unsigned int settingsEpoch,
    unsigned int bounceMask) {
    if (!rack || !validBounceMask(track, bounceMask) || !std::isfinite(threshold) || threshold <= 0.0f || threshold > 1.0f ||
        rack->commands[track] || rack->autoRecord[track] || rack->history.busy(track) ||
        rack->settingsEpoch[track] != settingsEpoch || rack->tracks[track]->state() != LooperState::Empty) return 0;
    rack->autoRecord[track] = Rack::AutoRecord{threshold, settingsEpoch, bounceMask};
    rack->timing[track].phaseLost = false;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_auto_record_armed(const Rack* rack, unsigned int track) {
    return track < kTracks && rack->autoRecord[track].has_value();
}
EMSCRIPTEN_KEEPALIVE int rc505_track_configuration(Rack* rack, unsigned int track, bool oneShot, bool reverse,
    unsigned int dubMode, int applyInputFx) {
    if (!rack || track >= rack->tracks.size() || dubMode > static_cast<unsigned int>(NativeDubMode::Replace2)) return 0;
    auto& looper = *rack->tracks[track];
    const auto config = looper.loopTransportConfig();
    const bool directionChanged = config.reverse != reverse || config.oneShot != oneShot;
    if (!rack->setSourceTransport(track, rack->sourceTransport[track], oneShot, reverse) ||
        !looper.setDubMode(static_cast<NativeDubMode>(dubMode))) return 0;
    if (directionChanged) rack->pitch[track].invalidate();
    if (applyInputFx >= 0) rack->applyShared[track] = applyInputFx != 0;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_source_configuration(Rack* rack, unsigned int track, unsigned int mode,
    float bpm, float beats, float crossfade, float speed, float mix, float motorReturn, float brake) {
    if (!rack || track >= kTracks || mode > static_cast<unsigned int>(LoopTransportMode::VinylFlick)) return 0;
    LoopTransportConfig request;
    request.mode = static_cast<LoopTransportMode>(mode);
    request.bpm = bpm;
    request.beatOffsetBeats = beats;
    request.crossfadeMs = crossfade;
    request.vinylSpeedPercent = speed;
    request.vinylMixPercent = mix;
    request.motorReturnSeconds = motorReturn;
    request.brakePercent = brake;
    if (!LooperCore::validLoopTransportConfig(request)) return 0;
    const auto current = rack->tracks[track]->loopTransportConfig();
    return rack->setSourceTransport(track, request, current.oneShot, current.reverse);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_source_mode(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->sourceTransport[track].mode);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_source_status(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->tracks[track]->loopTransportStatus());
}
EMSCRIPTEN_KEEPALIVE int rc505_configure_track_pitch(Rack* rack, unsigned int track, unsigned int mode,
    float semitones, float minimum, float maximum, float tonality, unsigned int disableMode) {
    if (!rack || track >= kTracks || mode > static_cast<unsigned int>(PlaybackPitchMode::Poly)) return 0;
    if (mode == 0 && disableMode != 0 && static_cast<unsigned int>(rack->pitch[track].mode) != disableMode) return 1;
    try {
        if (!rack->pitch[track].configure(rack->sampleRate, static_cast<PlaybackPitchMode>(mode),
            semitones, minimum, maximum, tonality)) return 0;
        const auto current = rack->tracks[track]->loopTransportConfig();
        return rack->setSourceTransport(track, rack->sourceTransport[track], current.oneShot, current.reverse);
    } catch (...) {
        return 0;
    }
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_track_pitch_mode(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->pitch[track].mode);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_track_pitch_status(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->pitchStatus(track));
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_track_pitch_latency(const Rack* rack, unsigned int track) {
    return rack->pitch[track].latency();
}
EMSCRIPTEN_KEEPALIVE float rc505_track_pitch_semitones(const Rack* rack, unsigned int track) { return rack->pitch[track].semitones; }
EMSCRIPTEN_KEEPALIVE float rc505_track_pitch_minimum(const Rack* rack, unsigned int track) { return rack->pitch[track].minimum; }
EMSCRIPTEN_KEEPALIVE float rc505_track_pitch_maximum(const Rack* rack, unsigned int track) { return rack->pitch[track].maximum; }
EMSCRIPTEN_KEEPALIVE float rc505_track_pitch_tonality(const Rack* rack, unsigned int track) { return rack->pitch[track].tonality; }
EMSCRIPTEN_KEEPALIVE int rc505_stage_input_fx(Rack* rack, unsigned int track, bool enabled) {
    if (!rack || track >= kTracks || rack->frame != 0 || rack->inputGateChanges[track]) return 0;
    rack->applyShared[track] = enabled;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_schedule_input_fx(Rack* rack, unsigned int track, bool enabled, double target) {
    if (!rack || track >= kTracks || rack->inputGateChanges[track] || !std::isfinite(target) ||
        target < static_cast<double>(rack->frame) || target >= 9007199254740991.0 || std::trunc(target) != target) return 0;
    rack->inputGateApplied[track].reset();
    rack->inputGateChanges[track] = Rack::InputGateChange{static_cast<std::uint64_t>(target), enabled};
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_input_fx_pending(const Rack* rack, unsigned int track) {
    return rack->inputGateChanges[track].has_value();
}
EMSCRIPTEN_KEEPALIVE double rc505_input_fx_applied_frame(const Rack* rack, unsigned int track) {
    const auto applied = rack->inputGateApplied[track];
    return applied ? static_cast<double>(*applied) : -1.0;
}
EMSCRIPTEN_KEEPALIVE double rc505_frame(const Rack* rack) { return static_cast<double>(rack->frame); }
EMSCRIPTEN_KEEPALIVE void rc505_align_clock(Rack* rack, double frame) {
    if (!std::isfinite(frame) || frame < 0 || frame >= 9007199254740991.0 || std::trunc(frame) != frame ||
        static_cast<std::uint64_t>(frame) == rack->frame) return;
    rack->frame = static_cast<std::uint64_t>(frame);
    for (unsigned int track = 0; track < kTracks; ++track) {
        auto& time = rack->timing[track];
        rack->pitch[track].invalidate();
        rack->inputGateChanges[track].reset();
        time.playbackOrigin.reset();
        time.captureGrid.reset();
        if (rack->autoRecord[track]) {
            rack->autoRecord[track].reset();
            time.phaseLost = true;
        }
        if (const auto& event = rack->commands[track]) {
            time.phaseLost = true;
            if (event->command == CommandType::FinishRecording) rack->apply(track, event->command);
            rack->commands[track].reset();
        }
    }
}
EMSCRIPTEN_KEEPALIVE void rc505_set_grid_epochs(Rack* rack, unsigned int rhythm, unsigned int master,
    unsigned int track1, unsigned int track2, unsigned int track3, unsigned int track4, unsigned int track5) {
    rack->rhythmEpoch = rhythm;
    rack->masterEpoch = master;
    rack->settingsEpoch = {track1, track2, track3, track4, track5};
}
EMSCRIPTEN_KEEPALIVE int rc505_schedule(Rack* rack, unsigned int track, unsigned int command, double target) {
    if (!validCommand(rack, track, command) || !std::isfinite(target) || target < 0 ||
        target >= 9007199254740991.0 || std::trunc(target) != target || target < static_cast<double>(rack->frame) ||
        rack->commands[track] || rack->autoRecord[track] || rack->history.busy(track) ||
        command == static_cast<unsigned int>(CommandType::ToggleOverdub)) return 0;
    rack->commands[track] = Rack::Scheduled{static_cast<std::uint64_t>(target), static_cast<CommandType>(command)};
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_schedule_rhythm(Rack* rack, unsigned int track, unsigned int command, bool overdub,
    unsigned int epoch, double origin, unsigned int numerator, double bpm, unsigned int bounceMask) {
    if (rack && track < kTracks) rack->historyResults[track] = BrowserPcmHistory::Result::Rejected;
    if (!validQuantizedCommand(rack, track, command) || !validBounceMask(track, bounceMask) || !epoch || epoch != rack->rhythmEpoch ||
        !std::isfinite(origin) || origin < 0 || origin >= 9007199254740991.0 || std::trunc(origin) != origin ||
        !std::isfinite(bpm) || bpm < 40 || bpm > 300 || !numerator) return 0;
    const auto earliest = static_cast<double>(rack->frame + 1U);
    auto measure = std::max(0.0, std::ceil((earliest - origin - 0.5) * bpm / numerator));
    auto frame = origin + std::round(measure * numerator / bpm);
    if (frame < earliest) frame = origin + std::round(++measure * numerator / bpm);
    if (frame < earliest || frame >= 9007199254740991.0) return 0;
    if (command == static_cast<unsigned int>(CommandType::FinishRecording) && !rack->prepareFinish(track, overdub, static_cast<std::uint64_t>(frame))) return 0;
    rack->commands[track] = Rack::Scheduled{static_cast<std::uint64_t>(frame), static_cast<CommandType>(command),
        overdub, Rack::Grid::Rhythm, epoch, rack->settingsEpoch[track]};
    rack->commands[track]->bounceMask = bounceMask;
    rack->timing[track].phaseLost = false;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_schedule_master(Rack* rack, unsigned int track, unsigned int command, bool overdub,
    unsigned int master, unsigned int measures, unsigned int bounceMask) {
    if (rack && track < kTracks) rack->historyResults[track] = BrowserPcmHistory::Result::Rejected;
    if (!validQuantizedCommand(rack, track, command) || !validBounceMask(track, bounceMask) || master == track || !rack->activeMaster(master) ||
        rack->rhythmEpoch != 0 || measures == 0) return 0;
    const auto length = rack->tracks[master]->loopLengthSamples();
    if (measures > length) return 0;
    const auto origin = *rack->timing[master].playbackOrigin;
    const auto elapsed = rack->frame + 1U - origin;
    const auto cycle = elapsed / length;
    const auto inside = elapsed % length;
    auto measure = inside * measures / length;
    auto offset = (measure * length + measures / 2U) / measures;
    if (offset < inside) offset = (++measure * length + measures / 2U) / measures;
    const auto at = origin + cycle * length + offset;
    if (command == static_cast<unsigned int>(CommandType::FinishRecording) && !rack->prepareFinish(track, overdub, at)) return 0;
    rack->commands[track] = Rack::Scheduled{at, static_cast<CommandType>(command),
        overdub, Rack::Grid::Master, rack->masterEpoch, rack->settingsEpoch[track], master, origin};
    rack->commands[track]->bounceMask = bounceMask;
    rack->timing[track].phaseLost = false;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_pending(const Rack* rack, unsigned int track) {
    if (rack->commands[track]) return static_cast<int>(rack->commands[track]->command);
    return rack->autoRecord[track] ? static_cast<int>(CommandType::Record) : -1;
}
EMSCRIPTEN_KEEPALIVE double rc505_pending_frame(const Rack* rack, unsigned int track) {
    return rack->commands[track] ? static_cast<double>(rack->commands[track]->at) : -1.0;
}
EMSCRIPTEN_KEEPALIVE double rc505_recording_start(const Rack* rack, unsigned int track) {
    const auto start = rack->timing[track].recordingStart;
    return start ? static_cast<double>(*start) : -1.0;
}
EMSCRIPTEN_KEEPALIVE double rc505_recording_end(const Rack* rack, unsigned int track) {
    const auto end = rack->timing[track].recordingEnd;
    return end ? static_cast<double>(*end) : -1.0;
}
EMSCRIPTEN_KEEPALIVE int rc505_recording_aligned(const Rack* rack, unsigned int track) {
    return rack->timing[track].exactGridSpan;
}
EMSCRIPTEN_KEEPALIVE int rc505_grid_lost(const Rack* rack, unsigned int track) {
    return rack->timing[track].phaseLost;
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_state(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->tracks[track]->state());
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_length(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->tracks[track]->loopLengthSamples());
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_revision(const Rack* rack, unsigned int track) {
    return rack->revisions[track];
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_history_flags(const Rack* rack, unsigned int track) {
    const auto& history = rack->history;
    const auto direction = history.direction(track);
    return (direction == BrowserPcmHistory::Direction::Undo ? 1U : 0U) |
        (direction == BrowserPcmHistory::Direction::Redo ? 2U : 0U) |
        (history.busy(track) ? 4U : 0U) | (history.hasMark(track) ? 8U : 0U) |
        (history.canSetMark(track, *rack->tracks[track]) ? 16U : 0U) |
        (history.committedOverdub(track) ? 32U : 0U);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_history_retained(const Rack* rack, unsigned int track) { return static_cast<unsigned int>(rack->history.historyBytes(track)); }
EMSCRIPTEN_KEEPALIVE unsigned int rc505_mark_retained(const Rack* rack, unsigned int track) { return static_cast<unsigned int>(rack->history.markBytes(track)); }
EMSCRIPTEN_KEEPALIVE unsigned int rc505_mark_generation(const Rack* rack, unsigned int track) { return rack->history.markGeneration(track); }
EMSCRIPTEN_KEEPALIVE unsigned int rc505_history_total(const Rack* rack) { return static_cast<unsigned int>(rack->history.retainedBytes()); }
EMSCRIPTEN_KEEPALIVE int rc505_history_succeeded(const Rack* rack, unsigned int track) { return rack->history.jobSucceeded(track); }
EMSCRIPTEN_KEEPALIVE int rc505_history_result(const Rack* rack, unsigned int track) {
    return track < kTracks ? static_cast<int>(rack->historyResults[track]) : 0;
}
EMSCRIPTEN_KEEPALIVE int rc505_history_begin(Rack* rack, unsigned int track, unsigned int action) {
    using Operation = BrowserPcmHistory::Operation;
    using Result = BrowserPcmHistory::Result;
    if (!rack || track >= kTracks || action > static_cast<unsigned int>(Operation::MarkClear) || rack->history.busy(track)) return 0;
    const auto operation = static_cast<Operation>(action);
    auto& loop = *rack->tracks[track];
    if (operation == Operation::Clear) {
        rack->commands[track].reset();
        rack->autoRecord[track].reset();
        if (loop.state() == LooperState::Recording) {
            rack->apply(track, CommandType::Clear);
            return static_cast<int>(Result::Accepted);
        }
        if (loop.state() == LooperState::Overdubbing) rack->apply(track, CommandType::ToggleOverdub);
    } else if (rack->commands[track] && operation != Operation::MarkClear) return 0;
    const auto frames = loop.loopLengthSamples();
    const auto result = rack->history.begin(track, loop, operation);
    if (operation == Operation::Clear && result == Result::Accepted) {
        if (rack->history.busy(track)) rack->pitchClearPending[track] = true;
        else if (!loop.loopLengthSamples()) rack->pitch[track].mode = PlaybackPitchMode::Off;
    }
    if (result == Result::Accepted && frames != loop.loopLengthSamples()) rack->historyChanged(track, false);
    if (loop.state() == LooperState::Stopped) rack->timing[track].playbackOrigin.reset();
    return static_cast<int>(result);
}
EMSCRIPTEN_KEEPALIVE const float* rc505_snapshot(const Rack* rack) { return rack->snapshot.data(); }
#if defined(__EMSCRIPTEN_SHARED_MEMORY__)
EMSCRIPTEN_KEEPALIVE const std::uint32_t* rc505_recovery_pcm(Rack* rack) {
    for (unsigned int track = 0; track < kTracks; ++track) {
        const auto& loop = *rack->tracks[track];
        const auto offset = 1U + track * 13U;
        const auto history = rack->history.recoveryState(track);
        rack->recoveryPcm[offset] = static_cast<std::uint32_t>(loop.state());
        rack->recoveryPcm[offset + 1U] = static_cast<std::uint32_t>(loop.loopLengthSamples());
        rack->recoveryPcm[offset + 2U] = rack->revisions[track];
        rack->recoveryPcm[offset + 3U] = reinterpret_cast<std::uintptr_t>(loop.finalizedStereoData());
        rack->recoveryPcm[offset + 4U] = (rack->history.busy(track) ? 1U : 0U) |
            ((rack->commands[track] || rack->autoRecord[track]) ? 2U : 0U);
        rack->recoveryPcm[offset + 5U] = reinterpret_cast<std::uintptr_t>(history.previous);
        rack->recoveryPcm[offset + 6U] = history.capacity;
        rack->recoveryPcm[offset + 7U] = history.frames;
        rack->recoveryPcm[offset + 8U] = history.firstFrame;
        rack->recoveryPcm[offset + 9U] = history.flags;
        rack->recoveryPcm[offset + 10U] = reinterpret_cast<std::uintptr_t>(history.mark);
        rack->recoveryPcm[offset + 11U] = history.markFrames;
        rack->recoveryPcm[offset + 12U] = history.markGeneration;
    }
    return rack->recoveryPcm.data();
}

EMSCRIPTEN_KEEPALIVE int rc505_prepare_history_recovery(Rack* rack, unsigned int track, unsigned int capacity,
    unsigned int frames, unsigned int firstFrame, unsigned int markFrames, unsigned int flags, unsigned int generation) {
    if (!rack || track >= kTracks || rack->frame != 0U || rack->revisions[track] != 0U) return 0;
    return rack->history.prepareRecovery(track, rack->importedFrames[track], rack->tracks[track]->capacityFrames(),
        capacity, frames, firstFrame, markFrames, flags, generation);
}

EMSCRIPTEN_KEEPALIVE float* rc505_write_history_recovery(Rack* rack, unsigned int track, bool mark) {
    if (!rack || track >= kTracks || rack->frame != 0U || rack->revisions[track] != 0U) return nullptr;
    return rack->history.recoveryDestination(track, mark);
}
#endif
EMSCRIPTEN_KEEPALIVE int rc505_import_slice(Rack* rack, unsigned int track, unsigned int firstFrame, unsigned int frames) {
    if (!rack || track >= kTracks || rack->frame != 0 || rack->revisions[track] != 0 ||
        firstFrame != rack->importedFrames[track] || frames > kSnapshotFrames) return 0;
    if (!rack->tracks[track]->writeEmptyStereoLoopSlice(rack->snapshot.data(), firstFrame, frames)) return 0;
    rack->importedFrames[track] += frames;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_import_commit(Rack* rack) {
    if (!rack || rack->frame != 0 || std::any_of(rack->revisions.begin(), rack->revisions.end(),
        [](auto revision) { return revision != 0; })) return 0;
    for (unsigned int track = 0; track < kTracks; ++track) {
        const auto frames = rack->importedFrames[track];
        rack->tracks[track]->restoreMetadata({frames ? LooperState::Stopped : LooperState::Empty, frames, frames, 0});
        ++rack->revisions[track];
    }
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_snapshot_slice(Rack* rack, unsigned int track, unsigned int generation,
    unsigned int firstFrame, unsigned int frames) {
    if (!rack || track >= kTracks || rack->history.busy(track) || rack->revisions[track] != generation || frames > kSnapshotFrames) return 0;
    const auto& looper = *rack->tracks[track];
    if (looper.state() != LooperState::Stopped && looper.state() != LooperState::Playing) return 0;
    return looper.copyFinalizedStereoLoopSlice(rack->snapshot.data(), firstFrame, frames);
}
EMSCRIPTEN_KEEPALIVE unsigned int rc505_playhead(const Rack* rack, unsigned int track) {
    return static_cast<unsigned int>(rack->tracks[track]->metadata().playhead);
}
EMSCRIPTEN_KEEPALIVE float rc505_peak(const Rack* rack, unsigned int track) { return rack->peak[track]; }
EMSCRIPTEN_KEEPALIVE float rc505_rms(const Rack* rack, unsigned int track) { return rack->rms[track]; }
EMSCRIPTEN_KEEPALIVE void rc505_monitor(Rack* rack, bool enabled) { rack->monitoring = enabled; }
EMSCRIPTEN_KEEPALIVE int rc505_mix(Rack* rack, unsigned int track, float gain, float pan, bool applied) {
    if (!rack || track >= rack->tracks.size() || !std::isfinite(gain) || gain < 0 || gain > 2 ||
        !std::isfinite(pan) || pan < -1 || pan > 1) return 0;
    rack->gain[track] = gain;
    rack->pan[track] = pan;
    constexpr float halfPi = 1.57079632679489661923f;
    rack->panCos[track] = std::cos(std::abs(pan) * halfPi);
    rack->panSin[track] = std::sin(std::abs(pan) * halfPi);
    rack->applyShared[track] = applied;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_master(Rack* rack, float gain) {
    if (!rack || !std::isfinite(gain) || gain < 0 || gain > 2) return 0;
    rack->master = gain;
    return 1;
}
EMSCRIPTEN_KEEPALIVE int rc505_effect(Rack* rack, unsigned int bank, unsigned int slot, const char* effect, bool bypassed) {
    if (!validSlot(rack, bank, slot) || !effect) return 0;
    const auto index = static_cast<NativeEffectSlot>(slot);
    auto& effects = rack->banks[bank];
    if (*effect == '\0') return effects.clearSlot(index);
    const auto* descriptor = findNativeEffectDescriptor(effect);
    if (!descriptor || (bank == 0 ? !descriptor->inputAvailable : !descriptor->trackAvailable)) return 0;
    return effects.setEffect(index, effect) && effects.setBypassed(index, bypassed);
}
EMSCRIPTEN_KEEPALIVE int rc505_parameter(Rack* rack, unsigned int bank, unsigned int slot, const char* param, float value) {
    if (!validSlot(rack, bank, slot) || !param || !std::isfinite(value)) return 0;
    return rack->banks[bank].setParameter(static_cast<NativeEffectSlot>(slot), param, value);
}
EMSCRIPTEN_KEEPALIVE int rc505_bypass(Rack* rack, unsigned int bank, unsigned int slot, bool bypassed) {
    if (!validSlot(rack, bank, slot)) return 0;
    return rack->banks[bank].setBypassed(static_cast<NativeEffectSlot>(slot), bypassed);
}
EMSCRIPTEN_KEEPALIVE int rc505_rhythm(Rack* rack, double bpm, unsigned int pattern, unsigned int kit,
    unsigned int level, bool enabled) {
    if (!rack || pattern < 1 || pattern > 240 || kit < 1 || kit > 16 || level > 200) return 0;
    NativeRhythmConfig config;
    config.bpm = bpm;
    config.patternIndex = static_cast<std::uint16_t>(pattern);
    config.kitIndex = static_cast<std::uint8_t>(kit);
    config.volume = level;
    config.enabled = enabled;
    return rack->rhythm.setConfig(config, rack->frame);
}
}
