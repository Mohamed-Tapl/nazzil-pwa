# نزّل (Nazzil PWA) — تطبيق تنزيل الفيديوهات وقوائم التشغيل على Termux

تطبيق ويب تقدمي (PWA) بواجهة عربية مريحة للهاتف يعمل محلياً على أندرويد عبر **Termux** (أو Linux / macOS / Windows).

## المميزات
- **دعم الجودات حتى 4K (2160p)** ومئات المواقع (YouTube وغيرها) مع دمج الصوت والصورة تلقائياً عبر `ffmpeg` وخيار الصوت فقط (`MP3` / `M4A`).
- **تنزيل قوائم التشغيل كاملة بنظام 1×1 (فيديو واحد في المرة)** لتجنب الأخطاء، مع حفظ كل قائمة في مجلد مرقّم تلقائياً.
- **الترجمة (Subtitles):** اختيار أي لغة يوفرها الفيديو (أصلية أو تلقائية) بصيغة `SRT` أو `VTT` — كملف منفصل أو مدمجة داخل الفيديو أو تنزيل الترجمة فقط.
- **واجهة PWA قابلة للتثبيت على الشاشة الرئيسية** مع دعم المشاركة المباشرة من تطبيق يوتيوب (`share_target`).

## التثبيت السريع على Android Termux
1. ثبّت **Termux** من [F-Droid](https://f-droid.org/packages/com.termux/) أو GitHub Releases (تجنب نسخة Google Play القديمة).
2. داخل Termux، امنح صلاحية التخزين مرة واحدة:
   ```bash
   termux-setup-storage
   ```
3. الصق أمر التثبيت التالي:
   ```bash
   pkg install -y curl && curl -fsSL https://raw.githubusercontent.com/Mohamed-Tapl/nazzil-pwa/main/install.sh | bash
   ```
4. افتح **Google Chrome** على الرابط `http://127.0.0.1:8765` ثم من القائمة (⋮) اختر **تثبيت التطبيق / إضافة إلى الشاشة الرئيسية**.

## التشغيل لاحقاً
في أي وقت، افتح Termux واكتب كلمة واحدة فقط:
```bash
nazzil
```

## التحديث
```bash
cd ~/nazzil-pwa && git pull && pip install -U yt-dlp
```
