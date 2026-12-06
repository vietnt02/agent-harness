#!/bin/sh
# Dựng Python dùng chung: Python do uv quản, venv theo uv.lock ở thư mục này, và hai lệnh
# python3, python trong ~/.local/bin gọi vào venv đó. Chạy lại bao nhiêu lần cũng ra cùng kết quả.
set -eu
dir=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
venv="${CLAUDE_PYTHON_VENV:-$HOME/.local/share/claude-python/.venv}"
bin="$HOME/.local/bin"
uv python install "$(cat "$dir/.python-version")"
UV_PROJECT_ENVIRONMENT="$venv" uv sync --frozen --project "$dir"
mkdir -p "$bin"
for name in python3 python; do
  # Wrapper thay vì symlink: Python chỉ nhận ra venv khi chạy từ chính bin/ của venv.
  printf '#!/bin/sh\nexec "%s/bin/python3" "$@"\n' "$venv" > "$bin/$name"
  chmod +x "$bin/$name"
done
