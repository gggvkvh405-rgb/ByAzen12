#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commdlg.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <winhttp.h>

#include <atomic>
#include <array>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <new>
#include <string>
#include <thread>
#include <vector>

#include "native/webview_single.h"
#include "app_html_data.h"

#define IDI_BYAZEN_ICON 1

typedef struct ByAzenColor {
  BYTE A;
  BYTE R;
  BYTE G;
  BYTE B;
} ByAzenColor;

static const GUID IID_ByAzenController2 = {
    0xc979903e, 0xd4ca, 0x4228, {0x92, 0xeb, 0x47, 0xee, 0x3f, 0xa9, 0x6e, 0xab}};

static const GUID IID_ByAzenWebView2_2 = {
    0x9e8f0cf8, 0xe670, 0x4b5e, {0xb2, 0xbc, 0x73, 0xe0, 0x61, 0xe3, 0x18, 0x4c}};

static const GUID IID_ByAzenNewWindowHandler = {
    0xd4c185fe, 0xc81c, 0x4989, {0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51}};

static const GUID IID_ByAzenWebResourceHandler = {
    0xab00b74c, 0x15f1, 0x4646, {0x80, 0xe8, 0xe7, 0x63, 0x41, 0xd2, 0x5d, 0x71}};

static const GUID IID_ByAzenAccelKeyHandler = {
    0xb29c7e28, 0xfa79, 0x41a8, {0x8e, 0x44, 0x65, 0x81, 0x1c, 0x76, 0xdc, 0xb2}};

static const GUID IID_ByAzenAudioStreamHandler = {
    0x91b3a2f0, 0x6b3c, 0x4d18, {0xa4, 0x5e, 0x9c, 0x2d, 0x17, 0x8f, 0x40, 0x6d}};

static const GUID IID_ByAzenFullScreenHandler = {
    0xe45d98b1, 0xafef, 0x45be, {0x8b, 0xaf, 0x6c, 0x77, 0x28, 0x86, 0x7f, 0x73}};

MIDL_INTERFACE("c979903e-d4ca-4228-92eb-47ee3fa96eab")
IByAzenController2 : public ICoreWebView2Controller {
public:
  virtual HRESULT STDMETHODCALLTYPE get_DefaultBackgroundColor(ByAzenColor *value) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_DefaultBackgroundColor(ByAzenColor value) = 0;
};

MIDL_INTERFACE("9e8f0cf8-e670-4b5e-b2bc-73e061e3184c")
IByAzenWebView2_2 : public ICoreWebView2 {
public:
  virtual HRESULT STDMETHODCALLTYPE add_WebResourceResponseReceived(void *h, EventRegistrationToken *t) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_WebResourceResponseReceived(EventRegistrationToken t) = 0;
  virtual HRESULT STDMETHODCALLTYPE NavigateWithWebResourceRequest(void *req) = 0;
  virtual HRESULT STDMETHODCALLTYPE add_DOMContentLoaded(void *h, EventRegistrationToken *t) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_DOMContentLoaded(EventRegistrationToken t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_CookieManager(void **mgr) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Environment(ICoreWebView2Environment **env) = 0;
};

// Native borderless Win32 fullscreen state (F11 + HTML5 fullscreen element sync)
struct FullscreenController {
  HWND hwnd = nullptr;
  bool isFullscreen = false;
  LONG_PTR savedStyle = 0;
  LONG_PTR savedExStyle = 0;
  WINDOWPLACEMENT savedPlacement = {sizeof(WINDOWPLACEMENT)};

  void setFullscreen(bool enable) {
    if (!hwnd || enable == isFullscreen) return;
    if (enable) {
      savedStyle = GetWindowLongPtrW(hwnd, GWL_STYLE);
      savedExStyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
      savedPlacement.length = sizeof(WINDOWPLACEMENT);
      GetWindowPlacement(hwnd, &savedPlacement);

      MONITORINFO mi = {sizeof(MONITORINFO)};
      HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
      if (GetMonitorInfoW(mon, &mi)) {
        SetWindowLongPtrW(hwnd, GWL_STYLE, savedStyle & ~(WS_CAPTION | WS_THICKFRAME));
        SetWindowLongPtrW(
            hwnd, GWL_EXSTYLE,
            savedExStyle & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE));
        SetWindowPos(
            hwnd, HWND_TOP,
            mi.rcMonitor.left, mi.rcMonitor.top,
            mi.rcMonitor.right - mi.rcMonitor.left,
            mi.rcMonitor.bottom - mi.rcMonitor.top,
            SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        isFullscreen = true;
      }
    } else {
      SetWindowLongPtrW(hwnd, GWL_STYLE, savedStyle);
      SetWindowLongPtrW(hwnd, GWL_EXSTYLE, savedExStyle);
      SetWindowPlacement(hwnd, &savedPlacement);
      SetWindowPos(
          hwnd, nullptr, 0, 0, 0, 0,
          SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
      isFullscreen = false;
    }
  }

  bool toggle() {
    setFullscreen(!isFullscreen);
    return isFullscreen;
  }
};

// Intercepts F11 natively inside WebView2 before Chromium swallows it
class AcceleratorKeyHandler : public ICoreWebView2AcceleratorKeyPressedEventHandler {
public:
  explicit AcceleratorKeyHandler(FullscreenController *fs) : m_fs(fs) {}
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_refs; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --m_refs;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ByAzenAccelKeyHandler)) {
      *ppv = static_cast<ICoreWebView2AcceleratorKeyPressedEventHandler *>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE Invoke(
      ICoreWebView2Controller * /*sender*/,
      ICoreWebView2AcceleratorKeyPressedEventArgs *args) override {
    if (!args || !m_fs) return S_OK;
    COREWEBVIEW2_KEY_EVENT_KIND kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
    UINT vkey = 0;
    if (SUCCEEDED(args->get_KeyEventKind(&kind)) &&
        SUCCEEDED(args->get_VirtualKey(&vkey))) {
      if (vkey == VK_F11 && kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN) {
        COREWEBVIEW2_PHYSICAL_KEY_STATUS status = {};
        if (SUCCEEDED(args->get_PhysicalKeyStatus(&status)) && !status.WasKeyDown) {
          m_fs->toggle();
        }
        args->put_Handled(TRUE);
      }
    }
    return S_OK;
  }

private:
  FullscreenController *m_fs = nullptr;
  std::atomic<ULONG> m_refs{1};
};

// Syncs HTML5 video/iframe fullscreen button with native borderless Win32 fullscreen
class HtmlFullScreenHandler : public ICoreWebView2ContainsFullScreenElementChangedEventHandler {
public:
  explicit HtmlFullScreenHandler(FullscreenController *fs) : m_fs(fs) {}
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_refs; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --m_refs;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ByAzenFullScreenHandler)) {
      *ppv = static_cast<ICoreWebView2ContainsFullScreenElementChangedEventHandler *>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2 *sender, IUnknown * /*args*/) override {
    if (!sender || !m_fs) return S_OK;
    BOOL containsFs = FALSE;
    if (SUCCEEDED(sender->get_ContainsFullScreenElement(&containsFs))) {
      m_fs->setFullscreen(containsFs == TRUE);
    }
    return S_OK;
  }

private:
  FullscreenController *m_fs = nullptr;
  std::atomic<ULONG> m_refs{1};
};

// Достаём URI запроса из WebResourceRequested-аргументов.
// ВАЖНО: get_ResourceContext НЕ используем — в старых WebView2 Runtime этот метод
// может отсутствовать, тогда вызов мимо реальной vtable = нарушение доступа = вылет приложения.
static std::wstring request_uri_of(ICoreWebView2WebResourceRequestedEventArgs *args) {
  std::wstring uri;
  if (!args) return uri;
  ICoreWebView2WebResourceRequest *request = nullptr;
  if (SUCCEEDED(args->get_Request(&request)) && request) {
    LPWSTR rawUri = nullptr;
    if (SUCCEEDED(request->get_Uri(&rawUri)) && rawUri) {
      uri = rawUri;
      CoTaskMemFree(rawUri);
    }
    request->Release();
  }
  return uri;
}

// Serves https://byazen.app/ directly from RAM (no temp/dropper files on disk!)
class InMemoryAppServer : public ICoreWebView2WebResourceRequestedEventHandler {
public:
  explicit InMemoryAppServer(ICoreWebView2Environment *env) : m_env(env) {
    if (m_env) m_env->AddRef();
  }
  virtual ~InMemoryAppServer() {
    if (m_env) m_env->Release();
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_refs; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --m_refs;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ByAzenWebResourceHandler)) {
      *ppv = static_cast<ICoreWebView2WebResourceRequestedEventHandler *>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE Invoke(
      ICoreWebView2 * /*sender*/,
      ICoreWebView2WebResourceRequestedEventArgs *args) override {
    if (!args || !m_env) return S_OK;
    try {
    // WebResourceRequested вызывается у ВСЕХ обработчиков события.
    // Те запросы, что ведут на наш аудио-мост (/stream/…), отдаём AudioStreamHandler'у,
    // всё остальное обслуживаем мы (HTML из RAM). Контекст НЕ вызываем — см. request_uri_of.
    const std::wstring uri = request_uri_of(args);
    if (uri.find(L"/stream/") != std::wstring::npos) return S_OK;

    IStream *stream = SHCreateMemStream(
        reinterpret_cast<const BYTE *>(kByAzenAppHtml),
        static_cast<UINT>(kByAzenAppHtmlLen));
    if (!stream) return S_OK;

    ICoreWebView2WebResourceResponse *response = nullptr;
    if (SUCCEEDED(m_env->CreateWebResourceResponse(
            stream, 200, L"OK",
            L"Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store",
            &response)) &&
        response) {
      args->put_Response(response);
      response->Release();
    }
    stream->Release();
    return S_OK;
    } catch (...) {
      return S_OK;
    }
  }

private:
  ICoreWebView2Environment *m_env = nullptr;
  std::atomic<ULONG> m_refs{1};
};

// Routes external links (Spotify/Dotify, docs) to OS default browser while keeping VK OAuth popup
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

static bool write_user_saved_file(const wchar_t *path, const unsigned char *data, DWORD size) {
  HANDLE file = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                            CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  DWORD written = 0;
  BOOL ok = WriteFile(file, data, size, &written, nullptr);
  CloseHandle(file);
  return ok && written == size;
}

static HINTERNET get_audio_winhttp_session() {
  static HINTERNET s_session = []() {
    HINTERNET h = WinHttpOpen(
        L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!h) {
      h = WinHttpOpen(
          L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    }
    if (h) {
      DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
      WinHttpSetOption(h, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy));
      // connect 2.5s / send 2.5s / receive-headers 3s / receive-body 25s (альбомные MP3)
      WinHttpSetTimeouts(h, 2500, 2500, 3000, 25000);
    }
    return h;
  }();
  return s_session;
}

// Скачивает полное тело файла (до 24 МБ) с Referer — для промежуточных ссылок Hitmo,
// которые без Referer отдают HTML-страницу песни вместо MP3.

// Результат нативного аудио-запроса с опциональным Range-заголовком
struct AudioFetchResult {
  bool ok = false;
  DWORD status = 0;
  std::string contentType;
  std::string contentRange;
  std::string acceptRanges;
  std::string contentLength;
  std::string body;  // сырые байты
};

// Разбор байтового диапазона "bytes=A-B" → true при успехе (первый диапазон, если их несколько)
static bool parse_byte_range(const std::string &spec, long long &start, long long &end) {
  start = -1;
  end = -1;
  if (spec.rfind("bytes=", 0) != 0) return false;
  std::string body = spec.substr(6);
  size_t comma = body.find(',');
  if (comma != std::string::npos) body = body.substr(0, comma);
  size_t dash = body.find('-');
  if (dash == std::string::npos) return false;
  try {
    start = std::stoll(body.substr(0, dash));
    std::string endS = body.substr(dash + 1);
    if (!endS.empty()) end = std::stoll(endS);
  } catch (...) {
    return false;
  }
  return start >= 0;
}

// Ограничиваем любой Range сверху chunkBytes: запрос без Range и открытый "bytes=N-"
// превращаем в ограниченный диапазон — так <audio> получает первые байты сразу,
// а не ждёт весь MP3 целиком на UI-потоке.
static std::string clamp_range_header(const std::string &in, long long chunkBytes) {
  long long start = 0, end = -1;
  if (!parse_byte_range(in, start, end)) start = 0;
  if (end < 0 || end >= start + chunkBytes) end = start + chunkBytes - 1;
  return "bytes=" + std::to_string(start) + "-" + std::to_string(end);
}

// Скачивает файл (или его диапазон) с Referer — MT-безопасно: дергается WebResourceRequested-хендлером.
static AudioFetchResult winhttp_fetch_audio(
    const std::string &urlStr,
    const std::string &refererStr,
    const std::string &rangeStr) {
  AudioFetchResult result;
  std::wstring wurl = webview::detail::widen_string(urlStr);
  URL_COMPONENTS uc = {};
  uc.dwStructSize = sizeof(uc);
  wchar_t hostBuf[256] = {};
  wchar_t pathBuf[2048] = {};
  wchar_t extraBuf[4096] = {};
  uc.lpszHostName = hostBuf;
  uc.dwHostNameLength = 255;
  uc.lpszUrlPath = pathBuf;
  uc.dwUrlPathLength = 2047;
  uc.lpszExtraInfo = extraBuf;
  uc.dwExtraInfoLength = 4095;
  if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) return result;

  std::wstring fullPath = std::wstring(pathBuf) + std::wstring(extraBuf);
  if (fullPath.empty()) fullPath = L"/";

  HINTERNET session = get_audio_winhttp_session();
  if (!session) return result;

  HINTERNET connect = WinHttpConnect(session, hostBuf, uc.nPort, 0);
  if (!connect) return result;

  DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
  HINTERNET req = WinHttpOpenRequest(
      connect, L"GET", fullPath.c_str(), nullptr,
      WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!req) {
    WinHttpCloseHandle(connect);
    return result;
  }
  DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
  WinHttpSetOption(req, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy));

  std::wstring headers =
      L"Accept: audio/mpeg,audio/*;q=0.9,*/*;q=0.8\r\n"
      L"Accept-Encoding: identity\r\n"
      L"Accept-Language: ru-RU,ru;q=0.9,en-US;q=0.8\r\n";
  if (!refererStr.empty()) {
    headers += L"Referer: " + webview::detail::widen_string(refererStr) + L"\r\n";
  }
  if (!rangeStr.empty()) {
    headers += L"Range: " + webview::detail::widen_string(rangeStr) + L"\r\n";
  }

  BOOL sent = WinHttpSendRequest(req, headers.c_str(), static_cast<DWORD>(-1L),
                                 WINHTTP_NO_REQUEST_DATA, 0, 0, 0);
  if (sent && WinHttpReceiveResponse(req, nullptr)) {
    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);
    result.status = statusCode;

    wchar_t rawHeaders[8192] = {};
    DWORD rawSize = sizeof(rawHeaders);
    if (WinHttpQueryHeaders(req, WINHTTP_QUERY_RAW_HEADERS_CRLF, WINHTTP_HEADER_NAME_BY_INDEX,
                            rawHeaders, &rawSize, WINHTTP_NO_HEADER_INDEX)) {
      std::wstring raw(rawHeaders);
      // Разбор «Name: value\r\n» без учёта регистра
      size_t pos = 0;
      while (pos < raw.size()) {
        size_t eol = raw.find(L"\r\n", pos);
        if (eol == std::wstring::npos) eol = raw.size();
        std::wstring line = raw.substr(pos, eol - pos);
        pos = eol + 2;
        size_t colon = line.find(L':');
        if (colon == std::wstring::npos) continue;
        std::wstring name = line.substr(0, colon);
        std::wstring value = line.substr(colon + 1);
        while (!value.empty() && (value.front() == L' ' || value.front() == L'\t')) value.erase(value.begin());
        for (auto &ch : name) ch = static_cast<wchar_t>(towlower(static_cast<wint_t>(ch)));
        std::string narrowValue = webview::detail::narrow_string(value);
        if (name == L"content-type") result.contentType = narrowValue;
        else if (name == L"content-range") result.contentRange = narrowValue;
        else if (name == L"accept-ranges") result.acceptRanges = narrowValue;
        else if (name == L"content-length") result.contentLength = narrowValue;
      }
    }

    if (statusCode >= 200 && statusCode < 400) {
      const size_t kMaxBytes = 24u * 1024u * 1024u;
      DWORD avail = 0;
      while (WinHttpQueryDataAvailable(req, &avail) && avail > 0 && result.body.size() < kMaxBytes) {
        size_t cur = result.body.size();
        result.body.resize(cur + avail);
        DWORD readBytes = 0;
        if (WinHttpReadData(req, &result.body[cur], avail, &readBytes)) {
          result.body.resize(cur + readBytes);
        } else {
          result.body.resize(cur);
          break;
        }
      }
    }
    // HTML-страница вместо аудио => считаем запрос неуспешным (никогда не отдаём HTML в <audio>)
    std::string ctLower = result.contentType;
    for (auto &ch : ctLower) ch = static_cast<char>(tolower(static_cast<unsigned char>(ch)));
    bool isHtml = ctLower.find("text/html") != std::string::npos;
    bool looksHtml = !result.body.empty() && result.body.compare(0, 1, "<") == 0;
    result.ok = !result.body.empty() && !isHtml && !looksHtml && statusCode >= 200 && statusCode < 400;
  }

  WinHttpCloseHandle(req);
  WinHttpCloseHandle(connect);
  return result;
}

// ===== Нативный streaming-мост: скачивание в фоновом потоке + ответ на UI-потоке =====
// Chromium на <audio src> шлёт один открытый Range (bytes=0-) или вовсе без Range.
// Если качать даже 1 МБ синхронно, WebResourceRequested блокирует окно («Не отвечает»).
// Поэтому: deferral снимает блокировку, байты качает рабочий поток, а put_Response и
// ICoreWebView2Deferral::Complete вызываются строго на UI-потоке через PostMessage.
constexpr UINT kByAzenWmStreamResponse = WM_APP + 0x4B;  // 'K'
static WNDPROC s_byazenOrigWndProc = nullptr;
static HWND s_byazenHostHwnd = nullptr;

struct StreamOutcome {
  ICoreWebView2Environment *env = nullptr;                     // AddRef'd
  ICoreWebView2WebResourceRequestedEventArgs *args = nullptr;  // AddRef'd
  ICoreWebView2Deferral *deferral = nullptr;                   // AddRef'd
  HWND hwnd = nullptr;
  std::string target;
  std::string referer;
  std::string rangeSpec;
  bool ok = false;
  int status = 200;
  std::string contentRange;
  std::vector<unsigned char> body;
};

// Единственный создатель ответа WebResourceResponse (общий для обоих путей)
static HRESULT stream_respond(ICoreWebView2Environment *env, ICoreWebView2WebResourceRequestedEventArgs *args,
                              int statusCode, const wchar_t *reason, const std::string &contentType,
                              const std::vector<unsigned char> &body, const std::string &contentRange) {
  if (!env || !args) return E_POINTER;
  IStream *stream = SHCreateMemStream(body.empty() ? nullptr : body.data(), static_cast<UINT>(body.size()));
  if (!stream) return E_FAIL;
  std::wstring headers = L"Content-Type: " + webview::detail::widen_string(contentType) +
                         L"\r\nCache-Control: no-store\r\nAccept-Ranges: bytes\r\n";
  if (!contentRange.empty()) {
    headers += L"Content-Range: " + webview::detail::widen_string(contentRange) + L"\r\n";
  }
  ICoreWebView2WebResourceResponse *response = nullptr;
  HRESULT hr = env->CreateWebResourceResponse(stream, statusCode, reason, headers.c_str(), &response);
  stream->Release();
  if (SUCCEEDED(hr) && response) {
    hr = args->put_Response(response);
    response->Release();
  }
  return hr;
}

// Origin ("https://host") от полного URL
static std::string url_origin(const std::string &urlStr) {
  size_t schemeEnd = urlStr.find("://");
  if (schemeEnd == std::string::npos) return urlStr;
  size_t hostStart = schemeEnd + 3;
  size_t pathStart = urlStr.find('/', hostStart);
  if (pathStart == std::string::npos) pathStart = urlStr.size();
  return urlStr.substr(0, pathStart);
}

// Кандидаты-зеркала Hitmo с тем же /get/...: часть (.org/.com/.me) фильтруется ТСПУ,
// поэтому воркер пробует все живые зеркала по очереди, пока кто-то не отдаст MP3.
static std::vector<std::string> hitmo_candidates(const std::string &url) {
  const std::string origin = url_origin(url);
  const std::string host = origin.substr(origin.find("://") + 3);
  if (host.find("hitmo") == std::string::npos) return {url};  // CDN/прочее — только как есть
  std::string path = url.substr(origin.size());
  if (path.empty()) path = "/";
  static const char *kMirrors[] = {"https://ru.hitmox.net", "https://ru.hitmox.com", "https://eu.hitmoz.com",
                                   "https://ru.hitmox.org", "https://hitmox.net", "https://hitmo.me"};
  std::vector<std::string> out;
  out.reserve(7);
  for (const char *m : kMirrors) out.emplace_back(std::string(m) + path);
  out.push_back(url);
  return out;
}

// Если 206 пришёл без Content-Range, синтезируем (RFC 7233 разрешает bytes A-B/*)
static std::string synth_content_range(const std::string &rangeSpec, size_t bodySize) {
  long long rs = 0, re = 0;
  if (bodySize == 0 || !parse_byte_range(rangeSpec, rs, re)) return std::string();
  re = rs + static_cast<long long>(bodySize) - 1;
  return "bytes " + std::to_string(rs) + "-" + std::to_string(re) + "/*";
}

// Финализация на UI-потоке: создаём ответ, кладём в args, закрываем deferral
static void finalize_stream_outcome(StreamOutcome *out) {
  if (!out) return;
  if (out->env && out->args) {
    if (!out->ok) {
      std::vector<unsigned char> empty;
      stream_respond(out->env, out->args, 404, L"Not Found", "text/plain; charset=utf-8", empty, "");
    } else if (out->status == 206) {
      stream_respond(out->env, out->args, 206, L"Partial Content", "audio/mpeg", out->body, out->contentRange);
    } else {
      stream_respond(out->env, out->args, 200, L"OK", "audio/mpeg", out->body, "");
    }
  }
  if (out->deferral) out->deferral->Complete();
  if (out->env) out->env->Release();
  if (out->args) out->args->Release();
  if (out->deferral) out->deferral->Release();
  delete out;
}

// Рабочий поток: ТОЛЬКО WinHTTP, без COM (COM трогаем на UI-потоке)
static void fetch_stream_background(StreamOutcome *out) {
  AudioFetchResult res;
  for (const std::string &candidate : hitmo_candidates(out->target)) {
    res = winhttp_fetch_audio(candidate, url_origin(candidate) + "/", out->rangeSpec);
    if (res.ok) break;
  }
  out->body.assign(res.body.begin(), res.body.end());
  if (res.ok) {
    out->ok = true;
    if (res.status == 206) {
      out->status = 206;
      out->contentRange = !res.contentRange.empty()
                              ? res.contentRange
                              : synth_content_range(out->rangeSpec, out->body.size());
    } else {
      out->status = 200;
    }
  }
  if (out->hwnd && PostMessageW(out->hwnd, kByAzenWmStreamResponse, 0, reinterpret_cast<LPARAM>(out))) {
    return;  // финализация придёт в ByAzenAudioWndProc
  }
  // Окно уже закрыто — освобождаем всё здесь же, без COM-вызовов WebResourceRequested
  if (out->env) out->env->Release();
  if (out->args) out->args->Release();
  if (out->deferral) out->deferral->Release();
  delete out;
}

// Хук главного окна: принимает завершённые загрузки (UI-поток)
static LRESULT CALLBACK ByAzenAudioWndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == kByAzenWmStreamResponse) {
    finalize_stream_outcome(reinterpret_cast<StreamOutcome *>(lp));
    return 0;
  }
  if (s_byazenOrigWndProc) return CallWindowProcW(s_byazenOrigWndProc, hwnd, msg, wp, lp);
  return DefWindowProcW(hwnd, msg, wp, lp);
}

// base64url → исходная строка (для /stream/ ссылок). Принимает и стандартный алфавит.
static std::string decode_base64url(const std::wstring &input) {
  std::string text = webview::detail::narrow_string(input);
  static const std::array<int8_t, 256> lut = [] {
    std::array<int8_t, 256> t{};
    t.fill(-1);
    for (int i = 0; i < 26; i += 1) {
      t['A' + i] = static_cast<int8_t>(i);
      t['a' + i] = static_cast<int8_t>(26 + i);
    }
    for (int i = 0; i < 10; i += 1) t['0' + i] = static_cast<int8_t>(52 + i);
    t['+'] = 62;
    t['-'] = 62;
    t['/'] = 63;
    t['_'] = 63;
    return t;
  }();
  std::string out;
  out.reserve((text.size() * 3) / 4);
  int val = 0;
  int valb = -8;
  for (unsigned char c : text) {
    int d = lut[c];
    if (d == -1) continue;  // пропускаем '=' и посторонние символы
    val = (val << 6) + d;
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<char>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

// Потоковый аудио-мост: <audio src="https://byazen.app/stream/<base64url(url)>">
// Отдаёт MP3 байт-в-байт (200/206) скачиванием через WinHTTP с Referer зеркала Hitmo.
// HTML-ответы никогда не проксируются как аудио — вместо <audio> навечно на 0
// плеер получает 404 и штатно переключается на другой источник.
class AudioStreamHandler : public ICoreWebView2WebResourceRequestedEventHandler {
public:
  ULONG STDMETHODCALLTYPE AddRef() override { return ++m_refs; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --m_refs;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ByAzenAudioStreamHandler)) {
      *ppv = static_cast<ICoreWebView2WebResourceRequestedEventHandler *>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }

  HRESULT STDMETHODCALLTYPE Invoke(
      ICoreWebView2 * /*sender*/,
      ICoreWebView2WebResourceRequestedEventArgs *args) override {
    if (!args || !m_env) return S_OK;
    try {
    // Отвечаем ТОЛЬКО на запросы /stream/ — всё остальное отдаём InMemoryAppServer.
    // Контекст НЕ вызываем (см. request_uri_of). Если маркер не найден — просто выходим,
    // ничего не кладя в put_Response.
    const std::wstring uri = request_uri_of(args);
    const std::wstring marker = L"/stream/";
    size_t markerPos = uri.find(marker);
    if (markerPos == std::wstring::npos) return S_OK;
    std::string target = decode_base64url(uri.substr(markerPos + marker.size()));

    if (target.rfind("https://", 0) != 0) {
      std::vector<unsigned char> empty;
      stream_respond(m_env, args, 404, L"Not Found", "text/plain; charset=utf-8", empty, "");
      return S_OK;
    }

    // Referer зеркала Hitmo (или хоста самого CDN) — обязателен для /get/... ссылок
    std::string referer;
    size_t schemeEnd = target.find("://");
    size_t pathStart = target.find('/', schemeEnd == std::string::npos ? 0 : schemeEnd + 3);
    referer = (pathStart == std::string::npos ? target + "/" : target.substr(0, pathStart) + "/");

    // Пробрасываем Range, если плеер его прислал, но всегда ограничиваем 1 МБ:
    // <audio> (Chromium) при старте шлёт "bytes=0-" (открытый диапазон = весь файл).
    // Ограничение превращает запуск в настоящий streaming — UI-поток не блокируется на весь MP3.
    std::string rangeHeader;
    ICoreWebView2WebResourceRequest *requestForHeaders = nullptr;
    if (SUCCEEDED(args->get_Request(&requestForHeaders)) && requestForHeaders) {
      ICoreWebView2HttpRequestHeaders *headers = nullptr;
      if (SUCCEEDED(requestForHeaders->get_Headers(&headers)) && headers) {
        LPWSTR value = nullptr;
        if (SUCCEEDED(headers->GetHeader(L"Range", &value)) && value) {
          rangeHeader = webview::detail::narrow_string(value);
          CoTaskMemFree(value);
        }
        headers->Release();
      }
      requestForHeaders->Release();
    }

    const std::string effectiveRange = clamp_range_header(rangeHeader, 1024 * 1024);

    // Асинхронный путь: deferral + рабочий поток, окно никогда не «Не отвечает»
    ICoreWebView2Deferral *deferral = nullptr;
    if (SUCCEEDED(args->GetDeferral(&deferral)) && deferral) {
      StreamOutcome *out = new (std::nothrow) StreamOutcome();
      if (out) {
        out->env = m_env; m_env->AddRef();
        out->args = args; args->AddRef();
        out->deferral = deferral;
        out->hwnd = s_byazenHostHwnd;
        out->target = target;
        out->referer = referer;
        out->rangeSpec = effectiveRange;
        try {
          std::thread(fetch_stream_background, out).detach();
          return S_OK;
        } catch (...) {
          // Поток не стартовал — закрываем deferral и идём синхронно
          out->env->Release(); out->args->Release(); deferral->Complete(); deferral->Release(); delete out;
        }
      } else {
        deferral->Complete();
        deferral->Release();
      }
    }

    AudioFetchResult res = winhttp_fetch_audio(target, referer, effectiveRange);
    std::vector<unsigned char> body(res.body.begin(), res.body.end());
    if (!res.ok) {
      // Не отдаём HTML/пустышки: 404 → <audio> onError → плеер переключает источник
      stream_respond(m_env, args, 404, L"Not Found", "text/plain; charset=utf-8", std::vector<unsigned char>(), "");
      return S_OK;
    }

    if (res.status == 206) {
      std::string contentRange = res.contentRange;
      if (contentRange.empty()) {
        long long rs = 0, re = 0;
        if (parse_byte_range(effectiveRange, rs, re)) {
          re = rs + static_cast<long long>(body.size()) - 1;
          contentRange = "bytes " + std::to_string(rs) + "-" + std::to_string(re) + "/*";
        }
      }
      stream_respond(m_env, args, 206, L"Partial Content", "audio/mpeg", body, contentRange);
    } else {
      stream_respond(m_env, args, 200, L"OK", "audio/mpeg", body, "");
    }
    return S_OK;
    } catch (...) {
      return S_OK;
    }
  }

  explicit AudioStreamHandler(ICoreWebView2Environment *env) : m_env(env) {
    if (m_env) m_env->AddRef();
  }
  virtual ~AudioStreamHandler() {
    if (m_env) m_env->Release();
  }

private:
  ICoreWebView2Environment *m_env = nullptr;
  std::atomic<ULONG> m_refs{1};
};


// Базовый base64 для нативного аудио-моста (MP3 → base64 → blob URL в <audio>)
static const char kBase64Alphabet[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static std::string base64_encode(const unsigned char *data, size_t size) {
  std::string out;
  out.reserve(((size + 2) / 3) * 4);
  for (size_t i = 0; i < size; i += 3) {
    unsigned int octetA = data[i];
    unsigned int octetB = (i + 1 < size) ? data[i + 1] : 0;
    unsigned int octetC = (i + 2 < size) ? data[i + 2] : 0;
    unsigned int triple = (octetA << 16) | (octetB << 8) | octetC;
    out.push_back(kBase64Alphabet[(triple >> 18) & 0x3F]);
    out.push_back(kBase64Alphabet[(triple >> 12) & 0x3F]);
    out.push_back((i + 1 < size) ? kBase64Alphabet[(triple >> 6) & 0x3F] : '=');
    out.push_back((i + 2 < size) ? kBase64Alphabet[triple & 0x3F] : '=');
  }
  return out;
}

// Отдельная сессия для аудио: сырые байты (без gzip), длинный таймаут приёма
static std::string winhttp_download_binary(const std::string &urlStr, const std::string &refererStr) {
  std::wstring wurl = webview::detail::widen_string(urlStr);
  URL_COMPONENTS uc = {};
  uc.dwStructSize = sizeof(uc);
  wchar_t hostBuf[256] = {};
  wchar_t pathBuf[2048] = {};
  wchar_t extraBuf[4096] = {};
  uc.lpszHostName = hostBuf;
  uc.dwHostNameLength = 255;
  uc.lpszUrlPath = pathBuf;
  uc.dwUrlPathLength = 2047;
  uc.lpszExtraInfo = extraBuf;
  uc.dwExtraInfoLength = 4095;
  if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) return "";

  std::wstring fullPath = std::wstring(pathBuf) + std::wstring(extraBuf);
  if (fullPath.empty()) fullPath = L"/";

  HINTERNET session = get_audio_winhttp_session();
  if (!session) return "";

  HINTERNET connect = WinHttpConnect(session, hostBuf, uc.nPort, 0);
  if (!connect) return "";

  DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
  HINTERNET req = WinHttpOpenRequest(
      connect, L"GET", fullPath.c_str(), nullptr,
      WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!req) {
    WinHttpCloseHandle(connect);
    return "";
  }
  DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
  WinHttpSetOption(req, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy));

  std::wstring headers =
      L"Accept: audio/mpeg,audio/*;q=0.9,*/*;q=0.8\r\n"
      L"Accept-Encoding: identity\r\n"
      L"Accept-Language: ru-RU,ru;q=0.9,en-US;q=0.8\r\n";
  if (!refererStr.empty()) {
    headers += L"Referer: " + webview::detail::widen_string(refererStr) + L"\r\n";
  }

  std::string response;
  BOOL sent = WinHttpSendRequest(req, headers.c_str(), static_cast<DWORD>(-1L),
                                 WINHTTP_NO_REQUEST_DATA, 0, 0, 0);
  if (sent && WinHttpReceiveResponse(req, nullptr)) {
    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);
    if (statusCode >= 200 && statusCode < 400) {
      const size_t kMaxBytes = 24u * 1024u * 1024u;
      DWORD avail = 0;
      while (WinHttpQueryDataAvailable(req, &avail) && avail > 0 && response.size() < kMaxBytes) {
        size_t cur = response.size();
        response.resize(cur + avail);
        DWORD readBytes = 0;
        if (WinHttpReadData(req, &response[cur], avail, &readBytes)) {
          response.resize(cur + readBytes);
        } else {
          response.resize(cur);
          break;
        }
      }
    }
  }

  WinHttpCloseHandle(req);
  WinHttpCloseHandle(connect);
  return response;
}

static void apply_monochrome_window_chrome(HINSTANCE instance, HWND hwnd) {
  if (!hwnd) return;

  HICON bigIcon = static_cast<HICON>(LoadImageW(
      instance, MAKEINTRESOURCEW(IDI_BYAZEN_ICON), IMAGE_ICON,
      GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR));
  HICON smallIcon = static_cast<HICON>(LoadImageW(
      instance, MAKEINTRESOURCEW(IDI_BYAZEN_ICON), IMAGE_ICON,
      GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
  if (bigIcon) SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(bigIcon));
  if (smallIcon) SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(smallIcon));

  BOOL dark = TRUE;
  if (FAILED(DwmSetWindowAttribute(hwnd, 20 /*DWMWA_USE_IMMERSIVE_DARK_MODE*/, &dark, sizeof(dark)))) {
    DwmSetWindowAttribute(hwnd, 19, &dark, sizeof(dark));
  }
  COLORREF captionColor = RGB(5, 5, 5);
  COLORREF textColor = RGB(245, 245, 245);
  COLORREF borderColor = RGB(28, 28, 28);
  DwmSetWindowAttribute(hwnd, 35 /*DWMWA_CAPTION_COLOR*/, &captionColor, sizeof(captionColor));
  DwmSetWindowAttribute(hwnd, 36 /*DWMWA_TEXT_COLOR*/, &textColor, sizeof(textColor));
  DwmSetWindowAttribute(hwnd, 34 /*DWMWA_BORDER_COLOR*/, &borderColor, sizeof(borderColor));

  HBRUSH darkBrush = CreateSolidBrush(RGB(5, 5, 5));
  SetClassLongPtrW(hwnd, GCLP_HBRBACKGROUND, reinterpret_cast<LONG_PTR>(darkBrush));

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

static std::string escape_json_string(const std::string &in) {
  std::string out;
  out.reserve(in.size() + 16);
  out.push_back('"');
  for (unsigned char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  out.push_back('"');
  return out;
}

#ifndef WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
#define WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY 4
#endif
#ifndef WINHTTP_OPTION_DECOMPRESSION
#define WINHTTP_OPTION_DECOMPRESSION 118
#endif
#ifndef WINHTTP_OPTION_URL
#define WINHTTP_OPTION_URL 34
#endif
#ifndef WINHTTP_DECOMPRESSION_FLAG_GZIP
#define WINHTTP_DECOMPRESSION_FLAG_GZIP 0x00000001
#define WINHTTP_DECOMPRESSION_FLAG_DEFLATE 0x00000002
#endif

static HINTERNET get_shared_winhttp_session() {
  static HINTERNET s_session = []() {
    HINTERNET h = WinHttpOpen(
        L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!h) {
      h = WinHttpOpen(
          L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    }
    if (h) {
      DWORD decompressFlags = WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE;
      WinHttpSetOption(h, WINHTTP_OPTION_DECOMPRESSION, &decompressFlags, sizeof(decompressFlags));
      DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
      WinHttpSetOption(h, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy));
      WinHttpSetTimeouts(h, 1500, 1800, 2200, 2800);
    }
    return h;
  }();
  return s_session;
}

// Native WinHTTP client (bypasses browser CORS completely for full-length stream APIs!)
// refererStr: необязательный Referer (например, для промежуточных ссылок Hitmo /get/...)
// resolveOnly: выполнить только «лёгкий» запрос Range: bytes=0-0 и вернуть JSON
//              {"finalUrl":"https://...cdn/...mp3","status":206,"contentType":"audio/mpeg"}
//              — тело не скачивается, конечный URL берётся из WINHTTP_OPTION_URL.
static std::string winhttp_request(
    const std::string &methodStr,
    const std::string &urlStr,
    const std::string &bodyStr,
    const std::string &contentTypeStr,
    const std::string &refererStr = std::string(),
    bool resolveOnly = false) {
  std::wstring wurl = webview::detail::widen_string(urlStr);
  URL_COMPONENTS uc = {};
  uc.dwStructSize = sizeof(uc);
  wchar_t hostBuf[256] = {};
  wchar_t pathBuf[2048] = {};
  wchar_t extraBuf[4096] = {};
  uc.lpszHostName = hostBuf;
  uc.dwHostNameLength = 255;
  uc.lpszUrlPath = pathBuf;
  uc.dwUrlPathLength = 2047;
  uc.lpszExtraInfo = extraBuf;
  uc.dwExtraInfoLength = 4095;
  if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) return "";

  std::wstring fullPath = std::wstring(pathBuf) + std::wstring(extraBuf);
  if (fullPath.empty()) fullPath = L"/";

  HINTERNET session = get_shared_winhttp_session();
  if (!session) return "";

  HINTERNET connect = WinHttpConnect(session, hostBuf, uc.nPort, 0);
  if (!connect) {
    return "";
  }

  std::wstring wmethod = webview::detail::widen_string(methodStr.empty() ? "GET" : methodStr);
  DWORD flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
  HINTERNET req = WinHttpOpenRequest(
      connect, wmethod.c_str(), fullPath.c_str(), nullptr,
      WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
  if (!req) {
    WinHttpCloseHandle(connect);
    return "";
  }
  DWORD decompressFlags = WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE;
  DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
  WinHttpSetOption(req, WINHTTP_OPTION_DECOMPRESSION, &decompressFlags, sizeof(decompressFlags));
  WinHttpSetOption(req, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy));

  std::wstring headers =
      L"Accept: application/json, text/plain, */*\r\n"
      L"Accept-Encoding: gzip, deflate\r\n"
      L"Accept-Language: ru-RU,ru;q=0.9,en-US;q=0.8\r\n";
  if (!contentTypeStr.empty()) {
    headers += L"Content-Type: " + webview::detail::widen_string(contentTypeStr) + L"\r\n";
  }
  if (!refererStr.empty()) {
    headers += L"Referer: " + webview::detail::widen_string(refererStr) + L"\r\n";
  }
  if (resolveOnly) {
    headers += L"Range: bytes=0-0\r\n";
  }

  BOOL sent = WinHttpSendRequest(
      req, headers.c_str(), static_cast<DWORD>(-1L),
      bodyStr.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char *>(bodyStr.data()),
      static_cast<DWORD>(bodyStr.size()),
      static_cast<DWORD>(bodyStr.size()), 0);

  std::string response;
  if (sent && WinHttpReceiveResponse(req, nullptr)) {
    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    WinHttpQueryHeaders(
        req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
        WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);

    if (resolveOnly) {
      // Конечный URL после всех редиректов (CDN deliciousoranges / deliciouspeaches и т.д.)
      wchar_t finalUrlBuf[4096] = {};
      DWORD finalUrlSize = sizeof(finalUrlBuf);
      std::wstring wfinal;
      if (WinHttpQueryOption(req, WINHTTP_OPTION_URL, finalUrlBuf, &finalUrlSize)) {
        finalUrlBuf[(sizeof(finalUrlBuf) / sizeof(wchar_t)) - 1] = L'\0';
        size_t n = wcslen(finalUrlBuf);
        wfinal.assign(finalUrlBuf, n);
      }
      wchar_t ctBuf[256] = {};
      DWORD ctSize = sizeof(ctBuf);
      std::wstring wcontentType;
      if (WinHttpQueryHeaders(req, WINHTTP_QUERY_CONTENT_TYPE, WINHTTP_HEADER_NAME_BY_INDEX,
                              ctBuf, &ctSize, WINHTTP_NO_HEADER_INDEX)) {
        ctBuf[(sizeof(ctBuf) / sizeof(wchar_t)) - 1] = L'\0';
        size_t n = wcslen(ctBuf);
        wcontentType.assign(ctBuf, n);
      }
      std::string finalUrl = webview::detail::narrow_string(wfinal);
      std::string contentType = webview::detail::narrow_string(wcontentType);
      std::string info = std::string("{\"finalUrl\":") + escape_json_string(finalUrl) +
                         ",\"status\":" + std::to_string(statusCode) +
                         ",\"contentType\":" + escape_json_string(contentType) + "}";
      response = info;
    } else if (statusCode >= 200 && statusCode < 400) {
      DWORD avail = 0;
      while (WinHttpQueryDataAvailable(req, &avail) && avail > 0 && response.size() < 2 * 1024 * 1024) {
        size_t cur = response.size();
        response.resize(cur + avail);
        DWORD readBytes = 0;
        if (WinHttpReadData(req, &response[cur], avail, &readBytes)) {
          response.resize(cur + readBytes);
        } else {
          response.resize(cur);
          break;
        }
      }
    }
  }

  WinHttpCloseHandle(req);
  WinHttpCloseHandle(connect);
  return response;
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE, LPSTR, int) {
  // Разрешаем мгновенный автозапуск аудио (HTML5 Audio + скрытый YouTube Audio Engine) без повторных кликов!
  SetEnvironmentVariableW(
      L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
      L"--autoplay-policy=no-user-gesture-required --disable-features=PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies");

  try {
    webview::webview app(false, nullptr);
    app.set_title("ByAzen — MUSIC · MONO");
    app.set_size(1340, 860, WEBVIEW_HINT_NONE);
    app.set_size(920, 620, WEBVIEW_HINT_MIN);

    FullscreenController fullscreen;
    HWND hwnd = nullptr;
    auto wndRes = app.window();
    if (wndRes.ok()) {
      hwnd = static_cast<HWND>(wndRes.value());
      fullscreen.hwnd = hwnd;
      apply_monochrome_window_chrome(instance, hwnd);
      // Перехватываем wndproc, чтобы завершённые аудио-загрузки приходили на UI-поток
      s_byazenHostHwnd = hwnd;
      s_byazenOrigWndProc = reinterpret_cast<WNDPROC>(
          SetWindowLongPtrW(hwnd, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(ByAzenAudioWndProc)));
    }

    app.init("window.__BYAZEN_DESKTOP__ = true;");

    app.bind("byazenNativeAudio", [&app](const std::string &id, const std::string &req, void *) {
      std::thread([&app, id, req]() {
        std::string url = webview::detail::json_parse(req, "", 0);
        std::string referer = webview::detail::json_parse(req, "", 1);
        std::string bytes = url.empty() ? std::string() : winhttp_download_binary(url, referer);
        std::string b64 = bytes.empty()
                              ? std::string()
                              : base64_encode(reinterpret_cast<const unsigned char *>(bytes.data()), bytes.size());
        app.resolve(id, 0, escape_json_string(b64));
      }).detach();
    }, nullptr);

    app.bind(
        "byazenNativeHttp",
        [&app](const std::string &id, const std::string &req, void *) {
          std::thread([&app, id, req]() {
            std::string method = webview::detail::json_parse(req, "", 0);
            std::string url = webview::detail::json_parse(req, "", 1);
            std::string body = webview::detail::json_parse(req, "", 2);
            std::string ctype = webview::detail::json_parse(req, "", 3);
            std::string referer = webview::detail::json_parse(req, "", 4);
            std::string resolveMode = webview::detail::json_parse(req, "", 5);
            std::string out = winhttp_request(method, url, body, ctype, referer, resolveMode == "resolve");
            app.resolve(id, 0, escape_json_string(out));
          }).detach();
        },
        nullptr);

    app.bind("byazenToggleFullscreen", [&fullscreen](const std::string &) -> std::string {
      return fullscreen.toggle() ? "true" : "false";
    });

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
      bool ok = write_user_saved_file(fileBuf, bytes.data(), static_cast<DWORD>(bytes.size()));
      return ok ? "true" : "false";
    });

    bool servedFromMemory = false;
    auto ctrlRes = app.browser_controller();
    if (ctrlRes.ok() && ctrlRes.value()) {
      auto *controller = static_cast<ICoreWebView2Controller *>(ctrlRes.value());

      EventRegistrationToken accelToken = {};
      auto *accelHandler = new AcceleratorKeyHandler(&fullscreen);
      controller->add_AcceleratorKeyPressed(accelHandler, &accelToken);
      accelHandler->Release();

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
        ICoreWebView2Settings *settings = nullptr;
        if (SUCCEEDED(wv->get_Settings(&settings)) && settings) {
          settings->put_AreDefaultContextMenusEnabled(TRUE);
          settings->put_IsZoomControlEnabled(FALSE);
          settings->Release();
        }

        EventRegistrationToken fsToken = {};
        auto *fsHandler = new HtmlFullScreenHandler(&fullscreen);
        wv->add_ContainsFullScreenElementChanged(fsHandler, &fsToken);
        fsHandler->Release();

        EventRegistrationToken nwToken = {};
        auto *nwHandler = new ExternalLinkHandler();
        wv->add_NewWindowRequested(nwHandler, &nwToken);
        nwHandler->Release();

        IByAzenWebView2_2 *wv2 = nullptr;
        if (SUCCEEDED(wv->QueryInterface(
                IID_ByAzenWebView2_2, reinterpret_cast<void **>(&wv2))) &&
            wv2) {
          ICoreWebView2Environment *env = nullptr;
          if (SUCCEEDED(wv2->get_Environment(&env)) && env) {
            // Точный фильтр документа: wildcard byazen.app/* совпадал бы и с /stream/*
            // (событие поднималось бы дважды — трек качался бы дважды)
            wv->AddWebResourceRequestedFilter(
                L"https://byazen.app/index.html", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT);
            wv->AddWebResourceRequestedFilter(
                L"https://byazen.app/stream/*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA);
            EventRegistrationToken wrToken = {};
            auto *memServer = new InMemoryAppServer(env);
            wv->add_WebResourceRequested(memServer, &wrToken);
            memServer->Release();
            EventRegistrationToken asToken = {};
            auto *audioStream = new AudioStreamHandler(env);
            wv->add_WebResourceRequested(audioStream, &asToken);
            audioStream->Release();
            env->Release();
            wv->Navigate(L"https://byazen.app/index.html");
            servedFromMemory = true;
          }
          wv2->Release();
        }
        wv->Release();
      }
    }

    if (!servedFromMemory) {
      app.set_html(std::string(kByAzenAppHtml, kByAzenAppHtmlLen));
    }

    app.run();
    return 0;
  } catch (...) {
    MessageBoxW(
        nullptr,
        L"Не найден компонент Microsoft Edge WebView2 Runtime (стандартный компонент Windows 10/11).\n"
        L"Установите WebView2 Runtime с официального сайта Microsoft или откройте портативный ByAzen.html.",
        L"ByAzen — MUSIC · MONO", MB_OK | MB_ICONINFORMATION);
    return 1;
  }
}
