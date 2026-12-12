#pragma once

#include "native_midi_engine.hpp"
#include <memory>
#include <mutex>
#include <thread>
#include <condition_variable>
#include <atomic>

#if defined(_WIN32) && !defined(NATIVE_BRIDGE_SIMULATION_ONLY)
#include <windows.h>
#include <mmsystem.h>
#include <mmddk.h>
#endif

namespace webrc::native::midi {

struct Device {
    std::string id, name;
    unsigned index;
};

#if defined(_WIN32) && !defined(NATIVE_BRIDGE_SIMULATION_ONLY)

inline std::string utf8(const wchar_t* name) {
    const int length = WideCharToMultiByte(CP_UTF8, 0, name, -1, nullptr, 0, nullptr, nullptr);
    if (length <= 1) return {};
    std::string result(static_cast<std::size_t>(length), '\0');
    WideCharToMultiByte(CP_UTF8, 0, name, -1, result.data(), length, nullptr, nullptr);
    result.pop_back();
    return result;
}

inline std::string interfaceId(unsigned index, const MIDIINCAPSW& caps) {
    // Device ordinals are transient. Use a token derived from the driver
    // interface path; don't expose a USB hardware serial to the web page.
    const auto device = reinterpret_cast<HMIDIIN>(static_cast<UINT_PTR>(index));
    DWORD bytes = 0;
    if (midiInMessage(device, DRV_QUERYDEVICEINTERFACESIZE, reinterpret_cast<DWORD_PTR>(&bytes), 0) == MMSYSERR_NOERROR
        && bytes >= sizeof(wchar_t) && bytes <= 65536) {
        std::vector<wchar_t> path(bytes / sizeof(wchar_t) + 1U);
        if (midiInMessage(device, DRV_QUERYDEVICEINTERFACE, reinterpret_cast<DWORD_PTR>(path.data()), bytes)
            == MMSYSERR_NOERROR && path[0]) {
            std::uint64_t hash = 14695981039346656037ULL;
            for (const auto ch : path) hash = (hash ^ static_cast<std::uint64_t>(ch)) * 1099511628211ULL;
            return "winmm:" + std::to_string(hash);
        }
    }
    return "winmm:" + std::to_string(caps.wMid) + ":" + std::to_string(caps.wPid);
}

inline std::vector<Device> enumerate() {
    std::vector<Device> devices;
    const auto count = midiInGetNumDevs();
    std::map<std::string, unsigned> copies;
    for (UINT i = 0; i < count; ++i) {
        MIDIINCAPSW caps{};
        if (midiInGetDevCapsW(i, &caps, sizeof(caps)) != MMSYSERR_NOERROR) continue;
        const auto name = utf8(caps.szPname);
        const auto base = interfaceId(i, caps) + ":" + name;
        const auto ordinal = ++copies[base];
        devices.push_back({base + ":" + std::to_string(ordinal),
            ordinal == 1 ? name : name + " (" + std::to_string(ordinal) + ")", i});
    }
    return devices;
}

// Driver callbacks feed fixed-capacity, per-port queues. All WinMM open,
// close, MIDI dispatch and NativeAudioCore writes are on the control side.
// WinMM permits SetEvent inside its callback. The event latches even if
// it arrives while the worker is draining a different port.
class Wake {
    HANDLE ready_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
public:
    ~Wake() { if (ready_) CloseHandle(ready_); }
    void notify() const noexcept { if (ready_) SetEvent(ready_); }
    void wait(std::unique_lock<std::mutex>& lock, bool idle) {
        lock.unlock();
        if (ready_) WaitForSingleObject(ready_, idle ? INFINITE : 1000U);
        else Sleep(idle ? 100U : 1U);
        lock.lock();
    }
};

class Input final {
    Wake& wake_;
    struct Packet { std::uint32_t data{}; Time time{}; };
    SpscRingQueue<Packet, 1024> queue_;
    std::atomic<bool> overflow_{false}, closed_{false};
    HMIDIIN handle_ = nullptr;
    static void CALLBACK callback(HMIDIIN, UINT message, DWORD_PTR context,
                                   DWORD_PTR data, DWORD_PTR) noexcept {
        auto& input = *reinterpret_cast<Input*>(context);
        if (message == MIM_CLOSE) input.closed_.store(true, std::memory_order_release);
        if ((message == MIM_DATA || message == MIM_MOREDATA) &&
            !input.queue_.push({static_cast<std::uint32_t>(data), Clock::now()}))
            input.overflow_.store(true, std::memory_order_release);
        input.wake_.notify();
    }
public:
    explicit Input(Wake& wake) : wake_(wake) {}
    Input(const Input&) = delete;
    Input& operator=(const Input&) = delete;
    bool open(unsigned index) {
        if (midiInOpen(&handle_, index, reinterpret_cast<DWORD_PTR>(&callback),
                       reinterpret_cast<DWORD_PTR>(this), CALLBACK_FUNCTION) != MMSYSERR_NOERROR)
            return false;
        return midiInStart(handle_) == MMSYSERR_NOERROR;
    }
    ~Input() {
        if (!handle_) return;
        midiInStop(handle_);
        midiInReset(handle_);
        midiInClose(handle_);
    }
    bool closed() const { return closed_.load(std::memory_order_acquire); }
    template<class Consumer>
    bool drain(Consumer consume) {
        Packet packet;
        if (overflow_.exchange(false, std::memory_order_acq_rel)) {
            // A lost note-off must not sustain a voice forever.
            for (unsigned n = 0; n < 1024 && queue_.pop(packet); ++n) {}
            return false;
        }
        unsigned n = 0;
        for (; n < 128 && queue_.pop(packet); ++n) consume(packet.data, packet.time);
        if (n == 128) wake_.notify();
        return true;
    }
};

#else
#if defined(NATIVE_BRIDGE_SIMULATION_ONLY)
inline std::vector<Device> enumerate() { return {{"sim:din", "Test DIN", 0}, {"sim:usb", "Test USB", 1}}; }
#else
inline std::vector<Device> enumerate() { return {}; }
#endif
struct Wake {
    std::condition_variable condition;
    void notify() { condition.notify_one(); }
    void wait(std::unique_lock<std::mutex>& lock, bool idle) {
        if (idle) condition.wait(lock);
        else condition.wait_for(lock, std::chrono::seconds(1));
    }
};
struct Input {
    explicit Input(Wake&) {}
    bool open(unsigned) { return true; }
    bool closed() const { return false; }
    template<class Consumer> bool drain(Consumer) { return true; }
};
#endif

class Service final {
    EngineSink sink_;
    Router<EngineSink> router_;
    std::vector<Device> available_;
    Wake wake_; // Outlives every driver handle.
    std::map<std::string, std::unique_ptr<Input>> active_;
    std::mutex mutex_;
    std::string deviceError_;
    Time nextRefresh_{};
    bool stopping_ = false;
    std::thread worker_;

    void refresh() {
        available_ = enumerate();
        nextRefresh_ = Clock::now() + std::chrono::seconds(1);
        deviceError_.clear();
        const auto find = [&](const std::string& id) {
            return std::find_if(available_.begin(), available_.end(), [&](const auto& d){ return d.id == id; });
        };
        for (auto it = active_.begin(); it != active_.end();) {
            if (router_.ports().count(it->first) && !it->second->closed() && find(it->first) != available_.end()) {
                ++it;
            } else {
                router_.detach(it->first);
                it = active_.erase(it);
            }
        }
        for (const auto& id : router_.ports()) {
            if (active_.count(id)) continue;
            const auto device = find(id);
            if (device == available_.end()) {
                deviceError_ = "MIDI device is unavailable.";
                continue;
            }
            auto input = std::make_unique<Input>(wake_);
            if (input->open(device->index)) active_.emplace(id, std::move(input));
            else deviceError_ = "Cannot open MIDI input: " + device->name;
        }
    }

    void run() {
        std::unique_lock<std::mutex> lock(mutex_);
        while (!stopping_) {
            if (router_.ports().empty()) {
                wake_.wait(lock, true);
                continue;
            }
            try {
                if (Clock::now() >= nextRefresh_) refresh();
                for (auto& item : active_) {
                    if (!item.second->drain([&](std::uint32_t message, Time when){
                        router_.receive(item.first, message, when);
                    })) {
                        router_.detach(item.first);
                        deviceError_ = "MIDI input overflow. Held keys released.";
                    }
                }
            } catch (const std::exception& e) {
                deviceError_ = e.what();
            }
            wake_.wait(lock, false);
        }
    }

    Json snapshot() const {
        auto result = router_.status(Clock::now());
        result["ok"] = true;
        Json inputs = Json::array(), connected = Json::array();
        for (const auto& device : available_) inputs.push_back({{"id",device.id},{"name",device.name}});
        for (const auto& item : active_) connected.push_back(item.first);
        result["inputs"] = std::move(inputs);
        result["connected"] = std::move(connected);
        const auto& error = deviceError_.empty() ? sink_.error() : deviceError_;
        if (!error.empty()) result["error"] = error;
        return result;
    }
public:
    explicit Service(NativeAudioCore& engine) : sink_(engine), router_(sink_), worker_([this]{ run(); }) {}
    ~Service() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stopping_ = true;
        }
        wake_.notify();
        worker_.join();
    }

    Json status() {
        std::lock_guard<std::mutex> lock(mutex_);
        if (Clock::now() >= nextRefresh_) refresh();
        return snapshot();
    }
#if defined(NATIVE_BRIDGE_SIMULATION_ONLY)
    Json simulate(const Json& body) {
        const auto id = body.at("portId").get<std::string>();
        const auto message = integer(body.at("packet"), 0, 0xffffff);
        const std::lock_guard<std::mutex> lock(mutex_);
        if (!active_.count(id)) throw std::invalid_argument("MIDI test port not attached.");
        router_.receive(id, static_cast<std::uint32_t>(message), Clock::now());
        return snapshot();
    }
#endif
    Json apply(const Json& body) {
        auto config = Config::parse(body); // No change on malformed requests.
        const std::lock_guard<std::mutex> lock(mutex_);
        sink_.clearError();
        const bool changed = config.ports != router_.ports();
        router_.configure(std::move(config), Clock::now());
        if (changed || Clock::now() >= nextRefresh_) refresh();
        wake_.notify();
        return snapshot();
    }
};

} // namespace webrc::native::midi
