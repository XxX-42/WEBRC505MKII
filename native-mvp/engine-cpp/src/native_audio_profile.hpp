#pragma once

#include "native_audio_routes.hpp"
#include <filesystem>
#include <fstream>
#include <system_error>
#if defined(_WIN32)
#include <windows.h>
#endif

namespace webrc::native {

// Standalone profiles are opt-in (--tray or --profile). Only confirmed device
// settings and MIDI controls belong here, never PCM, editor state or a pending
// Learn operation. All accesses are serialized by the bridge's profile mutex.
class NativeAudioProfile {
    using Json = nlohmann::json;
    std::filesystem::path path_;
    Json data_{{"version", 1}};
    bool waiting_ = true;
    std::string reason_, saveError_;
    static constexpr std::size_t limit = 4U * 1024U * 1024U;

    void save() {
        try {
            const auto encoded = data_.dump();
            if (encoded.size() > limit) throw std::runtime_error("Native audio profile too large.");
            if (path_.has_parent_path()) std::filesystem::create_directories(path_.parent_path());
            auto staged = path_;
            staged += ".tmp";
            {
                std::ofstream stream(staged, std::ios::binary | std::ios::trunc);
                stream.exceptions(std::ios::badbit | std::ios::failbit);
                stream << encoded;
                stream.close();
            }
#if defined(_WIN32)
            if (!MoveFileExW(staged.c_str(), path_.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
                throw std::system_error(static_cast<int>(GetLastError()), std::system_category());
#else
            std::filesystem::rename(staged, path_);
#endif
            saveError_.clear();
        } catch (const std::exception& e) {
            saveError_ = std::string("Native audio profile could not be saved: ") + e.what();
        }
    }

    static std::string nameOf(const std::map<std::string, std::vector<DeviceDescriptor>>& devices,
                              const std::string& backend, const std::string& id) {
        const auto found = devices.find(backend);
        if (found != devices.end()) for (const auto& device : found->second)
            if (device.id == id) return device.name;
        return {};
    }

    static void verify(const std::map<std::string, std::vector<DeviceDescriptor>>& devices, const std::string& backend,
                       const std::string& id, const std::string& expected) {
        if (id.empty() || expected.empty() || nameOf(devices, backend, id) != expected)
            throw std::runtime_error("Saved Native device is unavailable: " + expected);
    }

public:
    explicit NativeAudioProfile(std::filesystem::path path) : path_(std::move(path)) {
        if (!enabled()) return;
        try {
            if (!std::filesystem::exists(path_)) return;
            if (std::filesystem::file_size(path_) > limit) throw std::runtime_error("Native audio profile too large.");
            std::ifstream in(path_, std::ios::binary);
            auto saved = Json::parse(in);
            if (!saved.is_object() || saved.value("version", 0) != 1)
                throw std::runtime_error("Unsupported Native audio profile.");
            data_ = std::move(saved);
        } catch (const std::exception& e) {
            reason_ = e.what();
        }
    }

    bool enabled() const { return !path_.empty(); }
    void setWaiting(const std::string& reason) { waiting_ = true; reason_ = reason; }
    Json status() const {
        return {{"waitingForConfiguration", waiting_}, {"reason", saveError_.empty() ? reason_ : saveError_}};
    }
    const Json* midi() const { return data_.contains("midi") ? &data_.at("midi") : nullptr; }

    void confirmMidi(Json config) {
        if (!enabled()) return;
        config["learn"] = false;
        if (midi() && *midi() == config && saveError_.empty()) return;
        data_["midi"] = std::move(config);
        save();
    }

    void startSaved(NativeAudioCore& engine) {
        if (!enabled() || engine.getStatus().engineRunning) return;
        try {
            if (!data_.contains("audio")) {
                if (reason_.empty()) setWaiting("Choose a Native input and output to complete the first audio setup.");
                return;
            }
            const auto& saved = data_.at("audio");
            for (const auto* field : {"backend", "sampleRate", "bufferFrames"})
                if (!saved.contains(field)) throw std::runtime_error("Incomplete Native audio profile.");
            const auto cfg = parseBridgeEngineConfig(saved);
            const auto catalog = engine.refreshDeviceCatalogIfStopped();
            // Device numbers may be reassigned after unplug. Never substitute a
            // new recording or playback device at the saved ordinal.
            if (cfg.audioRoutes) {
                for (const auto& route : *cfg.audioRoutes) if (route.connected)
                    verify(route.input ? catalog.inputsByBackend : catalog.outputsByBackend,
                           route.backend, route.deviceId, route.deviceName);
            } else {
                verify(catalog.inputsByBackend, backendToString(cfg.backend), cfg.inputDeviceId, cfg.inputDeviceName);
                verify(catalog.outputsByBackend, backendToString(cfg.outputBackend.value_or(cfg.backend)),
                       cfg.outputDeviceId, cfg.outputDeviceName);
            }
            std::string error;
            if (!engine.applyConfig(cfg, error) || !engine.start(error)) {
                setWaiting(error);
                return;
            }
            waiting_ = false;
            reason_.clear();
        } catch (const std::exception& e) {
            setWaiting(e.what());
        }
    }

    void confirm(const EngineStatus& status, const DeviceCatalog& devices) {
        if (!enabled() || !status.engineRunning) return;
        waiting_ = false;
        reason_.clear();
        auto routes = deskRoutesJson(status);
        for (auto& route : routes) if (route.at("deviceName") == "") {
            route["deviceName"] = nameOf(route.at("direction") == "input" ? devices.inputsByBackend : devices.outputsByBackend,
                                         route.at("backend").get<std::string>(), route.at("deviceId").get<std::string>());
        }
        data_["audio"] = {
            {"backend", backendToString(status.backend)}, {"inputDeviceId", status.inputDeviceId},
            {"outputDeviceId", status.outputDeviceId}, {"inputDeviceName", status.inputDeviceName},
            {"outputDeviceName", status.outputDeviceName}, {"sampleRate", status.sampleRate},
            {"bufferFrames", status.requestedBufferFrames}, {"monitoringEnabled", status.monitoringEnabled},
            {"outputBackend", backendToString(status.outputBackend.value_or(status.backend))},
            {"inputChannel", status.inputChannel}, {"inputChannelCount", status.inputChannelCount},
            {"outputChannel", status.outputChannel}, {"outputChannelCount", status.outputChannelCount},
            {"nativeLooperStorageBudgetBytes", status.nativeLooperStorageBudgetBytes},
            {"audioRoutes", std::move(routes)}
        };
        save();
    }
};
} // namespace webrc::native
