#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commdlg.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>

#include <atomic>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "native/webview_single.h"

#define IDI_BYAZEN_ICON 1
#define IDR_HTML        101

typedef struct ByAzenColor {
  BYTE A;
  BYTE R;
  BYTE G;
  BYTE B;
} ByAzenColor;

// Minimal COM vtable slices for WebView2 interfaces newer than WebView2 1.0.864
// (ICoreWebView2Controller2 for dark background & ICoreWebView2_3 for virtual host mapping).
static const GUID IID_ByAzenController2 = {
    0xc979903e, 0xd4ca, 0x4228, {0x92, 0xeb, 0x47, 0xee, 0x3f, 0xa9, 0x6e, 0xab}};

static const GUID IID_ByAzenWebView2_3 = {
    0xa0d6df20, 0x3b92, 0x416d, {0xaa, 0x0c, 0x43, 0x7a, 0x9c, 0x72, 0x78, 0x57}};

static const GUID IID_ByAzenNewWindowHandler = {
    0xd4c185fe, 0xc81c, 0x4989, {0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51}};

MIDL_INTERFACE("c979903e-d4ca-4228-92eb-47ee3fa96eab")
IByAzenController2 : public ICoreWebView2Controller {
public:
  virtual HRESULT STDMETHODCALLTYPE get_DefaultBackgroundColor(ByAzenColor *value) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_DefaultBackgroundColor(ByAzenColor value) = 0;
};

// ICoreWebView2 has 58 methods (3 IUnknown + 55); ICoreWebView2_2 adds 4; ICoreWebView2_3 adds 5.
MIDL_INTERFACE("a0d6df20-3b92-416d-aa0c-437a9c727857")
IByAzenWebView2_3 : public ICoreWebView2 {
public:
  virtual HRESULT STDMETHODCALLTYPE add_WebResourceResponseReceived(void *h, EventRegistrationToken *t) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_WebResourceResponseReceived(EventRegistrationToken t) = 0;
  virtual HRESULT STDMETHODCALLTYPE NavigateWithWebResourceRequest(void *req) = 0;
  virtual HRESULT STDMETHODCALLTYPE add_DOMContentLoaded(void *h, EventRegistrationToken *t) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_DOMContentLoaded(EventRegistrationToken t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_CookieManager(void **mgr) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Environment(ICoreWebView2Environment **env) = 0;
  virtual HRESULT STDMETHODCALLTYPE TrySuspend(void *h) = 0;
  virtual HRESULT STDMETHODCALLTYPE Resume(void) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsSuspended(BOOL *suspended) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetVirtualHostNameToFolderMapping(
      LPCWSTR hostName, LPCWSTR folderPath, int accessKind) = 0;
  virtual HRESULT STDMETHODCALLTYPE ClearVirtualHostNameToFolderMapping(LPCWSTR hostName) = 0;
};

// Intercepts window.open / target="_blank":
// - External links (Spotify / Dotify, docs, YouTube external) open in user's default browser
// - VK OAuth popup opens in a native child popup window so window.opener.postMessage works
class ExternalLinkHandler : public ICoreWebView2NewWindowRequestedEventHandler {
public:
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_refs; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --m_refs;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ByAzenNewWindowHandler)) {
      *ppv = static_cast<ICoreWebView2NewWindowRequestedEventHandler *>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE Invoke(
      ICoreWebView2 * /*sender*/,
      ICoreWebView2NewWindowRequestedEventArgs *args) override {
    if (!args) return S_OK;
    LPWSTR uri = nullptr;
    if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
      // Keep VK OAuth inside WebView2 popup so implicit flow #access_token can talk to opener
      bool isVkOauth = wcsstr(uri, L"oauth.vk.com") != nullptr ||
                       wcsstr(uri, L"id.vk.com") != nullptr ||
                       wcsstr(uri, L"vk.com/login") != nullptr;
      if (!isVkOauth &&
          (wcsncmp(uri, L"https://", 8) == 0 || wcsncmp(uri, L"http://", 7) == 0 ||
           wcsncmp(uri, L"spotify:", 8) == 0)) {
        ShellExecuteW(nullptr, L"open", uri, nullptr, nullptr, SW_SHOWNORMAL);
        args->put_Handled(TRUE);
      }
      CoTaskMemFree(uri);
    }
    return S_OK;
  }

private:
  std::atomic<ULONG> m_refs{1};
};

static bool write_all_bytes(const std::wstring &path, const unsigned char *data, DWORD size) {
  HANDLE file = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                            CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  DWORD written = 0;
  BOOL ok = WriteFile(file, data, size, &written, nullptr);
  CloseHandle(file);
  return ok && written == size;
}

static std::wstring get_app_dir() {
  wchar_t base[MAX_PATH] = {};
  if (FAILED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, base)) || !base[0]) {
    GetTempPathW(MAX_PATH, base);
  }
  std::wstring dir = base;
  if (!dir.empty() && dir.back() != L'\\' && dir.back() != L'/') dir += L'\\';
  dir += L"ByAzen";
  CreateDirectoryW(dir.c_str(), nullptr);
  std::wstring app = dir + L"\\app";
  CreateDirectoryW(app.c_str(), nullptr);
  return app;
}

static void apply_monochrome_window_chrome(HINSTANCE instance, HWND hwnd) {
  if (!hwnd) return;

  // Set embedded black-and-white "A" icon on titlebar and taskbar
  HICON bigIcon = static_cast<HICON>(LoadImageW(
      instance, MAKEINTRESOURCEW(IDI_BYAZEN_ICON), IMAGE_ICON,
      GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR));
  HICON smallIcon = static_cast<HICON>(LoadImageW(
      instance, MAKEINTRESOURCEW(IDI_BYAZEN_ICON), IMAGE_ICON,
      GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
  if (bigIcon) SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(bigIcon));
  if (smallIcon) SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(smallIcon));

  // Force dark titlebar & #050505 caption/border on Windows 10/11
  HMODULE dwm = LoadLibraryW(L"dwmapi.dll");
  if (dwm) {
    using DwmSetAttrFn = HRESULT(WINAPI *)(HWND, DWORD, LPCVOID, DWORD);
    auto setAttr = reinterpret_cast<DwmSetAttrFn>(GetProcAddress(dwm, "DwmSetWindowAttribute"));
    if (setAttr) {
      BOOL dark = TRUE;
      if (FAILED(setAttr(hwnd, 20 /*DWMWA_USE_IMMERSIVE_DARK_MODE*/, &dark, sizeof(dark)))) {
        setAttr(hwnd, 19, &dark, sizeof(dark));
      }
      COLORREF captionColor = RGB(5, 5, 5);
      COLORREF textColor = RGB(245, 245, 245);
      COLORREF borderColor = RGB(28, 28, 28);
      setAttr(hwnd, 35 /*DWMWA_CAPTION_COLOR*/, &captionColor, sizeof(captionColor));
      setAttr(hwnd, 36 /*DWMWA_TEXT_COLOR*/, &textColor, sizeof(textColor));
      setAttr(hwnd, 34 /*DWMWA_BORDER_COLOR*/, &borderColor, sizeof(borderColor));
    }
    FreeLibrary(dwm);
  }

  // Paint window class background #050505 so resizing never flashes white
  HBRUSH darkBrush = CreateSolidBrush(RGB(5, 5, 5));
  SetClassLongPtrW(hwnd, GCLP_HBRBACKGROUND, reinterpret_cast<LONG_PTR>(darkBrush));

  // Center window on primary work area
  RECT wr = {};
  RECT wa = {};
  if (GetWindowRect(hwnd, &wr) && SystemParametersInfoW(SPI_GETWORKAREA, 0, &wa, 0)) {
    int w = wr.right - wr.left;
    int h = wr.bottom - wr.top;
    int x = wa.left + ((wa.right - wa.left) - w) / 2;
    int y = wa.top + ((wa.bottom - wa.top) - h) / 2;
    if (x < wa.left) x = wa.left;
    if (y < wa.top) y = wa.top;
    SetWindowPos(hwnd, nullptr, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  }
}

static std::vector<unsigned char> decode_base64(const std::string &in) {
  static const signed char lut[256] = {
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
      52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
      -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
      15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
      -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
      41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1};
  std::vector<unsigned char> out;
  out.reserve((in.size() * 3) / 4);
  int val = 0;
  int valb = -8;
  for (unsigned char c : in) {
    signed char d = lut[c];
    if (d == -1) continue;
    val = (val << 6) + d;
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<unsigned char>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE, LPSTR, int) {
  HRSRC resource = FindResourceA(instance, MAKEINTRESOURCEA(IDR_HTML), RT_RCDATA);
  if (!resource) {
    MessageBoxW(nullptr, L"ByAzen: встроенный ресурс приложения не найден.",
                L"ByAzen", MB_OK | MB_ICONERROR);
    return 1;
  }

  HGLOBAL loaded = LoadResource(instance, resource);
  DWORD size = SizeofResource(instance, resource);
  const auto *htmlBytes = static_cast<const unsigned char *>(LockResource(loaded));
  if (!loaded || !htmlBytes || size == 0) {
    MessageBoxW(nullptr, L"ByAzen: не удалось прочитать ресурс приложения.",
                L"ByAzen", MB_OK | MB_ICONERROR);
    return 1;
  }

  std::wstring appDir = get_app_dir();
  std::wstring indexHtml = appDir + L"\\index.html";
  if (!write_all_bytes(indexHtml, htmlBytes, size)) {
    MessageBoxW(nullptr, L"ByAzen: не удалось подготовить локальный кэш приложения.",
                L"ByAzen", MB_OK | MB_ICONERROR);
    return 1;
  }

  try {
    webview::webview app(false, nullptr);
    app.set_title("ByAzen — MUSIC · MONO");
    app.set_size(1340, 860, WEBVIEW_HINT_NONE);
    app.set_size(920, 620, WEBVIEW_HINT_MIN);

    HWND hwnd = nullptr;
    auto wndRes = app.window();
    if (wndRes.ok()) {
      hwnd = static_cast<HWND>(wndRes.value());
      apply_monochrome_window_chrome(instance, hwnd);
    }

    // Native JS -> Win32 bindings so the app knows it's running as a real desktop EXE
    app.init("window.__BYAZEN_DESKTOP__ = true;");

    app.bind("byazenOpenExternal", [](const std::string &req) -> std::string {
      std::string url = webview::detail::json_parse(req, "", 0);
      if (!url.empty()) {
        std::wstring wurl = webview::detail::widen_string(url);
        ShellExecuteW(nullptr, L"open", wurl.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
      }
      return "true";
    });

    app.bind("byazenSaveFile", [hwnd](const std::string &req) -> std::string {
      std::string defaultName = webview::detail::json_parse(req, "", 0);
      std::string b64 = webview::detail::json_parse(req, "", 1);
      if (defaultName.empty() || b64.empty()) return "false";

      wchar_t fileBuf[MAX_PATH] = {};
      std::wstring wname = webview::detail::widen_string(defaultName);
      wcsncpy(fileBuf, wname.c_str(), MAX_PATH - 1);

      OPENFILENAMEW ofn = {};
      ofn.lStructSize = sizeof(ofn);
      ofn.hwndOwner = hwnd;
      ofn.lpstrFile = fileBuf;
      ofn.nMaxFile = MAX_PATH;
      ofn.lpstrFilter = L"Все файлы (*.*)\0*.*\0";
      ofn.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST;
      if (!GetSaveFileNameW(&ofn)) return "false";

      std::vector<unsigned char> bytes = decode_base64(b64);
      bool ok = write_all_bytes(fileBuf, bytes.data(), static_cast<DWORD>(bytes.size()));
      return ok ? "true" : "false";
    });

    bool navigatedViaVirtualHost = false;
    auto ctrlRes = app.browser_controller();
    if (ctrlRes.ok() && ctrlRes.value()) {
      auto *controller = static_cast<ICoreWebView2Controller *>(ctrlRes.value());

      // Set #050505 WebView2 background (eliminates white flash before CSS loads)
      IByAzenController2 *ctrl2 = nullptr;
      if (SUCCEEDED(controller->QueryInterface(
              IID_ByAzenController2, reinterpret_cast<void **>(&ctrl2))) &&
          ctrl2) {
        ByAzenColor bg = {255, 5, 5, 5};
        ctrl2->put_DefaultBackgroundColor(bg);
        ctrl2->Release();
      }

      ICoreWebView2 *wv = nullptr;
      if (SUCCEEDED(controller->get_CoreWebView2(&wv)) && wv) {
        // Enable context menus & smooth native app feel
        ICoreWebView2Settings *settings = nullptr;
        if (SUCCEEDED(wv->get_Settings(&settings)) && settings) {
          settings->put_AreDefaultContextMenusEnabled(TRUE);
          settings->put_IsZoomControlEnabled(FALSE);
          settings->Release();
        }

        // Route external popups (Spotify/Dotify, docs) to OS browser
        EventRegistrationToken nwToken = {};
        auto *nwHandler = new ExternalLinkHandler();
        wv->add_NewWindowRequested(nwHandler, &nwToken);
        nwHandler->Release();

        // Map https://byazen.app/ -> local app folder so Origin, CORS, YouTube iframe,
        // localStorage & sessionStorage behave like a real HTTPS desktop app
        IByAzenWebView2_3 *wv3 = nullptr;
        if (SUCCEEDED(wv->QueryInterface(
                IID_ByAzenWebView2_3, reinterpret_cast<void **>(&wv3))) &&
            wv3) {
          // 1 = COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW
          if (SUCCEEDED(wv3->SetVirtualHostNameToFolderMapping(
                  L"byazen.app", appDir.c_str(), 1))) {
            wv->Navigate(L"https://byazen.app/index.html");
            navigatedViaVirtualHost = true;
          }
          wv3->Release();
        }
        wv->Release();
      }
    }

    if (!navigatedViaVirtualHost) {
      std::string htmlStr(reinterpret_cast<const char *>(htmlBytes), size);
      app.set_html(htmlStr);
    }

    app.run();
    return 0;
  } catch (...) {
    // Graceful fallback ONLY on stripped Windows editions where Edge WebView2 Runtime is absent
    int choice = MessageBoxW(
        nullptr,
        L"В вашей системе не найден компонент Microsoft Edge WebView2 Runtime "
        L"(он встроен в Windows 10/11 по умолчанию).\n\n"
        L"Нажмите «Да», чтобы перейти на страницу установки WebView2 от Microsoft, "
        L"или «Нет», чтобы открыть автономную версию ByAzen в вашем браузере.",
        L"ByAzen — Нативное окно", MB_YESNOCANCEL | MB_ICONINFORMATION);
    if (choice == IDYES) {
      ShellExecuteW(nullptr, L"open",
                    L"https://go.microsoft.com/fwlink/p/?LinkId=2124703",
                    nullptr, nullptr, SW_SHOWNORMAL);
    } else if (choice == IDNO) {
      ShellExecuteW(nullptr, L"open", indexHtml.c_str(), nullptr, appDir.c_str(), SW_SHOWNORMAL);
    }
    return 0;
  }
}
