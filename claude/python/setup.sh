#!/bin/sh
# Dựng Python dùng chung: Python do uv quản, venv theo uv.lock ở thư mục này, và hai lệnh
# python3, python gọi vào venv đó. Chạy lại bao nhiêu lần cũng ra cùng kết quả.
# macOS/Linux: wrapper trong ~/.local/bin. Windows (chạy trong Git Bash): venv\Scripts có thêm
# python3.exe và đứng đầu PATH user, trước Python cài cho riêng user và lối tắt Microsoft Store
# (WindowsApps; Python cài cho mọi user ở PATH hệ thống vẫn đứng trước); mở lại Orca, Claude và terminal
# để PATH mới có hiệu lực. Cuối cùng kiểm venv import được các package, và cài poppler (cho skill pdf)
# khi máy chưa có.
set -eu
dir=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
venv="${CLAUDE_PYTHON_VENV:-$HOME/.local/share/claude-python/.venv}"
uv python install "$(cat "$dir/.python-version")"
UV_PROJECT_ENVIRONMENT="$venv" uv sync --frozen --project "$dir"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    scripts="$venv/Scripts"
    # Bản chép, không symlink: launcher của venv tìm pyvenv.cfg theo đường nó được gọi.
    cp -f "$scripts/python.exe" "$scripts/python3.exe"
    # Đưa venv\Scripts lên đầu PATH user (bỏ bản ở chỗ khác), giữ nguyên %BIẾN% và kiểu của giá trị
    # registry, rồi báo cho Windows để app mở sau đó thấy PATH mới. In PATH cũ khi đổi: gỡ là đặt lại nó.
    CLAUDE_PY_SCRIPTS=$(cygpath -w "$scripts") powershell.exe -NoProfile -Command '
      $ErrorActionPreference = "Stop"
      $want = $env:CLAUDE_PY_SCRIPTS
      $key = Get-Item "HKCU:\Environment"
      $old = [string]$key.GetValue("Path", "", "DoNotExpandEnvironmentNames")
      $kind = if ($old) { $key.GetValueKind("Path") } else { "ExpandString" }
      $rest = @($old -split ";" | Where-Object { $_ -and ($_.TrimEnd("\") -ne $want.TrimEnd("\")) })
      $new = (@($want) + $rest) -join ";"
      if ($new -ne $old) {
        Write-Output "old user PATH (to undo, set it back): $old"
        New-ItemProperty -Path "HKCU:\Environment" -Name Path -Value $new -PropertyType $kind -Force | Out-Null
        Add-Type -Namespace Win32 -Name Env -MemberDefinition "[DllImport(""user32.dll"", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.UIntPtr w, string l, uint f, uint t, out System.UIntPtr r);"
        $r = [UIntPtr]::Zero
        [Win32.Env]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$r) | Out-Null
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

# Kiểm: venv import được mọi package của pyproject.toml (cùng danh sách, theo tên import).
py="$venv/bin/python3"
[ -x "$py" ] || py="$venv/Scripts/python.exe"
"$py" -c 'import sys, boto3, defusedxml, lxml, openpyxl, pdf2image, pdfplumber, PIL, pypdf, dotenv, pptx, yaml; print("claude-python OK:", sys.prefix)'

# Poppler: pdf2image (skill pdf) gọi pdftoppm, pdfinfo của nó. Thiếu thì cài bằng trình quản lý gói của máy.
# Bước này chỉ báo: cài lỗi (mất mạng, winget hay brew hỏng) không làm hỏng phần Python đã dựng ở trên.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    # winget đưa thư mục bin của gói vào PATH user; shell đang chạy chưa thấy nó, nên tìm cả trong thư mục gói.
    found=""
    [ -n "${LOCALAPPDATA:-}" ] && found=$(ls "$(cygpath -u "$LOCALAPPDATA")"/Microsoft/WinGet/Packages/oschwartz10612.Poppler_*/poppler-*/Library/bin/pdftoppm.exe 2>/dev/null | head -1 || true)
    if command -v pdftoppm >/dev/null 2>&1; then
      echo "poppler OK"
    elif [ -n "$found" ]; then
      echo "poppler OK (đã cài; terminal mở sau lần cài mới có pdftoppm trên PATH)"
    elif command -v winget >/dev/null 2>&1; then
      # Gói cần Microsoft VC++ runtime: máy chưa có thì Windows có thể hỏi quyền admin (UAC) một lần.
      if winget install --id oschwartz10612.Poppler -e --scope user --accept-package-agreements --accept-source-agreements --disable-interactivity; then
        echo "poppler OK (vừa cài; mở lại terminal để có pdftoppm trên PATH)"
      else
        echo "poppler: winget cài lỗi (exit $?); chạy lại tay 'winget install --id oschwartz10612.Poppler -e --scope user'" >&2
      fi
    else
      echo "poppler thiếu: cài bằng 'winget install --id oschwartz10612.Poppler -e --scope user' rồi mở lại terminal" >&2
    fi
    ;;
  Darwin)
    if command -v pdftoppm >/dev/null 2>&1; then echo "poppler OK"
    elif command -v brew >/dev/null 2>&1; then
      if brew install poppler; then echo "poppler OK (vừa cài)"
      else echo "poppler: brew cài lỗi (exit $?); chạy lại tay 'brew install poppler'" >&2
      fi
    else echo "poppler thiếu: cài Homebrew rồi 'brew install poppler'" >&2
    fi
    ;;
  *)
    if command -v pdftoppm >/dev/null 2>&1; then echo "poppler OK"
    else echo "poppler thiếu: cài gói poppler-utils của bản phân phối (vd 'sudo apt install poppler-utils')" >&2
    fi
    ;;
esac
