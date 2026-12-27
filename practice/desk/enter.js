const enter=document.getElementById('enter'), message=document.getElementById('message')
enter.addEventListener('click',async()=>{
  enter.disabled=true
  message.textContent='מתחבר לקופת התרגול…'
  try{
    const res=await fetch('/desk/session',{method:'POST',headers:{'X-Pos-Local':'demo'},redirect:'error'})
    if(!res.ok)throw Error()
    const state=await res.json()
    if(state.medusaUrl!==location.origin||state.userEmail!=='clerk@example.invalid'||!state.apiKey)throw Error()
    for(const key of ['sales_channel_id','region_id','stock_location_id','userEmail','medusaUrl']){
      const old=localStorage.getItem(key)
      if(old&&old!==state[key])throw Error()
    }
    for(const key of ['sales_channel_id','region_id','stock_location_id','userEmail','medusaUrl','apiKey']){
      localStorage.setItem(key,state[key])
    }
    location.assign('/products')
  }catch{
    message.textContent='הכניסה נכשלה. בדקו שהשרת המקומי פועל ושלא פתוחה קופה אחרת בכתובת הזאת. הסל הקיים נשמר.'
    enter.disabled=false
  }
})
