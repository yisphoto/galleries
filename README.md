# גלריות ללקוחות

אתר גלריות לצלמים. האתר יושב ב־GitHub Pages, והתמונות נשארות ב־Google Drive.

- `index.html`: הגלריה שהלקוח רואה (`.../?g=כתובת-הגלריה`)
- `admin.html`: ממשק הניהול שלך
- `config.js`: כאן מדביקים את כתובת ה־Web app מ־Google Apps Script

- `server/Code.gs`, `server/appsscript.json`: עותק של קוד השרת (בלי הסיסמה). השרת עצמו יושב ב־Google Apps Script, ומתעדכן מכאן בלחיצה על "עדכון שרת" בהגדרות.

## עדכון קוד השרת
אחרי כל שינוי ב־`Code.gs`: **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**.
ככה הכתובת נשארת אותה כתובת, ולא צריך לשנות את `config.js`.
