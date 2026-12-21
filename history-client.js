/* Anonymous calculation history. No contact fields are included in background saves. */
window.VoxHistory = (() => {
  const key='vox_history_session_v1';
  let session, pending=new Map(), failed=new Map();
  const uuid=()=>globalThis.crypto?.randomUUID?.();
  const preview=()=>new URLSearchParams(location.search).get('preview')==='1';
  function sessionId(){
    if(session)return session;
    try{session=sessionStorage.getItem(key);if(!/^[a-f0-9-]{36}$/i.test(session||''))session=null;}catch{}
    if(!session){session=uuid();try{if(session)sessionStorage.setItem(key,session);}catch{}}
    return session;
  }
  function make(snapshot){
    if(preview()||!sessionId())return null;
    // Clone the effective parameter set before any Admin config or UI changes.
    return {sessionId:sessionId(),snapshot:JSON.parse(JSON.stringify(snapshot))};
  }
  function show(){
    const el=document.getElementById('history-save-status');
    if(!el)return;
    el.classList.toggle('hidden',failed.size===0);
    el.replaceChildren();
    if(failed.size){
      const en=document.documentElement.lang==='en';
      el.append(document.createTextNode(en?'Unsaved calculations: '+failed.size+'. ':'Số lượt tính chưa lưu: '+failed.size+'. '));
      const button=document.createElement('button');
      button.type='button';button.className='underline';button.textContent=en?'Retry':'Thử lại';
      button.onclick=()=>{for(const history of failed.values())save(history);};el.append(button);
    }
  }
  function save(history){
    if(!history||preview())return;
    const body=JSON.stringify(history);
    if(pending.has(body))return pending.get(body);
    const promise=(async()=>{
      try{
        for(let attempt=0;attempt<2;attempt++){
          try{
            const response=await fetch('/api/calculation-history',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true});
            if(!response.ok)throw new Error('save');
            const result=await response.json();
            if(!['saved','history_disabled'].includes(result.code))throw new Error('save');
            failed.delete(body);show();return;
          }catch(error){if(attempt===1)throw error;await new Promise(resolve=>setTimeout(resolve,1000));}
        }
      }catch{failed.set(body,history);show();}
      finally{pending.delete(body);}
    })();
    pending.set(body,promise);
    return promise;
  }
  return {make,save,requestId:uuid,validEmail:v=>typeof v==='string'&&v.trim().length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())};
})();
