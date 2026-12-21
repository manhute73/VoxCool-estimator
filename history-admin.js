/* Server-authorized history panel. All customer data is rendered as text, not HTML. */
window.VoxHistoryAdmin=(()=>{
  const $=id=>document.getElementById(id);
  let rows=[], page=0, more=false, generation=0, active=false;
  const say=s=>{$('history-admin-status').textContent=s;};
  const labels={pending:'Chưa xác nhận',ready:'Word đã tạo',accepted:'SMTP đã nhận',accepted_without_confirmation:'Nội bộ đã nhận; email khách chưa xác nhận',send_failed:'Gửi lỗi / chưa xác nhận',unknown:'Chưa rõ trạng thái'};
  const time=t=>new Date(t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
  const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
  const btn=(label,fn)=>{const b=node('button',label,'border rounded px-2 py-1 mr-1 mb-1');b.type='button';b.onclick=fn;return b;};
  function clear(){
    rows=[];page=0;more=false;generation++;
    $('history-admin-data').hidden=true;
    $('history-rows').replaceChildren();$('history-detail').replaceChildren();
  }
  function status(row){
    const reports=row.estimator_reports||[];
    if(!reports.length)return 'Chỉ tính toán';
    const events=reports.flatMap(r=>r.estimator_report_events||[]);
    const latest=events.sort((a,b)=>b.created_at.localeCompare(a.created_at))[0];
    return latest?(labels[latest.status]||latest.status):reports.some(r=>r.file_path)?'Word đã lưu':'Chưa hoàn tất';
  }
  function downloadBlob(blob,name){
    const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=name;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function request(url,options={}){
    const response=await fetch(url,{...options,headers:{...options.headers,Authorization:'Bearer '+getAdminSessionToken()},cache:'no-store'});
    if(response.status===401||response.status===403){clear();expireAdminSession();throw new Error('auth');}
    if(!response.ok)throw new Error('request');
    return response;
  }
  async function file(id){
    try{const response=await request('/api/admin-history?file='+encodeURIComponent(id));
      if(!active||!getAdminSessionToken())return;downloadBlob(await response.blob(),'VOX_Cool_'+id+'.docx');
    }catch{if(getAdminSessionToken())say('Không tải được bản Word đã lưu.');}
  }
  function detail(row){
    const root=$('history-detail');root.replaceChildren();
    root.append(node('h3','Chi tiết '+row.id,'font-bold mb-2'));
    const pre=node('pre',JSON.stringify(row.snapshot,null,2),'bg-slate-50 p-3 rounded overflow-auto text-xs max-h-96');
    root.append(node('p','Số liệu do trình duyệt cung cấp — chưa phải báo giá được xác thực. Phiên bản: '+row.version,'text-sm mb-2'),pre);
    for(const r of row.estimator_reports||[]){
      const section=node('div',undefined,'border rounded p-3 mt-3');
      const c=r.contact||{};section.append(node('strong',c.company||'Báo cáo'),node('p',[c.name,c.email,c.location].filter(Boolean).join(' · '),'text-sm'));
      if(r.file_path)section.append(btn('Tải Word gốc',()=>file(r.id)));
      for(const e of r.estimator_report_events||[])section.append(node('p',time(e.created_at)+' — '+e.kind+' — '+(labels[e.status]||e.status),'text-xs'));
      root.append(section);
    }
    root.append(btn('Nạp thông số kho vào Admin (tính theo cấu hình hiện tại)',()=>{
      const e=row.snapshot.estimate, i=row.snapshot.inputs,c=row.snapshot.config;
      const values={'adm-L':e.length,'adm-W':e.width,'adm-H':e.height,'adm-room-temp':e.temperature,'adm-room-temp-to':i.tempTo,'adm-dT':c.dT,'adm-cap':e.capacity,'adm-door-cnt':c.doorOpenings,'adm-shift-hrs':e.shiftHours};
      for(const [id,value] of Object.entries(values))if(value!==undefined&&value!==null&&$(id))setValSafe(id,value);
      switchAdminTab('calc');recalcAdmin();
    }));
  }
  function render(){
    const root=$('history-rows');root.replaceChildren();$('history-detail').replaceChildren();
    if(!rows.length){const tr=node('tr');const td=node('td','Không có kết quả.','p-3');td.colSpan=5;tr.append(td);root.append(tr);}
    for(const row of rows){
      const tr=node('tr',undefined,'border-b border-slate-100'),e=row.snapshot.estimate;
      const reports=row.estimator_reports||[],contacts=[...new Set(reports.map(r=>r.contact?.company+' / '+r.contact?.email))];
      for(const value of [time(row.created_at)+' / '+row.id.slice(0,8),e.length+' × '+e.width+' × '+e.height+' m · '+e.pcm+' ('+e.count+')',contacts.join('; ')||'Ẩn danh',status(row)])tr.append(node('td',value,'p-2 align-top break-all'));
      const actions=node('td',undefined,'p-2 align-top');actions.append(btn('Chi tiết',()=>detail(row)));
      for(const r of reports.filter(r=>r.file_path))actions.append(btn('Word',()=>file(r.id)));
      tr.append(actions);root.append(tr);
    }
    $('history-page').textContent='Trang '+(page+1);$('history-prev').disabled=page===0;$('history-next').disabled=!more;
  }
  async function load(){
    if(!getAdminSessionToken()||!active)return;
    const requestGeneration=++generation;
    say('Đang tải lịch sử…');
    try{
      const q=new URLSearchParams({page:String(page),search:$('history-search').value,from:$('history-from').value,to:$('history-to').value});
      const response=await request('/api/admin-history?'+q), result=await response.json();
      if(requestGeneration!==generation||!active||!getAdminSessionToken())return;
      rows=result.rows;more=result.hasMore;render();say('');
    }catch{if(getAdminSessionToken()&&requestGeneration===generation)say('Không tải được lịch sử. Thử lại.');}
  }
  // Prefix potentially executable spreadsheet formulas before exporting untrusted customer strings.
  const csvCell=value=>{let s=String(value??'');if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  function csv(){
    const output=[['Mã','Ngày','PCM','Số pin','Công ty','Email','Trạng thái']];
    rows.forEach(r=>{const e=r.snapshot.estimate, reports=r.estimator_reports||[];
      const contacts=reports.length?reports.map(x=>x.contact):[{}];
      contacts.forEach(c=>output.push([r.id,time(r.created_at),e.pcm,e.count,c.company,c.email,status(r)]));});
    downloadBlob(new Blob(['\uFEFF'+output.map(line=>line.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'VOX_history_page_'+(page+1)+'.csv');
  }
  let bound=false;
  function open(){
    active=true;
    if(!getAdminSessionToken()){expireAdminSession();return;}
    if(!bound){
      bound=true;
      $('history-search-form').onsubmit=e=>{e.preventDefault();page=0;load();};
      $('history-prev').onclick=()=>{if(page>0){page--;load();}};
      $('history-next').onclick=()=>{if(more){page++;load();}};
      $('history-logout').onclick=()=>switchMode('customer');
      $('history-csv').onclick=csv;
    }
    $('history-admin-data').hidden=false;page=0;load();
  }
  function close(){if(!active)return;active=false;clear();say('');}
  return {open,close};
})();
