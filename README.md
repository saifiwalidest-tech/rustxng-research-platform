# RustXNG Studio — منصة البحث الاحترافي والاستخلاص

منصة بحث مجمّع واستخلاص محتوى وبحث عميق مستوحاة من قدرات [RustXNG](https://github.com/RustXNG/RustXNG)، وتدعم وضعين متكاملين:
- **المحرك المدمج الحي (`Builtin`)**: يبحث مباشرة في مصادر مفتوحة بدون مفاتيح API (`Wikipedia`، `OpenAlex`، `arXiv`، `GitHub`، `HackerNews`) مع استخراج الصفحات بصيغة Markdown وحماية SSRF.
- **خادم RustXNG (`RustXNG Server`)**: يتصل مباشرة بخادم `RustXNG` محلي أو بعيد (`/search`، `/scrape`، `/research` عبر SSE) مع تحول تلقائي (`auto`) عند عدم توفر الخادم.

## التشغيل محلياً

```bash
npm install
npm run build
npm start
```

ثم افتح `http://127.0.0.1:3001`.
