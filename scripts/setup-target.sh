#!/usr/bin/env bash
set -euo pipefail

pypdf_url="https://github.com/py-pdf/pypdf"
old_commit="1aef6fbbf4f138e40e9b68e11089393ea5b64421"
target_dir="${TARGET_REPO_DIR:-work/pypdf-night}"
venv_dir="$HOME/pypdf-venv"
latest_venv_dir="$HOME/pypdf-latest-venv"

if [ ! -d "$target_dir/.git" ]; then
  git init --quiet --initial-branch=night "$target_dir"
fi

target_git=(git -C "$target_dir")

if ! "${target_git[@]}" cat-file -e "$old_commit^{commit}" 2>/dev/null; then
  "${target_git[@]}" fetch --quiet --no-tags "$pypdf_url" "$old_commit"
fi

if ! "${target_git[@]}" rev-parse --verify --quiet HEAD >/dev/null; then
  "${target_git[@]}" reset --quiet --hard "$old_commit"
  "${target_git[@]}" submodule --quiet update --init --depth 1
fi

if [ ! -x "$venv_dir/bin/python" ]; then
  python3 -m venv "$venv_dir"
fi

"$venv_dir/bin/pip" install --quiet --disable-pip-version-check \
  pytest pytest-socket pytest-timeout pytest-benchmark \
  cryptography Pillow fonttools pyyaml \
  --editable "$target_dir"

if [ ! -x "$latest_venv_dir/bin/python" ]; then
  python3 -m venv "$latest_venv_dir"
fi

"$latest_venv_dir/bin/pip" install --quiet --disable-pip-version-check --upgrade pytest pypdf Pillow

echo "target: $("${target_git[@]}" log -1 --format='%h %ad %s' --date=short)"
echo "security fixes in history: $("${target_git[@]}" log --oneline --grep='^SEC' | wc -l)"
echo "latest pypdf: $("$latest_venv_dir/bin/python" -c 'import pypdf; print(pypdf.__version__)')"
