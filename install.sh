#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/Mohamed-Tapl/nazzil-pwa.git"
APP_DIR="${NAZZIL_APP_DIR:-$HOME/nazzil-pwa}"

echo "=================================================="
echo "  تثبيت تطبيق نزّل (Nazzil PWA) على Termux"
echo "=================================================="

IS_TERMUX=0
if [[ -n "${TERMUX_VERSION:-}" || "${PREFIX:-}" == /data/data/com.termux* || -d "/data/data/com.termux" ]]; then
  IS_TERMUX=1
fi

if [[ "$IS_TERMUX" -eq 1 ]]; then
  echo "[1/4] تحديث حزم Termux وتثبيت Python و FFmpeg و Git..."
  pkg update -y
  pkg upgrade -y -o Dpkg::Options::="--force-confnew"
  dpkg --configure -a || true
  pkg install -y python ffmpeg git
else
  echo "[1/4] التحقق من المتطلبات..."
  command -v python3 >/dev/null || { echo "يرجى تثبيت python3 أولاً"; exit 1; }
  command -v git >/dev/null || { echo "يرجى تثبيت git أولاً"; exit 1; }
  command -v ffmpeg >/dev/null || echo "تنبيه: ffmpeg غير مثبت (مطلوب لدمج 4K و 1080p والترجمة)."
fi

echo "[2/4] تثبيت وتحديث محرك yt-dlp..."
python3 -m pip install --upgrade pip >/dev/null 2>&1 || true
python3 -m pip install --upgrade yt-dlp

echo "[3/4] تحميل ملفات تطبيق نزّل إلى: $APP_DIR ..."
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" pull --ff-only
else
  rm -rf "$APP_DIR"
  git clone --depth=1 "$REPO_URL" "$APP_DIR"
fi
chmod +x "$APP_DIR/server.py"

echo "[4/4] إنشاء أمر التشغيل السريع (nazzil)..."
if [[ "$IS_TERMUX" -eq 1 && -n "${PREFIX:-}" && -d "$PREFIX/bin" ]]; then
  BIN_DIR="$PREFIX/bin"
else
  BIN_DIR="$HOME/.local/bin"
  mkdir -p "$BIN_DIR"
fi

cat > "$BIN_DIR/nazzil" <<EOF
#!/usr/bin/env bash
exec python3 "$APP_DIR/server.py" --open "\$@"
EOF
chmod +x "$BIN_DIR/nazzil"

echo ""
echo "=================================================="
echo "  تم التثبيت بنجاح!"
echo "  للتشغيل في أي وقت لاحقاً اكتب فقط:  nazzil"
echo "  افتح في متصفح Chrome على هاتفك:   http://127.0.0.1:8765"
echo "  ومن قائمة Chrome (⋮) اختر: تثبيت التطبيق / إضافة للشاشة الرئيسية"
echo "=================================================="

if [[ "$IS_TERMUX" -eq 1 && ! -d "$HOME/storage/downloads" ]]; then
  echo ""
  echo "ملاحظة: لحفظ الفيديوهات في مجلد Download بهاتفك، شغّل مرة واحدة:"
  echo "  termux-setup-storage"
fi

echo ""
echo "جاري تشغيل نزّل الآن..."
exec "$BIN_DIR/nazzil"
