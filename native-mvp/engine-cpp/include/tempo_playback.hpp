#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace webrc::native {

// One cursor per track. Preview copies this state, never the recorded PCM.
// The transport clock owns the integer frame. The residual is carried between
// callbacks and across loop edges, independent of the pitch-preserving heads.
class TempoPlayback {
public:
    bool set(double ratio, bool keepPitch, bool atLoopEnd) noexcept {
        // Covers 20..300 BPM in either direction, including HALF and DOUBLE.
        if (!std::isfinite(ratio) || ratio < 1.0 / 32.0 || ratio > 32.0) return false;
        requested_ = {ratio, keepPitch};
        if (!atLoopEnd) applyRequested();
        return true;
    }

    // A restart has no old phrase left to finish.
    void reset() noexcept {
        active_ = requested_;
        fraction_ = 0.0;
        grain_ = {};
    }

    [[nodiscard]] double ratio() const noexcept { return active_.ratio; }
    [[nodiscard]] bool pending() const noexcept {
        return requested_.ratio != active_.ratio || requested_.keepPitch != active_.keepPitch;
    }
    [[nodiscard]] double position(std::size_t playhead) const noexcept {
        return static_cast<double>(playhead) + fraction_;
    }

    // The caller wraps the destination in [0, phrase length). A new head
    // cannot reuse grain offsets from another position in the phrase.
    void seek(std::size_t& playhead, double position) noexcept {
        playhead = static_cast<std::size_t>(position);
        fraction_ = position - static_cast<double>(playhead);
        grain_ = {};
    }

    void read(const float* pcm, std::size_t frames, unsigned int channels, unsigned int sampleRate,
              std::size_t playhead, bool reverse, float& left, float& right) noexcept {
        if (!pcm || playhead >= frames || (channels != 1 && channels != 2)) {
            left = right = 0;
            return;
        }
        const Source source{pcm, frames, channels, reverse};
        if (!active_.keepPitch || active_.ratio == 1.0 || frames < 4) {
            const auto first = source.at(playhead);
            left = first.l;
            right = first.r;
            if (fraction_ != 0.0) {
                const auto next = source.at(playhead + 1 == frames ? 0 : playhead + 1);
                blend(left, right, next, static_cast<float>(fraction_));
            }
            if (grain_.hop != 0) releaseGrain(source, sampleRate, left, right);
            return;
        }

        // Waveform-similarity overlap/add from the finalized phrase. Both
        // heads move at 1x and share their offsets across L/R. Random access
        // lets the first grain start immediately, without a lookahead FIFO.
        grain_.read = true;
        if (afterSilence(source, sampleRate, playhead)) {
            left = right = 0;
            return;
        }
        if (grain_.age == grain_.hop) startGrain(source, sampleRate, playhead);
        const Pair p = readGrain(source, grain_.age);
        left = p.l;
        right = p.r;
        ++grain_.age;
    }

    // Returns true on the exact output frame completing a loop. A one-shot
    // uses the same end sentinel as the normal LooperCore playback path.
    bool advance(std::size_t& playhead, std::size_t frames, bool oneShot) noexcept {
        if (frames == 0) return false;
        // A source FX may have bypassed read() for this sample.
        if (grain_.hop && !grain_.read) grain_ = {};
        grain_.read = false;
        if (active_.ratio == 1.0 && fraction_ == 0.0) {
            ++playhead;
        } else {
            const double step = fraction_ + active_.ratio;
            const auto whole = static_cast<std::size_t>(step + 1e-12);
            fraction_ = std::max(0.0, step - static_cast<double>(whole));
            playhead += whole;
        }
        if (playhead < frames) return false;
        const double previousRate = active_.ratio;
        applyRequested();
        grain_ = {};
        if (oneShot) {
            playhead = frames;
            fraction_ = 0;
        } else {
            playhead -= frames;
            if (previousRate != active_.ratio) {
                // The loop edge can lie between device samples. Preserve the
                // elapsed time past that edge when the new rate takes over.
                const double residual = position(playhead) * active_.ratio / previousRate;
                playhead = static_cast<std::size_t>(residual);
                fraction_ = residual - static_cast<double>(playhead);
            }
            if (playhead >= frames) playhead %= frames;
        }
        return true;
    }

private:
    struct Settings {
        double ratio = 1.0;
        bool keepPitch = false;
    };
    struct Grain {
        std::size_t oldStart = 0, newStart = 0, age = 0, hop = 0;
        std::size_t nextProbe = 0;
        unsigned int silence = 0, release = 0;
        bool read = false;
    };
    struct Pair { float l, r; };
    struct Source {
        const float* pcm;
        std::size_t frames;
        unsigned int channels;
        bool reverse;
        Pair at(std::size_t i) const noexcept {
            const auto offset = (reverse ? frames - 1 - i : i) * channels;
            return {pcm[offset], pcm[offset + channels - 1]};
        }
    };

    static void blend(float& l, float& r, Pair other, float t) noexcept {
        l += (other.l - l) * t;
        r += (other.r - r) * t;
    }

    void applyRequested() noexcept {
        if (requested_.keepPitch && requested_.ratio != 1.0 &&
            (!active_.keepPitch || active_.ratio == 1.0)) grain_ = {};
        active_ = requested_;
    }

    Pair readGrain(const Source& source, std::size_t offset) const noexcept {
        Pair p = source.at(grain_.oldStart + offset);
        const Pair next = source.at(grain_.newStart + offset);
        const float t = static_cast<float>(grain_.age) / static_cast<float>(grain_.hop);
        blend(p.l, p.r, next, t * t * (3.0f - 2.0f * t));
        return p;
    }

    // The musical cursor changes rate immediately. Crossfade only the
    // displaced XFADE heads back to the direct PCM tap over at most 3 ms.
    void releaseGrain(const Source& source, unsigned int rate, float& l, float& r) noexcept {
        const auto start = std::max(grain_.oldStart, grain_.newStart) + grain_.age;
        const auto duration = std::min<std::size_t>(rate * 3 / 1000, source.frames - start);
        if (grain_.release >= duration || grain_.silence >= rate * 3 / 1000) {
            grain_ = {};
            return;
        }
        const Pair tail = readGrain(source, grain_.age + grain_.release);
        const float t = static_cast<float>(grain_.release) / static_cast<float>(duration);
        blend(l, r, tail, 1.0f - t * t * (3.0f - 2.0f * t));
        ++grain_.release;
        grain_.read = true;
    }

    // With no reference waveform, a time stretch can repeat an isolated
    // drum attack or skip it altogether. After 3 ms of digital silence,
    // hold silence until the canonical cursor crosses the next onset, then
    // play the attack at its original rate. At most 32 source frames elapse
    // between successive output samples.
    bool afterSilence(const Source& source, unsigned int rate, std::size_t head) noexcept {
        const auto quiet = [](Pair sample) noexcept {
            return std::abs(sample.l) < 1e-7f && std::abs(sample.r) < 1e-7f;
        };
        const auto threshold = std::max(1U, rate * 3 / 1000);
        if (grain_.silence < threshold) {
            grain_.silence = quiet(source.at(head)) ? grain_.silence + 1 : 0;
            grain_.nextProbe = head + 1;
            return false;
        }
        auto onset = std::max(grain_.nextProbe, head > 32 ? head - 32 : 0);
        while (onset <= head && quiet(source.at(onset))) ++onset;
        grain_.nextProbe = head + 1;
        if (onset > head) return true;
        grain_.silence = 0;
        grain_.oldStart = grain_.newStart = onset;
        grain_.age = 0;
        grain_.hop = std::min<std::size_t>(std::max(1U, rate / 60), source.frames - onset);
        return false;
    }

    void startGrain(const Source& source, unsigned int rate, std::size_t head) noexcept {
        const auto size = source.frames;
        const auto interval = std::max<std::size_t>(1, std::min<std::size_t>(rate / 60, size / 4));
        const double remaining = (static_cast<double>(size - head) - fraction_) / active_.ratio;
        const auto left = static_cast<std::size_t>(std::ceil(std::max(1.0, remaining - 1e-12)));
        // Split the last two hops evenly, so a tiny remainder doesn't force
        // a sudden switch. Anchor the last head to the actual end of the PCM.
        const auto hop = left <= interval ? left : left < 2 * interval ? left / 2 : interval;
        const auto start = grain_.hop ? grain_.newStart + grain_.hop : head;
        grain_.oldStart = std::min(size - hop, start);
        grain_.age = 0;
        grain_.hop = hop;
        if (left <= interval) {
            grain_.newStart = size - left;
            return;
        }
        const auto lastStart = size - hop - interval;
        const double desired = position(head) + static_cast<double>(hop) * (active_.ratio - 1.0);
        const auto target = static_cast<std::size_t>(
            std::clamp(desired + 0.5, 0.0, static_cast<double>(lastStart)));
        grain_.newStart = align(source, grain_.oldStart, target, lastStart, hop, rate);
    }

    // A bounded coarse-to-fine search over +/- 6 ms. Compare stereo directly
    // to avoid cancellation on anti-phase material. Prefer the nominal anchor
    // on quiet or periodic signals, so the search cannot drift over time.
    static std::size_t align(const Source& source, std::size_t old, std::size_t target,
                             std::size_t limit, std::size_t hop, unsigned int rate) noexcept {
        if (old == target || hop < 16) return target;
        constexpr std::size_t probes = 16;
        const auto stride = std::max<std::size_t>(1, rate / 8000);
        const auto radius = std::min<std::size_t>(48 * stride, hop / 2);
        const auto first = target > radius ? target - radius : 0;
        const auto last = std::min(limit, target + radius);
        const auto spacing = hop / probes;
        Pair reference[probes];
        float energy = 0;
        for (std::size_t j = 0; j < probes; ++j) {
            const Pair a = source.at(old + j * spacing);
            reference[j] = a;
            energy += a.l * a.l + a.r * a.r;
        }
        if (energy < 1e-10f) return target;
        const float penalty = 0.002f * energy / static_cast<float>(radius * radius);
        float bestCost = energy * 4;
        std::size_t best = target;
        const auto test = [&](std::size_t i) noexcept {
            const float d = static_cast<float>(i > target ? i - target : target - i);
            float cost = d * d * penalty;
            for (std::size_t j = 0; j < probes; ++j) {
                const Pair p = source.at(i + j * spacing);
                const float l = p.l - reference[j].l, r = p.r - reference[j].r;
                cost += l * l + r * r;
                if (cost >= bestCost) return;
            }
            bestCost = cost;
            best = i;
        };
        test(target);
        for (auto i = first; i <= last; i += stride) test(i);
        if (stride > 1) {
            const auto lo = std::max(first, best > stride ? best - stride : 0);
            const auto hi = std::min(last, best + stride);
            for (auto i = lo; i <= hi; ++i) test(i);
        }
        return best;
    }

    Settings active_{}, requested_{};
    double fraction_ = 0;
    Grain grain_{};
};

} // namespace webrc::native
