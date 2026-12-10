(() => {
  const $=id=>document.getElementById(id);
  const states={queued:'판독 대기',processing:'자동 판독 중',review:'관리자 검토',approved:'등재 승인',rejected:'취소·반려'};
  async function request(path,body) {
    const response=await fetch('/api/admin/nowloading'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    if(response.status===401){location.href='login.html';throw new Error('로그인이 필요합니다.');}
    const data=await response.json();if(!response.ok||!data.ok)throw new Error(data.error || '처리에 실패했습니다.');return data;
  }
  function paragraph(text){const p=document.createElement('p');p.textContent=text;return p;}
  function button(label,action,row){
    const b=document.createElement('button');b.className='xp-button';b.textContent=label;
    b.addEventListener('click',async()=>{
      const note=prompt(`${label}: 증빙과 시간을 확인한 뒤 처리 사유를 입력해 주세요.`, '');
      if(note===null)return;
      b.disabled=true;
      try{await request(`/entries/${row.id}/${action}`,{confirmed:true,note});await refresh();}
      catch(error){$('state').textContent=error.message;b.disabled=false;}
    });return b;
  }
  async function refresh(){
    try{
      const data=await request('/entries');
      $('state').textContent=data.publication.error ? 'Git 발행 오류가 있습니다. 다시 발행해 주세요.' : `변경 ${data.publication.revision} / Git 발행 ${data.publication.published}`;
      const fragment=document.createDocumentFragment();
      for(const row of data.rows){
        const card=document.createElement('article');card.className='nl-entry';
        const h=document.createElement('h2');h.textContent=`#${row.id} ${row.streamerName} · ${states[row.status]}`;card.append(h);
        card.append(paragraph(`${row.kind==='shortcut'?'풍선컵':'명예의 전당'} · ${row.gameTime} · ${row.clearDate} · ${row.automatic?'자동 검증':'관리자 확인'} · ${row.publishedAt?'Git 발행됨':'발행 전'}`));
        const links=document.createElement('div');links.className='toolbar';
        for(const [key,label] of [['channelUrl','채널'],['clipUrl','시간 클립'],['badgeClipUrl','배지 클립'],['vodUrl','다시보기']]){
          if(!row.payload[key])continue;
          const a=document.createElement('a');a.className='xp-button';a.textContent=label;a.href=row.payload[key];a.target='_blank';a.rel='noopener noreferrer';links.append(a);
        }
        card.append(links,paragraph(row.message));
        const detail=document.createElement('details'),summary=document.createElement('summary'),pre=document.createElement('pre');
        summary.textContent='판독 결과와 제출 정보';pre.textContent=JSON.stringify({submitted:row.payload,verification:row.report},null,2);detail.append(summary,pre);card.append(detail);
        const actions=document.createElement('div');actions.className='toolbar';
        if(row.status==='review')actions.append(button('증빙 확인 후 승인','approve',row),button('다시 자동 판독','retry',row));
        if(['review','queued','processing'].includes(row.status))actions.append(button('반려','reject',row));
        if(row.status==='approved')actions.append(button('등재 취소','revoke',row));
        card.append(actions);fragment.append(card);
      }
      $('entries').replaceChildren(fragment);
      if(!data.rows.length)$('entries').textContent='접수된 NowLoading 기록이 없습니다.';
    }catch(error){$('state').textContent=error.message;}
  }
  $('refresh').addEventListener('click',refresh);
  $('publish').addEventListener('click',async()=>{try{await request('/publish',{});await refresh();}catch(error){$('state').textContent=error.message;}});
  refresh();
})();
