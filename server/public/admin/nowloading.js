(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const states={queued:'판독 대기',processing:'자동 판독 중',review:'관리자 검토',approved:'등재 승인',rejected:'취소·반려'};
  const linkFields=[['clipUrl','시간 클립','https://chzzk.naver.com/clips/…'],['badgeClipUrl','배지 클립','https://chzzk.naver.com/clips/…'],['vodUrl','다시보기','https://chzzk.naver.com/video/… 또는 https://youtu.be/…']];
  const escape=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const drafts=new Map(),notes=new Map();
  const entry=new URLSearchParams(location.search).get('entry') || '';
  const requestedEntry=/^[1-9]\d{0,9}$/.test(entry)?Number(entry):null;
  let entryFocused=false;
  let firsts={},rows=[],view='review',status=requestedEntry?'all':'pending',editing=null,editorInitial='',loading=false;
  function message(text,tone=''){$('state').textContent=text;$('state').className=tone?`is-${tone}`:'';}
  function href(value){
    try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&['chzzk.naver.com','youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(url.hostname)?url.href:'';}catch{return '';}
  }
  function publication(state){
    $('publication').textContent=state.error?'리더보드 반영 요청에 실패했습니다. 변경 즉시 반영을 눌러 다시 시도해 주세요.':state.revision===state.published?'승인·수정된 기록의 반영 요청이 완료되었습니다.':'변경 사항을 자동 반영할 예정입니다. (최대 약 30초 후 요청)';
  }
  async function request(path,body){
    const response=await fetch('/api/admin/nowloading'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    if(response.status===401){location.href=requestedEntry?`login.html?entry=${requestedEntry}`:'login.html';throw new Error('로그인이 필요합니다.');}
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.ok)throw new Error(data.error || `처리에 실패했습니다. (${response.status})`);
    return data;
  }
  const league=row=>row.kind==='ending'?'진엔딩 배지 추가':row.kind==='speedrun'?'스피드런':row.kind==='shortcut'?'풍선컵':'명예의 전당';
  const matchesStatus=(row,value)=>value==='all'||(value==='pending'?['queued','processing','review'].includes(row.status):row.status===value);
  function baseRows(){
    const query=$('search').value.trim().toLocaleLowerCase('ko'),kind=$('league').value;
    return rows.filter(row=>(!kind||row.kind===kind)&&(!query||row.streamerName.toLocaleLowerCase('ko').includes(query)||String(row.id)===query.replace(/^#/,'')));
  }
  function linkInputs(payload,prefix){
    const links=(payload.kind==='speedrun'?linkFields.filter(([key])=>key==='vodUrl'):linkFields).map(([key,label,placeholder])=>{
      const url=href(payload[key]);if(payload.kind==='ending'&&key==='clipUrl')label='진엔딩 클립';
      return `<label class="nl-link-field"><span>${label}</span><input type="url" class="xp-input" data-link="${key}" id="${prefix}-${key}" maxlength="500" value="${escape(payload[key] || '')}" placeholder="${placeholder}"><a data-open="${key}" ${url?`href="${escape(url)}"`:'aria-disabled="true"'} target="_blank" rel="noopener noreferrer">${url?'열기':'없음'}</a></label>`;
    }).join('');
    return links+(payload.kind==='speedrun'?['vodStart','vodEnd'].map((key,i)=>`<label class="nl-link-field"><span>다시보기 ${i?'종료':'시작'} 위치</span><input type="text" class="xp-input" data-link="${key}" value="${escape(payload[key] || '')}" placeholder="0:00:00" required></label>`).join(''):'');
  }
  function setOpenLink(container,key,value){
    const link=container.querySelector(`[data-open="${key}"]`),url=href(value);
    if(!link)return;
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
      if(action==='approve'&&row.kind==='ending')descriptions.approve='기존 승인 본편 기록과 동일 채널인지, 모드와 관계없이 진엔딩의 로딩·본편·진엔딩 배지 3개를 확인했나요? 시간·날짜·순위는 바꾸지 않고 배지만 추가합니다.';
      if(action==='approve'&&row.kind==='speedrun')descriptions.approve='세이브 전체 삭제, 새 게임 시작과 타이머 시작, 공통 기준 이미지처럼 본편 엔딩의 흰색 FINAL TALES QUEST가 선명하게 표시되는 장면에서 정지, 다시보기 구간과 0.01초 단위 기록 및 팔로워 3,000명 조건을 확인했나요?';
      if(action==='approve'&&['queued','processing'].includes(row.status))descriptions.approve='자동 판독 완료를 기다리지 않고 관리자가 승인합니다.\n'+descriptions.approve;
      if(!await xpConfirm(`#${row.id} ${row.streamerName}\n${descriptions[action]}`,{title:label,okLabel:label,danger:['reject','revoke'].includes(action)}))return;
      button.disabled=true;
      try{await request(`/entries/${row.id}/${action}`,{confirmed:true,version:row.version,note:notes.get(row.id)||''});notes.delete(row.id);await refresh(false);message(`${label} 처리를 완료했습니다.`,'success');}
      catch(error){message(error.message,'error');button.disabled=false;}
    });return button;
  }
  function createCard(row){
    const card=document.createElement('article');card.className='nl-entry';card.dataset.status=row.status;card.dataset.id=row.id;
    const badges=row.kind==='ending'?'기존 클래식 본편 기록 유지 · 진엔딩 배지 3개 추가 (캐주얼·클래식 모두 가능)':row.kind==='speedrun'?`전체 다시보기 · ${row.payload.vodStart} → ${row.payload.vodEnd} · 수동 검토 전용`:row.kind==='shortcut'?'로딩 클리어 배지 · 풍선 숏컷':`본편 클리어 배지${row.payload.hasTrueEndingBadge?' · 진엔딩 배지':''}${row.payload.isRetry?' · 노풍선 재도전':''}`;
    card.innerHTML=`<header class="nl-entry-head"><h2>#${row.id} ${escape(row.streamerName)}</h2><span class="nl-status">${states[row.status]}</span></header>
      <div class="nl-summary"><span>${league(row)}</span><strong>${row.kind==='ending'?'기존 ':''}${escape(row.gameTime)}</strong><span>${row.kind==='ending'?'기존 본편 클리어':'클리어'} ${escape(row.clearDate)}</span><span>${row.automatic?'자동 검증':'관리자 확인'}</span><span>${row.publishedAt?'반영 요청 완료':'반영 전'}</span></div>
      <p class="nl-hint">${badges}</p>${row.payload.speedrunTimingCorrection===true?'<p class="nl-hint"><strong>측정 기준 통일에 따른 보정</strong></p>':''}<div class="nl-evidence">${evidenceLinks(row)}</div>`;
    if(view==='links'){
      const draft=drafts.get(row.id),form=document.createElement('form');form.className='nl-links-form';
      form.innerHTML=`<div class="nl-link-fields">${linkInputs({...row.payload,...draft?.values},`row-${row.id}`)}</div><div class="nl-link-footer"><span class="nl-link-message" role="status"></span><button type="button" class="xp-button nl-reset">되돌리기</button><button type="submit" class="xp-button primary">링크 저장</button></div>`;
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
    if(row.kind!=='speedrun'&&row.status==='review'&&(row.payload.clipUrl||row.payload.badgeClipUrl))actions.append(actionButton('다시 자동 판독','retry',row));
    if(['review','queued','processing'].includes(row.status))actions.append(actionButton('반려','reject',row,'danger'));
    if(row.status==='approved')actions.append(actionButton('등재 취소','revoke',row,'danger'));
    if(row.status==='approved')for(const [type,label,eligible] of [['main','본편 엔딩',row.payload.hasClearBadge&&!['shortcut','ending'].includes(row.kind)],['ending','진엔딩',row.payload.hasTrueEndingBadge&&row.kind!=='shortcut'],['speedrun','스피드런',row.kind==='speedrun']]) {
      if(!eligible)continue;
      const remove=firsts[type]?.channelId===row.payload.channelId,first=document.createElement('button');first.type='button';first.className='xp-button';first.textContent=`${label} 최초 ${remove?'지정 해제':'달성 지정'}`;
      first.addEventListener('click',async()=>{
        if(!await xpConfirm(`${row.streamerName} · ${label} 최초 달성 ${remove?'지정을 해제':'배지를 지정'}할까요? 종류별 전체 1명이며 기존 지정은 교체됩니다.`,{title:'최초 달성 배지',danger:remove}))return;
        first.disabled=true;
        try{await request(`/entries/${row.id}/first/${type}`,{confirmed:true,remove,expected:firsts[type]?.entryId ?? null,version:row.version});await refresh(false);message('최초 달성 배지를 변경했습니다.','success');}
        catch(error){message(error.message,'error');first.disabled=false;}
      });actions.append(first);
    }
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
      const data=await request('/entries');rows=data.rows;firsts=data.firsts || {};render();
      publication(data.publication);
      if(requestedEntry&&!entryFocused){
        entryFocused=true;
        const card=$('entries').querySelector(`[data-id="${requestedEntry}"]`);
        if(card){card.classList.add('nl-entry-target');card.tabIndex=-1;card.scrollIntoView({block:'center'});card.focus({preventScroll:true});message(`#${requestedEntry} 알림의 접수 기록입니다.`);}
        else message('알림에 연결된 접수 기록을 찾을 수 없습니다.','error');
      }
    }catch(error){message(error.message,'error');}finally{loading=false;$('refresh').disabled=false;}
  }
  function syncLeague(){
    const kind=$('editKind').value,shortcut=kind==='shortcut',speedrun=kind==='speedrun',ending=kind==='ending';
    for(const id of ['editClear','editEnding','editRetry']){$(id).disabled=shortcut||speedrun||ending;if(shortcut||speedrun)$(id).checked=false;}
    if(!shortcut)$('editClear').checked=true;
    $('editHundredthsField').hidden=!speedrun;$('editHundredths').disabled=!speedrun;
    $('editTimingCorrectionField').hidden=!speedrun;$('editTimingCorrection').disabled=!speedrun;if(!speedrun)$('editTimingCorrection').checked=false;
    for(const id of ['editHours','editMinutes','editSeconds','editDate','editColor'])$(id).disabled=ending;
    $('editTimeLabel').textContent=ending?'기존 로딩 기록 (유지)':speedrun?'클리어 시간':'로딩에 쓴 시간';
    $('editBadgeHint').textContent=ending?'진엔딩 배지 추가는 캐주얼·클래식 모드 모두 가능하며, 기존 클래식 본편 시간과 날짜는 바꾸지 않습니다. 증빙 링크만 수정합니다.':speedrun?'스피드런은 세이브 전체 삭제부터 본편 엔딩까지 외부 타이머와 다시보기를 수동 확인합니다.':shortcut?'풍선컵은 로딩 클리어 배지와 풍선 숏컷 사용 기록입니다.':'명예의 전당은 본편 클리어 배지가 필수입니다. 추가 엔딩 배지는 선택입니다.';
    // Rebuild links only when the league changes; retain entered URLs and offsets.
  }
  function editorValues(){
    return {kind:$('editKind').value,gameTime:{hours:Number($('editHours').value),minutes:Number($('editMinutes').value),seconds:Number($('editSeconds').value),hundredths:$('editKind').value==='speedrun'?Number($('editHundredths').value):0},clearDate:$('editDate').value,color:$('editColor').value.trim(),hasClearBadge:$('editClear').checked,hasTrueEndingBadge:$('editEnding').checked,isRetry:$('editRetry').checked,...($('editKind').value==='speedrun'?{clipUrl:'',badgeClipUrl:'',speedrunTimingCorrection:$('editTimingCorrection').checked}:{}),...Object.fromEntries([...$('editLinks').querySelectorAll('[data-link]')].map(input=>[input.dataset.link,input.value.trim()]))};
  }
  function openEditor(row){
    if(drafts.has(row.id)){message('입력 중인 링크를 먼저 저장하거나 되돌려 주세요.','error');return;}
    editing=row;const p=row.payload;
    $('editTitle').textContent=`#${row.id} 기록 수정`;$('editIdentity').textContent=`${row.streamerName} · ${states[row.status]}`;
    $('editHint').textContent=row.kind==='ending'?'기존 본편 기록의 시간·날짜는 유지하고 진엔딩 증빙 링크만 수정합니다.':row.status==='approved'?'저장하면 승인 상태를 유지하며 리더보드에 자동으로 다시 반영됩니다. 수정 이력이 남고 관리자 확인 기록으로 표시됩니다.':'저장해도 자동 승인되지 않습니다. 증빙을 확인한 뒤 별도로 승인하거나 다시 자동 판독하세요.';
    $('editKind').value=row.kind;$('editKind').disabled=row.kind==='ending';$('editKind').querySelector('[value=ending]').disabled=row.kind!=='ending';$('editHours').value=Math.floor(p.seconds/3600);$('editMinutes').value=Math.floor(p.seconds%3600/60);$('editSeconds').value=Math.floor((p.centiseconds ?? Math.round(p.seconds*100))/100)%60;$('editHundredths').value=(p.centiseconds ?? Math.round(p.seconds*100))%100;
    $('editDate').value=p.clearDate;$('editDate').max=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    $('editTimingCorrection').checked=p.speedrunTimingCorrection===true;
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
  $('editKind').addEventListener('change',()=>{const values=Object.fromEntries([...$('editLinks').querySelectorAll('[data-link]')].map(i=>[i.dataset.link,i.value]));$('editLinks').innerHTML=linkInputs({...values,kind:$('editKind').value},'edit');syncLeague();});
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
  if(requestedEntry)$('search').value=`#${requestedEntry}`;
  refresh();
})();
