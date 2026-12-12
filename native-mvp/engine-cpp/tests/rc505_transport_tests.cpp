#include "rc505_transport.hpp"

#include <cstdio>
#include <cstdlib>

namespace {
using namespace webrc::native;
using Frame = std::uint64_t;
#define CHECK(condition) do { if (!(condition)) { \
    std::fprintf(stderr, "line %d: %s\n", __LINE__, #condition); std::exit(1); \
} } while (false)

void verifyGrid() {
    Rc505Settings s;
    auto& t = s.tracks[1];
    t.loopSync = t.loopMode = 1;
    Rc505Transport c;
    for (unsigned hz : {44100U, 48000U}) {
        for (unsigned bpm100 : {4000U, 12000U, 12345U}) {
            for (unsigned bar : {3U, 4U}) {
                constexpr Frame origin = 307;
                c.reset(hz, bpm100 / 100.0, bar, origin);
                // Independent integer oracle, including the first frame on
                // each side of every rounded boundary, far beyond 32 bits.
                Frame previous = origin;
                for (Frame n = 1; n <= 100000; ++n) {
                    const Frame expected = origin + (n * hz * 6000 * bar + bpm100 / 2) / bpm100;
                    CHECK(c.startFrame(s, 1, previous + 1) == expected);
                    CHECK(c.startFrame(s, 1, expected - 1) == expected);
                    CHECK(c.startFrame(s, 1, expected) == expected);
                    previous = expected;
                }
                const Frame target = c.startFrame(s, 1, origin + 1);
                if (bar == 4 && bpm100 == 4000) CHECK(target == origin + 6 * hz);
                for (Frame block : {64, 127, 128, 511, 1024}) {
                    CHECK(c.schedule(2, 7, target, 99));
                    Frame now = origin;
                    Rc505TransportEvent e;
                    while (now < target) {
                        CHECK(!c.popDue(now, e));
                        now = c.nextFrame(now + block);
                    }
                    CHECK(now == target && c.popDue(now, e));
                    CHECK(e.id == 99 && e.action == 7 && e.mask == 2 && e.frame == now);
                    c.acknowledge(e, now, true);
                    CHECK(c.receipt(1).actualFrame == target);
                    CHECK(c.receipt(1).state == Rc505TransportState::Applied);
                }
            }
        }
    }
}

void verifyRecordTiming() {
    Rc505Settings s;
    auto& t = s.tracks[0];
    Rc505Transport c;
    t.loopMode = 1;
    t.measure = 2;
    CHECK(c.startFrame(s, 0, 401) == 401);
    CHECK(c.recordStarted(s, 0, 401) == 0);
    CHECK(c.finishFrame(s, 0, 402) == 402);
    c.clear(0);
    t.loopSync = 1;
    CHECK(c.recordStartFrame(s, 0, 401, true, false) == 401);
    CHECK(c.recordStartFrame(s, 0, 401, false) == 401);
    CHECK(c.recordStartFrame(s, 0, 401, true) == 96000);
    CHECK(c.finishFrame(s, 0, 402, false) == 96000);
    CHECK(c.finishFrame(s, 0, 402, true, false) == 402);
    c.anchor(401);
    CHECK(c.recordStarted(s, 0, 401) == 192401);
    CHECK(c.finishFrame(s, 0, 401) == 96401);
    c.recordFinished(s, 0, 192401);
    CHECK(c.autoFinishFrame(0) == 0);
    CHECK(c.loopBeats(s) == 8);

    // First recorded phrase and first AUTO phrase are independent.
    auto& second = s.tracks[1];
    second.loopSync = 1;
    second.measure = 0;
    CHECK(c.recordStarted(s, 1, 192401) == 0);
    c.recordFinished(s, 1, 288401);
    CHECK(c.loopBeats(s) == 8);
    s.tracks[2] = second;
    CHECK(c.recordStarted(s, 2, 288401) == 384401);
    c.clear(2);
    CHECK(c.autoFinishFrame(2) == 0);
    s.tracks[2].loopMode = 2;
    CHECK(c.startFrame(s, 2, 288401) == 384401);
    CHECK(c.recordStartFrame(s, 2, 288400, true) == 288401);
    CHECK(c.recordStarted(s, 2, 288401) == 480401);
    CHECK(c.finishFrame(s, 2, 288410) == 480401);
    c.clear(2);
    s.loopLength = 25362;
    CHECK(c.startFrame(s, 2, 501) == 401 + 25362ULL * 96000);
    CHECK(c.recordStarted(s, 2, 501, 14400000) == 14400501);
    CHECK(c.finishFrame(s, 2, 507) == 14400501);
    for (int i = 0; i < 4; ++i) {
        t.measure = -2 - i;
        CHECK(c.recordStarted(s, 0, 401) == 401 + (48000U >> i));
        c.clear(0);
    }
    t.measure = -1;
    CHECK(c.recordStarted(s, 0, 401) == 0);
}

void verifySingleAndBatch() {
    Rc505Transport c;
    Rc505Settings s;
    s.tracks[0].playMode = s.tracks[1].playMode = s.tracks[4].playMode = 1;
    CHECK(c.singleStopMask(s, 1, 31) == 17);
    CHECK(c.singleStopMask(s, 2, 31) == 0);
    CHECK(c.startFrame(s, 1, 101, true, 512) == 101);
    s.tracks[1].loopSync = s.tracks[1].loopMode = 1;
    CHECK(c.startFrame(s, 1, 101, true, 512) == 96000);
    s.singleChange = 1;
    CHECK(c.startFrame(s, 1, 101, true, 512) == 512);
    s.singleChange = 2;
    s.tracks[1].loopSync = 0;
    CHECK(c.startFrame(s, 1, 101, true, 512) == 96000);
    CHECK(c.startFrame(s, 1, 101) == 101);
    s.allStart = 30;
    s.allStop = 23;
    CHECK(c.allMask(s, true, 31) == 14);
    CHECK(c.allMask(s, true, 16) == 16);
    CHECK(c.allMask(s, false, 31) == 23);
    CHECK(!c.schedule(c.allMask(s, true, 1), 1, 128));
    CHECK(!c.schedule(32, 1, 128));
    CHECK(c.schedule(14, 1, 128));
    CHECK(!c.schedule(17 | 2, 1, 127)); // A conflict rejects every member.
    CHECK(!c.pending(0) && !c.pending(4));
    CHECK(c.schedule(16, 1, 127));
    CHECK(c.schedule(1, 1, 128));
    CHECK(c.nextFrame(128) == 127);
    Rc505TransportEvent e;
    CHECK(c.popDue(127, e) && e.mask == 16);
    c.acknowledge(e, 127, false);
    CHECK(c.receipt(4).state == Rc505TransportState::Rejected);
    CHECK(!c.popDue(127, e));
    c.clear(2);
    CHECK(!c.pending(1) && !c.pending(2) && !c.pending(3));
    CHECK(c.receipt(1).state == Rc505TransportState::Cancelled);
    CHECK(c.popDue(128, e) && e.mask == 1);
    CHECK(!c.popDue(128, e));
    c.reset(48000, 120);
    CHECK(c.schedule(1, 1, 128, e.id));
    Rc505TransportEvent fresh;
    CHECK(c.popDue(128, fresh) && fresh.session != e.session);
    c.acknowledge(e, 128, false);
    CHECK(c.receipt(0).state == Rc505TransportState::Dispatched);
    c.acknowledge(fresh, 128, true);
    CHECK(c.receipt(0).state == Rc505TransportState::Applied);
}

void verifyTempoAndRestore() {
    Rc505Transport c;
    Rc505Settings s;
    s.tracks[0].loopSync = s.tracks[0].measure = 1;
    CHECK(c.recordStarted(s, 0, 0) == 96000);
    CHECK(c.schedule(2, 1, 96000));
    CHECK(c.schedule(4, 2, 96000, 0, false));
    c.setTempo(60, 4, 24000);
    CHECK(c.beatAt(24000) == 1);
    CHECK(c.measureFrame(24000) == 168000);
    CHECK(c.autoFinishFrame(0) == 168000);
    CHECK(c.pending(1)->frame == 168000);
    CHECK(c.pending(2)->frame == 96000);
    c.recordFinished(s, 0, 168000);
    CHECK(c.loopBeats(s) == 4);
    c.reset(44100, 120);
    CHECK(!c.restore(0, 44100, 0, true));
    CHECK(c.restore(0, 171470, 123.45, false));
    CHECK(c.restore(1, 44100, 120, true));
    CHECK(c.loopBeats(s) == 8);
    s.tracks[2].loopSync = 1;
    s.tracks[2].measure = 0;
    CHECK(c.recordStarted(s, 2, 0) == 44100);
    c.clear(0);
    CHECK(c.loopBeats(s) == 2);
}

void verifyPcmWraps() {
    constexpr double bpm = 123.45;
    for (unsigned hz : {44100U, 48000U}) {
        const double exact = hz * 15.0 / bpm; // One sixteenth note.
        const unsigned frames = static_cast<unsigned>(std::round(exact));
        LooperCore loop(hz, 1, 1);
        std::array<float, 6000> impulse{};
        impulse[0] = 1.0f;
        loop.applyCommand({CommandType::Record});
        loop.process(impulse.data(), nullptr, frames, 1, 1);
        loop.applyCommand({CommandType::FinishRecording});
        CHECK(loop.loopLengthSamples() == frames);
        Rc505Settings s;
        auto& t = s.tracks[0];
        t.measure = -5;
        t.loopSync = t.tempoSync = 1;
        CHECK(configureRc505Playback(loop, s, 0, hz, bpm, 4, bpm));
        CHECK(std::abs(loop.tempoRatio() - frames / exact) < 1e-12);

        std::array<float, 127> block{};
        Frame rendered = 0, nextCheck = 0;
        unsigned hits = 0;
        while (rendered < exact * 512 + 3) {
            loop.process(nullptr, block.data(), 127, 1, 1);
            for (unsigned i = 0; i < block.size(); ++i) {
                if (block[i] < 0.25f || rendered + i < nextCheck) continue;
                CHECK(std::abs(double(rendered + i) - hits * exact) <= 1.0);
                ++hits;
                nextCheck = rendered + i + frames / 2;
            }
            rendered += block.size();
        }
        CHECK(hits == 513);
        std::array<float, 6000> snapshot{};
        std::size_t copied = 0;
        CHECK(loop.copyFinalizedLoopSnapshot(snapshot.data(), snapshot.size(), copied));
        CHECK(copied == frames && snapshot == impulse);

        // Both sync switches, known source BPM and grid-length PCM are
        // necessary for fractional correction. Unsynced playback is exact 1x.
        t.loopSync = 0;
        CHECK(configureRc505Playback(loop, s, 0, hz, bpm, 4, bpm));
        CHECK(loop.tempoRatio() == 1.0);
        loop.applyCommand({CommandType::StopRecordOrPlayback});
        loop.applyCommand({CommandType::Play});
        loop.process(nullptr, snapshot.data(), frames, 1, 1);
        CHECK(snapshot == impulse && loop.metadata().playhead == 0);
        t.loopSync = 1;
        t.tempoSync = 0;
        CHECK(configureRc505Playback(loop, s, 0, hz, 100, 4, bpm));
        CHECK(loop.tempoRatio() == 1.0);
        t.tempoSync = 1;
        CHECK(configureRc505Playback(loop, s, 0, hz, bpm));
        CHECK(loop.tempoRatio() == 1.0);
        CHECK(rc505FractionalCorrection(frames + 2, hz, bpm) == 1.0);
        CHECK(configureRc505Playback(loop, s, 0, hz, 2 * bpm, 4, bpm));
        CHECK(loop.tempoRatio() > 1.9);
        CHECK(!configureRc505Playback(loop, s, 0, hz, 300, 4, 1));
        CHECK(loop.tempoRatio() == 1.0);
        t.speed = 0;
        CHECK(!configureRc505Playback(loop, s, 0, hz, 20, 4, 3000));
        CHECK(loop.tempoRatio() == 0.5);
    }
}

void verifySyncAdjust() {
    // Twenty beats, one beat = 4000 output frames. Switching to DOUBLE
    // makes one beat correspond to 8000 source frames.
    constexpr unsigned hz = 8000, length = 80000;
    Rc505Transport clock;
    clock.reset(hz, 120);
    CHECK(clock.referenceBeat(1000) < 0);
    clock.anchor(1000);
    CHECK(clock.referenceBeat(9000) == 2);
    LooperCore loop(hz, 11, 1);
    std::vector<float> samples(length, -0.75f);
    for (unsigned i = 0; i < 12000; ++i) samples[i] = 0.75f;
    loop.applyCommand({CommandType::Record});
    loop.process(samples.data(), nullptr, length, 1, 1);
    loop.applyCommand({CommandType::FinishRecording});
    Rc505Settings s;
    auto& t = s.tracks[0];
    t.loopSync = t.tempoSync = 1;
    const auto begin = [&](unsigned head) {
        loop.restoreMetadata({LooperState::Playing, length, length, head});
        t.speed = 1;
        CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120));
    };
    const auto twice = [&](unsigned head, int adjust) {
        begin(head);
        s.syncAdjust = adjust;
        t.speed = 2;
        CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120, clock.referenceBeat(1000 + head)));
        CHECK(loop.tempoRatio() == 2);
        return loop.metadata().playhead;
    };
    CHECK(twice(8000, 1) == 16000);
    std::array<float, 64> preview{}, actual{};
    CHECK(loop.previewPlayback(preview.data(), 64, 1, 64));
    CHECK(loop.metadata().playhead == 16000);
    loop.process(nullptr, actual.data(), 64, 1, 1);
    CHECK(preview == actual && actual.front() == 0.75f && actual[39] == -0.75f);
    for (std::size_t i = 1; i < actual.size(); ++i)
        CHECK(std::abs(actual[i] - actual[i - 1]) < 0.04f);
    CHECK(loop.metadata().playhead == 16128);
    CHECK(twice(8001, 1) == 8001);     // Just beyond one beat.
    CHECK(twice(8001, 0) == 16002);
    CHECK(twice(32000, 0) == 64000);  // Exactly one measure.
    CHECK(twice(32001, 0) == 32001);
    CHECK(twice(78000, 1) == 76000);  // Wrapped destination.
    begin(79900);
    t.speed = 2;
    CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120, 0.25));
    CHECK(loop.metadata().playhead == 2000); // Cross the seam by the shorter path.
    begin(4000);
    t.speed = 0;
    CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120, 1.0));
    CHECK(loop.metadata().playhead == 2000);
    begin(4000);
    t.speed = 2;
    CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120)); // No known phase.
    CHECK(loop.metadata().playhead == 4000);
    CHECK(configureRc505Playback(loop, s, 0, hz, 126, 4, 120, 1.0)); // BPM change only.
    CHECK(loop.metadata().playhead == 4000);
    begin(4000);
    t.speed = 2;
    CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 0, 1.0)); // Unknown recording BPM.
    CHECK(loop.metadata().playhead == 4000);
    begin(4000);
    s.speedChange = 1;
    t.speed = 2;
    CHECK(configureRc505Playback(loop, s, 0, hz, 120, 4, 120, 1.0));
    CHECK(loop.metadata().playhead == 4000 && loop.tempoPending() && loop.tempoRatio() == 1);
    loop.process(nullptr, nullptr, length - 4000, 1, 1);
    CHECK(loop.metadata().playhead == 0 && !loop.tempoPending() && loop.tempoRatio() == 2);
    s.speedChange = 0;
    t.loopSync = 0;
    CHECK(twice(4000, 0) == 4000);
    clock.reset(hz, 120);
    CHECK(clock.referenceBeat(12000) < 0);
}
} // namespace

int main() {
    verifyGrid();
    verifyRecordTiming();
    verifySingleAndBatch();
    verifyTempoAndRestore();
    verifyPcmWraps();
    verifySyncAdjust();
    std::puts("RC-505 transport tests passed");
}
