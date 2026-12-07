#!/bin/sh
# Dựng Python dùng chung: Python do uv quản, venv theo uv.lock ở thư mục này, và hai lệnh
# python3, python gọi vào venv đó. Chạy lại bao nhiêu lần cũng ra cùng kết quả. Tuỳ chọn: dành cho máy chưa
# có python3 dùng được. Máy đã có thì script hỏi trước khi thay python3, python (mặc định không thay, và không
# thay khi không có người trả lời); `--take-over` thay luôn không hỏi. Không thay thì venv vẫn được dựng.
# macOS/Linux: wrapper trong ~/.local/bin. Windows (chạy trong Git Bash): venv\Scripts có thêm
# python3.exe và đứng đầu PATH user, trước Python cài cho riêng user và lối tắt Microsoft Store
# (WindowsApps; Python cài cho mọi user ở PATH hệ thống vẫn đứng trước); mở lại Orca, Claude và terminal
# để PATH mới có hiệu lực. Cuối cùng kiểm venv import được các package.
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
uv python install "$(cat "$dir/.python-version")"
UV_PROJECT_ENVIRONMENT="$venv" uv sync --frozen --project "$dir"

# python3 đang có của máy: chạy được và không phải chính venv này thì hỏi trước khi thay. Lối tắt Microsoft
# Store (in "Python was not found") không chạy được nên không tính.
# Hai đường dẫn so được với nhau: Windows bỏ phân biệt hoa thường và dấu \ cuối; nơi khác theo đường thật.
norm() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) cygpath -w "$1" | tr 'A-Z' 'a-z' | sed 's/[\\]*$//' ;;
    *) (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1" ;;
  esac
}
current=$(python3 -c 'import sys; print(sys.prefix); print(sys.executable, sys.version.split()[0])' 2>/dev/null) || current=""
if [ -n "$current" ] && [ -z "$take_over" ]; then
  prefix=$(printf '%s\n' "$current" | sed -n 1p)
  if [ "$(norm "$prefix")" = "$(norm "$venv")" ]; then
    take_over=yes
  else
    echo "Máy đã có python3: $(printf '%s\n' "$current" | sed -n 2p)"
    if [ -t 0 ]; then
      printf 'Thay python3, python bằng venv chung %s? [y/N] ' "$venv"
      read -r answer || answer=""
      case "$answer" in y|Y|yes|có|co) take_over=yes ;; esac
    fi
  fi
fi
[ -z "$current" ] && take_over=yes

if [ "$take_over" != yes ]; then
  echo "Giữ python3 đang có. Venv chung vẫn ở $venv; muốn thay sau: sh setup.sh --take-over."
  echo "Script của skill thiếu package thì cài vào Python đang có (danh sách: $dir/pyproject.toml)."
else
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
fi

# Kiểm: venv import được mọi package của pyproject.toml (cùng danh sách, theo tên import).
py="$venv/bin/python3"
[ -x "$py" ] || py="$venv/Scripts/python.exe"
"$py" -c 'import sys, boto3, defusedxml, lxml, openpyxl, pdf2image, pdfplumber, PIL, pypdf, dotenv, pptx, yaml; print("claude-python OK:", sys.prefix)'
