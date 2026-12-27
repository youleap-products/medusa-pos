'use strict'
const printButton=document.querySelector('button')
const statusLine=document.querySelector('output')
printButton.onclick=async()=>{
  printButton.disabled=true
  statusLine.textContent='ממתין למדפסת…'
  const code=await window.station.print().catch(()=>'failed')
  const messages={none:'לא נמצאה מדפסת. בדקו את הגדרות Windows.',failed:'ההדפסה לא הושלמה. בדקו נייר וחיבור לפני ניסיון נוסף.',
    submitted:'העבודה נשלחה לתור. בדקו את הפלט במדפסת.',busy:'יש הדפסה בתהליך.',cancelled:'ההדפסה בוטלה.'}
  statusLine.textContent=messages[code]||messages.failed
  printButton.disabled=false
}
const run=document.querySelector('#exercise')
run.onclick=async()=>{
  run.disabled=true
  const result=await window.station.simulate().catch(()=>'failed')
  const states={
    pass:'הדמיה עברה. לאחר חיבור וחידוש נייר נרשמו הדפסה אחת ופתיחת מגירה אחת באישור דמה.',
    reserved:'ניסיון הדמה כבר נרשם בעמדה. לא נשלחה פעולה נוספת.',
    check:'נמצא ניסיון חלקי. בדקו את המצב לפני המשך.',
    failed:'בדיקת ההדמיה לא הושלמה.'
  }
  document.querySelector('#result').textContent=states[result]
  run.disabled=false
}
