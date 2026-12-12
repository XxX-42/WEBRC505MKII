#pragma once

// Test-only bridge adapter. It presents a single explicitly labelled fake
// endpoint so HTTP validation, control routes and snapshot serialization can
// be exercised in a headless build. Its deterministic callback pump is fake
// input only: this is never a device, XRUN, timing or audio-quality test.

#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace webrc::native::test_support {
// WASAPI can run separate capture and playback pumps. A pause is complete
// only once every pump is between callbacks, including the phase publisher.
inline std::mutex simulationGateMutex;
inline std::condition_variable simulationGateChanged;
inline bool simulationGateRequested = false;
inline unsigned simulationWorkers = 0U;
inline unsigned simulationParked = 0U;

inline void setSimulationCallbackGate(bool paused) noexcept {
    {
        std::lock_guard<std::mutex> lock(simulationGateMutex);
        simulationGateRequested = paused;
    }
    if (!paused) simulationGateChanged.notify_all();
}

[[nodiscard]] inline bool isSimulationCallbackGateParked() noexcept {
    std::lock_guard<std::mutex> lock(simulationGateMutex);
    return simulationGateRequested && simulationWorkers > 0U && simulationParked == simulationWorkers;
}

[[nodiscard]] inline bool isSimulationCallbackGateRequested() noexcept {
    std::lock_guard<std::mutex> lock(simulationGateMutex);
    return simulationGateRequested;
}

inline void waitForSimulationGate(const std::atomic<bool>& running) {
    std::unique_lock<std::mutex> lock(simulationGateMutex);
    if (!simulationGateRequested) return;
    ++simulationParked;
    simulationGateChanged.wait(lock, [&running] {
        return !simulationGateRequested || !running.load(std::memory_order_acquire);
    });
    --simulationParked;
}
} // namespace webrc::native::test_support

using RtAudioStreamStatus = unsigned int;

constexpr unsigned int RTAUDIO_FLOAT32 = 0U;
constexpr unsigned int RTAUDIO_SCHEDULE_REALTIME = 1U;
constexpr unsigned int RTAUDIO_MINIMIZE_LATENCY = 2U;
constexpr int RTAUDIO_NO_ERROR = 0;

class RtAudio {
public:
    enum Api {
        WINDOWS_WASAPI,
        WINDOWS_ASIO,
    };

    struct StreamParameters {
        unsigned int deviceId = 0;
        unsigned int nChannels = 0;
        unsigned int firstChannel = 0;
    };

    struct StreamOptions {
        unsigned int flags = 0;
    };

    struct DeviceInfo {
        std::string name;
        std::vector<unsigned int> sampleRates;
        unsigned int inputChannels = 0;
        unsigned int outputChannels = 0;
    };

    using Callback = int (*)(
        void* outputBuffer,
        void* inputBuffer,
        unsigned int frames,
        double streamTime,
        RtAudioStreamStatus status,
        void* userData
    );

    explicit RtAudio(Api api) noexcept : api_(api) {}
    ~RtAudio() { closeStream(); }
    [[nodiscard]] std::vector<unsigned int> getDeviceIds() const { return {1U}; }
    [[nodiscard]] unsigned int getDefaultInputDevice() const noexcept { return 1U; }
    [[nodiscard]] unsigned int getDefaultOutputDevice() const noexcept { return 1U; }
    [[nodiscard]] DeviceInfo getDeviceInfo(unsigned int) const {
        return {"SIMULATION ONLY - NO PHYSICAL AUDIO DEVICE", {44100U, 48000U, 96000U}, 2U, 2U};
    }
    [[nodiscard]] Api getCurrentApi() const noexcept { return api_; }
    [[nodiscard]] int openStream(
        StreamParameters* outputParameters,
        StreamParameters* inputParameters,
        unsigned int,
        unsigned int sampleRate,
        unsigned int* bufferFrames,
        Callback callback,
        void* userData,
        StreamOptions*
    ) noexcept {
        streamOpen_ = true;
        callback_ = callback;
        userData_ = userData;
        frames_ = bufferFrames != nullptr ? *bufferFrames : 64U;
        sampleRate_ = sampleRate;
        outputChannels_ = outputParameters != nullptr ? outputParameters->nChannels : 0U;
        inputChannels_ = inputParameters != nullptr ? inputParameters->nChannels : 0U;
        streamTime_.store(0.0, std::memory_order_relaxed);
        frameCursor_ = 0U;
        return RTAUDIO_NO_ERROR;
    }
    [[nodiscard]] std::string getErrorText() const { return "simulation shim: no physical audio stream"; }
    [[nodiscard]] int startStream() noexcept {
        if (!streamOpen_) return 1;
        if (streamRunning_.exchange(true, std::memory_order_acq_rel)) return RTAUDIO_NO_ERROR;
        try {
            outputScratch_.assign(static_cast<std::size_t>(frames_) * outputChannels_, 0.0f);
            inputScratch_.assign(static_cast<std::size_t>(frames_) * inputChannels_, 0.0f);
            using namespace webrc::native::test_support;
            std::lock_guard<std::mutex> gateLock(simulationGateMutex);
            callbackThread_ = std::thread([this] {
                // Only the MIDI fixture needs the audio and virtual port clocks
                // to advance at the same nominal rate. Route fixtures run fast.
                const bool paced = sampleRate_ && std::getenv("WEBRC_SIMULATION_PACE_CLOCK") != nullptr;
                const auto epoch = std::chrono::steady_clock::now();
                while (streamRunning_.load(std::memory_order_acquire)) {
                    waitForSimulationGate(streamRunning_);
                    if (!streamRunning_.load(std::memory_order_acquire)) break;
                    for (unsigned int frame = 0U; frame < frames_; ++frame) {
                        const float sample = sampleRate_ > 0U
                            ? static_cast<float>(0.1 * std::sin(
                                6.28318530717958647692 * 440.0 *
                                static_cast<double>(frameCursor_ + frame) / static_cast<double>(sampleRate_)))
                            : 0.0f;
                        for (unsigned int channel = 0U; channel < inputChannels_; ++channel) {
                            inputScratch_[static_cast<std::size_t>(frame) * inputChannels_ + channel] = sample;
                        }
                    }
                    const double streamTime = streamTime_.load(std::memory_order_relaxed);
                    const int result = callback_ != nullptr
                        ? callback_(outputChannels_ > 0U ? outputScratch_.data() : nullptr,
                                    inputChannels_ > 0U ? inputScratch_.data() : nullptr,
                                    frames_, streamTime, 0U, userData_)
                        : 0;
                    frameCursor_ += frames_;
                    if (sampleRate_ > 0U) {
                        streamTime_.store(static_cast<double>(frameCursor_) / static_cast<double>(sampleRate_),
                                          std::memory_order_relaxed);
                    }
                    if (result != 0) {
                        streamRunning_.store(false, std::memory_order_release);
                        break;
                    }
                    // Intentionally synthetic cadence for route tests only;
                    // never use this shim to measure callback deadlines.
                    if (paced) {
                        std::this_thread::sleep_until(epoch + std::chrono::duration<double>(
                            static_cast<double>(frameCursor_) / static_cast<double>(sampleRate_)));
                    } else {
                        std::this_thread::sleep_for(std::chrono::milliseconds(1));
                    }
                }
                std::lock_guard<std::mutex> lock(simulationGateMutex);
                --simulationWorkers;
            });
            ++simulationWorkers;
        } catch (...) {
            streamRunning_.store(false, std::memory_order_release);
            if (callbackThread_.joinable()) callbackThread_.join();
            return 1;
        }
        return RTAUDIO_NO_ERROR;
    }
    int stopStream() noexcept {
        streamRunning_.store(false, std::memory_order_release);
        if (callbackThread_.joinable()) {
            webrc::native::test_support::setSimulationCallbackGate(false);
            callbackThread_.join();
        }
        return RTAUDIO_NO_ERROR;
    }
    void closeStream() noexcept {
        stopStream();
        streamOpen_ = false;
    }
    [[nodiscard]] bool isStreamOpen() const noexcept { return streamOpen_; }
    [[nodiscard]] bool isStreamRunning() const noexcept { return streamRunning_.load(std::memory_order_acquire); }
    [[nodiscard]] double getStreamTime() const noexcept { return streamTime_.load(std::memory_order_relaxed); }

private:
    Api api_;
    bool streamOpen_ = false;
    std::atomic<bool> streamRunning_{false};
    unsigned int outputChannels_ = 0U;
    unsigned int inputChannels_ = 0U;
    unsigned int frames_ = 0;
    unsigned int sampleRate_ = 0U;
    std::uint64_t frameCursor_ = 0U;
    std::atomic<double> streamTime_{0.0};
    Callback callback_ = nullptr;
    void* userData_ = nullptr;
    std::thread callbackThread_;
    std::vector<float> outputScratch_;
    std::vector<float> inputScratch_;
};
