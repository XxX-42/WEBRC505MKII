#pragma once

#include "native_audio_core.hpp"
#include "native_midi_router.hpp"
#include "native_official_domains.hpp"

namespace webrc::native::midi {

// Convert continuous CC to a legal value of the same official knob used by the
// panel. Prefer its numeric range to tempo-synchronised note alternatives.
inline std::pair<std::string, float> knobValue(std::string_view id, int value) {
    for (const auto& k : official::kKnobs) {
        if (k.effect != id) continue;
        const auto* d = official::parameterDomain(id, k.key);
        if (!d) break;
        const auto fraction = static_cast<double>(value) / 127.;
        if (d->step > 0) {
            const double step = d->step < 1.f ? 0.1 : static_cast<double>(d->step);
            const auto units = std::round(fraction * (d->maximum - d->minimum) / step);
            return {std::string(k.key), static_cast<float>(d->minimum + units * step)};
        }
        if (d->count > 0) {
            const auto index = static_cast<std::size_t>(std::round(fraction * static_cast<double>(d->count - 1)));
            return {std::string(k.key), official::kDomainOptions[d->offset + index]};
        }
    }
    return {};
}

class EngineSink {
    NativeAudioCore& engine_;
    std::string error_;

    void rhythm(const EngineStatus& status, double bpm, bool enabled) {
        if (!status.engineRunning || (status.nativeRhythmEnabled == enabled &&
            std::abs(status.nativeRhythmBpm - bpm) < 0.15)) return;
        NativeRhythmConfig config;
        config.enabled = enabled;
        config.bpm = bpm;
        config.kitIndex = static_cast<std::uint8_t>(status.nativeRhythmKitIndex);
        config.variation = status.nativeRhythmVariation;
        config.section = status.nativeRhythmSection;
        config.patternIndex = static_cast<std::uint16_t>(status.nativeRhythmPatternIndex);
        config.swingPercent = status.nativeRhythmSwingPercent;
        config.quantizeGrid = status.nativeRhythmQuantizeGrid;
        config.volume = status.nativeRhythmVolume;
        // Honor concurrent UI writes, including transfer to a new Memory.
        engine_.setNativeRhythmConfig(config, error_, status.nativeTempoRequestedRevision,
            status.nativeRhythmConfigRevision, 0x4d494449434c4f43ULL, status.nativeRhythmConfigRevision + 1U);
    }

    void track(const EngineStatus& s, std::size_t i, bool stop) {
        const auto state = s.nativeTrackStates[i];
        if (stop && (state == LooperState::Empty || state == LooperState::Stopped)) return;
        if (s.nativeLoopSync[i] && (state == LooperState::Empty || state == LooperState::Recording)) {
            const auto& phase = s.nativeRhythmPhase;
            std::uint64_t requested = 0;
            engine_.scheduleNativeRhythmRecordOrStop(i,
                state == LooperState::Empty ? NativeScheduledLoopAction::Record : NativeScheduledLoopAction::Stop,
                phase.nextMeasureFrame, phase.epoch, s.nativeTempoAppliedRevision, &requested, error_);
        } else if (stop) {
            engine_.stopTrack(i, error_, s.nativeRhythmBpm, s.nativeTempoAppliedRevision);
        } else if (state == LooperState::Empty) {
            engine_.recordTrack(i, error_, s.nativeRhythmBpm, s.nativeTempoAppliedRevision);
        } else if (state == LooperState::Recording) {
            engine_.finishRecordingTrack(i, error_, s.nativeRhythmBpm, s.nativeTempoAppliedRevision);
        } else if (state == LooperState::Stopped) {
            engine_.playTrack(i, error_);
        } else {
            engine_.toggleTrackOverdub(i, error_);
        }
    }

    void all(const EngineStatus& s, bool start) {
        for (std::size_t i = 0; i < kNativeTrackCount; ++i) {
            if (!start || s.nativeTrackStates[i] == LooperState::Stopped) track(s, i, !start);
        }
    }

public:
    explicit EngineSink(NativeAudioCore& engine) : engine_(engine) {}
    const std::string& error() const { return error_; }
    void clearError() { error_.clear(); }

    void tempo(double bpm) {
        const auto status = engine_.getStatus();
        rhythm(status, bpm, status.nativeRhythmEnabled);
    }
    void transport(bool start, bool includeTracks) {
        const auto s = engine_.getStatus();
        if (!s.engineRunning) return;
        error_.clear();
        if (includeTracks) all(s, start);
        rhythm(s, s.nativeRhythmBpm, start);
    }

    void note(int channel, int number, int velocity) {
        const auto s = engine_.getStatus();
        if (!s.engineRunning) return;
        const auto route = [&](const auto& slots, NativeCatalogFxPath path, std::uint8_t target) {
            for (std::size_t i = 0; i < slots.size(); ++i) {
                const auto& slot = slots[i];
                if (!slot.selected) continue;
                const auto frame = std::max(s.nativeSampleFrame, slot.currentFrame) + s.bufferFrames;
                engine_.queueNativeCatalogMidiEvent(slot.effectId, path, static_cast<NativeEffectSlot>(i),
                    velocity != 0, channel, number, velocity, frame, error_, target);
            }
        };
        route(s.nativeInputCatalogMidiSlots, NativeCatalogFxPath::Input, 0);
        route(s.nativeTrackCatalogMidiSlots, NativeCatalogFxPath::Track, 0);
        for (std::size_t i = 0; i < kNativeTrackCount; ++i)
            route(s.nativePerTrackCatalogMidiSlots[i], NativeCatalogFxPath::Track, static_cast<std::uint8_t>(i+1));
    }

    void control(const Binding& b, int value) {
        error_.clear();
        const auto& t = b.target;
        const auto s = engine_.getStatus();
        if (!s.engineRunning) { error_ = "MIDI action requires running Native audio."; return; }
        const auto level = static_cast<unsigned>((value * 200 + 63) / 127);
        if (t == "master.level") {
            engine_.setMixerLevel(1U, level, error_);
        } else if (t == "all.start" || t == "all.stop") {
            if (value) all(s, t == "all.start");
        } else if (t.compare(0, 6, "track.") == 0) {
            const auto index = static_cast<unsigned>(t[6] - '1');
            const auto action = t.substr(8);
            if (action == "level") {
                engine_.setMixerLevel(index + 2U, level, error_);
            } else if (action == "fx") {
                std::uint64_t revision = 0;
                const auto enabled = b.mode == "toggle" ? !s.nativeTrackFxApply[index].requested : value >= 64;
                engine_.setNativeTrackFxApply(index + 1U, enabled, revision, error_);
            } else if (value) track(s, index, action == "stop");
        } else {
            const auto index = static_cast<unsigned>(t[8] - 'A');
            const bool input = t[0] == 'i';
            const auto path = input ? NativeCatalogFxPath::Input : NativeCatalogFxPath::Track;
            const auto& fx = (input ? s.nativeInputCatalogSlots : s.nativeCatalogSlots)[index];
            if (fx.effectId.empty()) { error_ = "MIDI FX slot is empty."; return; }
            auto bypass = fx.bypassed;
            std::map<std::string,float> parameters;
            if (t.substr(10) == "switch") {
                bypass = b.mode == "toggle" ? !bypass : value < 64;
            } else {
                const auto variant = fx.parameters.find("official_variant");
                const auto id = nativeEffectOfficialDomainId(fx.effectId, variant == fx.parameters.end() ? 1U :
                    static_cast<unsigned>(variant->second));
                const auto knob = knobValue(id, value);
                if (knob.first.empty()) { error_ = "MIDI FX knob is not available."; return; }
                parameters.insert(knob);
            }
            engine_.setNativeCatalogSlot(static_cast<NativeEffectSlot>(index), fx.effectId, parameters,
                bypass, error_, path);
        }
    }
};

} // namespace webrc::native::midi
