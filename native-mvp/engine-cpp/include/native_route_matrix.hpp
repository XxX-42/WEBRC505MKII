#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace webrc::native {

struct DeskAudioRoute {
    std::string portId, rearPortId, backend, deviceId, deviceName;
    unsigned channel = 1U, channelCount = 1U;
    bool input = true, connected = false, thru = true, rhythm = true;
    unsigned tracks = 31U, sides = 3U;
    float gain = 1.0f;

    bool sameStream(const DeskAudioRoute& other) const noexcept {
        return portId == other.portId && backend == other.backend && input == other.input &&
            deviceId == other.deviceId && deviceName == other.deviceName &&
            channel == other.channel && channelCount == other.channelCount;
    }
};
struct DeskRouteStatus {
    std::string portId;
    bool online = false;
    float level = 0.0f;
    std::uint64_t underruns = 0, overruns = 0;
    double driftPpm = 0.0;
    std::string error;
};

// One producer and one consumer per independent hardware clock. Each end owns
// its cursor. Neither the hardware thread nor the mixer waits for the other.
class DeskClockQueue {
    static constexpr unsigned capacity = 32768U;
    std::array<float, capacity * 2U> signal_{};
    std::atomic<std::uint64_t> head_{0};
    std::array<char, 64> separateProducerCacheLine_{};
    std::atomic<std::uint64_t> tail_{0};
    double fraction_ = 0, correction_ = 0;
    bool ready_ = false;
public:
    std::atomic<std::uint64_t> underruns{0}, overruns{0};
    std::atomic<int> driftPpm{0};
    void push(const float* stereo, unsigned frames) noexcept {
        const auto head = head_.load(std::memory_order_relaxed);
        if (head - tail_.load(std::memory_order_acquire) + frames > capacity) {
            overruns.fetch_add(1, std::memory_order_relaxed);
            return;
        }
        const auto start = static_cast<unsigned>(head % capacity);
        const unsigned first = std::min(capacity - start, frames);
        std::copy_n(stereo, first * 2U, signal_.data() + start * 2U);
        std::copy_n(stereo + first * 2U, (frames - first) * 2U, signal_.data());
        head_.store(head + frames, std::memory_order_release);
    }
    void discard() noexcept {
        tail_.store(head_.load(std::memory_order_acquire), std::memory_order_release);
        ready_ = false;
        fraction_ = correction_ = 0;
        driftPpm.store(0, std::memory_order_relaxed);
    }
    bool pull(float* stereo, unsigned frames, unsigned target) noexcept {
        if (frames == 0 || target == 0) return false;
        const auto head = head_.load(std::memory_order_acquire);
        auto tail = tail_.load(std::memory_order_relaxed);
        auto count = static_cast<unsigned>(head - tail);
        std::fill_n(stereo, frames * 2U, 0.0f);
        if (!ready_ && count < target) return false;
        if (count > 2U * target + frames) {
            // A stalled device returned. Never play a long backlog.
            tail = head - target;
            fraction_ = 0;
            count = target;
            overruns.fetch_add(1, std::memory_order_relaxed);
        }
        ready_ = true;
        const double error = (static_cast<double>(count) - target) / target;
        correction_ += 0.015 * (std::clamp(error * 0.008, -0.004, 0.004) - correction_);
        driftPpm.store(static_cast<int>(correction_ * 1e6), std::memory_order_relaxed);
        const double step = 1.0 + correction_;
        if (count < static_cast<unsigned>(fraction_ + step * (frames - 1U)) + 2U) {
            underruns.fetch_add(1, std::memory_order_relaxed);
            discard();
            return false;
        }
        for (unsigned i = 0; i < frames; ++i) {
            const unsigned a = static_cast<unsigned>(tail % capacity) * 2U;
            const unsigned b = (a + 2U) % (2U * capacity);
            for (unsigned ch = 0; ch < 2U; ++ch) {
                const float s = signal_[a + ch];
                stereo[2U * i + ch] = s + (signal_[b + ch] - s) * static_cast<float>(fraction_);
            }
            fraction_ += step;
            const auto advance = static_cast<unsigned>(fraction_);
            tail += advance;
            fraction_ -= advance;
        }
        tail_.store(tail, std::memory_order_release);
        return true;
    }
};

struct DeskRouteControl {
    unsigned tracks = 0U, sides = 0U;
    bool thru = false, rhythm = false;
    float gain = 0;
    static unsigned pack(const DeskAudioRoute& route) noexcept {
        return route.connected ? (route.tracks | (route.sides << 5U) | (route.thru ? 128U : 0U) |
            (route.rhythm ? 256U : 0U) | (static_cast<unsigned>(route.gain * 65536.0f + 0.5f) << 9U)) : 0U;
    }
    static DeskRouteControl unpack(unsigned bits) noexcept {
        return {bits & 31U, (bits >> 5U) & 3U, (bits & 128U) != 0, (bits & 256U) != 0,
                static_cast<float>(bits >> 9U) / 65536.0f};
    }
};

// Scratch is allocated with the route graph, never on a callback stack.
struct DeskRouteMatrix {
    static constexpr unsigned maxFrames = 4096;
    using Stereo = std::array<float, maxFrames * 2U>;
    Stereo input{}, master{}, thru{}, monitor{}, rhythm{}, loop{};
    std::array<Stereo, 5> records{}, stems{};
    std::array<const float*, 32> selected{};
    unsigned liveInputs = 0U;
    unsigned distinct = 0U;
    bool customThru = false;

    void clear(unsigned frames) noexcept {
        distinct = 0U; customThru = false;
        selected.fill(nullptr);
        liveInputs = 0U;
        const auto reset = [frames](Stereo& s) {std::fill_n(s.data(), 2U * frames, 0.0f);};
        reset(input); reset(master); reset(thru); reset(monitor); reset(rhythm); reset(loop);
        for (auto& s : records) reset(s);
        for (auto& s : stems) reset(s);
    }
    void capture(const DeskRouteControl& ctl, const float* signal, unsigned frames) noexcept {
        distinct |= 31U ^ ctl.tracks;
        customThru |= !ctl.thru;
        for (unsigned i = 0; i < frames * 2U; ++i) {
            const float value = signal[i];
            input[i] += value;
            if (ctl.thru) thru[i] += value;
            for (unsigned t = 0; t < 5U; ++t)
                if (ctl.tracks & (1U << t)) records[t][i] += value;
        }
    }
    float render(const DeskRouteControl& ctl, float* stereo, unsigned frames) const noexcept {
        float peak = 0.0f;
        for (unsigned i = 0; i < 2U * frames; ++i) {
            float sample = 0.0f;
            if (ctl.sides & (1U << (i & 1U))) {
                if (ctl.tracks == 31U && ctl.rhythm && ctl.thru) sample = master[i];
                else {
                    if (ctl.thru) sample += monitor[i];
                    if (ctl.rhythm) sample += rhythm[i];
                    if (ctl.tracks == 31U) sample += loop[i];
                    else if (selected[ctl.tracks]) sample += selected[ctl.tracks][i];
                    else for (unsigned t = 0; t < 5U; ++t)
                        if (ctl.tracks & (1U << t)) sample += stems[t][i];
                }
            }
            stereo[i] = std::isfinite(sample) ? std::clamp(sample * ctl.gain, -1.0f, 1.0f) : 0.0f;
            peak = std::max(peak, std::fabs(stereo[i]));
        }
        return peak;
    }
};
} // namespace webrc::native
