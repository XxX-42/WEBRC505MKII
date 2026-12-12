#pragma once

#include "rc505_settings.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace webrc::native {

// Same candidates and tie order as Transport.setMasterTrack. When no
// candidate fits, retain the performer's clock instead of guessing a tempo.
inline double rc505EstimateFirstBpm(std::uint64_t frames, double sampleRate, double beatsPerBar) noexcept {
    if (!frames || !(sampleRate > 0 && beatsPerBar > 0) ||
        !std::isfinite(sampleRate) || !std::isfinite(beatsPerBar)) return 0;
    const double seconds = double(frames) / sampleRate;
    double best = 0;
    for (unsigned bars : {1U, 2U, 4U, 8U}) {
        const double candidate = bars * beatsPerBar * 60.0 / seconds;
        if (candidate >= 60.0 && candidate <= 160.0 &&
            (!best || std::abs(candidate - 120.0) < std::abs(best - 120.0))) best = candidate;
    }
    return best;
}

struct Rc505TransportEvent {
    unsigned mask = 0;
    std::uint32_t action = 0; // Opaque adapter command.
    std::uint64_t frame = 0, id = 0, session = 0;
    double targetBeat = 0;
    bool followTempo = false;
};

enum class Rc505TransportState { Idle, Scheduled, Dispatched, Applied, Cancelled, Rejected };
struct Rc505TransportReceipt {
    Rc505TransportEvent event{};
    Rc505TransportState state = Rc505TransportState::Idle;
    std::uint64_t actualFrame = 0;
};

// Single audio-thread owner. All positions are absolute sample frames, track
// indices are zero based. Split a render at nextFrame(blockEnd), pop events
// before rendering that sample, then acknowledge the actual batch outcome.
class Rc505Transport final {
    using Frame = std::uint64_t;
    static constexpr unsigned validMask = 0x1fU;
    struct Take {
        Frame order = 0, start = 0, capacityEnd = 0;
        double startBeat = 0, duration = 0;
        bool recording = false, automatic = false;
    };
public:
    void reset(double sampleRate, double bpm, double beatsPerBar = 4, Frame now = 0) noexcept {
        ++session_;
        takes_ = {};
        queue_ = {};
        receipts_ = {};
        rate_ = positive(sampleRate) ? sampleRate : 48000;
        bpm_ = positive(bpm) ? bpm : 120;
        bar_ = positive(beatsPerBar) ? beatsPerBar : 4;
        origin_ = now;
        originBeat_ = gridOrigin_ = 0;
        anchored_ = false;
    }

    // Establish a downbeat without losing elapsed recording time or changing
    // the remaining duration of previously admitted events.
    void anchor(Frame now) noexcept {
        gridOrigin_ = beatAt(now);
        anchored_ = true;
    }
    // BPM alone does not establish a downbeat (notably for MIDI clock).
    double referenceBeat(Frame now) const noexcept {
        return anchored_ ? beatAt(now) - gridOrigin_ : -1.0;
    }

    void setTempo(double bpm, double beatsPerBar, Frame now) noexcept {
        if (!positive(bpm) || !positive(beatsPerBar)) return;
        bar_ = beatsPerBar;
        if (bpm == bpm_) return;
        originBeat_ = beatAt(now);
        origin_ = now;
        bpm_ = bpm;
        for (auto& e : queue_) {
            if (e.mask && e.followTempo && e.frame > now) {
                e.frame = frameAt(e.targetBeat);
                publish(e, Rc505TransportState::Scheduled);
            }
        }
    }

    // Compute each boundary from an absolute beat ordinal. Never add an
    // integer number of frames per bar to the previous rounded boundary.
    double beatAt(Frame frame) const noexcept {
        const double delta = frame >= origin_ ? double(frame - origin_) : -double(origin_ - frame);
        return originBeat_ + delta * bpm_ / (60.0 * rate_);
    }
    Frame frameAt(double beat) const noexcept {
        const double frame = double(origin_) + (beat - originBeat_) * (60.0 * rate_) / bpm_;
        if (!(frame > 0)) return 0;
        return frame >= double(UINT64_MAX) ? UINT64_MAX : Frame(std::round(frame));
    }
    Frame measureFrame(Frame now) const noexcept { return boundary(now, bar_, gridOrigin_); }
    double loopBeats(const Rc505Settings& s) const noexcept {
        if (s.loopLength > 0) return bar_ * s.loopLength;
        const double duration = firstDuration(false);
        return duration > 0 ? duration : bar_;
    }

    // singleEnd is the current SINGLE phrase end, or zero if not switching.
    Frame startFrame(const Rc505Settings& s, std::size_t track, Frame now,
                     bool hasReference = true, Frame singleEnd = 0) const noexcept {
        if (track >= takes_.size()) return now;
        const auto& t = s.tracks[track];
        if (t.playMode && singleEnd && s.singleChange == 1)
            return singleEnd > now ? singleEnd : now;
        if (hasReference && t.loopSync && t.loopMode == 2)
            return boundary(now, loopBeats(s), gridOrigin_);
        if ((t.playMode && singleEnd && s.singleChange == 2)
            || (hasReference && t.loopSync && t.loopMode == 1)) return measureFrame(now);
        return now;
    }
    Frame recordStartFrame(const Rc505Settings& s, std::size_t track, Frame now,
                           bool quantize, bool hasReference = true, Frame singleEnd = 0) const noexcept {
        if (track >= takes_.size()) return now;
        const auto& t = s.tracks[track];
        if (t.playMode && singleEnd && s.singleChange == 1)
            return singleEnd > now ? singleEnd : now;
        if ((t.playMode && singleEnd && s.singleChange == 2)
            || (hasReference && t.loopSync && quantize)) return measureFrame(now);
        return now;
    }
    // REC QUANTIZE OFF changes the start only. An explicit playback STOP
    // bypasses this helper, as does overdub.
    Frame finishFrame(const Rc505Settings& s, std::size_t track, Frame now,
                      bool /*quantize*/ = true, bool hasReference = true) const noexcept {
        if (track >= takes_.size() || !s.tracks[track].loopSync || !hasReference) return now;
        const auto& take = takes_[track];
        const bool loop = s.tracks[track].loopMode == 2;
        const Frame earliest = take.recording && take.start == now ? add(now, 1) : now;
        Frame frame = boundary(earliest, loop ? loopBeats(s) : bar_,
                               loop && take.recording ? take.startBeat : gridOrigin_);
        const Frame end = autoFinishFrame(track);
        if (end && end < frame) frame = end;
        if (take.capacityEnd && take.capacityEnd < frame) frame = take.capacityEnd;
        return frame > now ? frame : now;
    }

    // Call only after a successful transition to Recording. Zero means that
    // there is no fixed-length completion. No existing PCM is resized.
    Frame recordStarted(const Rc505Settings& s, std::size_t track, Frame now,
                        Frame capacityFrames = 0) noexcept {
        if (track >= takes_.size()) return 0;
        auto& take = takes_[track];
        take = {};
        take.order = ++order_;
        take.start = now;
        take.startBeat = musicalBeat(now);
        take.recording = true;
        if (capacityFrames) take.capacityEnd = add(now, capacityFrames);
        const auto& t = s.tracks[track];
        if (!t.loopSync) return 0;
        take.automatic = t.measure == 0;
        if (take.automatic) take.duration = firstDuration(true);
        else if (t.measure > 0) take.duration = bar_ * t.measure;
        else if (t.measure >= -5 && t.measure <= -2) take.duration = std::ldexp(1.0, t.measure + 3);
        if (take.duration && t.loopMode == 2 && (s.loopLength > 0 || firstDuration(false))) {
            const double unit = loopBeats(s);
            take.duration = std::ceil(take.duration / unit) * unit;
        }
        return autoFinishFrame(track);
    }
    Frame autoFinishFrame(std::size_t track) const noexcept {
        if (track >= takes_.size()) return 0;
        const auto& take = takes_[track];
        if (!take.recording || !take.duration) return 0;
        const Frame end = frameAt(take.startBeat + take.duration);
        return take.capacityEnd && end > take.capacityEnd ? take.capacityEnd : end;
    }
    void recordFinished(const Rc505Settings&, std::size_t track, Frame now) noexcept {
        if (track >= takes_.size()) return;
        auto& take = takes_[track];
        if (!take.recording || now <= take.start) return;
        if (!take.duration || frameAt(take.startBeat + take.duration) != now)
            take.duration = musicalBeat(now) - take.startBeat;
        take.recording = false;
        take.capacityEnd = 0;
    }
    // Use the captured musical span (exact for fixed MEASURE), including any
    // clock corrections during recording, rather than one sampled BPM.
    double capturedBpm(std::size_t track, Frame frames, Frame now) const noexcept {
        if (track >= takes_.size() || !frames) return 0;
        const auto& take = takes_[track];
        if (!take.order || take.recording || now < take.start || now - take.start != frames) return 0;
        const double tempo = take.duration * 60.0 * rate_ / double(frames);
        if (!positive(tempo) || tempo < 39.9 || tempo > 300.1) return 0;
        return std::clamp(tempo, 40.0, 300.0);
    }
    // A free first phrase establishes both tempo and downbeat. Preserve its
    // capture order, AUTO eligibility, and the command receipt being applied.
    void adoptFirstBpm(std::size_t track, Frame frames, double bpm, Frame now) noexcept {
        if (track >= takes_.size() || !frames || !positive(bpm)) return;
        auto& take = takes_[track];
        if (take.recording || !take.order || take.start > now || now - take.start != frames) return;
        setTempo(bpm, bar_, now);
        anchor(take.start);
        take.startBeat = gridOrigin_;
        take.duration = double(frames) * bpm / (60.0 * rate_);
    }
    void clear(std::size_t track) noexcept {
        if (track >= takes_.size()) return;
        cancel(1U << track);
        takes_[track] = {};
    }
    // Restore known phrase lengths in recording order after Memory load.
    // Unknown provenance must not be silently replaced by the live tempo.
    bool restore(std::size_t track, Frame frames, double originalBpm, bool automatic) noexcept {
        if (track >= takes_.size()) return false;
        clear(track);
        if (!frames || !positive(originalBpm)) return false;
        auto& take = takes_[track];
        take.order = ++order_;
        take.automatic = automatic;
        take.duration = double(frames) * originalBpm / (60.0 * rate_);
        if (rc505FractionalCorrection(frames, rate_, originalBpm) != 1.0)
            take.duration = std::round(take.duration * 4) / 4;
        return true;
    }
    static unsigned singleStopMask(const Rc505Settings& s, std::size_t track, unsigned activeMask) noexcept {
        if (track >= s.tracks.size() || !s.tracks[track].playMode) return 0;
        unsigned mask = 0;
        for (std::size_t i = 0; i < s.tracks.size(); ++i)
            if (i != track && s.tracks[i].playMode) mask |= 1U << i;
        return mask & activeMask;
    }
    static unsigned allMask(const Rc505Settings& s, bool start, unsigned eligibleMask) noexcept {
        unsigned mask = eligibleMask & validMask & unsigned(start ? s.allStart : s.allStop);
        // Deterministic software policy for a mixed ALL batch: retain every
        // MULTI member and the first eligible SINGLE. STOP keeps all members.
        bool single = false;
        for (std::size_t i = 0; start && i < s.tracks.size(); ++i) {
            if (!(mask & (1U << i)) || !s.tracks[i].playMode) continue;
            if (single) mask &= ~(1U << i);
            single = true;
        }
        return mask;
    }

    // A batch occupies one slot. Admission and cancellation operate on the
    // complete mask, never a subset. The adapter preflights all members before
    // applying a popped event, without rendering audio between transitions.
    bool schedule(unsigned mask, std::uint32_t action, Frame frame, Frame id = 0,
                  bool followTempo = true) noexcept {
        if (!mask || (mask & ~validMask)) return false;
        Rc505TransportEvent* freeSlot = nullptr;
        for (auto& e : queue_) {
            if (e.mask & mask) return false;
            if (!e.mask && !freeSlot) freeSlot = &e;
        }
        if (!freeSlot) return false;
        *freeSlot = {mask, action, frame, id ? id : ++serial_, session_, musicalBeat(frame), followTempo};
        publish(*freeSlot, Rc505TransportState::Scheduled);
        return true;
    }
    const Rc505TransportEvent* pending(std::size_t track) const noexcept {
        if (track < takes_.size())
            for (const auto& e : queue_) if (e.mask & (1U << track)) return &e;
        return nullptr;
    }
    Frame nextFrame(Frame fallback) const noexcept {
        for (const auto& e : queue_) if (e.mask && e.frame < fallback) fallback = e.frame;
        return fallback;
    }
    bool popDue(Frame now, Rc505TransportEvent& event) noexcept {
        Rc505TransportEvent* due = nullptr;
        for (auto& e : queue_)
            if (e.mask && e.frame <= now && (!due || e.frame < due->frame)) due = &e;
        if (!due) return false;
        event = *due;
        *due = {};
        publish(event, Rc505TransportState::Dispatched);
        return true;
    }
    void cancel(unsigned mask) noexcept {
        for (auto& e : queue_) {
            if (!(e.mask & mask)) continue;
            publish(e, Rc505TransportState::Cancelled);
            e = {};
        }
    }
    void acknowledge(const Rc505TransportEvent& e, Frame now, bool ok) noexcept {
        if (e.session != session_) return;
        for (std::size_t i = 0; i < receipts_.size(); ++i) {
            const auto& r = receipts_[i];
            if ((e.mask & (1U << i)) && (r.state != Rc505TransportState::Dispatched
                || r.event.id != e.id || r.event.mask != e.mask || r.event.frame != e.frame)) return;
        }
        publish(e, ok ? Rc505TransportState::Applied : Rc505TransportState::Rejected, now);
    }
    Rc505TransportReceipt receipt(std::size_t track) const noexcept {
        return track < receipts_.size() ? receipts_[track] : Rc505TransportReceipt{};
    }

private:
    static bool positive(double v) noexcept { return std::isfinite(v) && v > 0; }
    static Frame add(Frame frame, Frame delta) noexcept {
        return delta > UINT64_MAX - frame ? UINT64_MAX : frame + delta;
    }
    double musicalBeat(Frame frame) const noexcept {
        const double raw = beatAt(frame);
        // Recover exact note boundaries after conversion to integer frames.
        const double snapped = gridOrigin_ + std::round((raw - gridOrigin_) * 4) / 4;
        return frameAt(snapped) == frame ? snapped : raw;
    }
    Frame boundary(Frame now, double unit, double origin) const noexcept {
        const double ordinal = std::round((beatAt(now) - origin) / unit);
        const Frame nearFrame = frameAt(origin + ordinal * unit);
        return nearFrame >= now ? nearFrame : frameAt(origin + (ordinal + 1) * unit);
    }
    double firstDuration(bool automaticOnly) const noexcept {
        const Take* first = nullptr;
        for (const auto& take : takes_) {
            if (take.recording || !take.duration || (automaticOnly && !take.automatic)) continue;
            if (!first || take.order < first->order) first = &take;
        }
        return first ? first->duration : 0;
    }
    void publish(const Rc505TransportEvent& e, Rc505TransportState state, Frame actual = 0) noexcept {
        for (std::size_t i = 0; i < receipts_.size(); ++i)
            if (e.mask & (1U << i)) receipts_[i] = {e, state, actual};
    }

    Frame session_ = 1, serial_ = 0, order_ = 0, origin_ = 0;
    bool anchored_ = false;
    double rate_ = 48000, bpm_ = 120, bar_ = 4, originBeat_ = 0, gridOrigin_ = 0;
    std::array<Take, 5> takes_{};
    std::array<Rc505TransportEvent, 5> queue_{};
    std::array<Rc505TransportReceipt, 5> receipts_{};
};

} // namespace webrc::native
