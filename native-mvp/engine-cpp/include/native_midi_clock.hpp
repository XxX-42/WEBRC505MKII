#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace webrc::native::midi {

constexpr std::uint8_t clockByte = 0xf8;
constexpr std::uint8_t startByte = 0xfa;
constexpr std::uint8_t stopByte = 0xfc;
constexpr double pulsesPerQuarter = 24.;
constexpr double pulseMsBpm = 60000. / pulsesPerQuarter;

// Monotonic milliseconds. These dropout and slew constants are application
// policy, not measured RC-505 firmware parameters. Only Start may set a
// downbeat. F8 alone can discipline tempo and the nearest pulse, never a bar.
class Follower {
public:
    void resetPhase() noexcept { anchored_ = false; phase_ = 0.; }
    void poll(double now) noexcept {
        if (last_ < 0. || now - last_ < std::max(250., 6. * period_)) return;
        size_ = 0;
        last_ = -1.;
        hold_ = bpm_ > 0.;
        resetPhase();
        correcting_ = false;
    }

    void pulse(double now, double localQuarters) noexcept {
        poll(now);
        const auto dt = now - last_;
        if (last_ < 0.) { last_ = now; return; }
        // WinMM can deliver several F8s together after a scheduling stall.
        // Phase follows the actual message count. Interval diagnostics are
        // estimates only: synthesizing a clock for a long interval and then
        // accepting its delayed F8 would permanently advance the loop.
        if (anchored_) expectedPulse_ += 1.;
        if (dt < 4.) { ++duplicates; return; }
        last_ = now;
        if (anchored_ && period_ > 0. && dt > 1.7 * period_)
            missing += static_cast<std::uint64_t>(std::round(dt / period_) - 1.);
        intervals_[size_++ % intervals_.size()] = dt;
        if (size_ < 6) return;

        // Robustly reject one missing pulse or a timestamp outlier. Average
        // the rest to smooth WinMM's 1 ms time quantisation.
        auto sorted = intervals_;
        const auto count = std::min(size_, sorted.size());
        std::sort(sorted.begin(), sorted.begin() + count);
        const auto median = sorted[count / 2];
        double sum = 0.;
        std::size_t accepted = 0;
        for (std::size_t i = 0; i < count; ++i) {
            if (std::abs(sorted[i] - median) > std::max(2., median * .18)) continue;
            sum += sorted[i];
            ++accepted;
        }
        if (accepted * 4 < count * 3) return;
        const auto measured = sum / static_cast<double>(accepted);
        if (measured < pulseMsBpm / 300. - .5 || measured > pulseMsBpm / 40. + .5) return;
        const auto target = std::clamp(pulseMsBpm / measured, 40., 300.);
        if (bpm_ == 0.) bpm_ = target;
        else bpm_ += std::clamp((target - bpm_) * .25, -.75, .75);
        period_ = pulseMsBpm / bpm_;
        hold_ = false;
        correcting_ = std::abs(target - bpm_) > 1.;
        const auto pulses = localQuarters * pulsesPerQuarter;
        // Rounding every time loses whole pulses after even a brief callback
        // stall. Anchor once per lock, then correct the accumulated offset.
        if (!anchored_) { expectedPulse_ = std::round(pulses); anchored_ = true; }
        phase_ += .15 * (std::clamp(expectedPulse_ - pulses, -1., 1.) - phase_);
    }

    const char* state() const noexcept {
        if (hold_) return size_ > 0 || last_ >= 0. ? "relocking" : "hold";
        if (!bpm_) return "waiting";
        return correcting_ ? "relocking" : "locked";
    }
    double bpm() const noexcept { return bpm_; }
    double command() const noexcept {
        // Nudge rate instead of seeking the audio clock or restarting rhythm.
        return bpm_ > 0. ? std::clamp(bpm_ * (1. + .02 * phase_), 40., 300.) : 0.;
    }

    std::uint64_t missing = 0, duplicates = 0;

private:
    std::array<double, 12> intervals_{};
    std::size_t size_ = 0;
    double last_ = -1., bpm_ = 0., period_ = 0., phase_ = 0.;
    bool hold_ = false, correcting_ = false;
    bool anchored_ = false;
    double expectedPulse_ = 0.;
};

// Clock position comes from the callback. Between callbacks, project the last
// observation by at most a single pulse. A stalled audio stream must not run
// an independent free-running output clock. Never emit catch-up bursts.
class Transmitter {
public:
    template<class Send>
    void advance(double now, bool audio, bool running, double quarters, double bpm, Send send) {
        if (playing_ != (audio && running)) {
            playing_ = audio && running;
            send(playing_ ? startByte : stopByte);
        }
        if (!audio || !std::isfinite(quarters) || !(bpm > 0.)) {
            primed_ = false;
            return;
        }
        const auto period = pulseMsBpm / bpm;
        const auto position = quarters * pulsesPerQuarter;
        if (!primed_ || position < anchor_) {
            primed_ = true;
            anchor_ = position;
            observed_ = now;
            next_ = std::ceil(position);
        }
        if (position != anchor_) {
            anchor_ = position;
            observed_ = now;
        }
        const auto current = std::floor(anchor_ + std::clamp((now - observed_) / period, 0., 1.) + 1e-8);
        if (current < next_) return;
        skipped += static_cast<std::uint64_t>(current - next_);
        next_ = current + 1.;
        if (now - sent_ < .5 * period) { ++skipped; return; }
        send(clockByte);
        sent_ = now;
    }

    bool playing() const noexcept { return playing_; }
    std::uint64_t skipped = 0;

private:
    bool playing_ = false, primed_ = false;
    double anchor_ = 0., observed_ = 0., next_ = 0., sent_ = -1000.;
};

} // namespace webrc::native::midi
