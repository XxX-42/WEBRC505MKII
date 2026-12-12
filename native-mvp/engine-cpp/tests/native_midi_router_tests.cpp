#ifdef NDEBUG
#undef NDEBUG
#endif
#include "native_midi_router.hpp"
#include "native_official_domains.hpp"
#include <cassert>

using namespace webrc::native::midi;
using namespace std::chrono_literals;

struct TestSink {
    int noteOns = 0, noteOffs = 0, actions = 0, transports = 0, last = -1;
    double bpm = 0;
    std::string target;
    void note(int channel, int pitch, int value) {
        assert(channel == 1 && pitch == 60);
        if (value) ++noteOns;
        else ++noteOffs;
    }
    void control(const Binding& b, int value) {
        ++actions;
        target = b.target;
        last = value;
    }
    void tempo(double value) { bpm = value; }
    void transport(bool start, bool all) {
        assert(all);
        transports += start ? 1 : -1;
    }
};

int main() {
    TestSink sink;
    Router<TestSink> router(sink);
    const Time t{1s};
    auto config = Json::parse(R"({
        "ports":["din","usb"], "clockPort":"usb", "notes":true, "programChange":true,
        "bindings":[
          {"portId":"din","type":"cc","channel":1,"number":64,"target":"track.1.rec","mode":"toggle"},
          {"portId":"din","type":"cc","channel":1,"number":64,"target":"track.2.rec","mode":"toggle"},
          {"portId":"usb","type":"cc","channel":1,"number":65,"target":"inputFx.B.switch","mode":"momentary"},
          {"portId":"usb","type":"cc","channel":2,"number":2,"target":"trackFx.D.knob","mode":"continuous"}
        ]
    })");
    router.configure(Config::parse(config), t);

    router.receive("other", 0x7f40b0, t);
    router.receive("usb", 0x7f40b0, t);
    assert(sink.actions == 0);
    router.receive("din", 0x7f40b0, t);
    router.receive("din", 0x7f40b0, t);
    router.receive("din", 0x0040b0, t);
    assert(sink.actions == 1 && sink.target == "track.1.rec");

    router.receive("usb", 0x7f41b0, t);
    assert(sink.last == 127 && sink.actions == 2);
    router.detach("usb");
    assert(sink.last == 0 && sink.actions == 3);
    router.receive("usb", 0x5502b1, t);
    assert(sink.last == 85 && sink.target == "trackFx.D.knob");

    router.receive("usb", 0x503c90, t);
    router.receive("din", 0x643c90, t);
    router.receive("usb", 0x003c80, t);
    assert(sink.noteOns == 1 && sink.noteOffs == 0);
    router.detach("din");
    assert(sink.noteOffs == 1);
    router.receive("usb", 0x01c0, t);
    assert(router.status(t).at("memoryRequest").at("slot") == 2);
    router.receive("usb", 0x63c0, t);
    assert(router.status(t).at("memoryRequest").at("slot") == 2);
    assert(router.status(t).at("lastEvent").at("value") == 127);
    assert(!router.status(t + 2s).contains("memoryRequest"));

    router.receive("din", 0xfa, t);
    assert(sink.transports == 0);
    for (int i = 0; i <= 24; ++i) router.receive("usb", 0xf8, t + 500ms*i/24);
    assert(sink.bpm == 120 && router.status(t + 500ms).at("clockBpm") == 120);
    assert(router.status(t + 2s).at("clockBpm") == 0);
    router.receive("usb", 0xfa, t + 2s);
    assert(sink.transports == 1);
    router.receive("usb", 0xfc, t + 2s);
    assert(sink.transports == 0);

    config["learn"] = true;
    router.configure(Config::parse(config), t + 3s);
    assert(!router.status(t + 3s).contains("lastEvent"));
    router.receive("din", 0x7f40b0, t + 3s);
    router.receive("usb", 0x503c90, t + 3s);
    router.receive("usb", 0xfa, t + 3s);
    assert(sink.actions == 4 && sink.noteOns == 1 && sink.transports == 0);
    assert(router.status(t+3s).at("lastEvent").at("number") == 60);
    assert(!router.learning(t + 14s));
    router.receive("din", 0x7f40b0, t + 14s);
    assert(sink.actions == 5);
    router.receive("din", 0x013c90, t + 14s);
    config["learn"] = false;
    config["bindings"][0]["type"] = "note";
    config["bindings"][0]["number"] = 60;
    config["syncMode"] = "tempo";
    router.configure(Config::parse(config), t + 15s);
    router.receive("din", 0x003c90, t + 15s);
    router.receive("usb", 0xfa, t + 15s);
    assert(sink.noteOns == 2 && sink.noteOffs == 2 && sink.transports == 0);

    config["bindings"][0]["target"] = "track.7.rec";
    bool rejected = false;
    try { (void)Config::parse(config); } catch (const std::invalid_argument&) { rejected = true; }
    assert(rejected);
    assert(webrc::native::official::kKnobs[0].key == "official_cutoff");
    return 0;
}
