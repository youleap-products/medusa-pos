'use strict'
const byId=id=>document.getElementById(id)
const messages={
  'vm-idle':'הקופה תתחבר לשרת התרגול במחשב המארח דרך המנהרה המקומית.',
  'vm-check':'בודק את החיבור לשרת התרגול…',
  'error-vm-unavailable':'שרת התרגול לא זמין. בדקו שהשרת במחשב המארח פועל ושהמנהרה מחוברת.',
  'vm-host-owned':'שרת התרגול מנוהל במחשב המארח.',
  active:'הקופה פתוחה בחלון נפרד. אפשר לחזור אליה בלחיצה על F3.',
  offline:'החיבור לשרת אבד. אפשר לחזור לחלון הקיים דרך F3. בדקו את מצב ההזמנה לפני ניסיון חוזר.',
  reconnected:'השרת זמין שוב. חזרו לקופה עם F3 ובדקו את מצב ההזמנה לפני פעולה נוספת.',
  crash:'חלון הקופה הפסיק להגיב. פתחו מחדש ובדקו את ההזמנה האחרונה לפני פעולה נוספת.',
  failed:'ההפעלה לא הושלמה. בדקו את החיבור ואת קובצי החבילה ונסו שוב.'
}
function change(code){
  const busy=['vm-check'].includes(code)
  const open=['active','offline','reconnected','crash'].includes(code)
  const warn=!busy && !['vm-idle','active'].includes(code)
  byId('status').textContent=messages[code]||messages.failed
  byId('status').parentElement.dataset.state=busy?'busy':warn?'error':code
  byId('open').disabled=busy
  byId('open').textContent=busy?'נא להמתין…':code==='active'?'חזרה לקופה':open?'פתיחה מחדש':'הפעלת הקופה'
}
window.station.status(change)
for (const id of ['open','receipt','labels','scan'])byId(id).onclick=()=>window.station[id]().catch(()=>change('failed'))
