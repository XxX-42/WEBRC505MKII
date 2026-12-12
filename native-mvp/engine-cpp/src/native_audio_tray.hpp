#pragma once

#include <shellapi.h>

#include <filesystem>
#include <functional>
#include <iterator>
#include <stdexcept>
#include <string>
#include <utility>

namespace webrc::native {

inline std::filesystem::path defaultNativeAudioProfilePath() {
    std::wstring directory(32768U, L'\0');
    const auto size = GetEnvironmentVariableW(L"LOCALAPPDATA", directory.data(), static_cast<DWORD>(directory.size()));
    if (!size || size >= directory.size()) throw std::runtime_error("LOCALAPPDATA is unavailable.");
    directory.resize(size);
    return std::filesystem::path(directory) / "WEBRC505MKII" / "native-audio.json";
}

class NativeAudioTray {
public:
    NativeAudioTray(std::function<void()> start, std::function<void()> stop,
        unsigned int bridgePort = 17755U, unsigned int panelPort = 5190U)
        : start_(std::move(start)), stop_(std::move(stop)), bridgePort_(bridgePort), panelPort_(panelPort) {}

    bool run(const std::function<void()>& onRegistered) {
        const auto instance = GetModuleHandleW(nullptr);
        WNDCLASSW kind{};
        kind.hInstance = instance;
        kind.lpfnWndProc = &NativeAudioTray::windowProc;
        kind.lpszClassName = L"WebRc505NativeAudioTray";
        if (!RegisterClassW(&kind)) return false;
        window_ = CreateWindowExW(0, kind.lpszClassName, L"WEBRC505 Native Audio", 0,
            0, 0, 0, 0, nullptr, nullptr, instance, this);
        if (!window_) return false;
        icon_.cbSize = sizeof(icon_);
        icon_.hWnd = window_;
        icon_.uID = 1;
        icon_.uFlags = NIF_MESSAGE | NIF_TIP | NIF_ICON;
        icon_.uCallbackMessage = kTrayMessage;
        icon_.hIcon = LoadIconW(nullptr, MAKEINTRESOURCEW(32512));
        auto title = std::wstring(L"WEBRC505 Native Audio");
        if (bridgePort_ != 17755U) title += L" (" + std::to_wstring(bridgePort_) + L")";
        lstrcpynW(icon_.szTip, title.c_str(), static_cast<int>(std::size(icon_.szTip)));
        if (!Shell_NotifyIconW(NIM_ADD, &icon_)) {
            DestroyWindow(window_);
            return false;
        }
        onRegistered();
        MSG message{};
        BOOL result = 0;
        while ((result = GetMessageW(&message, nullptr, 0, 0)) > 0) {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        return result == 0;
    }

private:
    static constexpr UINT kTrayMessage = WM_APP + 1;

    static LRESULT CALLBACK windowProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        if (message == WM_NCCREATE) {
            const auto* details = reinterpret_cast<const CREATESTRUCTW*>(lparam);
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(details->lpCreateParams));
        }
        auto* tray = reinterpret_cast<NativeAudioTray*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (tray && message == kTrayMessage) {
            if (lparam == WM_RBUTTONUP) tray->showMenu();
            else if (lparam == WM_LBUTTONUP) tray->openPanel();
            return 0;
        }
        if (tray && message == WM_DESTROY) {
            if (tray->icon_.hWnd) Shell_NotifyIconW(NIM_DELETE, &tray->icon_);
            PostQuitMessage(0);
            return 0;
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    void openPanel() const {
        const auto url = L"http://127.0.0.1:" + std::to_wstring(panelPort_) + L"/?audio=native&ui=classic&wiring=1";
        ShellExecuteW(window_, L"open", url.c_str(),
            nullptr, nullptr, SW_SHOWNORMAL);
    }

    void showMenu() {
        const auto menu = CreatePopupMenu();
        if (!menu) return;
        AppendMenuW(menu, MF_STRING, 1, L"Open Native panel");
        AppendMenuW(menu, MF_STRING, 2, L"Start audio using the saved devices");
        AppendMenuW(menu, MF_STRING, 3, L"Stop Native audio");
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
        AppendMenuW(menu, MF_STRING, 4, L"Exit Native Audio");
        POINT point{};
        GetCursorPos(&point);
        SetForegroundWindow(window_);
        const auto command = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x, point.y, 0, window_, nullptr);
        DestroyMenu(menu);
        PostMessageW(window_, WM_NULL, 0, 0);
        switch (command) {
        case 1: openPanel(); break;
        case 2: start_(); break;
        case 3: stop_(); break;
        case 4:
            if (MessageBoxW(window_, L"Exit Native Audio? Save any loops you want to keep first.",
                L"WEBRC505 Native Audio", MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2) == IDOK) {
                DestroyWindow(window_);
            }
            break;
        }
    }

    std::function<void()> start_;
    std::function<void()> stop_;
    unsigned int bridgePort_;
    unsigned int panelPort_;
    HWND window_ = nullptr;
    NOTIFYICONDATAW icon_{};
};

} // namespace webrc::native
