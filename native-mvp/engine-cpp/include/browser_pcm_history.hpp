#pragma once

#include "looper_core.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>

namespace webrc::native {

// The AudioWorklet owns both the loop and the history. New storage is admitted
// on command receipt, and large copies/swaps are spread over render blocks.
class BrowserPcmHistory final {
public:
    static constexpr unsigned int kTracks = 5;
    static constexpr std::size_t kBudgetBytes = 512U * 1024U * 1024U;
    enum class Direction { None, Undo, Redo };
    enum class Operation { Clear, Undo, Redo, MarkSet, MarkClear };
    enum class Result { Rejected, Accepted, Budget, Allocation };

    void startRecording(unsigned int track);
    Result reserveAutoFinish(unsigned int track, std::size_t frames);
    void cancelAutoFinish(unsigned int track) { release(autoFinish_[track]); }
    Result reserveOverdub(unsigned int track, std::size_t frames);
    void finishRecording(unsigned int track, bool hasPhrase, bool enteringOverdub);
    void startOverdub(unsigned int track, LooperCore& loop);
    void finishOverdub(unsigned int track, LooperCore& loop);
    void discard(unsigned int track);
    Result begin(unsigned int track, LooperCore& loop, Operation operation);
    bool advance(unsigned int track, LooperCore& loop, unsigned int frameCount);
    void keepStopped(unsigned int track) { tracks_[track].resumePlayback = false; }

    [[nodiscard]] bool busy(unsigned int track) const;
    [[nodiscard]] Direction direction(unsigned int track) const;
    [[nodiscard]] bool canSetMark(unsigned int track, const LooperCore& loop) const;
    [[nodiscard]] bool hasMark(unsigned int track) const { return tracks_[track].mark.samples && tracks_[track].job != Job::MarkSnapshot; }
    [[nodiscard]] bool jobSucceeded(unsigned int track) const { return !tracks_[track].copyFailed; }
    [[nodiscard]] std::size_t historyBytes(unsigned int track) const;
    [[nodiscard]] std::size_t markBytes(unsigned int track) const;
    [[nodiscard]] std::size_t retainedBytes() const { return retainedBytes_; }
    [[nodiscard]] bool committedOverdub(unsigned int track) const { return tracks_[track].committedOverdub; }
    [[nodiscard]] std::uint32_t markGeneration(unsigned int track) const { return tracks_[track].markGeneration; }

#if defined(__EMSCRIPTEN_SHARED_MEMORY__)
    struct RecoveryState {
        const float* previous;
        const float* mark;
        std::size_t capacity;
        std::size_t frames;
        std::size_t firstFrame;
        std::size_t markFrames;
        std::uint32_t flags;
        std::uint32_t markGeneration;
    };
    [[nodiscard]] RecoveryState recoveryState(unsigned int index) const;
    // Restores metadata and allocates storage on an unpublished rack. The
    // AudioWorklet fills both PCM ranges before exposing the new rack.
    [[nodiscard]] bool prepareRecovery(unsigned int index, std::size_t loopFrames, std::size_t loopCapacity,
        std::size_t capacity, std::size_t frames, std::size_t firstFrame, std::size_t markFrames,
        std::uint32_t flags, std::uint32_t markGeneration);
    [[nodiscard]] float* recoveryDestination(unsigned int index, bool mark);
#endif

private:
    enum class Shape { EmptySwap, Overdub };
    enum class Job { None, ClearSnapshot, EmptySnapshot, ReplaceEmpty, ExchangeOverdub, MarkSnapshot };

    struct Pcm {
        std::unique_ptr<float[]> samples;
        std::size_t capacity = 0U;
        [[nodiscard]] std::size_t bytes() const { return capacity * 2U * sizeof(float); }
    };
    struct Track {
        Pcm previous;
        Pcm mark;
        Shape shape = Shape::EmptySwap;
        Job job = Job::None;
        Direction direction = Direction::None;
        std::size_t snapshotFrames = 0U;
        std::size_t firstFrame = 0U;
        std::size_t jobFrames = 0U;
        std::size_t transferred = 0U;
        bool resumePlayback = false;
        bool committedOverdub = false;
        bool snapshotOverdub = false;
        bool recordingUndo = false;
        bool copyFailed = false;
        std::uint32_t markGeneration = 0U;
    };

    [[nodiscard]] static bool stable(const LooperCore& loop);
    [[nodiscard]] bool canReserve(const Pcm& pcm, std::size_t frames) const;
    Result reserve(Pcm& pcm, std::size_t frames);
    void release(Pcm& pcm);
    void releaseMark(Track& track);
    static void flipDirection(Track& track);
    static void beginJob(Track& track, Job job, std::size_t frames);

    std::array<Track, kTracks> tracks_;
    // Stage while a future REC is armed, keeping the previous undo intact.
    std::array<Pcm, kTracks> autoFinish_{};
    std::size_t retainedBytes_ = 0U;
};

} // namespace webrc::native
