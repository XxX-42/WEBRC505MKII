#pragma once

#include "dsp_primitives.hpp"
#include "native_fdn16_reverb_processor.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

// Software controls for the selected stereo capture stream and MAIN stereo bus.
// RC-505mkII Parameter Guide (eng04), pp. 9, 10 and 13 specify control domains.
// Filter shelves, depth curves, timing and reverb voicing are software choices.
// No physical jack, missing SUB bus or external hardware state is synthesized.
namespace rc505panel {

using Values = std::array<int, 17>;
enum Index : std::size_t {
    eqSwitch, lowGain, highGain, lowMidHz, lowMidQ10, lowMidGain,
    highMidHz, highMidQ10, highMidGain, eqLevel, lowCut, highCut,
    inputComp, inputNs, masterComp, masterReverb, masterInsert
};

// Init in bypass to preserve projects made before the panel processor existed.
// Cutoff 0 = FLAT. Q is in tenths. Insert 0 = OFF, 1 = linked MAIN.
inline constexpr Values defaults{0, 0, 0, 250, 10, 0, 800, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0};

inline constexpr bool valid(const Values& v) noexcept {
    constexpr Values minimum{0, -20, -20, 20, 5, -20, 20, 5, -20, -20, 0, 0, 0, 0, 0, 0, 0};
    constexpr Values maximum{1, 20, 20, 10000, 160, 20, 10000, 160, 20, 20, 800, 12500, 100, 100, 40, 40, 1};
    for (std::size_t i = 0; i < v.size(); ++i)
        if (v[i] < minimum[i] || v[i] > maximum[i]) return false;
    return (v[lowCut] == 0 || v[lowCut] >= 20) && (v[highCut] == 0 || v[highCut] >= 630);
}

namespace dsp = webrc::native::dsp;

class Processor final {
    // Stereo-linked feed-forward compressor and soft gate. Both detector and
    // gain retain state across blocks. No lookahead or added buffer latency.
    struct Dynamics {
        float attack = 0, release = 0, envelope = 0, gain = 1;
        float threshold = 0, compress = 0, gate = 0;

        void prepare(double rate) noexcept {
            attack = static_cast<float>(1.0 - std::exp(-1.0 / (0.003 * rate)));
            release = static_cast<float>(1.0 - std::exp(-1.0 / (0.090 * rate)));
            envelope = 0;
            gain = 1;
        }
        void configure(float depth, int ns) noexcept {
            threshold = std::pow(10.0f, -1.8f * depth);
            compress = depth * 0.94f;
            gate = ns == 0 ? 0.0f : std::pow(10.0f, -4.5f + 0.033f * static_cast<float>(ns));
            if (depth == 0 && ns == 0) { envelope = 0; gain = 1; }
        }
        void process(float& left, float& right) noexcept {
            const float peak = (std::max)(std::abs(left), std::abs(right));
            envelope += (peak - envelope) * (peak > envelope ? attack : release);
            if (envelope < 1.e-20f) envelope = 0;
            float target = 1.0f;
            if (compress > 0 && envelope > threshold)
                target -= compress * (1.0f - threshold / envelope);
            if (gate > 0 && envelope < gate) {
                const float x = envelope / gate;
                target *= x * x * (3.0f - 2.0f * x);
            }
            gain += (target - gain) * (target < gain || (gate > 0 && peak > gate) ? attack : release);
            if (gain < 1.e-20f) gain = 0;
            left *= gain;
            right *= gain;
        }
    };

    struct Eq {
        std::array<dsp::Biquad, 6> filters{};
        std::size_t count = 0;
        float scale = 1.0f;
        bool design(const Values& v, double rate) noexcept {
            using Type = dsp::BiquadType;
            const auto add = [this, rate](Type kind, int hz, double q, int db) noexcept {
                const double freq = (std::min)(rate * 0.475, static_cast<double>(hz));
                return filters[count++].setParameters(kind, rate, freq, q, db);
            };
            scale = std::pow(10.0f, static_cast<float>(v[eqLevel]) / 20.0f);
            constexpr double q = 0.7071067811865476;
            return (!v[lowCut] || add(Type::HighPass, v[lowCut], q, 0))
                && (!v[lowGain] || add(Type::LowShelf, 125, q, v[lowGain]))
                && (!v[lowMidGain] || add(Type::Peaking, v[lowMidHz], v[lowMidQ10] / 10.0, v[lowMidGain]))
                && (!v[highMidGain] || add(Type::Peaking, v[highMidHz], v[highMidQ10] / 10.0, v[highMidGain]))
                && (!v[highGain] || add(Type::HighShelf, 4000, q, v[highGain]))
                && (!v[highCut] || add(Type::LowPass, v[highCut], q, 0));
        }
        float process(float x) noexcept {
            for (std::size_t j = 0; j < count; ++j) x = filters[j].process(x);
            return x * scale;
        }
    };
    Values current_ = defaults;
    std::array<Eq, 2> eq_{};
    Dynamics input_{}, master_{};
    webrc::native::NativeFdn16ReverbProcessor reverb_;
    unsigned int rate_ = 0;
    unsigned int drain_ = 0;

    static bool wet(const Values& v) noexcept {
        return v[masterInsert] != 0 && v[masterReverb] != 0;
    }
public:
    // Must be called on the control thread before audio starts. Delay buffers
    // are allocated only here. Preserve applied parameters on sample-rate changes.
    bool prepare(double sampleRate) noexcept {
        if (!std::isfinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return false;
        const auto rate = static_cast<unsigned int>(sampleRate);
        if (sampleRate != rate) return false;
        rate_ = 0;
        if (!reverb_.prepare(rate)) return false;
        rate_ = rate;
        input_.prepare(rate_);
        master_.prepare(rate_);
        eq_ = {};
        drain_ = 0;
        const Values previous = current_;
        current_ = defaults;
        return set(previous);
    }
    const Values& values() const noexcept { return current_; }
    bool inputActive() const noexcept {
        return current_[eqSwitch] || current_[inputComp] || current_[inputNs];
    }
    bool masterActive() const noexcept {
        return current_[masterInsert] && (current_[masterComp] || current_[masterReverb]);
    }

    // Audio-owner only. Validate the whole revision before changing any state.
    bool set(const Values& v) noexcept {
        if (rate_ == 0 || !valid(v)) return false;
        if (v == current_) return true;
        const bool eqChanged = !std::equal(v.begin(), v.begin() + inputComp, current_.begin());
        Eq next{};
        if (eqChanged && v[eqSwitch] && !next.design(v, rate_)) return false;
        if (v[masterInsert] != current_[masterInsert] || v[masterReverb] != current_[masterReverb]) {
            webrc::native::NativeFdn16ReverbConfig cfg{};
            cfg.enabled = wet(v);
            cfg.wetMix = static_cast<float>(v[masterReverb]) * (0.5f / 40.0f);
            if (!reverb_.setConfig(cfg, 64U)) return false;
            if (wet(current_) && !wet(v)) drain_ = rate_ * 4U;
            if (wet(v)) drain_ = 0;
        }
        if (eqChanged) eq_.fill(next);
        input_.configure(static_cast<float>(v[inputComp]) / 100.0f, v[inputNs]);
        master_.configure(v[masterInsert] ? static_cast<float>(v[masterComp]) / 40.0f : 0.0f, 0);
        current_ = v;
        return true;
    }
    void processInput(float* stereo, std::size_t frames) noexcept {
        if (!stereo || rate_ == 0 || !inputActive()) return;
        for (std::size_t i = 0; i < frames; ++i, stereo += 2) {
            for (std::size_t ch = 0; ch < 2; ++ch) {
                if (!std::isfinite(stereo[ch])) stereo[ch] = 0;
                if (current_[eqSwitch]) stereo[ch] = eq_[ch].process(stereo[ch]);
            }
            if (current_[inputComp] || current_[inputNs]) input_.process(stereo[0], stereo[1]);
        }
    }
    void processMaster(float* stereo, std::size_t frames) noexcept {
        if (!stereo || rate_ == 0 || frames == 0) return;
        if (current_[masterInsert] && current_[masterComp]) {
            for (std::size_t i = 0; i < frames; ++i) {
                float& left = stereo[2 * i];
                float& right = stereo[2 * i + 1];
                if (!std::isfinite(left)) left = 0;
                if (!std::isfinite(right)) right = 0;
                master_.process(left, right);
            }
        }
        if (wet(current_)) {
            (void)reverb_.processInPlace(stereo, static_cast<unsigned int>(frames), 2U);
        } else if (drain_ != 0) {
            // Age the existing tail off-bus. Never feed bypassed material into it.
            std::array<float, 128> silence{};
            while (frames && drain_) {
                const auto count = static_cast<unsigned int>((std::min)(frames, std::size_t{64}));
                silence.fill(0);
                (void)reverb_.processInPlace(silence.data(), count, 2U);
                frames -= count;
                drain_ -= (std::min)(drain_, count);
            }
        }
    }
};

} // namespace rc505panel
