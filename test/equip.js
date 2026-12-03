/* =====================================================================
 * 장비 출납 — 장비 탭
 *
 *  · 반출·반납은 "사무실 모드"에서만 된다. 사무실 모드는 장비함 QR을 찍으면 10분간 켜진다.
 *    (앱 안의 QR 스캐너로 찍거나, 휴대폰 카메라로 찍어 ?office=코드 주소로 열어도 된다)
 *  · 서버가 장비함 코드 + 휴대폰 위치로 한 번 더 확인한다.
 *  · 반납·인계 수락은 장비 사진이 있어야 끝난다.
 *  · 현장 인계는 넘기는 사람이 요청 → 받는 사람이 사진 찍고 수락해야 담당자가 바뀐다.
 * ===================================================================== */

'use strict';

var EQ = { items: [], people: [], isAdmin: false, office: {} };
var EQ_OFFICE_KEY = (window.STORE_PREFIX || '') + 'eq-office';
var EQ_OFFICE_MIN = 10;                 // 사무실 모드 유지 시간(분)
var eqSelOut = [], eqSelIn = [];        // 반출·반납 선택
var eqPhotoIn = null, eqPhotoOut = null;
var eqLoaded = false, eqTimer = null;
var eqScanned = {};                     // 이번에 장비 QR로 직접 찍은 장비(이력에 '장비QR'로 남김)

/* ---------------------------------------------------------------
 * 사무실 모드 (장비함 QR)
 * --------------------------------------------------------------- */
function eqOfficeGet(){
  try{
    var o = JSON.parse(localStorage.getItem(EQ_OFFICE_KEY) || 'null');
    if(o && o.token && Date.now() - o.at < EQ_OFFICE_MIN * 60000) return o;
  }catch(e){}
  return null;
}
function eqOfficeSet(token){
  try{ localStorage.setItem(EQ_OFFICE_KEY, JSON.stringify({ token: token, at: Date.now() })); }catch(e){}
}
function eqOfficeClear(){
  try{ localStorage.removeItem(EQ_OFFICE_KEY); }catch(e){}
}
function eqOfficeLeftMin(){
  var o = eqOfficeGet();
  return o ? Math.max(1, Math.ceil((EQ_OFFICE_MIN * 60000 - (Date.now() - o.at)) / 60000)) : 0;
}

/** 주소에 ?office=코드 가 붙어 열렸으면 사무실 모드를 켜고 주소에서 코드를 지운다. */
function eqReadOfficeParam(){
  try{
    var u = new URL(location.href);
    var t = u.searchParams.get('office');
    var e = u.searchParams.get('eq');
    if(!t && !e) return false;
    if(t) eqOfficeSet(t);
    if(e) window.EQ_OPEN_ID = e;            // 장비 QR을 휴대폰 카메라로 찍어서 연 경우
    u.searchParams.delete('office');
    u.searchParams.delete('eq');
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
    return true;
  }catch(err){ return false; }
}

/** QR 내용 → { token } (장비함) 또는 { eq } (장비) */
function eqParseQr(text){
  var s = String(text || '').trim();
  try{
    var u = new URL(s);
    if(u.searchParams.get('eq')) return { eq: u.searchParams.get('eq') };
    if(u.searchParams.get('office')) return { token: u.searchParams.get('office') };
  }catch(e){}
  if(/^EQ-\d+$/i.test(s)) return { eq: s.toUpperCase() };
  var t = eqTokenFromText(s);
  return t ? { token: t } : {};
}
function eqEquipUrl(id){
  return location.origin + location.pathname + '?eq=' + encodeURIComponent(id);
}

/**
 * 장비 QR을 찍었을 때.
 *  · 사무실 모드: 보관 중이면 반출 목록, 나가 있으면 반납 목록에 담는다 (계속 찍을 수 있음) → true
 *  · 나에게 온 인계: 받기 화면을 연다
 *  · 그 밖: 장비 정보·이력을 연다
 */
function eqHandleEquipScan(id){
  var x = eqFind(id);
  if(!x){ toast('등록되지 않은 장비 QR입니다 (' + id + ')', 'err'); return true; }
  eqScanned[x.id] = true;
  if(eqOfficeGet()){
    if(x.status === '보관'){
      if(eqSelOut.indexOf(x.id) < 0) eqSelOut.push(x.id);
      toast(x.name + ' → 반출 목록', 'ok');
    } else {
      if(eqSelIn.indexOf(x.id) < 0) eqSelIn.push(x.id);
      toast(x.name + ' → 반납 목록', 'ok');
    }
    eqRenderOffice();
    return true;
  }
  eqModalClose();
  if(x.status === '인계대기' && x.to === ME) eqAcceptDialog(x.id);
  else eqHistoryDialog(x.id);
  return false;
}
function eqScannedIds(ids){ return ids.filter(function(id){ return eqScanned[id]; }); }

/** QR 내용(주소 또는 코드)에서 장비함 코드를 뽑는다. */
function eqTokenFromText(text){
  var s = String(text || '').trim();
  try{
    var u = new URL(s);
    var t = u.searchParams.get('office');
    if(t) return t;
  }catch(e){}
  return /^[a-f0-9]{16,40}$/i.test(s) ? s : '';
}

/* ---------------------------------------------------------------
 * 위치
 * --------------------------------------------------------------- */
function eqGetPos(){
  return new Promise(function(resolve){
    if(!navigator.geolocation){ resolve({}); return; }
    navigator.geolocation.getCurrentPosition(function(p){
      resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) });
    }, function(){ resolve({}); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
  });
}

/* ---------------------------------------------------------------
 * 사진 (카메라)
 * --------------------------------------------------------------- */
function eqPickPhoto(){
  return new Promise(function(resolve, reject){
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.setAttribute('capture', 'environment');
    inp.onchange = function(){
      var f = inp.files && inp.files[0];
      if(!f){ reject(new Error('사진이 선택되지 않았습니다')); return; }
      prepareImages(f).then(function(pair){ resolve(pair.archive); }).catch(reject);
    };
    inp.click();
  });
}
function eqPhotoHtml(ph, id, label){
  return ph
    ? '<div class="eq-photo"><img src="'+ph.preview+'" alt=""><button class="photo-x" data-eqphx="'+id+'">다시</button></div>'
    : '<div class="photo-btn" data-eqph="'+id+'"><span class="em">📷</span><span>'+esc(label)+'</span></div>';
}

/* ---------------------------------------------------------------
 * 통신
 * --------------------------------------------------------------- */
function eqApply(e){
  if(!e) return;
  EQ = e;
  EQ.items = arr(e.items); EQ.people = arr(e.people);
  EQ.office = e.office || {};
  eqLoaded = true;
  // 사라진 장비는 선택에서 뺀다
  eqSelOut = eqSelOut.filter(function(id){ return eqFind(id) && eqFind(id).status === '보관'; });
  eqSelIn = eqSelIn.filter(function(id){ return eqFind(id) && eqFind(id).status !== '보관'; });
  eqRender();
}
function eqLoad(){
  if(!online()){ eqRender(); return Promise.resolve(); }
  return api('equipBoot').then(eqApply).catch(function(e){ toast('장비 목록 실패: ' + e.message, 'err'); });
}
function eqCall(action, payload, okMsg){
  if(!online()){ toast('장비 처리는 인터넷 연결이 필요합니다', 'err'); return Promise.reject(new Error('offline')); }
  return api(action, payload).then(function(r){
    eqApply(r && r.equip);
    if(okMsg) toast(okMsg, 'ok');
    return r;
  }).catch(function(e){
    toast(e.message, 'err');
    // 서버에서는 처리됐는데 응답만 못 받았을 수 있으니 현재 상태를 다시 받아온다
    eqLoad();
    throw e;
  });
}
function eqFind(id){ return EQ.items.filter(function(x){ return x.id === id; })[0]; }

/* ---------------------------------------------------------------
 * 화면
 * --------------------------------------------------------------- */
function equipShow(){
  eqRender();
  eqLoad().then(function(){
    // 장비 QR을 휴대폰 카메라로 찍어서 연 경우: 그 장비를 바로 연다
    if(window.EQ_OPEN_ID && eqLoaded){
      var id = window.EQ_OPEN_ID; window.EQ_OPEN_ID = '';
      eqHandleEquipScan(id);
    }
  });
  clearInterval(eqTimer);
  eqTimer = setInterval(function(){
    if(!$('page-equip').classList.contains('on')){ clearInterval(eqTimer); return; }
    eqRenderMode();
  }, 30000);
}

var EQ_BADGE = { '보관':'ok', '반출중':'acc', '인계대기':'warn', '외부':'dim', '분실':'bad' };
function eqOverdue(x){ return x.status !== '보관' && x.due && x.due < today(); }
function eqBadge(x){
  var cls = eqOverdue(x) ? 'bad' : (EQ_BADGE[x.status] || 'dim');
  return '<span class="eq-badge '+cls+'">' + esc(eqOverdue(x) ? '반납지연' : x.status) + '</span>';
}

function eqRender(){
  if(!$('page-equip')) return;
  eqRenderMode();
  eqRenderIncoming();
  eqRenderMine();
  eqRenderOffice();
  eqRenderAll();
  eqRenderAdmin();
}

function eqRenderMode(){
  var box = $('eqMode');
  var o = eqOfficeGet();
  if(o){
    box.innerHTML = '<div class="eq-mode on"><div><b>🏢 사무실 모드</b><br><span>'
      + eqOfficeLeftMin() + '분 남음 · 장비함 앞에서 반출·반납하세요</span></div>'
      + '<div class="eq-acts"><button class="mini hot" id="eqScanEq">📷 장비 QR</button>'
      + '<button class="mini" id="eqModeOff">끝내기</button></div></div>';
    $('eqModeOff').onclick = function(){ eqOfficeClear(); eqRender(); };
    $('eqScanEq').onclick = eqOpenScanner;
  } else {
    box.innerHTML = '<div class="eq-mode"><div><b>반출·반납은 장비함에서</b><br>'
      + '<span>사무실 장비함의 QR을 찍으면 반출·반납 화면이 열립니다</span></div>'
      + '<button class="btn" id="eqScanBtn" style="flex:0 0 auto;padding:11px 14px;font-size:14px">📷 QR 찍기</button></div>';
    $('eqScanBtn').onclick = eqOpenScanner;
  }
  // 사무실 모드가 끝나면 반출·반납 카드를 숨긴다
  var show = !!o;
  $('eqOfficeCards').hidden = !show;
}

function eqRenderIncoming(){
  var list = EQ.items.filter(function(x){ return x.status === '인계대기' && x.to === ME; });
  var card = $('eqIncomingCard');
  card.hidden = !list.length;
  if(!list.length) return;
  $('eqIncoming').innerHTML = list.map(function(x){
    return '<div class="eq-row"><div class="body"><div class="t1">' + esc(x.name) + '</div>'
      + '<div class="t2">' + esc(x.holder) + ' 님이 넘김 · ' + esc(x.site || '-') + (x.due ? ' · ~' + esc(x.due) : '') + '</div></div>'
      + '<div class="eq-acts"><button class="mini" data-eqrej="'+esc(x.id)+'">거절</button>'
      + '<button class="mini hot" data-eqacc="'+esc(x.id)+'">받기</button></div></div>';
  }).join('');
  bindAll('[data-eqacc]', function(el){ eqAcceptDialog(el.dataset.eqacc); });
  bindAll('[data-eqrej]', function(el){
    var x = eqFind(el.dataset.eqrej);
    if(!x || !confirm(x.name + ' 인계를 거절할까요?\n담당자는 ' + x.holder + ' 님으로 그대로 남습니다.')) return;
    eqCall('equipCancel', { ids: [x.id] }, '인계를 거절했습니다').catch(function(){});
  });
}

function eqRenderMine(){
  var list = EQ.items.filter(function(x){ return x.holder === ME && (x.status === '반출중' || x.status === '인계대기'); });
  $('eqMine').innerHTML = list.length ? list.map(function(x){
    var act = x.status === '인계대기'
      ? '<button class="mini" data-eqcan="'+esc(x.id)+'">인계 취소</button>'
      : '<button class="mini" data-eqgive="'+esc(x.id)+'">인계</button>';
    return '<div class="eq-row"><div class="body"><div class="t1">' + esc(x.name) + ' ' + eqBadge(x) + '</div>'
      + '<div class="t2">' + esc(x.site || '-') + (x.due ? ' · 반납 예정 ' + esc(x.due) : '')
      + (x.status === '인계대기' ? ' · ' + esc(x.to) + ' 님 수락 대기' : '') + '</div></div>'
      + '<div class="eq-acts">' + act + '</div></div>';
  }).join('') : '<div class="empty">가지고 있는 장비가 없습니다</div>';
  bindAll('[data-eqgive]', function(el){ eqHandoverDialog(el.dataset.eqgive); });
  bindAll('[data-eqcan]', function(el){
    var x = eqFind(el.dataset.eqcan);
    if(!x || !confirm(x.name + ' 인계 요청을 취소할까요?')) return;
    eqCall('equipCancel', { ids: [x.id] }, '인계 요청을 취소했습니다').catch(function(){});
  });
}

function eqChips(list, sel, attr){
  return list.length ? list.map(function(x){
    var on = sel.indexOf(x.id) >= 0;
    return '<div class="chip sm' + (on ? ' on' : '') + '" ' + attr + '="' + esc(x.id) + '">' + (on && eqScanned[x.id] ? '▣ ' : '') + esc(x.name)
      + (x.holder ? '<span class="g">' + esc(x.holder) + '</span>' : '') + '</div>';
  }).join('') : '<div class="hint">해당 장비가 없습니다</div>';
}

function eqRenderOffice(){
  if(!eqOfficeGet()) return;
  // ---- 반출 ----
  var avail = EQ.items.filter(function(x){ return x.status === '보관'; });
  $('eqOutChips').innerHTML = eqChips(avail, eqSelOut, 'data-eqout');
  bindAll('[data-eqout]', function(el){ eqToggle(eqSelOut, el.dataset.eqout); eqRenderOffice(); });
  var ts = $('eqTrip');
  if(!ts.dataset.filled){
    var trips = (BOOT.trips || []).filter(function(t){ return t.kind !== '사무실' && (!t.end || t.end >= today()); });
    ts.innerHTML = '<option value="">출장 연결 안 함</option>' + trips.map(function(t){
      return '<option value="'+esc(t.id)+'">' + esc(t.name) + '</option>';
    }).join('');
    ts.dataset.filled = '1';
  }
  $('eqOutPhoto').innerHTML = eqPhotoHtml(eqPhotoOut, 'out', '장비 사진 (선택)');
  $('eqOutBtn').textContent = eqSelOut.length ? '반출 (' + eqSelOut.length + '개)' : '반출';

  // ---- 반납 ----
  var back = EQ.items.filter(function(x){ return x.status !== '보관'; });
  $('eqInChips').innerHTML = eqChips(back, eqSelIn, 'data-eqin');
  bindAll('[data-eqin]', function(el){ eqToggle(eqSelIn, el.dataset.eqin); eqRenderOffice(); });
  $('eqInPhoto').innerHTML = eqPhotoHtml(eqPhotoIn, 'in', '장비함에 넣은 장비 사진 (필수)');
  $('eqInBtn').textContent = eqSelIn.length ? '반납 (' + eqSelIn.length + '개)' : '반납';

  bindAll('[data-eqph]', function(el){
    eqPickPhoto().then(function(ph){
      if(el.dataset.eqph === 'in') eqPhotoIn = ph; else eqPhotoOut = ph;
      eqRenderOffice();
    }).catch(function(e){ toast(e.message, 'err'); });
  });
  bindAll('[data-eqphx]', function(el){
    if(el.dataset.eqphx === 'in') eqPhotoIn = null; else eqPhotoOut = null;
    eqRenderOffice();
  });
}

function eqRenderAll(){
  var q = String(($('eqSearch') || {}).value || '').trim().toLowerCase();
  var order = { '분실':0, '인계대기':1, '반출중':2, '외부':3, '보관':4 };
  var list = EQ.items.filter(function(x){
    return !q || (x.name + ' ' + x.holder + ' ' + x.site + ' ' + x.sn + ' ' + x.status).toLowerCase().indexOf(q) >= 0;
  }).sort(function(a, b){
    var oa = eqOverdue(a) ? -1 : order[a.status], ob = eqOverdue(b) ? -1 : order[b.status];
    return oa - ob || String(a.name).localeCompare(String(b.name), 'ko');
  });
  var cnt = {};
  EQ.items.forEach(function(x){ cnt[x.status] = (cnt[x.status] || 0) + 1; });
  var late = EQ.items.filter(eqOverdue).length;
  $('eqSummary').textContent = '보관 ' + (cnt['보관']||0) + ' · 반출 ' + ((cnt['반출중']||0) + (cnt['인계대기']||0))
    + (late ? ' · 지연 ' + late : '') + ((cnt['외부']||0) ? ' · 외부 ' + cnt['외부'] : '') + ((cnt['분실']||0) ? ' · 분실 ' + cnt['분실'] : '');
  $('eqAll').innerHTML = !eqLoaded ? '<div class="empty">불러오는 중…</div>' : (list.length ? list.map(function(x){
    var sub = x.status === '보관' ? '사무실 장비함' + (x.sn ? ' · ' + x.sn : '')
      : (esc(x.holder) + (x.status === '인계대기' ? ' → ' + esc(x.to) : '') + ' · ' + esc(x.site || '-')
        + (x.due ? ' · ~' + esc(x.due) : ''));
    return '<div class="item' + (eqOverdue(x) ? ' warn' : '') + '" data-eqhist="'+esc(x.id)+'">'
      + '<div class="body"><div class="t1">' + esc(x.name) + '</div><div class="t2">' + sub + '</div></div>'
      + '<div class="right">' + eqBadge(x) + '</div></div>';
  }).join('') : '<div class="empty">장비가 없습니다</div>');
  bindAll('[data-eqhist]', function(el){ eqHistoryDialog(el.dataset.eqhist); });
}

function eqRenderAdmin(){
  var card = $('eqAdminCard');
  card.hidden = !EQ.isAdmin;
  if(!EQ.isAdmin) return;
  var o = EQ.office || {};
  $('eqAdminInfo').innerHTML =
    '<div class="kv"><span class="k">위치 확인</span><span class="v">' + (o.gps ? '켜짐 · 반경 ' + (o.radius||300) + 'm' : '꺼짐') + '</span></div>'
    + '<div class="kv"><span class="k">사무실 위치</span><span class="v">' + (o.hasLocation ? '등록됨' : '<span style="color:var(--warn)">미등록</span>') + '</span></div>';
}

function bindAll(sel, fn){
  Array.prototype.forEach.call(document.querySelectorAll(sel), function(el){ el.onclick = function(e){ e.stopPropagation(); fn(el); }; });
}
function eqToggle(list, id){
  var i = list.indexOf(id);
  if(i >= 0) list.splice(i, 1); else list.push(id);
}

/* ---------------------------------------------------------------
 * 처리
 * --------------------------------------------------------------- */
function eqBusy(btn, on, label){
  btn.disabled = on;
  if(on){ btn._t = btn.textContent; btn.innerHTML = '<span class="spin"></span> ' + (label || '처리 중…'); }
  else if(btn._t) btn.textContent = btn._t;
}

function eqOfficePayload(){
  var o = eqOfficeGet();
  if(!o) return Promise.reject(new Error('사무실 모드가 끝났습니다. 장비함 QR을 다시 찍어 주세요.'));
  return eqGetPos().then(function(pos){
    return { token: o.token, lat: pos.lat, lng: pos.lng, acc: pos.acc };
  });
}

function eqDoCheckout(){
  if(!eqSelOut.length){ toast('반출할 장비를 고르세요', 'err'); return; }
  var due = $('eqDue').value, site = $('eqSite').value.trim(), tripId = $('eqTrip').value;
  if(!due){ toast('반납 예정일을 입력하세요', 'err'); return; }
  if(!site && !tripId){ toast('현장(사용처)을 입력하거나 출장을 고르세요', 'err'); return; }
  var btn = $('eqOutBtn');
  eqBusy(btn, true, '위치 확인 중…');
  eqOfficePayload().then(function(office){
    return eqCall('equipCheckout', {
      ids: eqSelOut.slice(), scanned: eqScannedIds(eqSelOut), tripId: tripId, site: site, due: due, memo: $('eqOutMemo').value.trim(),
      office: office, photo: eqPhotoOut ? { data: eqPhotoOut.data, mimeType: eqPhotoOut.mimeType } : null,
    }, '반출 완료 · ' + eqSelOut.length + '개');
  }).then(function(){
    eqSelOut.forEach(function(id){ delete eqScanned[id]; });
    eqSelOut = []; eqPhotoOut = null; $('eqOutMemo').value = '';
    eqRender();
  }).catch(function(e){ if(e && e.message && e.message !== 'offline') toast(e.message, 'err'); })
    .then(function(){ eqBusy(btn, false); eqRenderOffice(); });
}

function eqDoReturn(){
  if(!eqSelIn.length){ toast('반납할 장비를 고르세요', 'err'); return; }
  if(!eqPhotoIn){ toast('장비함에 넣은 장비 사진을 찍어 주세요', 'err'); return; }
  var btn = $('eqInBtn');
  eqBusy(btn, true, '위치 확인 중…');
  eqOfficePayload().then(function(office){
    return eqCall('equipReturn', {
      ids: eqSelIn.slice(), scanned: eqScannedIds(eqSelIn), office: office, memo: $('eqInMemo').value.trim(),
      photo: { data: eqPhotoIn.data, mimeType: eqPhotoIn.mimeType },
    }, '반납 완료 · ' + eqSelIn.length + '개');
  }).then(function(){
    eqSelIn.forEach(function(id){ delete eqScanned[id]; });
    eqSelIn = []; eqPhotoIn = null; $('eqInMemo').value = '';
    eqRender();
  }).catch(function(e){ if(e && e.message && e.message !== 'offline') toast(e.message, 'err'); })
    .then(function(){ eqBusy(btn, false); eqRenderOffice(); });
}

/* ---------------------------------------------------------------
 * 대화상자 (#sheetModal 재사용)
 * --------------------------------------------------------------- */
function eqModal(html){
  var box = $('sheetModal');
  box.hidden = false;
  box.innerHTML = '<div class="modal-box">' + html + '</div>';
  box.onclick = function(e){ if(e.target === box) eqModalClose(); };
  return box;
}
function eqModalClose(){
  var box = $('sheetModal');
  box.hidden = true; box.innerHTML = ''; box.onclick = null;
  eqStopScan();
}

function eqHandoverDialog(id){
  var x = eqFind(id); if(!x) return;
  var people = EQ.people.filter(function(n){ return n !== ME; });
  var pick = '';
  eqModal('<h2 class="eq-h">' + esc(x.name) + ' 인계</h2>'
    + '<div class="hint" style="margin:0 0 10px">받는 사람이 앱에서 사진을 찍고 수락해야 담당자가 바뀝니다. 그 전까지 책임은 본인에게 있습니다.</div>'
    + '<label>받을 사람</label><div class="chips" id="eqTo">' + people.map(function(n){
        return '<div class="chip sm" data-eqto="'+esc(n)+'">' + esc(n) + '</div>'; }).join('') + '</div>'
    + '<div class="field" style="margin-top:12px"><label>메모 (선택)</label><input id="eqGiveMemo" placeholder="예) 대방 현장에서 전달"></div>'
    + '<div class="row2" style="margin-top:14px"><button class="btn ghost wide" id="eqX">닫기</button>'
    + '<button class="btn wide" id="eqGo">인계 요청</button></div>');
  bindAll('[data-eqto]', function(el){
    pick = el.dataset.eqto;
    Array.prototype.forEach.call(document.querySelectorAll('[data-eqto]'), function(c){ c.classList.toggle('on', c === el); });
  });
  $('eqX').onclick = eqModalClose;
  $('eqGo').onclick = function(){
    if(!pick){ toast('받을 사람을 고르세요', 'err'); return; }
    var btn = $('eqGo'); eqBusy(btn, true);
    eqGetPos().then(function(pos){
      return eqCall('equipHandover', { ids: [x.id], to: pick, lat: pos.lat, lng: pos.lng, memo: $('eqGiveMemo').value.trim() },
        pick + ' 님에게 인계를 요청했습니다');
    }).then(eqModalClose).catch(function(){ eqBusy(btn, false); });
  };
}

function eqAcceptDialog(id){
  var x = eqFind(id); if(!x) return;
  var ph = null;
  function draw(){
    $('eqAccPh').innerHTML = eqPhotoHtml(ph, 'acc', '받은 장비 사진 (필수)');
    bindAll('#eqAccPh [data-eqph]', function(){ eqPickPhoto().then(function(p){ ph = p; draw(); }).catch(function(e){ toast(e.message, 'err'); }); });
    bindAll('#eqAccPh [data-eqphx]', function(){ ph = null; draw(); });
  }
  eqModal('<h2 class="eq-h">' + esc(x.name) + ' 받기</h2>'
    + '<div class="hint" style="margin:0 0 10px">' + esc(x.holder) + ' 님에게서 받는 장비입니다. 실물을 확인하고 사진을 찍어 주세요.</div>'
    + '<div id="eqAccPh"></div>'
    + '<div class="row2" style="margin-top:12px"><div class="field"><label>현장</label><input id="eqAccSite" value="'+esc(x.site)+'"></div>'
    + '<div class="field"><label>반납 예정일</label><input type="date" id="eqAccDue" value="'+esc(x.due)+'"></div></div>'
    + '<div class="row2" style="margin-top:14px"><button class="btn ghost wide" id="eqX">닫기</button>'
    + '<button class="btn wide" id="eqGo">받기 완료</button></div>');
  draw();
  $('eqX').onclick = eqModalClose;
  $('eqGo').onclick = function(){
    if(!ph){ toast('받은 장비 사진을 찍어 주세요', 'err'); return; }
    var btn = $('eqGo'); eqBusy(btn, true);
    eqGetPos().then(function(pos){
      return eqCall('equipAccept', {
        ids: [x.id], scanned: eqScannedIds([x.id]), site: $('eqAccSite').value.trim(), due: $('eqAccDue').value,
        lat: pos.lat, lng: pos.lng, photo: { data: ph.data, mimeType: ph.mimeType },
      }, x.name + ' 을(를) 받았습니다');
    }).then(eqModalClose).catch(function(){ eqBusy(btn, false); });
  };
}

function eqHistoryDialog(id){
  var x = eqFind(id); if(!x) return;
  var admin = EQ.isAdmin
    ? '<div class="eq-admin"><h2 class="eq-h" style="font-size:13px">관리자 수정 <span class="sub">예외 처리 · 사유 필수</span></h2>'
      + '<div class="row2"><div class="field"><label>상태</label><select id="eqAdSt">'
      + ['보관','반출중','인계대기','외부','분실'].map(function(s){ return '<option' + (s === x.status ? ' selected' : '') + '>' + s + '</option>'; }).join('')
      + '</select></div><div class="field"><label>담당자</label><select id="eqAdHo"><option value="">없음</option>'
      + EQ.people.map(function(n){ return '<option' + (n === x.holder ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('')
      + '</select></div></div>'
      + '<div class="row2"><div class="field"><label>현장</label><input id="eqAdSi" value="'+esc(x.site)+'"></div>'
      + '<div class="field"><label>반납 예정일</label><input type="date" id="eqAdDu" value="'+esc(x.due)+'"></div></div>'
      + '<div class="field" id="eqAdToBox"' + (x.status === '인계대기' ? '' : ' hidden') + '><label>인계 받을 사람</label><select id="eqAdTo"><option value=""></option>'
      + EQ.people.map(function(n){ return '<option' + (n === x.to ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="field"><label>사유</label><input id="eqAdMemo" placeholder="예) QR 미처리 반납 확인, 교정 업체 발송"></div>'
      + '<button class="btn" id="eqAdGo" style="width:100%">관리자 수정 저장</button></div>'
    : '';
  eqModal('<h2 class="eq-h">' + esc(x.name) + ' ' + eqBadge(x) + '</h2>'
    + '<div class="kv"><span class="k">S/N</span><span class="v">' + esc(x.sn || '-') + '</span></div>'
    + (x.cal ? '<div class="kv"><span class="k">교정일</span><span class="v">' + esc(x.cal) + '</span></div>' : '')
    + (x.status !== '보관' ? '<div class="kv"><span class="k">담당자</span><span class="v">' + esc(x.holder || '-') + '</span></div>'
      + '<div class="kv"><span class="k">현장</span><span class="v">' + esc(x.site || '-') + '</span></div>'
      + '<div class="kv"><span class="k">반납 예정</span><span class="v">' + esc(x.due || '-') + '</span></div>' : '')
    + '<div class="eq-dlg-acts">'
      + (x.holder === ME && x.status === '반출중' ? '<button class="mini hot" id="eqDGive">인계하기</button>' : '')
      + (x.status === '인계대기' && x.to === ME ? '<button class="mini hot" id="eqDAcc">받기</button>' : '')
      + (EQ.isAdmin ? '<button class="mini" id="eqDLabel">QR 라벨 출력</button>' : '')
    + '</div>'
    + '<h2 class="eq-h" style="font-size:13px;margin-top:16px">이력</h2><div id="eqHist"><div class="empty"><span class="spin"></span></div></div>'
    + admin
    + '<button class="btn ghost wide" id="eqX" style="margin-top:14px">닫기</button>');
  $('eqX').onclick = eqModalClose;
  if($('eqDGive')) $('eqDGive').onclick = function(){ eqModalClose(); eqHandoverDialog(x.id); };
  if($('eqDAcc')) $('eqDAcc').onclick = function(){ eqModalClose(); eqAcceptDialog(x.id); };
  if($('eqDLabel')) $('eqDLabel').onclick = function(){ eqPrintLabels([x.id]); };
  api('equipHistory', { id: x.id }).then(function(list){
    list = arr(list);
    $('eqHist').innerHTML = list.length ? list.map(function(h){
      return '<div class="eq-hrow"><div><b>' + esc(h.kind) + '</b> · ' + esc(h.by)
        + (h.kind === '반출' ? '<div class="t2">' + esc(h.site || '-') + (h.due ? ' · ~' + esc(h.due) : '') + '</div>' : '')
        + (h.memo ? '<div class="t2">' + esc(h.memo) + '</div>' : '')
        + (h.check ? '<div class="t2">확인: ' + esc(h.check) + '</div>' : '')
        + '</div><div class="r">' + esc(h.at) + (h.photo ? '<br><a href="'+esc(h.photo)+'" target="_blank" rel="noopener">사진</a>' : '') + '</div></div>';
    }).join('') : '<div class="empty">이력이 없습니다</div>';
  }).catch(function(e){ $('eqHist').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });

  if(EQ.isAdmin){
    $('eqAdSt').onchange = function(){ $('eqAdToBox').hidden = this.value !== '인계대기'; };
    $('eqAdGo').onclick = function(){
      var memo = $('eqAdMemo').value.trim();
      if(!memo){ toast('사유를 입력하세요', 'err'); return; }
      var btn = $('eqAdGo'); eqBusy(btn, true);
      eqCall('equipAdminSet', {
        id: x.id, status: $('eqAdSt').value, holder: $('eqAdHo').value, to: $('eqAdTo').value,
        site: $('eqAdSi').value.trim(), due: $('eqAdDu').value, memo: memo,
      }, '관리자 수정 완료').then(eqModalClose).catch(function(){ eqBusy(btn, false); });
    };
  }
}

/* ---- 관리자: 장비함 QR / 사무실 위치 / 장비 추가 ---- */
function eqOfficeUrl(){
  var base = location.origin + location.pathname;
  return base + '?office=' + encodeURIComponent(EQ.office.token || '');
}
function eqQrDialog(){
  if(!EQ.office || !EQ.office.token){ toast('관리자만 볼 수 있습니다', 'err'); return; }
  var url = eqOfficeUrl();
  var qr = qrcode(0, 'M'); qr.addData(url); qr.make();
  eqModal('<h2 class="eq-h">장비함 QR</h2>'
    + '<div class="eq-qr">' + qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true }) + '</div>'
    + '<div class="hint">이 QR을 출력해 <b>사무실 장비함 안쪽</b>에 붙이세요. 사진으로 퍼지면 엑셀 시트 메뉴 '
    + '[출장경비 → 장비함 QR 코드 새로 발급]으로 바꿀 수 있습니다.</div>'
    + '<div class="row2" style="margin-top:14px"><button class="btn ghost wide" id="eqX">닫기</button>'
    + '<button class="btn wide" id="eqPrint">인쇄</button></div>');
  $('eqX').onclick = eqModalClose;
  $('eqPrint').onclick = function(){
    var w = window.open('', '_blank');
    if(!w){ toast('팝업이 막혀 있습니다', 'err'); return; }
    w.document.write('<html><head><title>장비함 QR</title><style>body{font-family:sans-serif;text-align:center;padding:30px}'
      + 'svg{width:70mm;height:70mm}h1{font-size:22px}</style></head><body><h1>장비 반출·반납</h1>'
      + qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true })
      + '<p>출장경비 앱 → 장비 탭 → 📷 QR 찍기</p></body></html>');
    w.document.close(); w.focus(); setTimeout(function(){ w.print(); }, 300);
  };
}
function eqSetOfficeHere(){
  if(!confirm('지금 서 있는 곳을 사무실(장비함) 위치로 등록할까요?\n반드시 사무실 장비함 앞에서 누르세요.')) return;
  var btn = $('eqHereBtn'); eqBusy(btn, true, '위치 확인 중…');
  eqGetPos().then(function(pos){
    if(pos.lat == null) throw new Error('위치를 받을 수 없습니다. 위치 권한을 허용해 주세요.');
    return eqCall('equipSetOffice', { lat: pos.lat, lng: pos.lng }, '사무실 위치를 등록했습니다 (오차 약 ' + pos.acc + 'm)');
  }).catch(function(e){ if(e && e.message) toast(e.message, 'err'); })
    .then(function(){ eqBusy(btn, false); });
}
function eqGpsToggle(){
  var on = !(EQ.office && EQ.office.gps);
  if(!confirm('위치 확인을 ' + (on ? '켤' : '끌') + '까요?' + (on ? '' : '\n끄면 장비함 QR만으로 반출·반납이 됩니다.'))) return;
  eqCall('equipSetOffice', { gps: on }, '위치 확인 ' + (on ? '켜짐' : '꺼짐')).catch(function(){});
}
function eqAddDialog(){
  eqModal('<h2 class="eq-h">장비 추가</h2>'
    + '<div class="field"><label>장비명</label><input id="eqNmName" placeholder="예) 슈미트해머 1호기"></div>'
    + '<div class="row2"><div class="field"><label>분류</label><input id="eqNmCat" placeholder="진단장비"></div>'
    + '<div class="field"><label>S/N</label><input id="eqNmSn"></div></div>'
    + '<div class="row2"><div class="field"><label>교정일</label><input type="date" id="eqNmCal"></div>'
    + '<div class="field"><label>메모</label><input id="eqNmMemo"></div></div>'
    + '<div class="row2" style="margin-top:14px"><button class="btn ghost wide" id="eqX">닫기</button>'
    + '<button class="btn wide" id="eqGo">추가</button></div>');
  $('eqX').onclick = eqModalClose;
  $('eqGo').onclick = function(){
    var btn = $('eqGo'); eqBusy(btn, true);
    eqCall('equipAdd', { name: $('eqNmName').value.trim(), cat: $('eqNmCat').value.trim(), sn: $('eqNmSn').value.trim(),
      cal: $('eqNmCal').value, memo: $('eqNmMemo').value.trim() }, '장비를 추가했습니다')
      .then(eqModalClose).catch(function(){ eqBusy(btn, false); });
  };
}

/* ---------------------------------------------------------------
 * QR 스캐너 (앱 안에서 카메라로 장비함 QR 찍기)
 * --------------------------------------------------------------- */
var eqStream = null, eqRaf = 0;
function eqLoadJsQR(){
  if(window.jsQR) return Promise.resolve();
  return new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = './lib/jsqr.min.js';
    s.onload = function(){ resolve(); };
    s.onerror = function(){ reject(new Error('QR 인식 모듈을 불러오지 못했습니다')); };
    document.head.appendChild(s);
  });
}
function eqStopScan(){
  cancelAnimationFrame(eqRaf);
  if(eqStream){ eqStream.getTracks().forEach(function(t){ t.stop(); }); eqStream = null; }
}
function eqOpenScanner(){
  eqModal('<h2 class="eq-h">QR 찍기</h2>'
    + '<div class="eq-scan"><video id="eqVideo" playsinline muted></video><div class="eq-frame"></div></div>'
    + '<div class="hint" id="eqScanMsg">' + (eqOfficeGet()
        ? '사무실 모드입니다. <b>장비 QR</b>을 차례로 찍으면 반출·반납 목록에 담깁니다.'
        : '<b>장비함 QR</b>을 찍으면 사무실 모드가 켜지고, <b>장비 QR</b>을 찍으면 그 장비가 열립니다.') + '</div>'
    + '<div class="chips" id="eqScanList" style="margin-top:8px"></div>'
    + '<button class="btn ghost wide" id="eqX" style="margin-top:12px">' + (eqOfficeGet() ? '다 찍었어요' : '닫기') + '</button>');
  $('eqX').onclick = function(){
    eqModalClose();
    if(eqOfficeGet()) setTimeout(function(){ var el = $('eqOfficeCards'); if(el) el.scrollIntoView({ behavior: 'smooth' }); }, 150);
  };
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    $('eqScanMsg').innerHTML = '이 브라우저는 카메라를 쓸 수 없습니다. <b>휴대폰 카메라 앱</b>으로 QR을 찍어 열어 주세요.';
    return;
  }
  var lastText = '', lastAt = 0;
  var drawList = function(){
    var el = $('eqScanList'); if(!el) return;
    var ids = eqSelOut.concat(eqSelIn).filter(function(id){ return eqScanned[id]; });
    el.innerHTML = ids.map(function(id){
      var x = eqFind(id);
      return '<div class="chip sm on">' + (eqSelOut.indexOf(id) >= 0 ? '반출 · ' : '반납 · ') + esc(x ? x.name : id) + '</div>';
    }).join('');
  };
  eqLoadJsQR().then(function(){
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  }).then(function(stream){
    eqStream = stream;
    var v = $('eqVideo');
    if(!v){ eqStopScan(); return; }
    v.srcObject = stream;
    v.play();
    var c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
    var tick = function(){
      if(!eqStream) return;
      if(v.readyState >= 2 && v.videoWidth){
        var w = 480, h = Math.round(v.videoHeight * w / v.videoWidth);
        c.width = w; c.height = h;
        ctx.drawImage(v, 0, 0, w, h);
        var code = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        if(code && code.data && (code.data !== lastText || Date.now() - lastAt > 2500)){
          lastText = code.data; lastAt = Date.now();
          var q = eqParseQr(code.data);
          if(navigator.vibrate && (q.token || q.eq)) navigator.vibrate(60);
          if(q.token){
            eqOfficeSet(q.token);
            eqRender();
            toast('사무실 모드를 켰습니다 (' + EQ_OFFICE_MIN + '분)', 'ok');
            $('eqScanMsg').innerHTML = '사무실 모드가 켜졌습니다. 이어서 <b>장비 QR</b>을 찍거나, 다 찍었으면 아래 버튼을 누르세요.';
            $('eqX').textContent = '다 찍었어요';
          } else if(q.eq){
            var keep = eqHandleEquipScan(q.eq);
            if(!keep) return;               // 장비 화면을 열었으면 스캐너는 닫힌 상태
            drawList();
          } else {
            $('eqScanMsg').textContent = '이 앱의 장비함·장비 QR이 아닙니다.';
          }
        }
      }
      eqRaf = requestAnimationFrame(tick);
    };
    tick();
  }).catch(function(e){
    var m = $('eqScanMsg');
    if(m) m.innerHTML = '카메라를 열 수 없습니다 (' + esc(e.message || e.name) + ').<br>'
      + '카메라 권한을 허용하거나, <b>휴대폰 카메라 앱</b>으로 QR을 찍어 열어 주세요.';
  });
}

/* ---- 관리자: 장비 QR 라벨 출력 ---- */
function eqLabelDialog(){
  var sel = EQ.items.map(function(x){ return x.id; });
  var draw = function(){
    $('eqLblChips').innerHTML = EQ.items.map(function(x){
      return '<div class="chip sm' + (sel.indexOf(x.id) >= 0 ? ' on' : '') + '" data-eqlbl="' + esc(x.id) + '">' + esc(x.name) + '</div>';
    }).join('') || '<div class="hint">등록된 장비가 없습니다</div>';
    bindAll('[data-eqlbl]', function(el){ eqToggle(sel, el.dataset.eqlbl); draw(); });
    $('eqGo').textContent = '라벨 인쇄 (' + sel.length + '개)';
  };
  eqModal('<h2 class="eq-h">장비 QR 라벨 출력</h2>'
    + '<div class="hint" style="margin:0 0 10px">A4 한 장에 24칸(3×8, 칸당 약 64×34mm) 라벨지 기준입니다. 일반 종이에 뽑아 잘라 붙여도 됩니다.</div>'
    + '<div class="row2" style="margin-bottom:8px"><button class="mini" id="eqLblAll">전체 선택</button><button class="mini" id="eqLblNone">전체 해제</button></div>'
    + '<div class="chips" id="eqLblChips"></div>'
    + '<div class="row2" style="margin-top:14px"><button class="btn ghost wide" id="eqX">닫기</button>'
    + '<button class="btn wide" id="eqGo">라벨 인쇄</button></div>');
  $('eqX').onclick = eqModalClose;
  $('eqLblAll').onclick = function(){ sel = EQ.items.map(function(x){ return x.id; }); draw(); };
  $('eqLblNone').onclick = function(){ sel = []; draw(); };
  $('eqGo').onclick = function(){
    if(!sel.length){ toast('출력할 장비를 고르세요', 'err'); return; }
    eqPrintLabels(sel.slice());
  };
  draw();
}

function eqPrintLabels(ids){
  var items = ids.map(eqFind).filter(Boolean);
  if(!items.length) return;
  var w = window.open('', '_blank');
  if(!w){ toast('팝업이 막혀 있습니다. 팝업을 허용해 주세요', 'err'); return; }
  var cells = items.map(function(x){
    var qr = qrcode(0, 'M'); qr.addData(eqEquipUrl(x.id)); qr.make();
    return '<div class="lb"><div class="q">' + qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true }) + '</div>'
      + '<div class="t"><div class="n">' + esc(x.name) + '</div><div class="i">' + esc(x.id) + (x.sn ? ' · ' + esc(x.sn) : '') + '</div>'
      + '<div class="c">에인 장비 · 앱에서 QR 찍기</div></div></div>';
  }).join('');
  w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>장비 QR 라벨</title><style>'
    + '@page{size:A4;margin:12mm 7mm}body{margin:0;font-family:"Malgun Gothic",sans-serif}'
    + '.g{display:grid;grid-template-columns:repeat(3,64mm);grid-auto-rows:34mm;gap:0 2.5mm}'
    + '.lb{display:flex;align-items:center;gap:2.5mm;padding:2mm 3mm;box-sizing:border-box;overflow:hidden;border:1px dashed #ccc}'
    + '.q{width:28mm;height:28mm;flex:0 0 28mm}.q svg{width:100%;height:100%}'
    + '.t{min-width:0}.n{font-size:11pt;font-weight:700;line-height:1.2;word-break:keep-all}'
    + '.i{font-size:8pt;color:#333;margin-top:1mm}.c{font-size:6.5pt;color:#777;margin-top:1.5mm}'
    + '@media print{.lb{border:none}}</style></head><body><div class="g">' + cells + '</div></body></html>');
  w.document.close(); w.focus();
  setTimeout(function(){ w.print(); }, 400);
}

/* ---------------------------------------------------------------
 * 초기화
 * --------------------------------------------------------------- */
function equipInit(){
  var fromQr = eqReadOfficeParam();
  $('eqOutBtn').onclick = eqDoCheckout;
  $('eqInBtn').onclick = eqDoReturn;
  $('eqSearch').oninput = eqRenderAll;
  $('eqReload').onclick = function(){ eqLoad().then(function(){ toast('장비 목록을 새로 받았습니다', 'ok'); }); };
  $('eqQrBtn').onclick = eqQrDialog;
  $('eqHereBtn').onclick = eqSetOfficeHere;
  $('eqGpsBtn').onclick = eqGpsToggle;
  $('eqAddBtn').onclick = eqAddDialog;
  $('eqLabelBtn').onclick = eqLabelDialog;
  $('eqTrip').onchange = function(){
    var t = (BOOT.trips || []).filter(function(x){ return x.id === this.value; }, this)[0];
    if(t){
      if(t.end) $('eqDue').value = t.end;
      $('eqSite').value = (t.projects && t.projects[0]) || t.name;
    }
  };
  return fromQr;
}
