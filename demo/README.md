# חנות הבדיקות העצמאית של You POS HYP

החנות פועלת בחשבון konimbo wp באזור אירלנד. [פתיחת המופע ב־EC2](https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#InstanceDetails:instanceId=i-0ee4a62bb4716adae). השם ב־CloudFormation הוא `you-pos-hyp-medusa-demo`. מאמתים חשבון 536697227155 לפני כל פעולה. שירות ה־Lambda הקודם נשאר בתצורה סינתטית נפרדת.

אם המופע עצור בוחרים Start instance. לאחר האתחול השירותים עולים אוטומטית. הכיבוי מתוזמן לארבע שעות מהפעלת השרת, גם בשימוש פעיל. אפשר לבצע Stop מוקדם יותר. הדיסק נשמר וממשיך לעלות כסף גם בעצירה. מחיקת ה־stack או Terminate יגרמו לאובדן הנתונים. אין צורך להקים עותק נוסף.

## בדיקת הקופות

נכנסים דרך Connect ואז Session Manager עם משתמש ארגוני מורשה. אין כתובת פתוחה באינטרנט. מריצים בשרת הדמו בלבד.

```sh
systemctl is-active postgresql pos-medusa pos-lanes pos-stop.timer
systemctl list-timers pos-stop.timer
sudo -u posdemo bash -ec 'cd /opt/pos/store && /opt/pos-node/bin/node --no-warnings --experimental-strip-types ../demo/verify.mjs'
sudo -u posdemo bash -ec 'cd /opt/pos/store && /opt/pos-node/bin/node --no-warnings --experimental-strip-types ../demo/race.mjs'
```

* נתוני הדגמה בלבד בשקלים. ב־PostgreSQL יש 60 מוצרים, 100 לקוחות מדומים, 60 רמות מלאי לכל אחד משלושה סניפים וטיוטה של 1,000 ₪ בכל סניף. הקוד בודק את הקשר בין ערוץ מכירה למיקום מלאי. טעינה חוזרת שומרת על מזהי הטיוטות.
* פלט תקין של verify כולל ok=true ושלוש שורות תוצאות. הקוד מפעיל את לקוח האימות של הקופה מול שער נפרד לכל סניף. נבדקים סכום תקין, שינוי אגורה, מפתח של עמדה אחרת וטיוטה מסניף אחר.
* race מפעיל שני שערים זמניים עם מפתחות שונים ויומן SQLite משותף ונפרד לכל בדיקה. רק בקשה אחת מתקבלת. לאחר סגירה ופתיחה של השערים אותו ניסיון מזוהה והמתחרה נחסם. היומן הזמני מנוקה. הבדיקה אינה מאשרת עסקה ואינה משנה מלאי.
* Medusa 2.25.2 מאזינה מקומית בפורט 9000 והעמדות בפורטים 8787 עד 8789 לפי הסדר צפון, מרכז ודרום. מכשיר פיזי לא יכול לגשת אליהם ישירות. הממשק הניהולי כבוי. חיבור מכשירים מחייב מסלול פרטי עם הזדהות והצפנה. אין לפתוח את הפורטים החוצה.
* המפתח הניהולי מקנה הרשאות נרחבות בחנות הדמו ונשאר בקובץ מקומי פרטי. מתאם הקופות מוגבל לקריאת טיוטות ומיקומי מלאי. אין להעתיק מפתחות, קובצי סביבה, הסודות או היומנים למכשיר או לריפו. [פרטי ספקים בסביבת הבדיקות](../AWS-STAGING.md) נשמרים בנפרד. אין להשתמש בחשבונות או בנתוני לקוחות.

## שחזור לצורכי פיתוח

מייצרים תבנית בפקודה `node demo/build-stack.mjs > /tmp/pos-demo.json`. הסקריפט bootstrap.sh הוא קלט לתבנית, והוא מיועד רק לאתחול מכונה ריקה. אין להריץ אותו שוב על המופע הקיים. השירות משתמש ב־PostgreSQL מקומי, בדיסק מוצפן ובמנגנוני אירועים ונעילה בזיכרון. זו סביבת פיתוח חד־שרתית ללא זמינות גבוהה או גיבוי חיצוני.

לפני התקנה מוודאים שקיים הסמן `/opt/pos/dependencies-ready`. אם הורדת תלויות נכשלה, בודקים את install.log, מתקנים את בעיית ההורדה ומפעילים מחדש רק את שלב npm install כמשתמש posdemo בתיקיית store. יוצרים את הסמן רק אחרי הצלחה.

מכינים חבילה מרשימה מפורשת בשורש הריפו, מאמתים SHA-256 ומעבירים בתהליך פריסה פרטי דרך Systems Manager. מחלצים אל `/opt/pos` תוך שמירת מבנה התיקיות. מריצים `bash /opt/pos/demo/install.sh` כמנהל בזמן שהעמדות אינן בשימוש. הסקריפט מעדכן סכימה, טוען דמו, מתקין שירותים ומריץ אימות. מריצים את בדיקת התחרות בנפרד. בדיקת TypeScript של Medusa מתבצעת בנפרד בתיקיית store עם `node_modules/.bin/tsc --noEmit`.

```bash
tar czf /tmp/pos-demo.tgz demo/{medusa-config.ts,tsconfig.json,seed.ts,catalog.ts,drafts.ts,verify.mjs,store-reader.mjs,lanes.mjs,race.mjs,install.sh} server/{medusa,gateway}.mjs scripts/hyp/persistentLedger.mjs utils/payment/{pilotLedger,stagingClient}.ts
sha256sum /tmp/pos-demo.tgz
```
