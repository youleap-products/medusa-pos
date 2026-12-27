# תוכנית מוצר ואימות ל־Youleap POS

## אופליין, עובד ותהליכי קופה

| עדיפות | דרישה | הוכחה |
| --- | --- | --- |
| P0 | בעת שיוך העמדה מורידים קטלוג והרשאות לענף ולמיקום המלאי. עמדה משויכת עולה כברירת מחדל גם בלי WAN ו־DNS, מאפשרת כניסה בתוקף ועבודה מול הקטלוג המקומי. | כיבוי מלא לפני האתחול, כניסה, מזומן מדומה, מסמך ושחזור לאחר סגירה. מריצים בנפרד על Electron, Android ו־Web. |
| P0 | סנכרון קטלוג עם סמן, גרסה מקומית תקינה ומעבר רק אחרי אימות. עסקאות נכתבות מקומית עם מזהים יציבים ותור שניתן לשחזר. | מעכבים תשובה אחרי commit, מאתחלים את שני הצדדים ומשחזרים. בודקים בדיוק הזמנה אחת, תשלום ומסמך אחד ותנועת מלאי לפי הכמות. בודקים עדכון חלקי, קובץ פגום והקצאת פריט אחרון לשתי עמדות. |
| P0 | מנהל משייך עמדות, עובדים וסניפים; העובד משתמש ב־PIN ובהרשאה מקומית קצובה. חזרה לרשת מחילה ביטול הרשאות ומעדכנת את ההקצאות. | PIN שגוי, משתמש מסניף אחר, החלפת עובד, פקיעה, סגירת משמרת ואישור מנהל מתועד. בודקים אכיפה גם דרך מנגנון ההרשאות. |
| P0 | סטטוס מסוף ותשלום מנוהלים לפי אסמכתה. ניתוק אחרי אישור פותח מצב לבירור והמשך לפי סטטוס הפעולה המקורית. | שגרה עם סימולציית תשלומים. אישור HYP וניסיון חוזר אחרי אובדן תשובה נמדדים בסביבת הספק המיועדת. |
| P1 | פתיחה וסגירת משמרת, X/Z, מכירה מפוצלת, ביטול או החזר מול מסמך ואיסוף הזמנה. | בדיקות מלאי, מסמכים והרשאות להצלחה, ביטול, לחיצה כפולה, כשל והתאוששות. |

סדר היישום הוא מסלול מקומי מלא ב־Electron, ואז הוכחת מעטפת וקישוריות לפי מערכת הפעלה. ב־Web בודקים פתיחת מסמך חדש כשהרשת מנותקת. ב־Android בודקים גם סיום תהליך וחזרה מרקע. כללי מחיר בסל פתוח, פקיעה והקצאות מלאי נשענים על מדיניות המוצר. [דרישות POS](https://github.com/youleap-products/product-factory/blob/main/prd/pos/PRD-pos-all-stages-v1.0.md#pos-offline-first-medusajs)

## סקר POS והשלכה על העיצוב

- Shopify מתאים כייחוס ל־PIN ולשיוך עובדים לסניפים, לאיסוף ולציון מצב הקופה בזמן ניתוק. [עובדים](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/staff-management) · [אופליין](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/selling-offline) · [יכולות](https://www.shopify.com/pos/features)
- Square ו־Stripe Terminal מדגימים טיפול בתשלום בהמתנה ומדיניות אופליין לפי מסוף ותצורה. ב־Youleap כדאי לחשוף אסמכתה וסטטוס בירור בשפה שהקופאי מבין. [Square](https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode) · [Stripe](https://docs.stripe.com/terminal/features/operate-offline/overview)
- Lightspeed מדגים מלאי לפי מיקום ומעקב פריטים. Toast מדגים מסלולים קצרים לפי תפקיד והעברת הזמנות בין עמדות. ההזדמנות אצלנו היא חיפוש עם מלאי מקומי, איסוף ברור והעברה מתועדת. [Lightspeed](https://www.lightspeedhq.com/pos/retail/features/) · [Toast](https://pos.toasttab.com/products/point-of-sale)
- בעמדת דסקטופ, הראה סריקה, סל וסכום באותו מסך. בטאבלט, שמור סכום ופעולת המשך גלויים גם כשהקטלוג נגלל. החזר פוקוס לחיפוש אחרי סריקה, הצג משוב על פריט שנוסף ותן הודעה ניתנת לפעולה כשברקוד חסר. בדוק מקלדת, עברית, RTL, ניגודיות ומטרות מגע. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- קבע יעד נפרד להשהיה מסריקה ועד תצוגה ומתשלום עד קבלה. יעדי המנוע ל־100,000 וריאנטים הם p95 חיפוש עד 20ms, הוספה עד 50ms, commit עד 100ms, אתחול עד 5s והתאוששות עד 10s. מדוד מנוע, UI וחומרה בגרסאות מפורשות. מדידת SQLite המקומית מייצגת את המנוע במעבדה. [יעדי POS](https://github.com/youleap-products/product-factory/blob/main/prd/pos/PRD-pos-all-stages-v1.0.md#pos-offline-first-medusajs) · [Web Vitals](https://web.dev/articles/vitals)
- להשוואת מנגנוני שכפול, RxDB ו־PowerSync עוזרים להגדיר תרחישי גרסה, סמן והתנגשויות מול מנגנון הסנכרון הקיים. [RxDB](https://rxdb.info/replication.html) · [PowerSync](https://docs.powersync.com/intro/powersync-overview)

## הכנה לסוכני AI

| כלי | שימוש |
| --- | --- |
| Playwright Test ו־Playwright Test Agents | ריצה דטרמיניסטית ב־CI, בחירה לפי roles ושמות נגישים, תרחישי ניתוק ו־trace, עם סיוע לכתיבה ולחקירה. [Best practices](https://playwright.dev/docs/best-practices) · [Network](https://playwright.dev/docs/network) · [Agents](https://playwright.dev/docs/test-agents) |
| Playwright MCP ו־Vercel agent-browser | ניווט חופשי של סוכן בסביבת הדמה, איסוף צעדים וגילוי תרחישים חסרים. [Playwright MCP](https://github.com/microsoft/playwright-mcp) · [agent-browser](https://agent-browser.dev/) |
| Chrome DevTools MCP | אבחון רשת, קונסול וביצועים לאחר תקלה. [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) |
| Stagehand ו־Browser Use | ניסויים בגילוי מסכים ובזרימות חופשיות בעותק מבודד עם נתוני דמה. [Stagehand](https://docs.stagehand.dev/v3/first-steps/introduction) · [Browser Use](https://docs.browser-use.com/cloud/quickstart) |
| Vercel AI SDK UI | שיחה בתוך הקופה, הצגת תוצרי כלים ואישור פעולות אם הלקוח ירצה להפעיל עוזר. את הבדיקות החוזרות מריצים ב־Playwright. [AI SDK UI](https://ai-sdk.dev/docs/ai-sdk-ui/overview) · [עבודה עם כלים](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage) |

התחל בפעולות קריאה כגון מלאי, קטלוג וסטטוס עסקה, עם הרשאות מוגבלות, מזהי נתוני דמה, מזהה תרחיש, API לאיפוס סביבה ותשובה מובנית. אם מוסיפים עוזר ללקוח, אפשר להתחיל מטיוטת סל ולהעביר את השלב המשפיע על עסקה להרשאה הרגילה של העובד. אם צריך גם סוכני שטח אנושיים, המסלול הראשון הוא הכנת טיוטת הזמנה בסניף והעברתה לקופה.

## הוכחת עבודה

[מטריצת התרחישים](scenarios.json) כוללת 25 תרחישים ותנאי אימות לכל אחד. [הוראות ההרצה](README.md) מובילות לריצה מדידה עם מזהה גרסה, תוצאות, זמני ריצה, לוגים וגיבוב. [משימת החפיפה](CLAUDE-HANDOFF.md) מגדירה איך להרחיב את הכיסוי. אישור Windows x64 והתקנה, Android, SQLCipher, חומרה וספק תשלומים נשארים תנאי אימות נפרדים.
