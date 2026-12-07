#!/bin/sh
# Dựng Python dùng chung: Python do uv quản, venv theo uv.lock ở thư mục này, và hai lệnh
# python3, python gọi vào venv đó. Chạy lại bao nhiêu lần cũng ra cùng kết quả. Tuỳ chọn: dành cho máy chưa
# có Python dùng được. Máy đã có (python3 hay python) thì script hỏi trước khi thay python3, python (mặc định
# không thay, và không thay khi không có người trả lời); `--take-over` thay luôn không hỏi. Venv luôn được dựng.
# macOS/Linux: wrapper trong ~/.local/bin. Windows (chạy trong Git Bash): venv\Scripts có thêm
# python3.exe và đứng đầu PATH user, trước Python cài cho riêng user và lối tắt Microsoft Store
# (WindowsApps; Python cài cho mọi user ở PATH hệ thống vẫn đứng trước); mở lại Orca, Claude và terminal
# để PATH mới có hiệu lực. Cuối cùng kiểm venv chạy được.
# Test trên Windows: CLAUDE_PYTHON_PATH_KEY đổi khoá registry thay vì HKCU:\Environment (tạo nếu chưa có, không broadcast).
set -eu
take_over=""
for a in "$@"; do
  case "$a" in
    --take-over) take_over=yes ;;
    *) echo "setup.sh: không biết tuỳ chọn '$a' (chỉ có --take-over)" >&2; exit 2 ;;
  esac
done
dir=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
venv="${CLAUDE_PYTHON_VENV:-$HOME/.local/share/claude-python/.venv}"
# Đường dẫn tuyệt đối: PATH, wrapper và phép so ở dưới đều cần nó.
case "$venv" in /*|[A-Za-z]:*) ;; *) venv="$PWD/$venv" ;; esac
uv python install "$(cat "$dir/.python-version")"
UV_PROJECT_ENVIRONMENT="$venv" uv sync --frozen --inexact --project "$dir"

# Python đang có của máy: `python3` hay `python` nào chạy được (exit 0) mà không phải chính venv này thì hỏi
# trước khi thay. Lối tắt Microsoft Store (in "Python was not found", exit khác 0) không tính. Python cài từ
# python.org trên Windows chỉ có `python`, nên dò cả hai. Dò với UTF-8 (đường dẫn có dấu) và tối đa 10 s.
# Hai đường dẫn so được với nhau: Windows bỏ phân biệt hoa thường và dấu \ cuối; nơi khác theo đường thật.
norm() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) cygpath -w "$1" | tr 'A-Z' 'a-z' | sed 's/[\\]*$//' ;;
    *) (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1" ;;
  esac
}
# GNU timeout only: Windows' own timeout.exe (System32 first on PATH) is another program, and would make every
# probe fail, so the script would take over without asking. macOS has none: no limit there.
limit=""
timeout --version >/dev/null 2>&1 && limit="timeout 10"
others=""
for cmd in python3 python; do
  command -v "$cmd" >/dev/null 2>&1 || continue
  rc=0
  # shellcheck disable=SC2086
  out=$(PYTHONIOENCODING=utf-8 $limit "$cmd" -c 'import sys; print(sys.prefix); print(sys.executable, sys.version.split()[0])' 2>/dev/null) || rc=$?
  # Treo quá 10 s: có một Python ở đó, chỉ không trả lời; như mọi Python khác, hỏi trước khi thay.
  if [ "$rc" = 124 ]; then others="$others
  $cmd: $(command -v "$cmd") (không trả lời trong 10 s)"; continue; fi
  [ "$rc" = 0 ] || continue
  prefix=$(printf '%s\n' "$out" | tail -n 2 | sed -n 1p)
  [ -n "$prefix" ] && [ "$(norm "$prefix")" = "$(norm "$venv")" ] && continue
  others="$others
  $cmd: $(printf '%s\n' "$out" | tail -n 1)"
done
if [ -n "$others" ] && [ -z "$take_over" ]; then
  echo "Máy đã có Python:$others"
  if [ -t 0 ]; then
    printf 'Thay python3, python bằng venv chung %s? [y/N] ' "$venv"
    read -r answer || answer=""
    case "$answer" in y|Y|yes|có|co) take_over=yes ;; esac
  fi
fi
[ -z "$others" ] && take_over=yes

if [ "$take_over" != yes ]; then
  echo "Giữ Python đang có. Venv chung vẫn ở $venv; muốn thay sau: sh '$dir/setup.sh' --take-over"
else
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    scripts="$venv/Scripts"
    # Bản chép, không symlink: launcher của venv tìm pyvenv.cfg theo đường nó được gọi.
    cp -f "$scripts/python.exe" "$scripts/python3.exe"
    # Đưa venv\Scripts lên đầu PATH user (bỏ bản ở chỗ khác), giữ nguyên %BIẾN% và kiểu của giá trị
    # registry, rồi báo cho Windows để app mở sau đó thấy PATH mới. In PATH cũ khi đổi: gỡ là đặt lại nó.
    # Khi CLAUDE_PYTHON_PATH_KEY khác HKCU:\Environment (dùng cho test): tạo khoá nếu chưa có, không broadcast.
    path_key="${CLAUDE_PYTHON_PATH_KEY:-}"
    [ -n "$path_key" ] || path_key='HKCU:\Environment'
    CLAUDE_PY_SCRIPTS=$(cygpath -w "$scripts") CLAUDE_PY_PATH_KEY="$path_key" powershell.exe -NoProfile -Command '
      $ErrorActionPreference = "Stop"
      $want = $env:CLAUDE_PY_SCRIPTS
      $defaultKey = "HKCU:\Environment"
      $keyPath = if ($env:CLAUDE_PY_PATH_KEY) { $env:CLAUDE_PY_PATH_KEY } else { $defaultKey }
      $isDefault = $keyPath.TrimEnd("\").Equals($defaultKey, [System.StringComparison]::OrdinalIgnoreCase)
      if (-not $isDefault -and -not (Test-Path -LiteralPath $keyPath)) {
        New-Item -Path $keyPath -Force | Out-Null
      }
      $key = Get-Item -LiteralPath $keyPath
      $old = [string]$key.GetValue("Path", "", "DoNotExpandEnvironmentNames")
      $kind = if ($old) { $key.GetValueKind("Path") } else { "ExpandString" }
      $rest = @($old -split ";" | Where-Object { $_ -and ($_.TrimEnd("\") -ne $want.TrimEnd("\")) })
      $new = (@($want) + $rest) -join ";"
      if ($new -ne $old) {
        Write-Output "old user PATH (to undo, set it back): $old"
        New-ItemProperty -LiteralPath $keyPath -Name Path -Value $new -PropertyType $kind -Force | Out-Null
        if ($isDefault) {
          Add-Type -Namespace Win32 -Name Env -MemberDefinition "[DllImport(""user32.dll"", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.UIntPtr w, string l, uint f, uint t, out System.UIntPtr r);"
          $r = [UIntPtr]::Zero
          [Win32.Env]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$r) | Out-Null
        }
      }'
    ;;
  *)
    bin="$HOME/.local/bin"
    mkdir -p "$bin"
    for name in python3 python; do
      # Wrapper thay vì symlink: Python chỉ nhận ra venv khi chạy từ chính bin/ của venv.
      printf '#!/bin/sh\nexec "%s/bin/python3" "$@"\n' "$venv" > "$bin/$name"
      chmod +x "$bin/$name"
    done
    ;;
esac
fi

# Kiểm: venv chạy được.
py="$venv/bin/python3"
[ -x "$py" ] || py="$venv/Scripts/python.exe"
"$py" -c 'import sys; print("claude-python OK:", sys.prefix)'
