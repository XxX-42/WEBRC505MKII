#include "native_audio_core.hpp"

#include <array>
#include <chrono>
#include <cmath>
#include <future>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

namespace {
constexpr unsigned kFrames = 256U;
using Stereo = std::array<float, 2U * kFrames>;

void require(bool condition, const std::string& message) {
    if (!condition) throw std::runtime_error(message);
}

Stereo source() {
    Stereo pcm{};
    for (unsigned i = 0U; i < kFrames; ++i) {
        const double phase = 6.283185307179586 * i / kFrames;
        pcm[2U * i] = static_cast<float>(0.078 * std::sin(3 * phase) + 0.02 * std::sin(19 * phase));
        pcm[2U * i + 1U] = static_cast<float>(0.041 * std::cos(7 * phase));
    }
    return pcm;
}

double difference(const Stereo& a, const Stereo& b, unsigned channel) {
    double sum = 0;
    for (unsigned i = channel; i < a.size(); i += 2U) {
        const double dx = static_cast<double>(a[i]) - b[i];
        sum += dx * dx;
    }
    return std::sqrt(sum / kFrames);
}
} // namespace

namespace webrc::native {
struct NativeAudioCoreTestAccess {
    static void prepare(NativeAudioCore& core, NativeCatalogFxPath path, const Stereo& pcm) {
        EngineConfig config;
        config.sampleRate = 48000U;
        config.monitoringEnabled = path == NativeCatalogFxPath::Input;
        core.currentConfig_ = config;
        core.inputChannels_ = core.outputChannels_ = 2U;
        require(core.looper_.prepare(config.sampleRate, 1U, 2U), "prepare loop");
        for (auto& loop : core.additionalLoopers_) require(loop.prepare(config.sampleRate, 1U, 2U), "prepare other loop");
        require(core.outputStage_->prepare(config.sampleRate) && core.nativeInputFxBank_.prepare(config.sampleRate), "prepare banks");
        require(core.nativePitchProcessor_->prepare(config.sampleRate, 70.0f, 1200.0f)
            && core.nativePolyPitchProcessor_->prepare(config.sampleRate), "prepare pitch");
        require(core.nativeRhythmEngine_.prepare(config.sampleRate)
            && core.nativeRhythmEngine_.setConfig(core.nativeRhythmConfig_, 0U), "prepare rhythm");
        core.outputStage_->setLowPassEnabled(false, 0U);
        core.looper_.applyCommand({CommandType::SetMonitoring, config.monitoringEnabled});
        if (path == NativeCatalogFxPath::Track) {
            core.looper_.applyCommand({CommandType::Record, false});
            (void)core.looper_.process(pcm.data(), nullptr, kFrames, 2U, 2U);
            core.looper_.applyCommand({CommandType::StopRecordOrPlayback, false});
            core.looper_.applyCommand({CommandType::Play, false});
        }
        core.engineRunning_.store(true);
    }

    static bool bankPending(const NativeAudioCore& core) {
        return core.nativePendingSharedFxBank_.load(std::memory_order_acquire) != nullptr;
    }

    static Stereo render(NativeAudioCore& core, const Stereo& pcm) {
        auto input = pcm;
        Stereo output{};
        require(NativeAudioCore::audioCallback(output.data(), input.data(), kFrames, 0.0,
            static_cast<RtAudioStreamStatus>(0), &core) == 0, "audio callback failed");
        for (const auto sample : output) require(std::isfinite(sample), "non-finite output");
        return output;
    }

    static void stop(NativeAudioCore& core) { core.engineRunning_.store(false); }
};
} // namespace webrc::native

namespace {
using namespace webrc::native;
using Access = NativeAudioCoreTestAccess;

void checkMacro(NativeCatalogFxPath path) {
    const bool input = path == NativeCatalogFxPath::Input;
    auto owned = std::make_unique<NativeAudioCore>();
    auto& core = *owned;
    const auto pcm = source();
    Access::prepare(core, path, pcm);
    // Playback is tested with silent physical input, monitoring with no stored loops.
    const auto feed = input ? pcm : Stereo{};
    const auto read = [&]() {
        const auto status = core.getStatus();
        return input ? status.nativeInputCatalogSlots : status.nativeCatalogSlots;
    };
    const auto settle = [&]() {
        // Same complete periods after every change, past parameter smoothing.
        for (unsigned i = 0U; i < 24U; ++i) (void)Access::render(core, feed);
        return Access::render(core, feed);
    };
    const auto dry = settle();
    const auto check = [&](const NativeMemoryFxSlot& expected, std::uint64_t revision) {
        const auto slot = read()[0];
        require(slot.requestedRevision == revision && slot.appliedRevision == revision, "wrong callback ACK");
        require(slot.effectId == expected.effectId && slot.parameters == expected.parameters, "wrong authored parameters");
        require(slot.prepared && !slot.bypassed && !slot.appliedBypassed
            && !slot.processingFaulted && !slot.controlFaulted, "effect is not active");
    };
    const auto replace = [&](const NativeMemoryFxSlot& target) {
        NativeSharedFxBankSlots slots{};
        NativeSharedFxBankRevisions revisions{};
        const auto before = read();
        for (unsigned i = 0; i < slots.size(); ++i) {
            slots[i] = {before[i].effectId, before[i].parameters, before[i].bypassed};
            revisions[i] = before[i].requestedRevision;
        }
        slots[0] = target;
        std::string error;
        // The live replacement API waits for the actual callback to exchange banks.
        auto write = std::async(std::launch::async, [&]() {
            return core.setNativeSharedFxBank(path, slots, revisions, error, NativeEffectSlot::A);
        });
        while (write.wait_for(std::chrono::milliseconds(1)) != std::future_status::ready) {
            if (Access::bankPending(core)) (void)Access::render(core, feed);
        }
        const auto result = write.get();
        require(result == NativeSharedFxBankResult::Applied, "live bank replacement failed: " + error);
        check(target, revisions[0] + 1U);
        return settle();
    };

    NativeMemoryFxSlot dist{"dist", {{"official_type", 2.0f}, {"official_tone", -7.0f},
        {"official_dist", 66.0f}, {"official_d_level", 7.0f}, {"official_e_level", 72.0f},
        {"mix_percent", 35.0f}}, false};
    const auto first = replace(dist);
    const auto eq = replace({"eq", {{"official_lo", -9.0f}, {"official_high", 6.0f}}, false});
    auto previous = replace(dist);
    for (unsigned side = 0U; side < 2U; ++side) {
        require(difference(first, dry, side) > 1e-3, "DIST did not affect a channel");
        require(difference(first, eq, side) > 1e-3, "EQ did not replace DIST");
        require(difference(first, previous, side) < 1e-5, "DIST sound changed after round trip");
    }

    for (float value : {54.0f, 38.0f, 61.0f, 77.0f, 66.0f}) {
        const auto revision = read()[0].appliedRevision;
        std::string error;
        dist.parameters.at("official_dist") = value;
        const bool accepted = core.setNativeCatalogSlot(NativeEffectSlot::A, "dist",
            {{"official_dist", value}}, false, error, path);
        require(accepted, "live DIST edit failed: " + error);
        const auto pending = read()[0];
        require(pending.requestedRevision == revision + 1U && pending.appliedRevision == revision,
            "request was acknowledged before rendering");
        (void)Access::render(core, feed);
        check(dist, revision + 1U);
        const auto actual = settle();
        const auto left = difference(previous, actual, 0U);
        const auto right = difference(previous, actual, 1U);
        require(left > 1e-4 && right > 1e-4, "official_dist edit did not change both channels");
        std::cout << (input ? "INPUT" : "TRACK") << " DIST " << value << " revision " << revision + 1U
                  << " stereo delta RMS " << left << ", " << right << '\n';
        previous = actual;
    }
    for (unsigned side = 0; side < 2U; ++side)
        require(difference(previous, first, side) < 1e-5, "returning the macro to 66 did not restore the sound");
    Access::stop(core);
}
} // namespace

int main() {
    try {
        checkMacro(webrc::native::NativeCatalogFxPath::Input);
        checkMacro(webrc::native::NativeCatalogFxPath::Track);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
