#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <optional>
#include <vector>

namespace webrc::native {

class AsioLoopbackProbe {
public:
    AsioLoopbackProbe(unsigned int sampleRate, unsigned int bufferFrames)
        : warmupFrames_(sampleRate / 4U),
          inputStagingFrames_(bufferFrames),
          maxDelayFrames_(sampleRate * 3U / 4U),
          capture_(inputStagingFrames_ + maxDelayFrames_ + signal_.size()) {
        unsigned int sequence = 0x7fU;
        float filtered = 0.0f;
        for (std::size_t frame = 0; frame < signal_.size(); ++frame) {
            if (frame % kFramesPerBit == 0U) {
                const unsigned int feedback = (sequence ^ (sequence >> 1U)) & 1U;
                sequence = (sequence >> 1U) | (feedback << 6U);
            }
            const float target = (sequence & 1U) != 0U ? 0.1f : -0.1f;
            filtered += 0.6f * (target - filtered);
            signal_[frame] = filtered;
        }
    }

    void process(float* output, const float* input, unsigned int frames, bool dropout) noexcept {
        if (output) std::fill_n(output, frames, 0.0f);
        if (finished_.load(std::memory_order_relaxed)) return;
        if (!input || !output || (dropout && position_ + frames > warmupFrames_)) {
            failed_ = true;
            finished_.store(true, std::memory_order_release);
            return;
        }

        for (unsigned int frame = 0; frame < frames; ++frame, ++position_) {
            if (position_ < warmupFrames_) continue;
            const auto offset = position_ - warmupFrames_;
            capture_[offset] = input[frame];
            if (offset < signal_.size()) output[frame] = signal_[offset];
            if (offset + 1U == capture_.size()) {
                finished_.store(true, std::memory_order_release);
                break;
            }
        }
    }

    bool finished() const noexcept { return finished_.load(std::memory_order_acquire); }
    bool failed() const noexcept { return failed_; }

    std::optional<std::size_t> delayFrames() const {
        double mean = 0.0;
        for (float value : signal_) mean += value;
        mean /= static_cast<double>(signal_.size());

        std::array<double, kSignalFrames> reference{};
        double referenceEnergy = 0.0;
        for (std::size_t index = 0; index < signal_.size(); ++index) {
            reference[index] = static_cast<double>(signal_[index]) - mean;
            referenceEnergy += reference[index] * reference[index];
        }

        constexpr double minimumReturnGain = 0.01;
        double bestScore = 0.55;
        std::optional<std::size_t> delay;
        // RtAudio 6.0.1 copies the current ASIO input into its user buffer
        // after invoking the callback, so captured input is one block behind.
        for (std::size_t frames = 0; frames <= maxDelayFrames_; ++frames) {
            const auto* samples = capture_.data() + inputStagingFrames_ + frames;
            double sum = 0.0;
            double sumSquares = 0.0;
            double dot = 0.0;
            for (std::size_t index = 0; index < signal_.size(); ++index) {
                const double sample = samples[index];
                sum += sample;
                sumSquares += sample * sample;
                dot += reference[index] * sample;
            }
            if (std::abs(dot) < referenceEnergy * minimumReturnGain) continue;
            const double energy = sumSquares - sum * sum / static_cast<double>(signal_.size());
            if (energy <= 0.0) continue;
            const double score = std::abs(dot) / std::sqrt(energy * referenceEnergy);
            if (std::isfinite(score) && score > bestScore) {
                bestScore = score;
                delay = frames;
            }
        }
        return delay;
    }

private:
    static constexpr std::size_t kFramesPerBit = 4U;
    static constexpr std::size_t kSignalFrames = 127U * kFramesPerBit;
    std::array<float, kSignalFrames> signal_{};
    const std::size_t warmupFrames_;
    const std::size_t inputStagingFrames_;
    const std::size_t maxDelayFrames_;
    std::vector<float> capture_;
    std::size_t position_ = 0;
    bool failed_ = false;
    std::atomic<bool> finished_{false};
};

} // namespace webrc::native
