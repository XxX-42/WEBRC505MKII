#pragma once

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <vector>
#include <stdexcept>

#include <nlohmann/json.hpp>

namespace webrc::native::midi {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;
using Time = Clock::time_point;

struct Binding {
    std::string portId;
    int channel;
    std::string type;
    int number;
    std::string target;
    std::string mode;
    bool down = false;
};

inline bool validTarget(const std::string& target) {
    if (target == "all.start" || target == "all.stop" || target == "master.level") return true;
    if (target.size() > 8 && target.compare(0, 6, "track.") == 0 && target[6] >= '1' && target[6] <= '5') {
        const auto tail = target.substr(7);
        return tail == ".rec" || tail == ".stop" || tail == ".fx" || tail == ".level";
    }
    if (target.size() > 10 && (target.compare(0, 8, "inputFx.") == 0 || target.compare(0, 8, "trackFx.") == 0)
        && target[8] >= 'A' && target[8] <= 'D') {
        return target.substr(9) == ".switch" || target.substr(9) == ".knob";
    }
    return false;
}

inline int integer(const Json& n, int min, int max) {
    if (!n.is_number_integer() || n < min || n > max) throw std::invalid_argument("Invalid MIDI channel or number.");
    return n.get<int>();
}

struct Config {
    std::set<std::string> ports;
    std::string clockPort, syncMode;
    int voiceChannel = 1, controlChannel = 1;
    bool notes = false, programChange = false, learn = false;
    std::vector<Binding> bindings;

    static Config parse(const Json& body) {
        Config c;
        const auto& ports = body.at("ports");
        if (!ports.is_array() || ports.size() > 64) throw std::invalid_argument("Invalid MIDI ports.");
        for (const auto& id : ports) {
            if (!id.is_string() || id.get_ref<const std::string&>().empty() ||
                id.get_ref<const std::string&>().size() > 2048) throw std::invalid_argument("Invalid MIDI port ID.");
            c.ports.emplace(id.get<std::string>());
        }
        c.notes = body.value("notes", false);
        c.programChange = body.value("programChange", false);
        c.learn = body.value("learn", false);
        c.voiceChannel = integer(body.value("voiceChannel", Json(1)), 1, 16);
        c.controlChannel = integer(body.value("controlChannel", Json(1)), 1, 16);
        c.clockPort = body.value("clockPort", "");
        c.syncMode = body.value("syncMode", "all");
        if (!c.clockPort.empty() && !c.ports.count(c.clockPort))
            throw std::invalid_argument("Select the MIDI clock input before enabling sync.");
        if (c.syncMode != "all" && c.syncMode != "rhythm" && c.syncMode != "tempo")
            throw std::invalid_argument("Invalid MIDI sync mode.");
        if (!body.contains("bindings")) return c;
        const auto& bindings = body.at("bindings");
        if (!bindings.is_array() || bindings.size() > 64 * 32) throw std::invalid_argument("Invalid MIDI bindings.");
        for (const auto& row : bindings) {
            Binding b{row.at("portId").get<std::string>(), integer(row.at("channel"), 1, 16),
                row.at("type").get<std::string>(), integer(row.at("number"), 0, 127),
                row.at("target").get<std::string>(), row.at("mode").get<std::string>()};
            if ((b.type != "cc" && b.type != "note") || !validTarget(b.target) ||
                (b.mode != "momentary" && b.mode != "toggle" && b.mode != "continuous"))
                throw std::invalid_argument("Invalid MIDI binding target, type or mode.");
            // Bindings for disconnected devices remain in the UI's saved configuration.
            if (c.ports.count(b.portId)) c.bindings.push_back(std::move(b));
        }
        return c;
    }
};

// One elected clock source. Estimate tempo over a full quarter (24 pulses)
// instead of reacting to the arrival jitter of individual USB packets.
struct Tempo {
    Time first{}, previous{};
    unsigned pulses = 0;
    double bpm = 0;
    bool pulse(Time now) {
        using namespace std::chrono;
        if (first == Time{} || now - previous > milliseconds(250)) {
            first = previous = now;
            pulses = 0;
            bpm = 0;
            return false;
        }
        previous = now;
        if (++pulses < 24) return false;
        const double elapsed = duration<double>(now - first).count();
        first = now;
        pulses = 0;
        if (elapsed < 0.195 || elapsed > 1.52) { bpm = 0; return false; }
        const double raw = std::clamp(60.0 / elapsed, 40.0, 300.0);
        bpm = std::round((bpm == 0 || std::abs(raw - bpm) > 3.0 ? raw : 0.75 * bpm + 0.25 * raw) * 10.) / 10.;
        return true;
    }
    bool active(Time now) const {
        return bpm > 0 && now - previous < std::chrono::milliseconds(500);
    }
};

// All methods run on the control side. The driver callbacks only enqueue
// short messages, never calling the engine or constructing JSON.
template<class Sink>
class Router {
    using Key = std::pair<int, int>;
    Sink& sink_;
    Config config_;
    Time learnUntil_{};
    Tempo tempo_;
    std::map<std::string, std::set<Key>> held_;
    Json lastEvent_, memoryRequest_;
    Time memoryExpires_{};
    std::uint64_t seq_ = 0;
    bool heldElsewhere(Key key) const {
        for (const auto& port : held_) if (port.second.count(key)) return true;
        return false;
    }

    void release(Binding& b) {
        if (b.down && b.mode == "momentary") sink_.control(b, 0);
        b.down = false;
    }

public:
    explicit Router(Sink& sink) : sink_(sink) {}
    const auto& ports() const { return config_.ports; }
    bool learning(Time now) const { return now < learnUntil_; }

    void detach(const std::string& port) {
        if (port == config_.clockPort) tempo_ = {};
        auto found = held_.find(port);
        if (found != held_.end()) {
            const auto keys = std::move(found->second);
            held_.erase(found);
            for (auto key : keys) if (!heldElsewhere(key)) sink_.note(key.first, key.second, 0);
        }
        for (auto& b : config_.bindings) if (port == b.portId) release(b);
    }

    void configure(Config next, Time now) {
        if (next.learn && !learning(now)) lastEvent_ = nullptr;
        if (!next.programChange || next.learn || next.controlChannel != config_.controlChannel ||
            next.ports != config_.ports) memoryRequest_ = nullptr;
        if (next.learn) learnUntil_ = now + std::chrono::seconds(10);
        else learnUntil_ = Time{};
        for (const auto& port : config_.ports)
            if (next.learn || !next.ports.count(port) || next.notes != config_.notes ||
                next.voiceChannel != config_.voiceChannel) detach(port);
        for (auto& old : config_.bindings) {
            if (!old.down) continue;
            auto keep = std::find_if(next.bindings.begin(), next.bindings.end(), [&](const auto& b) {
                return old.portId == b.portId && old.channel == b.channel && old.type == b.type &&
                    old.number == b.number && old.target == b.target && old.mode == b.mode;
            });
            if (keep != next.bindings.end()) keep->down = true;
            else release(old);
        }
        if (next.clockPort != config_.clockPort || next.learn) tempo_ = {};
        config_ = std::move(next);
    }

    void receive(const std::string& port, std::uint32_t packed, Time now) {
        if (!config_.ports.count(port)) return;
        const auto status = packed & 0xff;
        if (status >= 0xf0) {
            if (config_.clockPort != port || learning(now)) return;
            if (status == 0xf8) {
                if (tempo_.pulse(now)) sink_.tempo(tempo_.bpm);
            } else if ((status == 0xfa || status == 0xfb || status == 0xfc) && config_.syncMode != "tempo") {
                sink_.transport(status != 0xfc, config_.syncMode == "all");
            }
            return;
        }
        const auto kind = status >> 4;
        if (kind != 0x8 && kind != 0x9 && kind != 0xb && kind != 0xc) return;
        const int channel = static_cast<int>(status & 15) + 1;
        const int number = static_cast<int>((packed >> 8) & 127);
        const int value = kind == 0x8 ? 0 : kind == 0xc ? 127 : static_cast<int>((packed >> 16) & 127);
        const std::string type = kind == 0xc ? "pc" : kind == 0xb ? "cc" : "note";
        ++seq_;
        // A short tap often finishes before the browser polls Learn. Preserve
        // the press so the release cannot hide the action that was learned.
        if (!learning(now) || value || type == "cc")
            lastEvent_ = {{"seq", seq_}, {"portId", port}, {"channel", channel},
                          {"type", type}, {"number", number}, {"value", value}};
        if (learning(now)) return;
        if (kind == 0xc) {
            if (config_.programChange && channel == config_.controlChannel && number < 99) {
                // The browser owns the durable Memory store. Never replay a
                // stale PC across an offline interval or a suspended session.
                memoryRequest_ = {{"seq", seq_}, {"slot", number + 1}};
                memoryExpires_ = now + std::chrono::seconds(1);
            }
            return;
        }
        if (kind == 0xb && (number == 120 || number == 123)) {
            detach(port);
            return;
        }
        const Key key{channel, number};
        // The binding can change while a note is held. The original owner
        // still needs its note-off even if a binding now consumes this key.
        if (type == "note" && !value && held_[port].erase(key) && !heldElsewhere(key))
            sink_.note(channel, number, 0);
        for (auto& b : config_.bindings) {
            if (b.channel != channel || b.portId != port || b.type != type || b.number != number) continue;
            const bool pressed = type == "note" ? value != 0 : value >= 64;
            if (b.mode == "continuous") sink_.control(b, value);
            else if (b.down != pressed) {
                b.down = pressed;
                if (pressed || b.mode == "momentary") sink_.control(b, pressed ? 127 : 0);
            }
            return; // UI sends the resolved global/Memory priority order.
        }
        if (type != "note" || !config_.notes || channel != config_.voiceChannel) return;
        if (value) {
            const bool playing = heldElsewhere(key);
            held_[port].insert(key);
            if (!playing) sink_.note(channel, number, value);
        }
    }

    Json status(Time now) const {
        Json result{{"learn", learning(now)}, {"clockBpm", tempo_.active(now) ? tempo_.bpm : 0.0}};
        if (!lastEvent_.is_null()) result["lastEvent"] = lastEvent_;
        if (!memoryRequest_.is_null() && now < memoryExpires_) result["memoryRequest"] = memoryRequest_;
        return result;
    }
};

} // namespace webrc::native::midi
