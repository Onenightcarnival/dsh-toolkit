#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shobjidl.h>
#include <d3d11.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Storage.Streams.h>
#include <algorithm>
#include <cmath>
#include <memory>
#include <string_view>
#include <thread>
#include <vector>

using namespace winrt;
using namespace winrt::Windows::Foundation;
using namespace winrt::Windows::Graphics;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using namespace winrt::Windows::Graphics::Imaging;
using namespace winrt::Windows::Storage::Streams;

namespace {
constexpr auto format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
constexpr DWORD picked = WM_APP + 1;
constexpr DWORD finished = WM_APP + 2;
enum Result { stopped, cancelled, denied, unavailable, failed };
using Bytes = std::vector<uint8_t>;

/** Shortest time between two frames in milliseconds; set from the arguments before the capture starts. */
ULONGLONG frameInterval = 500;

IDirect3DDevice device() {
    com_ptr<ID3D11Device> gpu;
    auto create = [&](D3D_DRIVER_TYPE driver) {
        return D3D11CreateDevice(nullptr, driver, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr, 0, D3D11_SDK_VERSION, gpu.put(), nullptr, nullptr);
    };
    if (FAILED(create(D3D_DRIVER_TYPE_HARDWARE))) check_hresult(create(D3D_DRIVER_TYPE_WARP));
    com_ptr<::IInspectable> result;
    check_hresult(CreateDirect3D11DeviceFromDXGIDevice(gpu.as<IDXGIDevice>().get(), result.put()));
    return result.as<IDirect3DDevice>();
}

Bytes encode(SoftwareBitmap const& bitmap) {
    const int w = bitmap.PixelWidth(), h = bitmap.PixelHeight();
    const double scale = std::min({1.0, 1280.0 / std::max(w, h), 720.0 / std::min(w, h)});
    InMemoryRandomAccessStream output;
    BitmapPropertySet options;
    options.Insert(L"ImageQuality", BitmapTypedValue(box_value(0.75f), PropertyType::Single));
    auto encoder = BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId(), output, options).get();
    encoder.SetSoftwareBitmap(bitmap);
    auto transform = encoder.BitmapTransform();
    transform.ScaledWidth(std::max(1L, std::lround(w * scale)));
    transform.ScaledHeight(std::max(1L, std::lround(h * scale)));
    encoder.FlushAsync().get();
    const auto length = static_cast<uint32_t>(output.Size());
    if (!length || length > 1024 * 1024) throw hresult_error(E_FAIL);
    DataReader reader(output.GetInputStreamAt(0));
    if (reader.LoadAsync(length).get() != length) throw hresult_error(E_FAIL);
    Bytes bytes(length);
    reader.ReadBytes(bytes);
    return bytes;
}

void writeAll(void const* buffer, DWORD length) {
    auto p = static_cast<uint8_t const*>(buffer);
    while (length) {
        DWORD count = 0;
        check_bool(WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), p, length, &count, nullptr));
        if (!count) throw hresult_error(E_FAIL);
        length -= count;
        p += count;
    }
}

void emit(Bytes const& jpeg) {
    const auto size = static_cast<uint32_t>(jpeg.size());
    writeAll(&size, sizeof size);
    writeAll(jpeg.data(), size);
}

struct Signals {
    handle closed{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    handle frame{CreateEventW(nullptr, FALSE, FALSE, nullptr)};
};

void stream(GraphicsCaptureItem const& item) {
    auto gpu = device();
    auto size = item.Size();
    auto pool = Direct3D11CaptureFramePool::CreateFreeThreaded(gpu, format, 2, size);
    auto session = pool.CreateCaptureSession(item);
    auto signals = std::make_shared<Signals>();
    auto closeEvent = item.Closed(auto_revoke, [signals](auto&&, auto&&) { SetEvent(signals->closed.get()); });
    auto frameEvent = pool.FrameArrived(auto_revoke, [signals](auto&&, auto&&) { SetEvent(signals->frame.get()); });
    HANDLE events[]{signals->closed.get(), signals->frame.get()};
    Bytes last;
    ULONGLONG next = 0, sent = 0;
    session.StartCapture();
    while (WaitForMultipleObjects(2, events, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
        auto frame = pool.TryGetNextFrame();
        if (!frame) continue;
        auto current = frame.ContentSize();
        if (current.Width <= 0 || current.Height <= 0) { frame.Close(); continue; }
        if (current.Width != size.Width || current.Height != size.Height) {
            frame.Close();
            size = current;
            pool.Recreate(gpu, format, 2, size);
            continue;
        }
        const auto now = GetTickCount64();
        if (now < next) { frame.Close(); continue; }
        next = now + frameInterval;
        auto bitmap = SoftwareBitmap::CreateCopyFromSurfaceAsync(frame.Surface(), BitmapAlphaMode::Ignore).get();
        frame.Close();
        auto jpeg = encode(bitmap);
        bitmap.Close();
        if (jpeg == last && now - sent < 5000) continue;
        if (WaitForSingleObject(signals->closed.get(), 0) == WAIT_OBJECT_0) break;
        emit(jpeg);
        sent = now;
        last = std::move(jpeg);
    }
    session.Close();
    pool.Close();
}

Result failure() {
    auto code = to_hresult();
    if (code == E_ACCESSDENIED) return denied;
    if (code == E_ABORT || code == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return cancelled;
    if (code == REGDB_E_CLASSNOTREG || code == E_NOINTERFACE) return unavailable;
    return failed;
}

void sample() {
    auto gpu = device();
    auto pool = Direct3D11CaptureFramePool::CreateFreeThreaded(gpu, format, 2, {1920, 1080});
    pool.Close();
    com_ptr<ID3D11Device> d3d;
    auto access = gpu.as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
    check_hresult(access->GetInterface(__uuidof(ID3D11Device), d3d.put_void()));
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = 1920;
    desc.Height = 1080;
    desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    std::vector<uint32_t> pixels(desc.Width * desc.Height, 0xffff0000);
    D3D11_SUBRESOURCE_DATA source{pixels.data(), desc.Width * 4, 0};
    com_ptr<ID3D11Texture2D> texture;
    check_hresult(d3d->CreateTexture2D(&desc, &source, texture.put()));
    com_ptr<::IInspectable> result;
    check_hresult(CreateDirect3D11SurfaceFromDXGISurface(texture.as<IDXGISurface>().get(), result.put()));
    auto surface = result.as<IDirect3DSurface>();
    emit(encode(SoftwareBitmap::CreateCopyFromSurfaceAsync(surface, BitmapAlphaMode::Ignore).get()));
}

Result run(bool test) {
    init_apartment(apartment_type::single_threaded);
    if (!test && !GraphicsCaptureSession::IsSupported()) return unavailable;
    const auto thread = GetCurrentThreadId();
    const auto window = CreateWindowExW(WS_EX_TOOLWINDOW, L"STATIC", L"DSH · SeedRealtime",
        WS_CAPTION | WS_SYSMENU, (GetSystemMetrics(SM_CXSCREEN) - 300) / 2,
        GetSystemMetrics(SM_CYSCREEN) / 2, 300, 40, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    check_bool(window != nullptr);
    GraphicsCapturePicker picker;
    check_hresult(picker.as<IInitializeWithWindow>()->Initialize(window));
    if (test) {
        Result result = stopped;
        std::thread worker([&] {
            try { init_apartment(); sample(); }
            catch (...) { result = failure(); }
        });
        worker.join();
        DestroyWindow(window);
        return result;
    }
    std::thread([] {
        char byte;
        DWORD count;
        while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &count, nullptr) && count) {}
        ExitProcess(stopped);
    }).detach();
    ShowWindow(window, SW_SHOWNORMAL);
    SetForegroundWindow(window);
    auto selection = picker.PickSingleItemAsync();
    selection.Completed([thread](auto&&, auto&&) { PostThreadMessageW(thread, picked, 0, 0); });
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        if (!message.hwnd && message.message == finished) return static_cast<Result>(message.wParam);
        if (!message.hwnd && message.message == picked) {
            ShowWindow(window, SW_HIDE);
            if (selection.Status() == AsyncStatus::Canceled) return cancelled;
            auto item = selection.GetResults();
            if (!item) return cancelled;
            std::thread([thread, item] {
                Result result = stopped;
                try { init_apartment(); stream(item); }
                catch (...) { result = failure(); }
                PostThreadMessageW(thread, finished, result, 0);
            }).detach();
            continue;
        }
        TranslateMessage(&message);
        DispatchMessageW(&message);
        if (!IsWindow(window)) return cancelled;
    }
    return stopped;
}
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR args, int) {
    constexpr std::wstring_view rate = L"--frame-rate ";
    if (std::wstring_view(args).starts_with(rate)) {
        const int frames = _wtoi(args + rate.size());
        if (frames > 0) frameInterval = 1000 / frames;
    }
    try { return run(std::wstring_view(args) == L"--self-test"); }
    catch (...) { return failure(); }
}
