(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const states={queued:'판독 대기',processing:'자동 판독 중',review:'관리자 검토',approved:'등재 승인',rejected:'취소·반려'};
  const linkFields=[['clipUrl','시간 클립','https://chzzk.naver.com/clips/…'],['badgeClipUrl','배지 클립','https://chzzk.naver.com/clips/…'],['vodUrl','다시보기','https://chzzk.naver.com/video/… 또는 https://youtu.be/…']];
  const escape=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const drafts=new Map(),notes=new Map();
  let rows=[],view='review',status='pending',editing=null,editorInitial='',loading=false;
  function message(text,tone=''){$('state').textContent=text;$('state').className=tone?`is-${tone}`:'';}
  function href(value){
    try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&['chzzk.naver.com','youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(url.hostname)?url.href:'';}catch{return '';}
  }
  function publication(state){
    $('publication').textContent=state.error?'리더보드 반영 요청에 실패했습니다. 변경 즉시 반영을 눌러 다시 시도해 주세요.':state.revision===state.published?'승인·수정된 기록의 반영 요청이 완료되었습니다.':'변경 사항을 자동 반영할 예정입니다. (최대 약 30초 후 요청)';
  }
  async function request(path,body){
    const response=await fetch('/api/admin/nowloading'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    if(response.status===401){location.href='login.html';throw new Error('로그인이 필요합니다.');}
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.ok)throw new Error(data.error || `처리에 실패했습니다. (${response.status})`);
    return data;
  }
  const league=row=>row.kind==='shortcut'?'풍선컵':'명예의 전당';
  const matchesStatus=(row,value)=>value==='all'||(value==='pending'?['queued','processing','review'].includes(row.status):row.status===value);
  function baseRows(){
    const query=$('search').value.trim().toLocaleLowerCase('ko'),kind=$('league').value;
    return rows.filter(row=>(!kind||row.kind===kind)&&(!query||row.streamerName.toLocaleLowerCase('ko').includes(query)||String(row.id)===query.replace(/^#/,'')));
  }
  function linkInputs(payload,prefix){
    return linkFields.map(([key,label,placeholder])=>{
      const url=href(payload[key]);
      return `<label class="nl-link-field"><span>${label}</span><input type="url" class="xp-input" data-link="${key}" id="${prefix}-${key}" maxlength="500" value="${escape(payload[key] || '')}" placeholder="${placeholder}"><a data-open="${key}" ${url?`href="${escape(url)}"`:'aria-disabled="true"'} target="_blank" rel="noopener noreferrer">${url?'열기':'없음'}</a></label>`;
    }).join('');
  }
  function setOpenLink(container,key,value){
    const link=container.querySelector(`[data-open="${key}"]`),url=href(value);
    if(url){link.href=url;link.removeAttribute('aria-disabled');link.textContent='열기';}
    else{link.removeAttribute('href');link.setAttribute('aria-disabled','true');link.textContent='없음';}
  }
  function evidenceLinks(row){
    return [['channelUrl','채널'],...linkFields].filter(([key])=>href(row.payload[key])).map(([key,label])=>`<a class="xp-button" href="${escape(href(row.payload[key]))}" target="_blank" rel="noopener noreferrer">${label}</a>`).join('');
  }
  function actionButton(label,action,row,kind=''){
    const button=document.createElement('button');button.type='button';button.className=`xp-button ${kind}`;button.textContent=label;
    button.addEventListener('click',async()=>{
      if(drafts.has(row.id)){message('입력 중인 링크를 먼저 저장하거나 되돌려 주세요.','error');return;}
      const descriptions={approve:'증빙의 시간과 필수 배지, 채널 및 팔로워 조건을 확인했나요? 승인하면 리더보드에 반영됩니다.',retry:'현재 저장된 클립으로 자동 판독을 다시 진행할까요?',reject:'이 기록을 반려할까요?',revoke:'이 기록의 등재를 취소할까요? 리더보드에도 반영됩니다.'};
      if(action==='approve'&&['queued','processing'].includes(row.status))descriptions.approve='자동 판독 완료를 기다리지 않고 관리자가 승인합니다.\n'+descriptions.approve;
      if(!await xpConfirm(`#${row.id} ${row.streamerName}\n${descriptions[action]}`,{title:label,okLabel:label,danger:['reject','revoke'].includes(action)}))return;
      button.disabled=true;
      try{await request(`/entries/${row.id}/${action}`,{confirmed:true,version:row.version,note:notes.get(row.id)||''});notes.delete(row.id);await refresh(false);message(`${label} 처리를 완료했습니다.`,'success');}
      catch(error){message(error.message,'error');button.disabled=false;}
    });return button;
  }
  function createCard(row){
    const card=document.createElement('article');card.className='nl-entry';card.dataset.status=row.status;card.dataset.id=row.id;
    const badges=row.kind==='shortcut'?'로딩 클리어 배지 · 풍선 숏컷':`본편 클리어 배지${row.payload.hasTrueEndingBadge?' · 진엔딩 배지':''}${row.payload.isRetry?' · 노풍선 재도전':''}`;
    card.innerHTML=`<header class="nl-entry-head"><h2>#${row.id} ${escape(row.streamerName)}</h2><span class="nl-status">${states[row.status]}</span></header>
      <div class="nl-summary"><span>${league(row)}</span><strong>${escape(row.gameTime)}</strong><span>클리어 ${escape(row.clearDate)}</span><span>${row.automatic?'자동 검증':'관리자 확인'}</span><span>${row.publishedAt?'반영 요청 완료':'반영 전'}</span></div>
      <p class="nl-hint">${badges}</p><div class="nl-evidence">${evidenceLinks(row)}</div>`;
    if(view==='links'){
      const draft=drafts.get(row.id),form=document.createElement('form');form.className='nl-links-form';
      form.innerHTML=`<div class="nl-link-fields">${linkInputs(draft?.values||row.payload,`row-${row.id}`)}</div><div class="nl-link-footer"><span class="nl-link-message" role="status"></span><button type="button" class="xp-button nl-reset">되돌리기</button><button type="submit" class="xp-button primary">링크 저장</button></div>`;
      const save=form.querySelector('[type=submit]');
      save.disabled=row.status==='processing';
      if(save.disabled)form.querySelector('.nl-link-message').textContent='자동 판독이 끝난 뒤 수정할 수 있습니다.';
      form.addEventListener('input',event=>{
        if(!event.target.dataset.link)return;
        const values=Object.fromEntries([...form.querySelectorAll('[data-link]')].map(input=>[input.dataset.link,input.value.trim()]));
        drafts.set(row.id,{version:drafts.get(row.id)?.version||row.version,values});
        setOpenLink(form,event.target.dataset.link,event.target.value);
      });
      form.querySelector('.nl-reset').addEventListener('click',()=>{drafts.delete(row.id);render();});
      form.addEventListener('submit',async event=>{
        event.preventDefault();const draft=drafts.get(row.id);if(!draft)return;
        save.disabled=true;const state=form.querySelector('.nl-link-message');state.textContent='저장 중…';state.className='nl-link-message';
        try{
          const data=await request(`/entries/${row.id}/edit`,{confirmed:true,version:draft.version,changes:draft.values,note:'관리자가 증빙 링크를 수정했습니다.'});
          rows=rows.map(item=>item.id===row.id?data.entry:item);drafts.delete(row.id);render();publication(data.publication);
          message(data.unchanged?'변경된 링크가 없습니다.':`#${row.id} 링크를 저장했습니다.${row.status==='approved'?' 리더보드에 자동으로 반영됩니다.':''}`,'success');
        }catch(error){state.textContent=error.message;state.className='nl-link-message nl-error';save.disabled=false;}
      });card.append(form);
    }else{
      if(row.message){const p=document.createElement('p');p.className='nl-message';p.textContent=row.message;card.append(p);}
      const detail=document.createElement('details'),summary=document.createElement('summary'),pre=document.createElement('pre');
      summary.textContent=row.report?.adminEdited?'수정 전 판독 결과와 현재 제출 정보 (관리자 수정됨)':'판독 결과와 제출 정보';
      pre.textContent=JSON.stringify({submitted:row.payload,verification:row.report},null,2);detail.append(summary,pre);card.append(detail);
      const note=document.createElement('label');note.className='nl-action-note';note.textContent='처리 사유 (선택)';
      const input=document.createElement('textarea');input.className='xp-input';input.rows=1;input.maxLength=500;input.value=notes.get(row.id)||'';input.placeholder='승인·반려·등재 취소 사유';input.addEventListener('input',()=>notes.set(row.id,input.value));note.append(input);card.append(note);
    }
    const actions=document.createElement('div');actions.className='nl-actions';
    const edit=document.createElement('button');edit.type='button';edit.className='xp-button';edit.textContent='기록 수정';edit.disabled=row.status==='processing';
    edit.addEventListener('click',()=>openEditor(row));actions.append(edit);
    if(['review','queued','processing'].includes(row.status))actions.append(actionButton(row.status==='review'?'증빙 확인 후 승인':'증빙 확인 후 바로 승인','approve',row,'primary'));
    if(row.status==='review'&&(row.payload.clipUrl||row.payload.badgeClipUrl))actions.append(actionButton('다시 자동 판독','retry',row));
    if(['review','queued','processing'].includes(row.status))actions.append(actionButton('반려','reject',row,'danger'));
    if(row.status==='approved')actions.append(actionButton('등재 취소','revoke',row,'danger'));
    card.append(actions);return card;
  }
  function render(){
    const base=baseRows();
    for(const value of ['pending','approved','rejected','all'])$(`count-${value}`).textContent=base.filter(row=>matchesStatus(row,value)).length;
    const filter=$('linkFilter').value;
    const shown=base.filter(row=>matchesStatus(row,status)).filter(row=>{
      if(view!=='links'||filter==='all')return true;
      const p=drafts.get(row.id)?.values||row.payload,clip=Boolean(p.clipUrl||p.badgeClipUrl),vod=Boolean(p.vodUrl);
      return filter==='missingClip'?!clip:filter==='missingVod'?!vod:clip&&vod;
    });
    $('entries').replaceChildren(...shown.map(createCard));$('empty').hidden=shown.length>0;
    $('linkFilterLabel').hidden=view!=='links';
    $('viewHint').textContent=view==='links'?'클립·배지 클립·다시보기를 바로 추가하거나 수정하세요. 승인된 기록은 저장 후 자동 반영됩니다. 증빙은 최소 하나를 남겨야 합니다.':'증빙을 확인한 뒤 승인하세요. 기록 수정에서 시간·날짜·배지·노풍선 재도전 여부와 링크를 바꿀 수 있습니다.';
    for(const button of document.querySelectorAll('#states [data-status]')){const selected=button.dataset.status===status;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected));}
    for(const button of document.querySelectorAll('[data-view]')){const selected=button.dataset.view===view;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected));}
  }
  async function refresh(confirmDrafts=true){
    if(loading)return;
    if(confirmDrafts&&drafts.size&&!await xpConfirm('저장하지 않은 링크를 버리고 새로고침할까요?',{title:'새로고침',danger:true}))return;
    if(confirmDrafts)drafts.clear();
    loading=true;$('refresh').disabled=true;
    try{
      const data=await request('/entries');rows=data.rows;render();
      publication(data.publication);
    }catch(error){message(error.message,'error');}finally{loading=false;$('refresh').disabled=false;}
  }
  function syncLeague(){
    const shortcut=$('editKind').value==='shortcut';
    for(const id of ['editClear','editEnding','editRetry']){$(id).disabled=shortcut;if(shortcut)$(id).checked=false;}
    if(!shortcut)$('editClear').checked=true;
    $('editBadgeHint').textContent=shortcut?'풍선컵은 로딩 클리어 배지와 풍선 숏컷 사용 기록입니다. 본편·추가 엔딩·노풍선 재도전 항목은 사용하지 않습니다.':'명예의 전당은 본편 클리어 배지가 필수입니다. 추가 엔딩 배지는 선택입니다.';
  }
  function editorValues(){
    return {kind:$('editKind').value,gameTime:{hours:Number($('editHours').value),minutes:Number($('editMinutes').value),seconds:Number($('editSeconds').value)},clearDate:$('editDate').value,color:$('editColor').value.trim(),hasClearBadge:$('editClear').checked,hasTrueEndingBadge:$('editEnding').checked,isRetry:$('editRetry').checked,...Object.fromEntries([...$('editLinks').querySelectorAll('[data-link]')].map(input=>[input.dataset.link,input.value.trim()]))};
  }
  function openEditor(row){
    if(drafts.has(row.id)){message('입력 중인 링크를 먼저 저장하거나 되돌려 주세요.','error');return;}
    editing=row;const p=row.payload;
    $('editTitle').textContent=`#${row.id} 기록 수정`;$('editIdentity').textContent=`${row.streamerName} · ${states[row.status]}`;
    $('editHint').textContent=row.status==='approved'?'저장하면 승인 상태를 유지하며 리더보드에 자동으로 다시 반영됩니다. 수정 이력이 남고 관리자 확인 기록으로 표시됩니다.':'저장해도 자동 승인되지 않습니다. 증빙을 확인한 뒤 별도로 승인하거나 다시 자동 판독하세요.';
    $('editKind').value=row.kind;$('editHours').value=Math.floor(p.seconds/3600);$('editMinutes').value=Math.floor(p.seconds%3600/60);$('editSeconds').value=p.seconds%60;
    $('editDate').value=p.clearDate;$('editDate').max=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    $('editColor').value=p.color;$('editClear').checked=p.hasClearBadge;$('editEnding').checked=p.hasTrueEndingBadge;$('editRetry').checked=p.isRetry;
    $('editLinks').innerHTML=linkInputs(p,'edit');$('editNote').value='';$('editError').textContent='';$('editDiscard').hidden=true;syncLeague();
    editorInitial=JSON.stringify(editorValues());$('editDialog').showModal();$('editKind').focus();
  }
  async function closeEditor(){
    if($('editSave').disabled)return;
    if(JSON.stringify(editorValues())!==editorInitial||$('editNote').value.trim()){$('editDiscard').hidden=false;$('editKeep').focus();return;}
    $('editDialog').close();editing=null;
  }
  $('editForm').addEventListener('submit',async event=>{
    event.preventDefault();if(!editing)return;
    const save=$('editSave');save.disabled=true;$('editError').textContent='저장 중…';
    try{
      const row=editing,data=await request(`/entries/${row.id}/edit`,{confirmed:true,version:row.version,changes:editorValues(),note:$('editNote').value.trim()});
      rows=rows.map(item=>item.id===row.id?data.entry:item);$('editDialog').close();editing=null;render();publication(data.publication);
      message(data.unchanged?'변경된 기록이 없습니다.':`#${row.id} 기록을 수정했습니다.${row.status==='approved'?' 리더보드에 자동으로 반영됩니다.':' 증빙을 확인한 뒤 승인해 주세요.'}`,'success');
    }catch(error){$('editError').textContent=error.message;}finally{save.disabled=false;}
  });
  $('editKind').addEventListener('change',syncLeague);
  $('editKeep').addEventListener('click',()=>{$('editDiscard').hidden=true;$('editCancel').focus();});
  $('editDiscardConfirm').addEventListener('click',()=>{$('editDialog').close();editing=null;});
  $('editLinks').addEventListener('input',event=>{if(event.target.dataset.link)setOpenLink($('editLinks'),event.target.dataset.link,event.target.value);});
  for(const id of ['editClose','editCancel'])$(id).addEventListener('click',closeEditor);
  $('editDialog').addEventListener('cancel',event=>{event.preventDefault();closeEditor();});
  $('states').addEventListener('click',event=>{const button=event.target.closest('[data-status]');if(button){status=button.dataset.status;render();}});
  $('views').addEventListener('click',event=>{const button=event.target.closest('[data-view]');if(button){view=button.dataset.view;if(view==='links')status='approved';render();}});
  for(const id of ['league','linkFilter'])$(id).addEventListener('change',render);
  $('search').addEventListener('input',render);
  $('refresh').addEventListener('click',()=>refresh());
  $('publish').addEventListener('click',async()=>{
    $('publish').disabled=true;message('리더보드 변경 사항을 반영하는 중입니다…');
    try{await request('/publish',{});await refresh(false);message('반영 요청을 완료했습니다. 사이트에서 기록을 확인해 주세요.','success');}
    catch(error){message(error.message,'error');}finally{$('publish').disabled=false;}
  });
  window.addEventListener('beforeunload',event=>{if(drafts.size||editing&&(JSON.stringify(editorValues())!==editorInitial||$('editNote').value.trim())){event.preventDefault();event.returnValue='';}});
  refresh();
})();
