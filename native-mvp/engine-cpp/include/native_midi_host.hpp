#pragma once

#include <memory>
#include <string>

namespace httplib { class Server; }

namespace webrc::native {

class NativeAudioCore;

// One owner per bridge, never per HTTP client. Must die before NativeAudioCore.
class NativeMidiHost final {
public:
    explicit NativeMidiHost(NativeAudioCore& engine);
    ~NativeMidiHost();
    void registerRoutes(httplib::Server& server, const std::string& incarnation);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace webrc::native
