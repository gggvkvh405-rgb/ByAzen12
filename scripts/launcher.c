#include <windows.h>
#include <stdio.h>

#define IDR_HTML 101

static int write_file_w(const wchar_t *path, const unsigned char *data, DWORD size) {
    HANDLE file = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS,
                              FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) return 0;
    DWORD written = 0;
    BOOL ok = WriteFile(file, data, size, &written, NULL);
    CloseHandle(file);
    return ok && written == size;
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE previous, LPSTR command_line, int show_code) {
    (void)previous;
    (void)command_line;
    (void)show_code;

    HRSRC resource = FindResourceA(instance, MAKEINTRESOURCEA(IDR_HTML), RT_RCDATA);
    if (!resource) {
        MessageBoxW(NULL, L"ByAzen: встроенный HTML-ресурс не найден.",
                    L"ByAzen", MB_OK | MB_ICONERROR);
        return 1;
    }

    HGLOBAL loaded = LoadResource(instance, resource);
    DWORD size = SizeofResource(instance, resource);
    const unsigned char *html = (const unsigned char *)LockResource(loaded);
    if (!loaded || !html || size == 0) {
        MessageBoxW(NULL, L"ByAzen: не удалось прочитать встроенный плеер.",
                    L"ByAzen", MB_OK | MB_ICONERROR);
        return 1;
    }

    wchar_t temp_w[MAX_PATH];
    DWORD temp_len_w = GetTempPathW(MAX_PATH, temp_w);
    if (temp_len_w == 0 || temp_len_w >= MAX_PATH) {
        MessageBoxW(NULL, L"ByAzen: не удалось определить папку %TEMP%.",
                    L"ByAzen", MB_OK | MB_ICONERROR);
        return 1;
    }

    wchar_t folder_w[MAX_PATH];
    _snwprintf(folder_w, MAX_PATH, L"%ls%lsByAzen",
               temp_w,
               (temp_w[temp_len_w - 1] == L'\\' || temp_w[temp_len_w - 1] == L'/') ? L"" : L"\\");
    CreateDirectoryW(folder_w, NULL);

    wchar_t html_path_w[MAX_PATH];
    _snwprintf(html_path_w, MAX_PATH, L"%ls\\ByAzen.html", folder_w);

    if (!write_file_w(html_path_w, html, size)) {
        MessageBoxW(NULL, L"ByAzen: не удалось распаковать плеер во временную папку.",
                    L"ByAzen", MB_OK | MB_ICONERROR);
        return 1;
    }

    char temp_a[MAX_PATH];
    char folder_a[MAX_PATH];
    char html_path_a[MAX_PATH];
    DWORD temp_len_a = GetTempPathA(MAX_PATH, temp_a);
    HINSTANCE opened = NULL;

    if (temp_len_a > 0 && temp_len_a < MAX_PATH) {
        snprintf(folder_a, sizeof(folder_a), "%s%sByAzen",
                 temp_a,
                 (temp_a[temp_len_a - 1] == '\\' || temp_a[temp_len_a - 1] == '/') ? "" : "\\");
        snprintf(html_path_a, sizeof(html_path_a), "%s\\ByAzen.html", folder_a);
        opened = ShellExecuteA(NULL, "open", html_path_a, NULL, folder_a, SW_SHOWNORMAL);
    }

    if ((INT_PTR)opened <= 32) {
        opened = ShellExecuteW(NULL, L"open", html_path_w, NULL, folder_w, SW_SHOWNORMAL);
    }

    if ((INT_PTR)opened <= 32) {
        MessageBoxW(NULL, L"ByAzen: HTML распакован, но браузер не открылся.\n"
                          L"Откройте файл вручную: %TEMP%\\ByAzen\\ByAzen.html",
                    L"ByAzen", MB_OK | MB_ICONWARNING);
        return 1;
    }
    return 0;
}
