#include "browser_pcm_history.hpp"

#include <algorithm>
#include <new>
#include <utility>

namespace webrc::native {

bool BrowserPcmHistory::stable(const LooperCore& loop) {
    return loop.state() != LooperState::Recording && loop.state() != LooperState::Overdubbing;
}

bool BrowserPcmHistory::canReserve(const Pcm& pcm, std::size_t frames) const {
    if (frames <= pcm.capacity) return true;
    return frames <= (kBudgetBytes - retainedBytes_) / (2U * sizeof(float));
}

BrowserPcmHistory::Result BrowserPcmHistory::reserve(Pcm& pcm, std::size_t frames) {
    if (frames <= pcm.capacity) return Result::Accepted;
    if (!canReserve(pcm, frames)) return Result::Budget;
    // Uninitialized storage is populated by the write mirror or bounded copy.
    std::unique_ptr<float[]> samples(new (std::nothrow) float[frames * 2U]);
    if (!samples) return Result::Allocation;
    release(pcm);
    pcm.samples = std::move(samples);
    pcm.capacity = frames;
    retainedBytes_ += pcm.bytes();
    return Result::Accepted;
}

void BrowserPcmHistory::release(Pcm& pcm) {
    retainedBytes_ -= pcm.bytes();
    pcm = {};
}

void BrowserPcmHistory::releaseMark(Track& track) {
    if (!track.mark.samples) return;
    release(track.mark);
    ++track.markGeneration;
}

void BrowserPcmHistory::discard(unsigned int index) {
    auto& track = tracks_[index];
    release(track.previous);
    releaseMark(track);
    const auto generation = track.markGeneration;
    track = {};
    track.markGeneration = generation;
}

BrowserPcmHistory::Result BrowserPcmHistory::reserveAutoFinish(unsigned int track, std::size_t frames) {
    return reserve(autoFinish_[track], frames);
}

void BrowserPcmHistory::startRecording(unsigned int track) {
    discard(track);
    tracks_[track].previous = std::exchange(autoFinish_[track], Pcm{});
}

BrowserPcmHistory::Result BrowserPcmHistory::reserveOverdub(unsigned int track, std::size_t frames) {
    return reserve(tracks_[track].previous, frames);
}

void BrowserPcmHistory::finishRecording(unsigned int index, bool hasPhrase, bool enteringOverdub) {
    auto& track = tracks_[index];
    track.recordingUndo = hasPhrase;
    track.direction = hasPhrase ? Direction::Undo : Direction::None;
    track.shape = Shape::EmptySwap;
    track.snapshotFrames = 0U;
    if (!enteringOverdub) release(track.previous);
}

void BrowserPcmHistory::startOverdub(unsigned int index, LooperCore& loop) {
    auto& track = tracks_[index];
    track.firstFrame = loop.metadata().playhead;
    track.snapshotFrames = 0U;
    track.shape = Shape::Overdub;
    track.direction = Direction::None;
    loop.setOverdubMirror(track.previous.samples.get(), static_cast<std::size_t>(loop.loopLengthSamples()));
}

void BrowserPcmHistory::finishOverdub(unsigned int index, LooperCore& loop) {
    auto& track = tracks_[index];
    track.snapshotFrames = loop.overdubMirroredFrames();
    loop.setOverdubMirror(nullptr, 0U);
    if (track.snapshotFrames > 0U) {
        track.committedOverdub = true;
        track.direction = Direction::Undo;
        track.recordingUndo = false;
    } else {
        release(track.previous);
        track.shape = Shape::EmptySwap;
        track.direction = track.recordingUndo ? Direction::Undo : Direction::None;
    }
}

bool BrowserPcmHistory::busy(unsigned int index) const { return tracks_[index].job != Job::None; }
#if defined(__EMSCRIPTEN_SHARED_MEMORY__)
BrowserPcmHistory::RecoveryState BrowserPcmHistory::recoveryState(unsigned int index) const {
    const auto& track = tracks_[index];
    const std::uint32_t flags = static_cast<std::uint32_t>(track.direction) |
        (track.shape == Shape::Overdub ? 4U : 0U) |
        (track.committedOverdub ? 8U : 0U) | (track.snapshotOverdub ? 16U : 0U) |
        (track.recordingUndo ? 32U : 0U);
    return { track.previous.samples.get(), track.mark.samples.get(), track.previous.capacity,
        track.snapshotFrames, track.firstFrame, track.mark.capacity, flags, track.markGeneration };
}

bool BrowserPcmHistory::prepareRecovery(unsigned int index, std::size_t loopFrames, std::size_t loopCapacity,
    std::size_t capacity, std::size_t frames, std::size_t firstFrame, std::size_t markFrames,
    std::uint32_t flags, std::uint32_t markGeneration) {
    if (index >= kTracks) return false;
    auto& track = tracks_[index];
    const auto direction = flags & 3U;
    const bool overdub = (flags & 4U) != 0;
    if (track.previous.samples || track.mark.samples || track.direction != Direction::None ||
        flags > 63U || direction > static_cast<std::uint32_t>(Direction::Redo) ||
        capacity > loopCapacity || frames > capacity || markFrames > loopFrames ||
        (overdub && (!frames || frames > loopFrames || firstFrame >= loopFrames || direction == 0U))) return false;
    if ((capacity && reserve(track.previous, capacity) != Result::Accepted) ||
        (markFrames && reserve(track.mark, markFrames) != Result::Accepted)) return false;
    track.direction = static_cast<Direction>(direction);
    track.shape = overdub ? Shape::Overdub : Shape::EmptySwap;
    track.snapshotFrames = frames;
    track.firstFrame = firstFrame;
    track.committedOverdub = (flags & 8U) != 0;
    track.snapshotOverdub = (flags & 16U) != 0;
    track.recordingUndo = (flags & 32U) != 0;
    track.markGeneration = markGeneration;
    return true;
}

float* BrowserPcmHistory::recoveryDestination(unsigned int index, bool mark) {
    if (index >= kTracks) return nullptr;
    return mark ? tracks_[index].mark.samples.get() : tracks_[index].previous.samples.get();
}
#endif
BrowserPcmHistory::Direction BrowserPcmHistory::direction(unsigned int index) const { return tracks_[index].direction; }
std::size_t BrowserPcmHistory::historyBytes(unsigned int index) const { return tracks_[index].previous.bytes(); }
std::size_t BrowserPcmHistory::markBytes(unsigned int index) const { return tracks_[index].mark.bytes(); }

bool BrowserPcmHistory::canSetMark(unsigned int index, const LooperCore& loop) const {
    const auto& track = tracks_[index];
    const auto frames = static_cast<std::size_t>(loop.loopLengthSamples());
    return !busy(index) && stable(loop) && frames && track.committedOverdub && !track.mark.samples && canReserve(track.mark, frames);
}

void BrowserPcmHistory::flipDirection(Track& track) {
    track.direction = track.direction == Direction::Undo ? Direction::Redo : Direction::Undo;
}

void BrowserPcmHistory::beginJob(Track& track, Job job, std::size_t frames) {
    track.job = job;
    track.jobFrames = frames;
    track.transferred = 0U;
    track.resumePlayback = false;
    track.copyFailed = false;
}

BrowserPcmHistory::Result BrowserPcmHistory::begin(unsigned int index, LooperCore& loop, Operation operation) {
    auto& track = tracks_[index];
    if (busy(index)) return Result::Rejected;
    const auto frames = static_cast<std::size_t>(loop.loopLengthSamples());
    switch (operation) {
    case Operation::MarkClear:
        if (!track.mark.samples) return Result::Rejected;
        releaseMark(track);
        return Result::Accepted;
    case Operation::MarkSet: {
        if (!stable(loop) || !frames || !track.committedOverdub || track.mark.samples) return Result::Rejected;
        const auto result = reserve(track.mark, frames);
        if (result == Result::Accepted) beginJob(track, Job::MarkSnapshot, frames);
        return result;
    }
    case Operation::Clear: {
        if (!stable(loop)) return Result::Rejected;
        if (!frames) return Result::Accepted;
        const auto result = reserve(track.previous, frames);
        if (result == Result::Accepted) beginJob(track, Job::ClearSnapshot, frames);
        return result;
    }
    case Operation::Undo:
    case Operation::Redo:
        if (!stable(loop) || track.direction != (operation == Operation::Undo ? Direction::Undo : Direction::Redo))
            return Result::Rejected;
        if (track.shape == Shape::Overdub) {
            if (!frames || !track.snapshotFrames || track.snapshotFrames > frames) return Result::Rejected;
            const auto wasPlaying = loop.state() == LooperState::Playing;
            loop.applyCommand({CommandType::StopRecordOrPlayback});
            // PCM exchange requires a quiescent reader even in FADE/LOOP.
            if (loop.stopPending()) loop.applyCommand({CommandType::StopRecordOrPlayback});
            beginJob(track, Job::ExchangeOverdub, track.snapshotFrames);
            track.resumePlayback = wasPlaying;
            return Result::Accepted;
        }
        if (!frames) {
            if (!track.snapshotFrames) return Result::Rejected;
            beginJob(track, Job::ReplaceEmpty, track.snapshotFrames);
        } else if (track.snapshotFrames == 0U) {
            const auto result = reserve(track.previous, frames);
            if (result != Result::Accepted) return result;
            beginJob(track, Job::EmptySnapshot, frames);
        } else {
            loop.applyCommand({CommandType::Clear});
            releaseMark(track);
            track.committedOverdub = false;
            flipDirection(track);
        }
        return Result::Accepted;
    }
    return Result::Rejected;
}

bool BrowserPcmHistory::advance(unsigned int index, LooperCore& loop, unsigned int frameCount) {
    auto& track = tracks_[index];
    if (!busy(index)) return false;
    // At most 32 PCM frames per rendered frame, independent of quantum size.
    const auto count = std::min(track.jobFrames - track.transferred, static_cast<std::size_t>(frameCount) * 32U);
    const auto offset = track.transferred;
    const auto job = track.job;
    auto* pcm = job == Job::MarkSnapshot ? track.mark.samples.get() : track.previous.samples.get();
    bool copied;
    if (job == Job::ExchangeOverdub) {
        const auto frames = static_cast<std::size_t>(loop.loopLengthSamples());
        copied = false;
        if (frames) {
            const auto begin = (track.firstFrame + offset) % frames;
            const auto contiguous = std::min(count, frames - begin);
            copied = loop.exchangeFinalizedStereoSlice(pcm + offset * 2U, begin, contiguous) &&
                (contiguous == count || loop.exchangeFinalizedStereoSlice(pcm + (offset + contiguous) * 2U, 0U, count - contiguous));
        }
    } else if (job == Job::ReplaceEmpty) {
        copied = loop.writeEmptyStereoLoopSlice(pcm + offset * 2U, offset, count);
    } else {
        copied = loop.copyFinalizedStereoLoopSlice(pcm + offset * 2U, offset, count);
    }
    // PCM mutators are fenced while a job is running. Keep a failed copy
    // unpublished if the scope's preconditions ever stop matching.
    if (!copied) {
        if (job == Job::MarkSnapshot) release(track.mark);
        track.copyFailed = true;
        track.job = Job::None;
        return false;
    }
    track.transferred += count;
    if (track.transferred != track.jobFrames) return false;
    track.job = Job::None;
    if (job == Job::MarkSnapshot) {
        ++track.markGeneration;
        return false;
    }
    if (job == Job::ExchangeOverdub) {
        flipDirection(track);
        if (track.resumePlayback) loop.applyCommand({CommandType::Play});
        return true;
    }
    if (job == Job::ReplaceEmpty) {
        loop.restoreMetadata({LooperState::Stopped, track.snapshotFrames, track.snapshotFrames, 0U});
        track.committedOverdub = track.snapshotOverdub;
        flipDirection(track);
        return true;
    }
    track.shape = Shape::EmptySwap;
    track.snapshotFrames = track.jobFrames;
    track.snapshotOverdub = track.committedOverdub;
    track.committedOverdub = false;
    track.recordingUndo = false;
    track.direction = job == Job::ClearSnapshot ? Direction::Undo : Direction::Redo;
    loop.applyCommand({CommandType::Clear});
    releaseMark(track);
    return true;
}

} // namespace webrc::native
