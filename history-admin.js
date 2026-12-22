/* Server-authorized history panel. All customer data is rendered as text, not HTML. */
window.VoxHistoryAdmin=(()=>{
  const $=id=>document.getElementById(id);
  let rows=[], page=0, more=false, generation=0, active=false, deleting=false, loading=false;
  const selected=new Set();
  let selectAll, deleteSelected, quickDialog;
  const say=s=>{$('history-admin-status').textContent=s;};
  const labels={pending:'Chưa xác nhận',ready:'Word đã tạo',accepted:'SMTP đã nhận',accepted_without_confirmation:'Nội bộ đã nhận; email khách chưa xác nhận',send_failed:'Gửi lỗi / chưa xác nhận',unknown:'Chưa rõ trạng thái'};
  const time=t=>new Date(t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
  const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
  const btn=(label,fn)=>{const b=node('button',label,'border rounded px-2 py-1 mr-1 mb-1');b.type='button';b.onclick=fn;return b;};
  function clear(){
    rows=[];page=0;more=false;generation++;loading=false;selected.clear();
    if(quickDialog?.open)quickDialog.close();
    quickDialog?.replaceChildren();
    $('history-admin-data').hidden=true;
    $('history-rows').replaceChildren();$('history-detail').replaceChildren();
  }
  function status(row){
    const reports=row.estimator_reports||[];
    if(!reports.length)return 'Chỉ tính toán';
    const events=reports.flatMap(r=>r.estimator_report_events||[]);
    const latest=events.sort((a,b)=>b.created_at.localeCompare(a.created_at))[0];
    return latest?(labels[latest.status]||latest.status):reports.some(r=>r.file_path)?'Word đã lưu':'Đã cung cấp thông tin';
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

  // Explicit allowlist: customer inputs, result screen outputs and selected Admin economics.
  // Dimensions and capacity are stored in estimate, but are original form inputs.
  const choice=(value,options)=>value==null?'':(Object.hasOwn(options,value)?options[value]:String(value));
  const value=(v,unit='')=>typeof v==='number'&&Number.isFinite(v)?new Intl.NumberFormat('vi-VN',{maximumFractionDigits:12}).format(v)+(unit?' '+unit:''):'';
  const distinctContacts=reports=>[...new Map(reports.map(r=>{const c=r.contact||{};return [JSON.stringify([c.name||'',c.company||'',c.email||'',c.location||'',c.shortCompany||'']),c];})).values()];
  const resultNumber=(n,max=0,min=0)=>typeof n==='number'&&Number.isFinite(n)?new Intl.NumberFormat('vi-VN',{minimumFractionDigits:min,maximumFractionDigits:max}).format(n):'';
  function resultMoney(n){
    if(typeof n!=='number'||!Number.isFinite(n))return '';
    const abs=Math.abs(n),scale=abs>=999995000?1e9:abs>=999999.5?1e6:1;
    return resultNumber(n/scale,scale===1?0:2)+(scale===1?' VNĐ':scale===1e6?' triệu VNĐ':' tỷ VNĐ');
  }
  function resultCO2(n){
    if(typeof n!=='number'||!Number.isFinite(n))return '';
    return '≈ '+(Math.abs(n)<1?resultNumber(n*1000)+' kg CO₂/năm':resultNumber(n,1,1)+' tấn CO₂/năm');
  }
  function quickResults(snapshot){
    const e=snapshot?.estimate||{},r=snapshot?.results||{};
    const ratio=typeof e.savingsRatio==='number'&&Number.isFinite(e.savingsRatio)?e.savingsRatio:null;
    const annualSavings=typeof e.savings==='number'&&Number.isFinite(e.savings)?e.savings:r.savingsYear;
    const capex=typeof r.finalQuote==='number'&&Number.isFinite(r.finalQuote)?resultNumber(r.finalQuote)+' VNĐ':'';
    // The engineering model uses 99 as a placeholder when annual savings <= 0.
    // Never display that sentinel as an actual payback period.
    const payback=typeof r.paybackYears==='number'&&Number.isFinite(r.paybackYears)&&typeof annualSavings==='number'&&Number.isFinite(annualSavings)
      ? annualSavings<=0?'Không hoàn vốn (tiết kiệm ≤ 0)':r.paybackYears>=0?resultNumber(r.paybackYears,2,2)+' năm':'' : '';

    return [
      ['Pin lạnh đề xuất',typeof e.pcm==='string'&&e.pcm.trim()?e.pcm:''],
      ['Số lượng pin lạnh',typeof e.count==='number'&&Number.isFinite(e.count)?resultNumber(e.count,2)+' viên':''],
      ['Giảm chi phí điện vận hành',ratio===null?'':resultNumber(ratio*100)+'%'],
      ['Tiền điện tiết kiệm hằng năm',resultMoney(e.savings)],
      ['Điện năng tiêu thụ cơ sở ước tính',typeof r.eMonth==='number'&&Number.isFinite(r.eMonth)?resultNumber(r.eMonth)+' kWh/tháng':''],
      ['CO₂ quy đổi từ cắt tải',resultCO2(e.co2)],
      ['Tổng chi phí đầu tư (CAPEX)',capex],
      ['Thời gian hoàn vốn ước tính',payback]
    ];
  }
  function quickGroups(row){
    const e=row.snapshot?.estimate||{},i=row.snapshot?.inputs||{};
    const groups=[
      ['Bước 1 — Kích thước & nhiệt độ',[
        ['Phòng đệm',typeof i.airlock==='boolean'?(i.airlock?'Có':'Không'):''],
        ['Chiều dài',value(e.length,'m')],['Chiều rộng',value(e.width,'m')],['Chiều cao',value(e.height,'m')],
        ['Nhiệt độ (từ)',value(i.tempFrom,'°C')],['Nhiệt độ (đến)',value(i.tempTo,'°C')]]],
      ['Bước 2 — Hàng hóa & hoạt động',[
        ['Sức chứa',value(typeof e.capacity==='number'?e.capacity/1000:null,'tấn')],
        ['Nhóm hàng hóa',choice(i.productType,{frozen_meat:'Thủy hải sản / Thịt cấp đông',meat:'Thủy hải sản / Thịt cấp đông',produce:'Rau củ / Trái cây',processed:'Sữa / Thực phẩm chế biến',unknown:'Dược phẩm / Vaccine'})],
        ['Tần suất mở cửa',choice(i.doorFrequency,{low:'Thấp (1–5 lần)',med:'Trung bình (6–15 lần)',high:'Cao (>15 lần)'})]]],
      ['Bước 3 — Hệ thống máy nén lạnh',[
        ['Hệ thống máy nén',choice(i.equipment,{independent:'Máy nén độc lập',central:'Máy nén trung tâm'})]]],
      ['Bước 4 — Biểu giá điện',[
        ['Biểu giá',choice(i.tariff,{business:'Giá bán lẻ điện Kinh doanh',admin_default:'Giá bán lẻ điện Kinh doanh',industrial_lt6:'Giá bán lẻ điện Sản xuất công nghiệp'})]]]
    ];
    groups.push(['Bước 5 — Kết quả ước tính',quickResults(row.snapshot)]);
    const contacts=distinctContacts(row.estimator_reports||[]);
    for(const [n,c] of contacts.entries()) groups.push(['Thông tin khách hàng'+(contacts.length>1?' '+(n+1):''),[
      ['Họ tên',c.name],['Công ty / kho',c.company],['Tên viết tắt công ty',c.shortCompany],
      ['Email',c.email],['Địa điểm lắp đặt',c.location]]]);
    return groups.map(([title,fields])=>[title,fields.filter(([,v])=>typeof v==='string'&&v.trim()!=='' )]).filter(([,fields])=>fields.length);
  }
  function quickView(row){
    const groups=quickGroups(row), dialog=quickDialog;
    dialog.replaceChildren();
    const heading=node('h3','Xem nhanh thông tin và kết quả','font-bold text-lg');
    heading.id='history-quick-title';
    dialog.append(heading,node('p',time(row.created_at)+' / '+row.id.slice(0,8),'text-xs text-slate-500 mb-4'));
    for(const [title,fields] of groups){
      dialog.append(node('h4',title,title==='Bước 5 — Kết quả ước tính'?'font-semibold bg-emerald-50 text-emerald-800 rounded p-2 mt-3':'font-semibold bg-slate-100 rounded p-2 mt-3'));
      const dl=node('dl',undefined,'divide-y');
      for(const [label,val] of fields){
        const line=node('div',undefined,'grid grid-cols-2 gap-3 p-2 text-sm');
        line.append(node('dt',label,'text-slate-600'),node('dd',val,'font-medium text-right break-words'));
        dl.append(line);
      }
      dialog.append(dl);
    }
    if(!(row.estimator_reports||[]).length)dialog.append(node('p','Chưa cung cấp thông tin khách hàng.','text-sm text-slate-500 mt-3'));
    const feedback=node('p',undefined,'text-sm mt-2');feedback.setAttribute('role','status');
    const actions=node('div',undefined,'flex flex-wrap justify-end gap-2 mt-4');
    actions.append(btn('Sao chép thông tin',async()=>{
      const text=groups.map(([title,fields])=>title+'\n'+fields.map(([k,v])=>k+': '+v).join('\n')).join('\n\n');
      try{await navigator.clipboard.writeText(text);feedback.textContent='Đã sao chép.';}
      catch{feedback.textContent='Không sao chép được. Bạn có thể chọn văn bản trong cửa sổ.';}
    }),btn('Đóng',()=>dialog.close()));
    dialog.append(feedback,actions);dialog.showModal();
  }
  function syncSelection(){
    selectAll.checked=rows.length>0&&rows.every(r=>selected.has(r.id));
    selectAll.indeterminate=selected.size>0&&!selectAll.checked;
    selectAll.disabled=deleting||loading||!rows.length;
    deleteSelected.disabled=deleting||loading||!selected.size;
    deleteSelected.textContent='Xóa mục đã chọn'+(selected.size?' ('+selected.size+')':'');
    for(const checkbox of $('history-rows').querySelectorAll('input[type=checkbox]')){
      checkbox.checked=selected.has(checkbox.value);checkbox.disabled=deleting||loading;
    }
    for(const b of $('history-rows').querySelectorAll('button[data-delete]'))b.disabled=deleting||loading;
    $('history-search-form').querySelector('button').disabled=deleting;
    $('history-prev').disabled=deleting||loading||page===0;
    $('history-next').disabled=deleting||loading||!more;
    $('history-csv').disabled=deleting||loading;
  }
  async function remove(ids){
    if(deleting||loading||!active||!ids.length)return;
    if(!window.confirm('Xóa vĩnh viễn '+ids.length+' bản ghi cùng các báo cáo Word liên quan? Không thể hoàn tác.'))return;
    const session=getAdminSessionToken();
    deleting=true;syncSelection();say('Đang xóa vĩnh viễn…');
    let deleted=0,busy=0,failed=0;
    try{
      for(const id of ids){
        if(!active||getAdminSessionToken()!==session)break;
        try{
          const response=await request('/api/admin-history',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:[id],confirm:true})});
          const result=(await response.json()).results?.find(r=>r.id===id);
          if(result?.status==='deleted')deleted++;
          else if(result?.status==='busy')busy++;
          else failed++;
        }catch{failed++;}
      }
    }finally{
      deleting=false;selected.clear();
      if(active&&getAdminSessionToken()){
        await load();
        if(!rows.length&&page>0){page--;await load();}
        say('Đã xóa '+deleted+'/'+ids.length+' bản ghi.'+(busy?' '+busy+' bản ghi đang tạo báo cáo, thử lại sau 1 phút.':'')+(failed?' '+failed+' bản ghi chưa xác nhận xóa hoàn tất; thử lại.':''));
      }
    }
  }
  function bindControls(){
    const table=$('history-rows').closest('table');
    const th=node('th',undefined,'p-2');selectAll=node('input');selectAll.type='checkbox';
    selectAll.setAttribute('aria-label','Chọn tất cả bản ghi trên trang này');
    selectAll.onchange=()=>{selected.clear();if(selectAll.checked)rows.forEach(r=>selected.add(r.id));syncSelection();};
    th.append(selectAll);table.tHead.rows[0].prepend(th);
    // Keep width-sensitive columns stable even with long customer names.
    table.style.tableLayout='fixed';
    table.style.minWidth='1100px';
    const columns=node('colgroup');
    for(const width of ['38px','170px','170px','','168px','270px']){
      const col=node('col');if(width)col.style.width=width;columns.append(col);
    }
    table.prepend(columns);
    for(const header of table.tHead.rows[0].cells)header.style.whiteSpace='nowrap';
    deleteSelected=btn('Xóa mục đã chọn',()=>remove([...selected]));
    deleteSelected.className='border border-red-300 text-red-700 rounded px-3 py-2 disabled:opacity-50';
    $('history-csv').after(deleteSelected);
    quickDialog=node('dialog',undefined,'bg-white text-slate-900 rounded-xl shadow-xl p-5 w-full max-w-2xl max-h-[85vh] overflow-auto border border-slate-200');
    quickDialog.setAttribute('aria-labelledby','history-quick-title');
    quickDialog.addEventListener('close',()=>quickDialog.replaceChildren());
    document.body.append(quickDialog);
  }
  function render(){
    const root=$('history-rows');root.replaceChildren();$('history-detail').replaceChildren();
    if(!rows.length){const tr=node('tr');const td=node('td','Không có kết quả.','p-3');td.colSpan=6;tr.append(td);root.append(tr);}
    for(const row of rows){
      const tr=node('tr',undefined,'border-b border-slate-100'),e=row.snapshot.estimate;
      const reports=row.estimator_reports||[];
      const cell=node('td',undefined,'p-2 align-top'),checkbox=node('input');checkbox.type='checkbox';checkbox.value=row.id;
      checkbox.setAttribute('aria-label','Chọn bản ghi '+row.id.slice(0,8));
      checkbox.onchange=()=>{if(checkbox.checked)selected.add(row.id);else selected.delete(row.id);syncSelection();};
      cell.append(checkbox);tr.append(cell);

      const when=node('td',undefined,'p-2 align-top');
      const timestamp=node('div',time(row.created_at),'whitespace-nowrap');
      const code=node('div',row.id.slice(0,8),'text-xs text-slate-500 font-mono whitespace-nowrap');code.title=row.id;
      when.append(timestamp,code);tr.append(when);

      const room=node('td',undefined,'p-2 align-top');
      const dimensions=node('div',e.length+' × '+e.width+' × '+e.height+' m','whitespace-nowrap');
      const pcm=node('div',e.pcm+' ('+e.count+')','text-slate-600');pcm.style.overflowWrap='break-word';
      room.append(dimensions,pcm);tr.append(room);

      const customer=node('td',undefined,'p-2 align-top');
      const contacts=[...new Map(reports.map(r=>[JSON.stringify([r.contact?.company||'',r.contact?.email||'']),r.contact||{}])).values()];
      if(!contacts.length||contacts.every(c=>!c.company&&!c.email))customer.append(node('span','Ẩn danh','text-slate-500'));
      else for(const c of contacts.filter(c=>c.company||c.email)){
        const group=node('div',undefined,'mb-1');
        if(c.company){
          const company=node('div',c.company,'font-medium');
          company.title=c.company;
          Object.assign(company.style,{display:'-webkit-box',webkitBoxOrient:'vertical',webkitLineClamp:'2',overflow:'hidden',overflowWrap:'anywhere'});
          group.append(company);
        }
        if(c.email){
          const email=node('div',c.email,'text-xs text-slate-500');
          email.title=c.email;
          Object.assign(email.style,{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'});
          group.append(email);
        }
        customer.append(group);
      }
      tr.append(customer);

      const state=node('td',undefined,'p-2 align-top'),stateText=status(row);
      const stateLabel=node('span',stateText);
      stateLabel.style.whiteSpace=stateText.length<=20?'nowrap':'normal';
      state.append(stateLabel);tr.append(state);

      const actions=node('td',undefined,'p-2 align-top');
      const actionGroup=node('div',undefined,'flex flex-wrap gap-1 items-start');
      actionGroup.append(btn('Xem nhanh',()=>quickView(row)),btn('Chi tiết',()=>detail(row)));
      for(const r of reports.filter(r=>r.file_path))actionGroup.append(btn('Word',()=>file(r.id)));
      const del=btn('Xóa',()=>remove([row.id]));del.dataset.delete='true';del.className+=' text-red-700 border-red-300';actionGroup.append(del);
      for(const action of actionGroup.children)Object.assign(action.style,{whiteSpace:'nowrap',margin:'0',flexShrink:'0'});
      actions.append(actionGroup);
      tr.append(actions);root.append(tr);
    }
    $('history-page').textContent='Trang '+(page+1);syncSelection();
  }
  async function load(){
    if(!getAdminSessionToken()||!active||deleting)return;
    const requestGeneration=++generation;
    loading=true;selected.clear();syncSelection();say('Đang tải lịch sử…');
    try{
      const q=new URLSearchParams({page:String(page),search:$('history-search').value,from:$('history-from').value,to:$('history-to').value});
      const response=await request('/api/admin-history?'+q), result=await response.json();
      if(requestGeneration!==generation||!active||!getAdminSessionToken())return;
      rows=result.rows;more=result.hasMore;loading=false;render();say('');
    }catch{if(getAdminSessionToken()&&requestGeneration===generation){loading=false;rows=[];more=false;render();say('Không tải được lịch sử. Thử lại.');}}
  }
  // Prefix potentially executable spreadsheet formulas before exporting untrusted customer strings.
  const csvCell=value=>{let s=String(value??'');if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  function csv(){
    const output=[['Mã','Ngày','PCM','Số pin','Công ty','Email','Trạng thái']];
    rows.forEach(r=>{const e=r.snapshot.estimate, reports=r.estimator_reports||[];
      const contacts=reports.length?distinctContacts(reports):[{}];
      contacts.forEach(c=>output.push([r.id,time(r.created_at),e.pcm,e.count,c.company,c.email,status(r)]));});
    downloadBlob(new Blob(['\uFEFF'+output.map(line=>line.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'VOX_history_page_'+(page+1)+'.csv');
  }
  let bound=false;
  function open(){
    active=true;
    if(!getAdminSessionToken()){expireAdminSession();return;}
    if(!bound){
      bindControls();bound=true;
      $('history-search-form').onsubmit=e=>{e.preventDefault();if(!deleting){page=0;load();}};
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
