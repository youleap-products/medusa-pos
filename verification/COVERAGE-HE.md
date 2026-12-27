# Youleap POS · מפת כיסוי

הקובץ נוצר מ־[coverage.json](coverage.json) ומראיות הריצה. לעדכון: `python3 verification/coverage_map.py <run>/evidence.json`.

קוד שנבדק: `f0962491e26532e43c6841983e645e78a0a44e60` · Ubuntu 24.04.5 LTS, ‏x86_64, ‏Node v24.24.0 · 2026-12-27 13:42 UTC · נתונים סינתטיים בלבד.

66 יכולות: 38 עברו במסלול ישיר, 13 נבדקו ברמת רכיב או מדידה בלבד, 11 עם פער מוכח, 0 נכשלו, 0 חסומות, 4 לא נבדקו.

**רמת הוכחה.** מסלול: בדיקה שמפעילה את היכולת עצמה דרך מסך, שרת או מנוע. רכיב: בדיקות של חלקי קוד בלבד, ואין בהן הוכחה שהמסלול עובד לקופאי. אף שורה אינה אישור ל־Windows, ל־Android, לציוד או לספק.


## קטלוג וסריקה

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| CAT-01 | **רשימת מוצרים וחיפוש**<br>מוצרים > חיפוש לפי שם<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: PLAN-P0, POS-FLOW-01<br>קוד: `app/(tabs)/products.tsx` | מוצר בערוץ ובמיקום מופיע עם מחיר נכון | passed_fixture | מסלול | `WEB-30`, browser-suite, [variant-lookup.test.ts](../utils/catalog/__tests__/variant-lookup.test.ts) | אלפי מוצרים במסך המקוון, ריבוי ערוצים | ערכת קטלוג סינתטית של אלפי מוצרים ב־Medusa הזמני |
| CAT-02 | **סריקה או הקלדת ברקוד**<br>סריקה > קוד > בחירת וריאנט > הוספה<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-07, POS-FLOW-01<br>קוד: `app/(tabs)/scan.tsx` | קוד מוכר מוסיף יחידה אחת לאחר אישור, קוד לא מוכר לא משנה סל | passed_fixture | מסלול | `WEB-02`, `WEB-03`, `ELEC-02`, browser-suite, [scan-cart.test.ts](../utils/catalog/__tests__/scan-cart.test.ts), [scanner-control.test.ts](../utils/catalog/__tests__/scanner-control.test.ts), [demo-hid.test.ts](../utils/catalog/__tests__/demo-hid.test.ts) | מצלמה, סורק פיזי, ברקוד דו־משמעי במסך | סורק USB ומצלמה בסביבת QA |
| CAT-03 | **פרטי מוצר ובחירת אפשרויות**<br>מוצרים > מוצר > מידה וצבע > הוספה<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-07, POS-FLOW-01<br>קוד: `app/product-details.tsx` | רק וריאנט יחיד ומלא נכנס לסל | passed_fixture | מסלול | `WEB-31`, [location-stock.test.ts](../utils/inventory/__tests__/location-stock.test.ts) | תמונות, מוצר עם יותר משתי אפשרויות | הרחבת מוצר הבדיקה |
| CAT-04 | **איתור מוצר לפי שם באופליין**<br>קופה מקומית > חיפוש<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-05<br>קוד: `desktop/offline/index.html` | כל מוצר בקטלוג המקומי ניתן לאיתור | gap_observed | מסלול | `OFF-05.3`, offline-engine | חיפוש מול כל הקטלוג | תיקון החיפוש במנוע |
| CAT-05 | **החלפת גרסת קטלוג בזמן סל**<br>סנכרון ברקע בזמן מכירה<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-05<br>קוד: `desktop/offline/engine.cjs` | הסל שומר מחיר, גרסה פגומה לא מחליפה גרסה תקינה | passed_fixture | מסלול | `OFF-05.1`, offline-engine, offline-sync | מקור קטלוג אמיתי | Medusa QA |
| CAT-06 | **ייבוא מוצר ממקור לתרגול**<br>מוצרים > מקור מוצרים > התחברות<br>תנאי: מצב fixture בלבד<br>דרישה: OFF-09, POS-OFF-09<br>קוד: `practice/gateway/catalog-bridge.cjs` | קריאה בלבד מהמקור, מכירה מקומית | passed_fixture | רכיב | practice, browser-suite, [migration-practice.test.ts](../utils/catalog/__tests__/migration-practice.test.ts) | מקור אמיתי. החיבור אסור לפי ההנחיה | אישור לסביבת Medusa QA |

## עובדים

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| EMP-A | **שיוך קופה לסניף ולמכשיר**<br>הפעלה ראשונה > שיוך<br>תנאי: התקנה חדשה<br>דרישה: PLAN-P0, POS-EMP-01<br>קוד: `desktop/offline/engine.cjs` | קופה לא משויכת לא מוכרת, נתוני עמדה אחרת נדחים | passed_fixture | מסלול | `EMP-01.1`, `ELEC-01`, encrypted-storage | קוד חד־פעמי מוגבל בזמן ובשימוש, מסך שיוך | מימוש שירות זהויות |
| EMP-B | **כניסת עובד עם PIN מול השרת**<br>כניסה > PIN<br>תנאי: קופה משויכת, רשת זמינה<br>דרישה: POS-05, PLAN-P0, POS-EMP-02<br>קוד: `demo/cashier-server.mjs`, `app/login.tsx` | רק עובד הסניף נכנס, חמש טעויות נועלות ל־30 שניות | passed_fixture | מסלול | `EMP-02.1`, `EMP-02.2`, `WEB-07`, `WEB-55`, identity | מסך PIN באפליקציה, עובדים אמיתיים בשירות זהויות | שירות זהויות ל־QA |
| EMP-C | **כניסת עובד באופליין**<br>הפעלה ללא רשת > כניסה<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-EMP-03<br>קוד: `desktop/offline/ipc.cjs`, `desktop/offline/index.html` | עובד מאושר מזדהה ב־PIN אישי, עובד לא מאושר נחסם | gap_observed | מסלול | `EMP-03.2`, `EMP-03.3`, offline-engine | PIN בקופה המקומית | הוספת PIN למסלול המקומי |
| EMP-D | **פקיעת הרשאה וחידושה**<br>מכירה מעבר לתוקף<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-EMP-03<br>קוד: `desktop/offline/engine.cjs` | מכירה חדשה נחסמת, ניסיון מוכן מושלם פעם אחת אחרי חידוש | passed_fixture | מסלול | `EMP-03.1`, offline-engine | הודעה וחידוש דרך המסך | מסלול Electron עם שרת הרשאות מדומה |
| EMP-E | **החלפת עובד**<br>סגירת משמרת > עובד חדש<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: POS-05, POS-EMP-04<br>קוד: `desktop/offline/engine.cjs` | אין החלפה באמצע משמרת, כל מכירה רשומה על העובד שלה | passed_fixture | מסלול | `EMP-04.2`, `WEB-50`, offline-engine | החלפת עובד מהירה עם PIN באפליקציה המקוונת | החלטת מוצר על מסך PIN |
| EMP-F | **ביטול הרשאה עם חזרת הרשת**<br>ביטול בשרת > חזרת רשת<br>תנאי: עובד עם משמרת פתוחה<br>דרישה: PLAN-P0, POS-EMP-04<br>קוד: `desktop/offline/sync.cjs` | הפעולה הבאה נחסמת | gap_observed | מסלול | `EMP-04.1`, offline-sync | חסימת מכירה אחרי ביטול | תיקון במנוע ובסנכרון |
| EMP-G | **אישור מנהל לפעולה חריגה**<br>הסרת כרטיס או תנועת מזומן > אישור<br>תנאי: קופאי מחובר, מנהל בסניף<br>דרישה: POS-11, POS-EMP-05<br>קוד: `components/lab/ManagerRemoval.tsx`, `demo/shift-ledger.mjs` | אישור לפעולה ולסכום אחד, ביומן שני השמות | passed_fixture | מסלול | `EMP-05.1`, `WEB-06`, identity, practice, [pilotShift.test.ts](../utils/shifts/__tests__/pilotShift.test.ts) | מנהל אמיתי עם זהות נפרדת. במסך ה־PIN לדמו מוצג | שירות זהויות ל־QA |
| EMP-H | **גישה מעובד או מסניף אחר**<br>פנייה ישירה ל־API<br>תנאי: משמרת פתוחה אצל עובד אחר<br>דרישה: POS-05, POS-EMP-02<br>קוד: `practice/medusa/src/api` | נדחה גם ללא מסך | passed_fixture | מסלול | `EMP-02.1`, `WEB-07`, `WEB-50`, identity, practice | כל הנתיבים. נבדקו משמרת, אישור מזומן ומסירה | סריקת הרשאות מלאה ב־Medusa QA |

## משמרת

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| SHF-01 | **פתיחת משמרת**<br>הגדרות > סכום פתיחה > אישור<br>תנאי: עובד מחובר, אין משמרת<br>דרישה: POS-06, POS-FLOW-02<br>קוד: `components/DemoShiftPanel.tsx`, `desktop/offline/index.html` | לחיצה כפולה פותחת משמרת אחת | passed_fixture | מסלול | `WEB-01`, `ELEC-02`, checkout-documents, [demo-shift.test.ts](../utils/shifts/__tests__/demo-shift.test.ts), [opening-balance.test.ts](../utils/shifts/__tests__/opening-balance.test.ts) | — | — |
| SHF-02 | **מכירה ללא משמרת פתוחה**<br>סל > תשלום<br>תנאי: משמרת סגורה<br>דרישה: POS-06, POS-FLOW-05<br>קוד: `app/(tabs)/cart.tsx` | אין מעבר לתשלום | passed_fixture | מסלול | `WEB-09`, practice | פנייה ישירה לשרת אחרי Z | בדיקת API מול המשמרת הסגורה |
| SHF-03 | **דוח X, ספירה וסגירת Z**<br>הגדרות > X > ספירה > סגירה<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-14, POS-FLOW-05<br>קוד: `components/DemoShiftPanel.tsx`, `demo/shift-ledger.mjs` | X תואם ליומן ולא סוגר, Z נרשם פעם אחת | passed_fixture | מסלול | `WEB-08`, `ELEC-05`, checkout-documents, [pilotShift.test.ts](../utils/shifts/__tests__/pilotShift.test.ts), [demo-history.test.ts](../utils/shifts/__tests__/demo-history.test.ts) | אירועים לא מסונכרנים בדוח, Z פיסקלי | החלטת מוצר על הדוח המרכזי |
| SHF-04 | **פער ספירה עם סיבה**<br>ספירה שונה > סיבה > רישום<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-14, POS-FLOW-05<br>קוד: `components/DemoShiftPanel.tsx`, `desktop/offline/index.html` | פער מוצג ונשמר עם סיבה | passed_fixture | מסלול | `WEB-64`, checkout-documents, [demo-shift.test.ts](../utils/shifts/__tests__/demo-shift.test.ts) | סיבת פער בקופה המקומית | שדה סיבה בקופה המקומית |
| SHF-05 | **הפקדה ומשיכת מזומן**<br>משמרת > תנועת מזומן > קוד מנהל<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-14, POS-11, POS-EMP-05<br>קוד: `components/pilot/RegisterShift.tsx`, `demo/shift-ledger.mjs` | נרשם פעם אחת עם אישור מנהל | passed_fixture | מסלול | `EMP-05.1`, checkout-documents, identity | המסך עצמו | בדיקת דפדפן מול קופת הדמו |

## סל

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| CRT-01 | **הוספה, כמות והסרה**<br>סל > שינוי כמות<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-07, POS-FLOW-02<br>קוד: `app/(tabs)/cart.tsx` | כמות וסכום תואמים לשרת | passed_fixture | מסלול | `WEB-03`, `ELEC-02`, `WEB-32`, browser-suite, checkout-documents, [scan-cart.test.ts](../utils/catalog/__tests__/scan-cart.test.ts) | לחיצות מהירות על פלוס, כמה מוצרים שונים בסל | שרת התרגול מוכר SKU אחד בהזמנה. נדרש Medusa QA |
| CRT-02 | **לקוח, מבצע והנחה**<br>תשלום > לקוח > קוד מבצע<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-08, POS-FLOW-02<br>קוד: `app/customer-lookup.tsx`, `app/checkout/[draftOrderId].tsx` | הסרת לקוח מסירה הטבה, אין כפל אסור | passed_fixture | מסלול | `WEB-63`, [source-price.test.ts](../utils/payment/__tests__/source-price.test.ts) | תשלום על פריט מוזל, מבצע אוטומטי, הנחה ידנית | שרת התרגול לא מוכר פריט מוזל. נדרש Medusa QA |
| CRT-03 | **שמירת סל אחרי קריסה**<br>סל > סגירה פתאומית > הפעלה<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-03<br>קוד: `desktop/offline/engine.cjs` | הסל והתשלום המוכן חוזרים | passed_fixture | מסלול | `ELEC-03`, `OFF-03.1`, offline-crash, offline-engine, encrypted-storage | ניתוק חשמל פיזי | מכשיר QA |
| CRT-04 | **סל מקיוסק, מאתר או מנייד**<br>קיוסק > מספר > קופה > תשלום<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-13, POS-18, POS-20, POS-FLOW-06<br>קוד: `components/lab/HandoffPanel.tsx`, `components/lab/SitePanel.tsx` | הפריטים נשמרים, תשלום אחד סוגר את כל הנתיבים | passed_fixture | מסלול | `WEB-40`, `WEB-41`, practice, [pilotMultiLane.test.ts](../utils/payment/__tests__/pilotMultiLane.test.ts) | סל מאתר (Site checkout), מכשיר נייד | מסלול Site checkout בדפדפן ומכשיר QA |
| CRT-05 | **טיוטה מסוכן מכירות**<br>סוכן > טיוטה > אישור קופאי<br>תנאי: הרשאת סוכן לסניף<br>דרישה: AGT-02, POS-AGT-02<br>קוד: `—` | הסוכן לא מבצע פעולה כספית | not_run | אין | — | לא נמצא מימוש | מימוש ואישור מפעיל |

## מס

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| TAX-01 | **מחיר, מס וסה״כ**<br>סל > סיכום<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-08, POS-FLOW-02<br>קוד: `components/SourcePrice.tsx` | סכום הקופה זהה לשרת, מס מוצג בנפרד | gap_observed | מסלול | `WEB-35`, browser-suite, [source-price.test.ts](../utils/payment/__tests__/source-price.test.ts), [tender-total.test.ts](../utils/payment/__tests__/tender-total.test.ts) | חישוב מע״מ בקופה, מחירים לפני מס, הקופה המקומית | תיקון WEB-35 והרצה חוזרת. מחירים לפני מס דורשים Medusa QA |

## תשלום

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| PAY-01 | **מזומן באופליין**<br>סריקה > מזומן > אישור<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-01<br>קוד: `desktop/offline/index.html` | מכירה אחת עם תשלום, מסמך, מלאי ואירוע סנכרון | passed_fixture | מסלול | `OFF-01.1`, `ELEC-02`, `ELEC-04`, offline-engine, desktop-shell | Windows, Android ומגירה | מכשירי QA |
| PAY-02 | **תשלום מפוצל**<br>מזומן + כרטיס > השלמה<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-03, POS-FLOW-02<br>קוד: `app/checkout/[draftOrderId].tsx` | הזמנה אחת, גבייה אחת, חלקים תואמים | passed_fixture | מסלול | `WEB-03`, browser-suite, checkout-documents, [checkout-journal.test.ts](../utils/payment/__tests__/checkout-journal.test.ts) | מסוף אמיתי | סביבת ספק מאושרת |
| PAY-03 | **אובדן תשובה אחרי גבייה**<br>תשלום > ניתוק > הזמנות > השלמה<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-01, POS-03, POS-OFF-04<br>קוד: `components/lab/DemoCapture.tsx` | אין חיוב שני, ההזמנה המקורית מושלמת | passed_fixture | מסלול | `WEB-21`, offline-crash, payment-services, [attempts.test.ts](../utils/payment/__tests__/attempts.test.ts), [order-completion.test.ts](../utils/payment/__tests__/order-completion.test.ts), [demo-capture.test.ts](../utils/payment/__tests__/demo-capture.test.ts) | בירור מול ספק אמיתי | סביבת ספק מאושרת |
| PAY-04 | **טעינה מחדש אחרי תשלום חלקי**<br>תשלום חלקי > טעינה מחדש<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-03, POS-OFF-03<br>קוד: `app/checkout/[draftOrderId].tsx`, `components/DemoReviewPanel.tsx` | המכירה ממשיכה עם התשלום שאושר | gap_observed | מסלול | `WEB-20`, `WEB-54`, [demo-review.test.ts](../utils/payment/__tests__/demo-review.test.ts) | המשך או ביטול מהמסך, גם אחרי התנתקות | תיקון WEB-20 ו־WEB-54 והרצה חוזרת |
| PAY-05 | **תשלום בכרטיס מול מסוף**<br>כרטיס > מסוף > אישור<br>תנאי: מסוף משויך<br>דרישה: POS-01, POS-02, POS-OFF-04<br>קוד: `utils/payment`, `server/hyp.mjs` | ניסיון אחד לכל מזהה, תוצאה לא ודאית חוסמת | passed_fixture | רכיב | payment-services, [CaspitAdapter.test.ts](../utils/payment/__tests__/CaspitAdapter.test.ts), [safety.test.ts](../utils/payment/__tests__/safety.test.ts), [terminal-setup.test.ts](../utils/payment/__tests__/terminal-setup.test.ts), [terminal-verification.test.ts](../utils/payment/__tests__/terminal-verification.test.ts) | מסוף, HYP ושב״א. אסור לפי ההנחיה | אישור ספק וסביבת sandbox |
| PAY-06 | **הסרת חלק תשלום**<br>תשלום > הסרה > מנהל<br>תנאי: חלק כרטיס רשום<br>דרישה: POS-04, POS-EMP-05<br>קוד: `components/lab/ManagerRemoval.tsx` | בכשל החלק נשאר, באישור יורד רק הוא | passed_fixture | מסלול | `WEB-06`, practice | ביטול במסוף אמיתי | סביבת ספק מאושרת |
| PAY-07 | **תצוגת טיפ**<br>הדגמת טיפ<br>תנאי: מצב הדגמה<br>דרישה: PLAN, POS-FLOW-02<br>קוד: `app/checkout/[draftOrderId].tsx` | אין יצירת חיוב | passed_fixture | רכיב | [tipPreview.test.ts](../utils/payment/tipPreview.test.ts) | המסך עצמו | החלטת מוצר אם הטיפ נכנס להיקף |

## מסמכים

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| DOC-01 | **מסמך מכירה ומספר יציב**<br>מכירה > מסמך<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-10, POS-OFF-02<br>קוד: `demo/register-documents.mjs`, `desktop/offline/engine.cjs` | מסמך אחד גם אחרי ניסיון חוזר | passed_fixture | מסלול | `WEB-03`, `ELEC-04`, `OFF-02.after`, checkout-documents | מסמך חשבונאי, מספור לפי דרישות מס | ספק מסמכים והחלטת מוצר |
| DOC-02 | **הדפסת העתק ושחזור**<br>אישור מכירה > הדפסה<br>תנאי: מדפסת מדומה מנותקת<br>דרישה: POS-10, POS-16, POS-HW-01<br>קוד: `components/lab/DemoPrinter.tsx` | כשל הדפסה לא משנה את המכירה, העתק אחד | passed_fixture | מסלול | `WEB-60`, windows-shell, [receipt-copy.test.ts](../utils/hardware/__tests__/receipt-copy.test.ts), [receipt-printer.test.ts](../utils/hardware/__tests__/receipt-printer.test.ts) | מדפסת פיזית, העתק אחרי מסירה | ציוד QA |

## ביטולים והחזרים

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| RFD-01 | **ביטול מכירה לפני מסירה**<br>הזמנה > ביטול > מנהל<br>תנאי: הזמנה שולמה, לא נמסרה<br>דרישה: POS-04, POS-FLOW-04<br>קוד: `demo/register-cancel.ts`, `components/pilot/MedusaCheckout.tsx` | תשלום מוחזר פעם אחת | passed_fixture | רכיב | checkout-documents, [order-void.test.ts](../utils/payment/__tests__/order-void.test.ts) | מסלול דפדפן. במסך ההזמנה מוצג שהביטול האוטומטי אינו זמין | הפעלת קופת demo כסביבת בדיקה |
| RFD-02 | **החזרה מלאה והחזר לאמצעי המקורי**<br>הזמנה > החזרה > קבלת מלאי > החזר<br>תנאי: הזמנה נמסרה<br>דרישה: POS-15, POS-04, POS-FLOW-04<br>קוד: `components/lab/DemoReturn.tsx`, `components/lab/DemoRefund.tsx` | מלאי חוזר פעם אחת, החזר עד הסכום המקורי | passed_fixture | מסלול | `WEB-05`, `WEB-61`, checkout-documents, [demo-return.test.ts](../utils/shifts/__tests__/demo-return.test.ts), [demo-refund.test.ts](../utils/shifts/__tests__/demo-refund.test.ts) | החזר לכרטיס אמיתי | סביבת ספק מאושרת |
| RFD-03 | **החזרה חלקית, פגומה ומסניף אחר**<br>הזמנה > כמות ומצב > מנהל<br>תנאי: הזמנה עם כמה יחידות<br>דרישה: POS-15, POS-FLOW-04<br>קוד: `demo/register-refund.mjs`, `components/pilot/RegisterReturn.tsx` | כמות ומצב נרשמים, אין החזרת יתר | passed_fixture | רכיב | checkout-documents | מסלול דפדפן, החזרה מסניף אחר | החלטת מדיניות והפעלת קופת demo |
| RFD-04 | **החלפת מוצר**<br>הזמנה > החלפה<br>תנאי: הזמנה נמסרה<br>דרישה: POS-15, POS-FLOW-04<br>קוד: `—` | קשר למקור נשמר | not_run | אין | — | לא נמצא מימוש | מימוש ההחלפה |
| RFD-05 | **ביטול והחזר באופליין**<br>קופה מקומית > החזר<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P1, POS-FLOW-04<br>קוד: `—` | מדיניות מוגדרת | not_run | אין | — | לא נמצא מימוש בקופה המקומית | החלטת מוצר |

## מלאי ואיסוף

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| STK-01 | **מלאי לפי מיקום**<br>מוצר > מלאי<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-09, POS-FLOW-01<br>קוד: `utils/inventory` | הכמות תואמת למיקום הקופה | gap_observed | מסלול | `WEB-31`, `WEB-33`, `WEB-34`, [location-stock.test.ts](../utils/inventory/__tests__/location-stock.test.ts) | חזרה לקופה פעילה אחרי תשלום שנדחה בגלל מלאי | תיקון WEB-34 והרצה חוזרת |
| STK-02 | **יחידה אחרונה בשתי קופות**<br>שתי קופות > אותו מוצר<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-05<br>קוד: `desktop/offline/engine.cjs` | רק הקופה עם ההקצאה מוכרת | passed_fixture | מסלול | `OFF-05.2`, offline-engine | הקצאה בפועל מ־Medusa | שירות הקצאות ב־Medusa QA |
| STK-03 | **מסירת הזמנה באיסוף**<br>הזמנות > הכנה > מסירה<br>תנאי: הזמנה שולמה<br>דרישה: POS-09, POS-FLOW-03<br>קוד: `components/lab/DemoDelivery.tsx`, `app/orders/[orderId].tsx` | מסירה ומלאי פעם אחת | passed_fixture | מסלול | `WEB-04`, checkout-documents, practice, [pickup.test.ts](../utils/fulfillment/__tests__/pickup.test.ts), [pickup-confirmation.test.ts](../utils/fulfillment/__tests__/pickup-confirmation.test.ts), [demo-delivery.test.ts](../utils/fulfillment/__tests__/demo-delivery.test.ts) | סריקת הזמנה באיסוף | מסלול סריקה |
| STK-04 | **סריקה עצמית ויציאה**<br>מספר > אימות תשלום > יציאה<br>תנאי: הזמנה מוכנה<br>דרישה: POS-19, POS-FLOW-06<br>קוד: `components/lab/HandoffPanel.tsx` | ללא תשלום אין יציאה, מסירה אחת | passed_fixture | מסלול | `WEB-42`, practice | מכשיר לקוח ושער פיזי | מכשיר QA |

## אופליין וסנכרון

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| SYN-01 | **תשובה אבודה בסנכרון**<br>מכירה > ניתוק > חזרה<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-02<br>קוד: `desktop/offline/sync.cjs` | הזמנה, תשלום ומסמך אחד, שתי יחידות | passed_fixture | מסלול | `OFF-02.before`, `OFF-02.after`, `OFF-02.local`, offline-sync, encrypted-storage | מקבל אמיתי ב־Medusa | נקודת קליטה ב־Medusa QA |
| SYN-02 | **קריסה סביב שמירה**<br>SIGKILL בכל פקודת SQL<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-OFF-03<br>קוד: `desktop/offline/engine.cjs` | אפס או מכירה אחת שלמה | passed_fixture | מסלול | `OFF-03.1`, `ELEC-03`, `ELEC-05`, offline-crash, encrypted-storage | ניתוק חשמל פיזי | מכשיר QA |
| SYN-03 | **10,000 אירועים ממתינים**<br>חזרת רשת אחרי ימים<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: OFF-07, POS-OFF-07<br>קוד: `desktop/offline/sync.cjs` | הקופה מגיבה, אירוע שגוי מבודד | passed_fixture | מסלול | `OFF-07.2`, offline-sync | SQLCipher וחומרת יעד | מכשיר QA |
| SYN-04 | **דיסק מלא**<br>מכירה כשהדיסק מלא<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: OFF-07, POS-OFF-07<br>קוד: `desktop/offline/engine.cjs` | אין רישום חלקי, המכירה חוזרת אחרי פינוי | passed_fixture | מסלול | `OFF-07.1`, offline-engine | הודעה לקופאי, Windows | מכשיר QA |
| SYN-05 | **שדרוג גרסה עם מסד קיים**<br>התקנת גרסה חדשה<br>תנאי: תור לא ריק<br>דרישה: OFF-07, POS-OFF-07<br>קוד: `desktop/offline/engine.cjs` | התור נשמר, מסד לא תואם נעצר לפני מכירה | gap_observed | מסלול | `OFF-07.3` | גרסת מבנה והסבה | מימוש גרסת מסד |
| SYN-06 | **שעון שגוי**<br>שעון קדימה > תיקון<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: OFF-01, POS-OFF-01<br>קוד: `desktop/offline/engine.cjs` | הקופה לא ננעלת לימים | gap_observed | מסלול | `OFF-01.2`, offline-engine | מסלול שחזור מאושר | החלטת מוצר ומימוש |
| SYN-07 | **פתיחת קופת Web ללא רשת**<br>חלון חדש ללא רשת<br>תנאי: קופה הופעלה קודם<br>דרישה: OFF-01, POS-OFF-01<br>קוד: `app/index.tsx` | הקופה נפתחת | gap_observed | מסלול | `WEB-00`, `WEB-53`, browser-cold-start | Service Worker או החלטה ש־Web מקוון בלבד, ושמירת כניסה בנפילת שרת קצרה | החלטת מוצר |
| SYN-08 | **הצפנת המסד המקומי**<br>העתקת קבצים למכשיר אחר<br>תנאי: מסד קיים<br>דרישה: OFF-06, POS-OFF-06<br>קוד: `desktop/offline/db.cjs` | אין נתונים קריאים, מפתח חסר נועל | passed_fixture | רכיב | encrypted-storage | DPAPI ב־Windows. אין binding נתמך ל־SQLCipher ב־Windows | binding ל־Windows ומכשיר QA |
| SYN-09 | **רישום המכירה המקומית ב־Medusa**<br>סנכרון > הזמנה ב־Medusa<br>תנאי: רשת חזרה<br>דרישה: OFF-09, POS-OFF-09<br>קוד: `desktop/offline/sync-fixture.cjs` | מחיר, תשלום ומלאי זהים | passed_fixture | רכיב | offline-sync | אין קליטה אמיתית ב־Medusa. המקבל הוא fixture | נקודת קליטה ב־Medusa QA |

## דוחות

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| RPT-01 | **היסטוריית משמרות**<br>הגדרות > דוחות סגורים<br>תנאי: משמרת סגורה<br>דרישה: POS-14, POS-17, POS-FLOW-05<br>קוד: `components/lab/DemoHistory.tsx` | הדוח השמור זהה לסגירה | passed_fixture | מסלול | `WEB-64`, checkout-documents, [demo-history.test.ts](../utils/shifts/__tests__/demo-history.test.ts) | היסטוריה של ימים רבים | נתוני משמרות סינתטיים |
| RPT-02 | **רשימת הזמנות וסינון**<br>הזמנות > סטטוס ותאריך<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-17, POS-FLOW-05<br>קוד: `app/(tabs)/orders.tsx` | הזמנה נמצאת לפי מספר, סטטוס ותאריך | passed_fixture | מסלול | `WEB-62` | סינון לפי תאריך, דפדוף בהרבה הזמנות | ערכת הזמנות סינתטית |

## הגדרות

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| SET-01 | **אשף הגדרה, ערוץ, אזור ומיקום**<br>כניסה ראשונה > אשף<br>תנאי: חשבון חדש<br>דרישה: PLAN-P0, POS-EMP-01<br>קוד: `app/setup-wizard.tsx`, `app/settings` | הקופה נשמרת עם ערוץ, אזור ומיקום | passed_fixture | מסלול | `WEB-51` | יצירת ערוץ, אזור או מיקום חדשים מהאשף | מסלול יצירה ב־Medusa הזמני |
| SET-02 | **מסוף ותחימת דמו**<br>הגדרות > מסוף<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-02, POS-OFF-04<br>קוד: `app/settings/terminal.tsx` | ספק חסר או mock לא מאושר בגרסת הפצה | passed_fixture | רכיב | [safety.test.ts](../utils/payment/__tests__/safety.test.ts), [terminal-setup.test.ts](../utils/payment/__tests__/terminal-setup.test.ts) | בניית הפצה בפועל | בניית release בסביבת QA |
| SET-03 | **התנתקות ואיפוס**<br>הגדרות > יציאה<br>תנאי: משמרת פתוחה, עובד מחובר<br>דרישה: POS-05, POS-EMP-04<br>קוד: `app/(tabs)/settings.tsx` | הטיוטה מתנתקת מהמשתמש הקודם | gap_observed | מסלול | `WEB-50`, `WEB-51`, `WEB-52` | סל פתוח בזמן התנתקות | תיקון WEB-52 והרצה חוזרת |

## ציוד

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| HW-01 | **מדפסת ומגירה**<br>הגדרות > ציוד > בדיקה<br>תנאי: ציוד מחובר<br>דרישה: POS-16, POS-HW-01<br>קוד: `app/settings/hardware.tsx` | פעימה אחת, אין הדפסה חוזרת אוטומטית | passed_fixture | רכיב | windows-shell, [cash-drawer.test.ts](../utils/hardware/__tests__/cash-drawer.test.ts), [diagnostic.test.ts](../utils/hardware/__tests__/diagnostic.test.ts), [receipt-printer.test.ts](../utils/hardware/__tests__/receipt-printer.test.ts) | ציוד פיזי | ציוד בסביבת QA |
| HW-02 | **סורק USB או Bluetooth**<br>סריקה מכל מסך<br>תנאי: סורק מחובר<br>דרישה: POS-16, POS-HW-01<br>קוד: `components/lab/DemoHid.web.tsx`, `desktop/offline/index.html` | קצב סורק לא מאבד ספרות | passed_fixture | רכיב | desktop-shell, [demo-hid.test.ts](../utils/catalog/__tests__/demo-hid.test.ts) | סורק פיזי. ב־ELEC-02 ההזנה הייתה מהמקלדת | ציוד בסביבת QA |

## פלטפורמות

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| PLT-01 | **Windows x64**<br>התקנה > הפעלה > מכירה<br>תנאי: מכשיר QA<br>דרישה: POS-12, POS-PLAT-01<br>קוד: `desktop`, `windows` | מסלול מלא | passed_fixture | רכיב | windows-shell, desktop-shell | מכשיר, מתקין וגרסה ארוזה | מכשיר Windows ל־QA ו־binding ל־SQLCipher |
| PLT-02 | **Android ARM64**<br>התקנה > הפעלה > מכירה<br>תנאי: מכשיר QA<br>דרישה: POS-12, POS-PLAT-01<br>קוד: `app` | מסלול מלא, כולל חזרה מרקע | not_run | אין | — | הכול | מכשיר Android ל־QA |
| PLT-03 | **Linux Electron**<br>הפעלה > מכירה > סגירה<br>תנאי: קופה משויכת, קטלוג מקומי, ללא רשת<br>דרישה: PLAN-P0, POS-PLAT-01<br>קוד: `desktop/offline/launch.cjs` | מסלול מלא ללא רשת | passed_fixture | מסלול | `ELEC-01`, `ELEC-02`, `ELEC-03`, `ELEC-04`, `ELEC-05` | sandbox של Chromium וגרסה ארוזה | ריצה מחוץ למרחב רשת מבודד |

## ביצועים

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| PRF-01 | **מנוע עם 100,000 וריאנטים**<br>מדידה<br>תנאי: קטלוג סינתטי<br>דרישה: OFF-08, POS-OFF-08<br>קוד: `desktop/offline/engine.cjs` | p95: חיפוש 20ms, הוספה 50ms, שמירה 100ms, פתיחה 5s | observed | רכיב | performance, performance-encrypted | חומרת יעד | מכשיר QA |
| PRF-02 | **ממשק והפעלה**<br>מדידה<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: OFF-08, POS-OFF-08<br>קוד: `desktop/offline`, `app` | הפעלה 5s, התאוששות 10s | observed | רכיב | electron, browser-performance | הפעלת מחשב קרה, גרסה ארוזה, קטלוג גדול במסך | מכשיר QA |

## ממשק

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| UI-01 | **עברית, מקלדת ונגישות**<br>כל המסכים<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: POS-12, POS-UI-01<br>קוד: `app`, `components` | עברית מימין לשמאל, תפקיד ושם לכל פקד | gap_observed | מסלול | `WEB-10` | קורא מסך, ניגודיות, סדר פוקוס ומגע | תיקון תפקידים, ואז בדיקת נגישות ידנית |

## סוכנים

| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |
|---|---|---|---|---|---|---|---|
| AGT-01 | **סביבת דמה לסוכני בדיקה**<br>הרצה אוטומטית מלאה<br>תנאי: תחנת דמה, נתונים סינתטיים<br>דרישה: AGT-01, POS-AGT-01<br>קוד: `verification` | פעולות ניתנות למעקב ותוצאה חוזרת | passed_fixture | מסלול | `WEB-01`, `WEB-03`, `WEB-08`, browser-suite | ריצת סוכן חופשית. מנגנון הבדיקה נבדק בריצה דטרמיניסטית | תרגיל סוכן |

## תרחיש × סביבה

`open` בעמודת השער: ראיות דמה אינן סוגרות אותו.

| תרחיש | סביבות שנבדקו | סביבות שלא נבדקו | שער נדרש |
|---|---|---|---|
| POS-OFF-01 · אופליין | Linux · SQLCipher: passed_fixture<br>Linux · Node: gap_observed<br>Linux · Electron: passed_fixture<br>Linux · Chromium: gap_observed | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-OFF-02 · סנכרון | Linux · Node: passed_fixture | Medusa QA: not_run | medusa-pilot · open |
| POS-OFF-03 · שרידות | Linux · SQLCipher: passed_fixture<br>Linux · Electron: passed_fixture<br>Linux · Chromium: gap_observed<br>Linux · Node: passed_fixture | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-OFF-04 · תשלומים | Linux · Chromium: passed_fixture<br>Linux · Node: passed_fixture | ספק ומסוף: not_run | hyp-approved-sandbox · open |
| POS-OFF-05 · קטלוג ומלאי | Linux · Node: gap_observed<br>Linux · Chromium: gap_observed | Medusa QA: not_run | two-register-fixture · open |
| POS-OFF-06 · אחסון | Linux · SQLCipher: passed_fixture | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-OFF-07 · סנכרון | Linux · SQLCipher: passed_fixture<br>Linux · Node: gap_observed | Windows x64: not_run | load-and-storage-fault · open |
| POS-OFF-08 · ביצועים | Linux · Node: observed | Windows x64: not_run<br>Android ARM64: not_run | pilot-hardware · open |
| POS-OFF-09 · אינטגרציה | Linux · Node: passed_fixture<br>Linux · Chromium: passed_fixture | Medusa QA: not_run | medusa-pilot · open |
| POS-EMP-01 · עובדים | Linux · Node: passed_fixture<br>Linux · Chromium: passed_fixture | שירות זהויות: not_run | identity-provider-fixture · open |
| POS-EMP-02 · עובדים | Linux · Node: passed_fixture<br>Linux · Chromium: passed_fixture | שירות זהויות: not_run | identity-provider-fixture · open |
| POS-EMP-03 · עובדים | Linux · Node: gap_observed | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-EMP-04 · עובדים | Linux · Node: gap_observed<br>Linux · Chromium: gap_observed | שירות זהויות: not_run | identity-provider-fixture · open |
| POS-EMP-05 · עובדים | Linux · Node: passed_fixture<br>Linux · Chromium: passed_fixture | שירות זהויות: not_run | identity-provider-fixture · open |
| POS-FLOW-01 · קטלוג | Linux · Chromium: passed_fixture | Medusa QA: not_run | medusa-pilot · open |
| POS-FLOW-02 · עסקה | Linux · Electron: passed_fixture<br>Linux · Chromium: gap_observed<br>Linux · Node: passed_fixture | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-FLOW-03 · מסירה | Linux · Chromium: passed_fixture<br>Linux · Node: passed_fixture | Medusa QA: not_run | workflow-browser · open |
| POS-FLOW-04 · החזר | Linux · Chromium: passed_fixture<br>Linux · Node: passed_fixture | Medusa QA: not_run | workflow-browser · open |
| POS-FLOW-05 · משמרת | Linux · Chromium: passed_fixture<br>Linux · Node: passed_fixture | Medusa QA: not_run | workflow-browser · open |
| POS-FLOW-06 · אינטגרציית מכירה | not_run | Medusa QA: not_run | workflow-browser · open |
| POS-HW-01 · ציוד | Linux · Node: passed_fixture | Windows x64: not_run<br>Android ARM64: not_run<br>ציוד פיזי: not_run | qa-on-device · open |
| POS-PLAT-01 · פלטפורמות | Linux · Node: passed_fixture<br>Linux · Chromium: passed_fixture | Windows x64: not_run<br>Android ARM64: not_run | qa-on-device · open |
| POS-UI-01 · עיצוב ונגישות | Linux · Chromium: gap_observed | בדיקה ידנית: not_run | accessibility-review · open |
| POS-AGT-01 · סוכנים | Linux · Chromium: passed_fixture | בדיקה ידנית: not_run | agent-rehearsal · open |
| POS-AGT-02 · סוכנים | not_run | בדיקה ידנית: not_run | approved-operator-pilot · open |

תנאי להמשך לכל סביבה:

- **Windows x64:** מכשיר Windows ל־QA ו־binding נתמך ל־SQLCipher.
- **Android ARM64:** מכשיר Android ל־QA.
- **ציוד פיזי:** סורק, מדפסת ומגירה בסביבת QA.
- **ספק ומסוף:** אישור ספק וסביבת sandbox.
- **Medusa QA:** סביבת Medusa ל־QA עם נתוני דמה.
- **שירות זהויות:** שירות זהויות ל־QA.
- **בדיקה ידנית:** בודק נגישות או מפעיל מאושר.
