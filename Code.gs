// Taskbook. Calendar and mail use the owner's account. All edits use the private app.
// Legacy shortcut feed excludes note contents, checklists and reminder metadata.
var PROP_KEY = 'taskbookBoard';
var CAL_KEY = 'taskbookCals';
var KEY_KEY = 'taskbookKey';
var UI_URL = PropertiesService.getScriptProperties().getProperty('PRIVATE_APP_URL') || '';

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = String(p.api || '').toLowerCase();

  if(action==='arrival'||action==='arrival-test')return json_(phoneRequest_(p,false));
  if (action === 'whoami') {
    return json_({ isUi: isUiDeployment_() });
  }

  if (action === 'board') {
    if (!p.key || p.key !== shortcutKey_()) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    var feed = shortcutItems_(getBoard_().items);
    return json_({ ok: true, count:feed.length, items:feed, at:Date.now() });
  }

  if (action === 'work') {
    if (!p.key || p.key !== shortcutKey_()) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    var act = String(p.action || 'state').toLowerCase();
    if (act === 'start') return json_(attendanceLock_(function () { return workStart_(p); }));
    if (act === 'stop') return json_(attendanceLock_(workStop_));
    var w = workState_();
    return json_({
      ok: true, running: !!w.start, since: w.start || 0,
      sessionSec: w.start ? Math.round((Date.now() - w.start) / 1000) : 0
    });
  }

  if (!isUiDeployment_()) {
    return ContentService.createTextOutput('Not found');
  }

  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Taskbook')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function attendanceLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// The phone's Arrive trigger handles location. This link only marks today's attendance.
function apiArrivalLink() {
  if (!isUiDeployment_()) throw new Error('Private app only');
  return attendanceLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var url = props.getProperty('taskbookPublicUrl');
    if (!url || url===UI_URL || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) throw new Error('Missing feed');
    var token = props.getProperty('taskbookArrivalKey');
    if (!token) {
      token = Utilities.getUuid().replace(/-/g,'');
      props.setProperty('taskbookArrivalKey', token);
    }
    return url + '?api=arrival&key=' + token;
  });
}

// Each private link grants one action. The test token cannot mark a day.
function apiArrivalSetup() {
  if(!isUiDeployment_())throw Error('Private app only');
  const live=apiArrivalLink();
  const test=attendanceLock_(function(){
    const p=PropertiesService.getScriptProperties();
    let key=p.getProperty('tbArrivalTestKey');
    if(!key){key=Utilities.getUuid().replace(/-/g,'');p.setProperty('tbArrivalTestKey',key)}
    return live.split('?')[0]+'?api=arrival-test&key='+key;
  });
  return {live:live,test:test,status:apiArrivalStatus()};
}
function apiArrivalStatus(probe){
  if(!isUiDeployment_())throw Error('Private app only');
  const p=PropertiesService.getScriptProperties();
  return {test:Number(p.getProperty('tbLastTest')||0),
    live:JSON.parse(p.getProperty('tbLastArrival')||'null'),
    verified:!!probe && p.getProperty('tbProbeTest')===probe && p.getProperty('tbProbeLive')===probe};
}
function phoneRequest_(params,post){
  const p=PropertiesService.getScriptProperties();
  const test=String(params.api).toLowerCase()==='arrival-test';
  if(!params.key||params.key!==p.getProperty(test?'tbArrivalTestKey':'taskbookArrivalKey'))
    return {ok:false,error:'unauthorized'};
  // Ordinary GETs (including previews) can never update attendance. A browser
  // check uses a nonce to confirm both routes without impersonating the phone.
  if(params.probe){
    if(!/^[a-z0-9]{12,50}$/.test(params.probe)||post!==test)return {ok:false,error:'invalid check'};
    p.setProperty(test?'tbProbeTest':'tbProbeLive',params.probe);
    return {ok:true,checked:true};
  }
  if(!post)return {ok:false,method:'POST',message:'Nothing changed. In Shortcuts set Get Contents of URL to POST.'};
  if(test){
    const now=Date.now();
    p.setProperty('tbLastTest',String(now));
    return {ok:true,marked:'test',message:'Test received. Attendance unchanged.'};
  }
  return arrival_(params.key);
}
function arrival_(key) {
  const props=PropertiesService.getScriptProperties();
  if(!key||key!==props.getProperty('taskbookArrivalKey'))return {ok:false,error:'unauthorized'};
  return attendanceLock_(function(){
    const now=new Date(),day=Utilities.formatDate(now,'UTC','yyyy-MM-dd');
    const weekend=new Date(day+'T00:00:00Z').getUTCDay()>=5;
    const r=weekend?'weekend':markAutoDay_('office',day);
    const marked=weekend?'weekend':r==='skipped'?'manual':r==='off'?null:'office';
    const message=({weekend:'Weekend in UTC. No change.',skipped:'Manual mark or leave kept.',off:'Check the date and try again.',nochange:'WFO already recorded.'})[r]||'WFO recorded.';
    const status={at:now.getTime(),day:day,marked:marked,message:message};
    props.setProperty('tbLastArrival',JSON.stringify(status));
    return {ok:!!marked,day:day,marked:marked,message:message};
  });
}

function doPost(e) {
  var action = ((e && e.parameter && e.parameter.api) || '').toLowerCase();
  if(action==='arrival'||action==='arrival-test')return json_(phoneRequest_(e.parameter,true));
  if (!isUiDeployment_()) {
    return json_({ ok: false, error: 'unauthorized' });
  }
  return json_({ok:false,error:'Use the current private editor'});
}

/* ---------- shortcut access ---------- */

/**
 * True only on the private deployment (the one whose URL is UI_URL).
 * No personal scopes are touched, so this never asks the owner to authorize.
 * The second, "Anyone" deployment supports keyed board, work and arrival actions.
 */
function isUiDeployment_() {
  return !!UI_URL && serviceUrl_() === UI_URL;
}

function serviceUrl_() {
  try { return String(ScriptApp.getService().getUrl() || ''); } catch (err) { return ''; }
}

/** The read key for the iPhone Shortcut. Created on first use. */
function shortcutKey_() {
  var props = PropertiesService.getScriptProperties();
  var k = props.getProperty(KEY_KEY);
  if (!k) {
    k = Utilities.getUuid().replace(/-/g, '').slice(0, 24);
    props.setProperty(KEY_KEY, k);
  }
  return k;
}

/** Used by the UI to show the ready-made Shortcut URL. */
function apiGetShortcut() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  var props = PropertiesService.getScriptProperties();
  var base = props.getProperty('taskbookPublicUrl') || '';
  var key = shortcutKey_();
  return {
    ok: true,
    base: base,
    key: key,
    url: base ? base + '?api=board&key=' + key : ''
  };
}

/** Registers the public deployment URL so the UI can display it. */
function apiSetPublicUrl(url) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  url = String(url || '').trim();
  if (url===UI_URL || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    return { ok: false, error: 'Not a web app URL' };
  }
  PropertiesService.getScriptProperties().setProperty('taskbookPublicUrl', url);
  return apiGetShortcut();
}

/* ---------- work clock (driven by iPhone Shortcuts) ---------- */

var WORK_KEY = 'taskbookWork';

function workState_() {
  var w=readState_(WORK_KEY);
  if(w.log===undefined)w.log=[];
  if(!Array.isArray(w.log)|| (w.start!=null&&!Number.isFinite(Number(w.start))))throw Error('Unreadable work log');
  w.start = Number(w.start) || 0;
  return w;
}

function saveWork_(w) {
  w.log = (w.log || []).filter(function (x) { return x && x.s && x.e; }).slice(-120);
  PropertiesService.getScriptProperties().setProperty(WORK_KEY, JSON.stringify(w));
}

/** Starts the work clock. Running it twice is a no-op (it does not restart the clock),
 *  but the second call still compares the location to the pin and may RE-classify
 *  a day that automation itself marked (wfh -> office on arrival; office stays
 *  recorded after arrival). Manual marks and leave are never rewritten.
 *  Optional params (from the keyed GET): {lat, lon, day, r, setloc}. When the
 *  office pin is set and coords are valid, the day is marked 'office' (within
 *  the radius) or 'wfh' (outside) and remembered as automation-owned. */
function workStart_(p) {
  p = p || {};
  var w = workState_();
  var loc = officeLoc_(), locSet = !!loc;
  var lat = Number(p.lat), lon = Number(p.lon), day = String(p.day || '');
  const validCoords=String(p.lat||p.lat===0&&'0'||'').trim()&&String(p.lon||p.lon===0&&'0'||'').trim()&&Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180;
  if(!saneDay_(day)||new Date(day+'T00:00:00Z').getUTCDay()>=5)day='';
  var marked = null, distM = null;
  /** set/changed/nochange all mean "the day now carries this kind"; off => null; skipped stays. */
  var mapMarked = function (r, kind) {
    if (r === 'set' || r === 'changed' || r === 'nochange') return kind;
    if (r === 'skipped') return 'skipped';
    return null;
  };
  if (w.start) {
    var res = {
      ok: true, running: true, already: true, since: w.start,
      sessionSec: Math.round((Date.now() - w.start) / 1000)
    };
    // Mid-session re-run: try to re-classify (only days automation owns move).
    var tried = false;
    if (loc && validCoords && day) {
      tried = true;
      distM = Math.round(distM_({ lat: lat, lon: lon }, loc));
      var kind = distM <= loc.r ? 'office' : 'wfh';
      marked = mapMarked(markAutoDay_(kind, day), kind);
    }
    // No coords to compare (or bad day): keep the plain "already marked" signal.
    if (!tried && saneDay_(day)) {
      var o = officeState_();
      if (o.office.indexOf(day) >= 0 || o.leave.indexOf(day) >= 0 || o.wfh.indexOf(day) >= 0) marked = 'skipped';
    }
    res.marked = marked;
    res.locSet = locSet;
    if (distM !== null) res.distM = distM;
    return res;
  }
  if (validCoords && ['1','true','yes'].includes(String(p.setloc).toLowerCase())) {
    var put = setOfficeLoc_(p.lat, p.lon, p.r);
    if (put && put.ok) { loc = put.loc; locSet = true; }
  }
  if (loc && validCoords && day) {
    distM = Math.round(distM_({ lat: lat, lon: lon }, loc));
    var kind2 = distM <= loc.r ? 'office' : 'wfh';
    var r2 = markAutoDay_(kind2, day);
    marked = mapMarked(r2, kind2);
  }
  w.start = Date.now();
  saveWork_(w);
  var res2 = { ok: true, running: true, since: w.start, sessionSec: 0, marked: marked, locSet: locSet };
  if (distM !== null) res2.distM = distM;
  return res2;
}

/** Stops the work clock and records the session. Sessions longer than 16 h are cut to 16 h. */
function workStop_() {
  var w = workState_();
  if (!w.start) return { ok: true, running: false, wasRunning: false, sessionSec: 0 };
  var start = w.start;
  var end = Date.now();
  var capped = false;
  if (end - start > 16 * 3600 * 1000) {
    start = end - 16 * 3600 * 1000;
    capped = true;
  }
  var sec = Math.max(0, Math.round((end - start) / 1000));
  w.log.push({ s: start, e: end });
  w.start = 0;
  saveWork_(w);
  return { ok: true, running: false, wasRunning: true, sessionSec: sec, start: start, end: end, capped: capped };
}

/** UI: raw work-clock state; the page clips the log to its own local day. */
function apiGetWork() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  var w = workState_();
  return { ok: true, start: w.start || 0, log: w.log || [] };
}

/** Wipes the work clock. Only reachable from the private UI (google.script.run). */
function apiWorkReset() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  PropertiesService.getScriptProperties().deleteProperty(WORK_KEY);
  return { ok: true };
}

/* ---------- office days (marked by hand in the UI) ---------- */

var OFFICE_KEY = 'taskbookOffice';
var OFFICE_LOC_KEY = 'taskbookOfficeLoc';
var OFFICE_AUTO_KEY = 'taskbookOfficeAuto';
var OFFICE_TARGET = 12;

/** Returns the valid, unique YYYY-MM-DD dates in a list, oldest first. */
function cleanDays_(list) {
  var seen = {};
  var out = [];
  (Array.isArray(list) ? list : []).forEach(function (d) {
    var s = String(d || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || seen[s]) return;
    seen[s] = 1;
    out.push(s);
  });
  return out.sort();
}

/** A date lives in one array only. Precedence: leave > office > wfh (all three are cleaned first). */
function cleanStates_(o) {
  o.office = cleanDays_(o.office);
  o.leave = cleanDays_(o.leave);
  o.wfh = cleanDays_(o.wfh);
  var inLeave = {}, inOffice = {};
  o.leave.forEach(function (d) { inLeave[d] = 1; });
  o.office = o.office.filter(function (d) { return !inLeave[d]; });
  o.office.forEach(function (d) { inOffice[d] = 1; });
  o.wfh = o.wfh.filter(function (d) { return !inLeave[d] && !inOffice[d]; });
}

// Missing storage means first use. An unreadable record must never be replaced.
function readState_(key) {
  const raw=PropertiesService.getScriptProperties().getProperty(key);
  if(raw==null)return {};
  const obj=JSON.parse(raw);
  if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error('Unreadable saved data');
  return obj;
}
function validDay_(d){
  if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;
  const date=new Date(d+'T00:00:00Z');
  return isFinite(+date)&&date.toISOString().slice(0,10)===d;
}
function validateDays_(obj) {
  ['office','leave','wfh'].forEach(k=>{
    if(obj[k]===undefined)obj[k]=[];
    if(!Array.isArray(obj[k])||obj[k].some(d=>!validDay_(d)))throw Error('Unreadable attendance data');
  });
}
function officeState_() {
  let o=readState_(OFFICE_KEY);
  if(o.parts){
    const joined={office:[],wfh:[],leave:[]};
    if(!Array.isArray(o.parts)||!o.parts.length)throw Error('Attendance index incomplete');
    o.parts.forEach(year=>{
      if(!/^\d{4}$/.test(year))throw Error('Invalid year');
      const part=readState_(OFFICE_KEY+'.'+year);
      if(part.year!==year)throw Error('Missing attendance year');
      validateDays_(part);
      ['office','wfh','leave'].forEach(k=>joined[k].push(...part[k]));
    });
    o=joined;
  }
  validateDays_(o);
  cleanStates_(o);
  return o;
}
function storeDays_(o,auto) {
  validateDays_(o);
  cleanStates_(o);
  const payload={},raw=JSON.stringify(o);
  if(raw.length<=7900)payload[OFFICE_KEY]=raw;
  else {
    const parts={};
    ['office','wfh','leave'].forEach(k=>o[k].forEach(date=>{
      const year=date.slice(0,4);
      if(!parts[year])parts[year]={year,office:[],wfh:[],leave:[]};
      parts[year][k].push(date);
    }));
    Object.keys(parts).forEach(y=>{payload[OFFICE_KEY+'.'+y]=JSON.stringify(parts[y])});
    payload[OFFICE_KEY]=JSON.stringify({parts:Object.keys(parts).sort()});
  }
  if(auto){
    Object.keys(auto).forEach(d=>{if(!saneDay_(d)||!['office','wfh'].includes(auto[d])||!o[auto[d]].includes(d))delete auto[d]});
    payload[OFFICE_AUTO_KEY]=JSON.stringify(auto);
  }
  const p=PropertiesService.getScriptProperties();
  if(p.setProperties)p.setProperties(payload,false);
  else Object.keys(payload).forEach(k=>p.setProperty(k,payload[k]));
}

/** The office pin: {lat, lon, r} in meters. null until it was set once. */
function officeLoc_() {
  var raw = '';
  try { raw = PropertiesService.getScriptProperties().getProperty(OFFICE_LOC_KEY) || ''; } catch (err) {}
  var o = null;
  try { o = raw ? JSON.parse(raw) : null; } catch (err) { o = null; }
  if (!o || !isFinite(Number(o.lat)) || !isFinite(Number(o.lon))) return null;
  var r = Number(o.r);
  return { lat: Number(o.lat), lon: Number(o.lon), r: (isFinite(r) && r > 0) ? Math.min(2000, Math.round(r)) : 150 };
}

/** Great-circle distance in meters between two {lat,lon} points. */
function distM_(a, b) {
  var R = 6371000, K = Math.PI / 180;
  var dLat = (b.lat - a.lat) * K, dLon = (b.lon - a.lon) * K;
  var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * K) * Math.cos(b.lat * K) * Math.pow(Math.sin(dLon / 2), 2);
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** A spoken day must sit within 2 days of the server's clock, so a mis-set device clock cannot mark random dates. */
function saneDay_(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  var d = new Date(day + 'T00:00:00Z');
  if (isNaN(d.getTime())) return false;
  return Math.abs(Math.floor(d.getTime() / 864e5) - Math.floor(Date.now() / 864e5)) <= 2;
}

/** UI: every marked day; the page filters to the month it shows. */
function apiGetOffice() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  var o = officeState_();
  return { ok: true, target: OFFICE_TARGET, office: o.office, leave: o.leave, wfh: o.wfh };
}

/** UI: set one day to 'office', 'wfh', 'leave', or '' (clear). A day has only one state. */
function apiSetOfficeDay(date, kind) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  return attendanceLock_(function () { return setManualDay_(date, kind); });
}

function setManualDay_(date, kind) {
  date = String(date || '');
  kind = String(kind || '');
  if (!validDay_(date)||!['','office','wfh','leave'].includes(kind)) return { ok: false, error: 'bad date or mark' };
  var o = officeState_();
  o.office = o.office.filter(function (d) { return d !== date; });
  o.leave = o.leave.filter(function (d) { return d !== date; });
  o.wfh = o.wfh.filter(function (d) { return d !== date; });
  if (kind === 'office') o.office.push(date);
  else if (kind === 'leave') o.leave.push(date);
  else if (kind === 'wfh') o.wfh.push(date);
  var auto = officeAuto_(o);
  delete auto[date];
  storeDays_(o,auto);
  return { ok: true, target: OFFICE_TARGET, office: o.office, leave: o.leave, wfh: o.wfh };
}

/** Provenance for automation-set days: {date: 'office'|'wfh'}. Days a person
 *  marked by hand (or that were unmarked since) never appear here, so the
 *  automation only ever re-classifies what it marked itself. */
function officeAuto_(o) {
  const a=readState_(OFFICE_AUTO_KEY);
  if(!o)o=officeState_();
  var out = {};
  Object.keys(a).forEach(function (d) {
    if (!saneDay_(d)) return;
    var cur = o.office.indexOf(d) >= 0 ? 'office' : (o.wfh.indexOf(d) >= 0 ? 'wfh' : null);
    if (cur && cur === a[d]) out[d] = a[d];
  });
  return out;
}

/** Marks a day 'office' or 'wfh' by automation.
 *  - 'set': no mark before, automation wrote its kind.
 *  - 'changed': the day was marked before BY AUTOMATION and this is a new kind (wfh -> office on arrival, etc.).
 *  - 'nochange': already marked BY AUTOMATION with the same kind.
 *  - 'skipped': the day has a mark automation may not touch (manual mark, or leave).
 *  - 'off': bad date. */
function markAutoDay_(kind, day) {
  if (!saneDay_(day)||new Date(day+'T00:00:00Z').getUTCDay()>=5) return 'off';
  kind = kind === 'office' ? 'office' : 'wfh';
  var o = officeState_();
  if (o.leave.indexOf(day) >= 0) return 'skipped';
  var cur = o.office.indexOf(day) >= 0 ? 'office' : (o.wfh.indexOf(day) >= 0 ? 'wfh' : null);
  var auto = officeAuto_(o);
  if (cur) {
    if (!auto[day]) return 'skipped';
    if (cur === kind) return 'nochange';
    if (cur === 'office') return 'skipped';
    o[cur] = o[cur].filter(function (d) { return d !== day; });
    o[kind].push(day);
    auto[day] = kind;
    storeDays_(o,auto);
    return 'changed';
  }
  o[kind].push(day);
  auto[day] = kind;
  storeDays_(o,auto);
  return 'set';
}

/** UI: the stored office pin (null until set once). */
function apiGetOfficeLoc() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  return { ok: true, loc: officeLoc_() };
}

/** UI: store the office pin. Coordinates only; radius is meters, default 150, max 2000. */
function apiSetOfficeLoc(lat, lon, r) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  return setOfficeLoc_(lat,lon,r);
}
function setOfficeLoc_(lat,lon,r){
  lat = Number(lat); lon = Number(lon); r = Number(r);
  if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lon) || lon < -180 || lon > 180) {
    return { ok: false, error: 'bad coords' };
  }
  var rad = (isFinite(r) && r > 0) ? Math.min(2000, Math.round(r)) : 150;
  PropertiesService.getScriptProperties().setProperty(OFFICE_LOC_KEY, JSON.stringify({ lat: lat, lon: lon, r: rad }));
  return { ok: true, loc: officeLoc_() };
}

/** UI: forget the office pin (automation stops marking). */
function apiClearOfficeLoc() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  PropertiesService.getScriptProperties().deleteProperty(OFFICE_LOC_KEY);
  return { ok: true };
}

/** Callable from the UI page via google.script.run */
// Compressed snapshots keep the original board intact. Write the pointer last.
// Each 7,600-character chunk is ASCII, safely under the per-value size limit.
function getBoard_() {
  const p = PropertiesService.getScriptProperties().getProperties();
  let data;
  if (!p.tbHead) {
    data = JSON.parse(p[PROP_KEY] || '{"items":[]}');
    data.rev = 0;
  } else {
    const head = JSON.parse(p.tbHead);
    let encoded = '';
    for (let n=0; n<head.parts; ++n) {
      const chunk=p['tb.' + head.slot + '.' + n];
      if (!chunk) throw Error('Board snapshot incomplete. No changes saved.');
      encoded += chunk;
    }
    const bytes=Utilities.base64Decode(encoded);
    data=JSON.parse(Utilities.ungzip(Utilities.newBlob(bytes,'application/x-gzip')).getDataAsString('UTF-8'));
    if (data.rev !== head.rev) throw Error('Reload to retrieve the current board.');
  }
  if (!Array.isArray(data.items)) throw Error('Unreadable board. No changes saved.');
  return data;
}
function packBoard_(board) {
  const encoded=Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(board),'application/json')).getBytes());
  if (encoded.length>190000) throw Error('Notebook storage is full. Shorten this entry or remove completed items.');
  return encoded.match(/.{1,7600}/g);
}
function saveBoard_(board) {
  const props=PropertiesService.getScriptProperties();
  const head=JSON.parse(props.getProperty('tbHead')||'{"slot":1,"rev":0}');
  if (head.rev!==board.rev) throw Error('The notebook changed on another device. Reload before editing.');
  const slot=1-head.slot, prefix='tb.'+slot+'.';
  const chunks=packBoard_({items:board.items,rev:head.rev+1,ops:board.ops||[],timer:board.timer||null});
  const payload={};
  chunks.forEach((v,i)=>payload[prefix+i]=v);
  props.setProperties(payload,false);
  props.setProperty('tbWake','0');
  props.setProperty('tbHead',JSON.stringify({slot:slot,rev:head.rev+1,parts:chunks.length}));
  board.rev=head.rev+1;
  const times=board.items.filter(pendingMail_).map(it=>it.mailAt);
  props.setProperty('tbWake',String(times.length?Math.min.apply(null,times):0));
}
function apiGetBoard(){
  if(!isUiDeployment_()) throw Error('Private app only');
  return getBoard_(); }
function shortcutItems_(items) {
  return items.filter(it=>it.kind!=='note').map(it=>{
    const copy={};
    ['id','kind','title','scope','size','date','days','time','duration','location','done','doneAt','tracked','trackedToday','createdAt','startMs','calEventId'].forEach(k=>{
      if (it[k]!==undefined) copy[k]=it[k];
    });
    return copy;
  });
}
function apiChangeItem(raw,remove) {
  if(!isUiDeployment_()) throw Error('Open the private Taskbook link.');
  return attendanceLock_(function(){
    const board=getBoard_();
    if(!raw || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.id)) throw Error('Invalid item ID');
    const op=typeof raw.op==='string'&&/^[a-z0-9_-]{12,64}$/i.test(raw.op)?raw.op:'';
    if(op){
      if((board.ops||[]).includes(op))return board;
      board.ops=(board.ops||[]).concat(op).slice(-48);
    }
    const old=board.items.find(i=>i.id===raw.id);
    if((old && Number(old.version||0)!==Number(raw.version||0)) || (!old && (remove||raw.version||!raw.isNew)) || (old && raw.isNew))
      throw Error('This item changed on another device. Refresh and try again.');
    if(raw.startTimer&&!remove){
      if(!old||old.done||old.kind!=='task'||board.timer)throw Error('Refresh to see the current timer.');
      board.timer={id:old.id,start:Date.now(),scope:old.scope};
      saveBoard_(board);return board;
    }
    if(raw.stopTimer && (!board.timer||board.timer.id!==raw.id||board.timer.start!==raw.stopTimer))
      throw Error('This timer already changed. Refresh to see its status.');
    if(board.timer&&board.timer.id===raw.id){
      if(remove||raw.stopTimer)board.timer=null;
      else if(raw.done||raw.kind!=='task')throw Error('Pause the active timer first.');
    }
    if(remove) {
      if(old.calEventId) unlinkEvent_(old);
      if(old.remEventId) deleteLegacyReminder_(old);
      board.items=board.items.filter(i=>i.id!==raw.id);
    } else {
      const it=Object.assign({},old||{id:raw.id,createdAt:Date.now()});
      const title=String(raw.title||'').trim();
      if(!title || title.length>500) throw Error('Enter a title of up to 500 characters.');
      if(!['task','note','meeting'].includes(raw.kind)||!['pers','proj','work'].includes(raw.scope)) throw Error('Invalid type or scope.');
      const date=String(raw.date||''),time=String(raw.time||'');
      if(date && (!/^\d{4}-\d\d-\d\d$/.test(date)||new Date(date+'T12:00:00Z').toISOString().slice(0,10)!==date)) throw Error('Choose a valid date.');
      if(time && (!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!Number.isFinite(raw.startMs))) throw Error('Choose a valid date and time.');
      if(raw.kind==='meeting'&&!date) throw Error('Choose a meeting date.');
      const mailAt=Number(raw.mailAt||0);
      if(!Number.isFinite(mailAt)||(mailAt && mailAt!==it.mailAt && mailAt<=Date.now())) throw Error('Choose a future reminder.');
      if(it.mailAt!==mailAt){delete it.sentAt;delete it.mailError;}
      if(mailAt && !raw.done && !it.sentAt && !it.mailError) ensureWorker_();
      const list=(raw.steps||[]).map(s=>({text:String(s.text).trim(),done:!!s.done})).filter(s=>s.text);
      const days=old&&old.date===date&&old.kind===raw.kind&&old.days&&old.days.length?old.days:(date?[date]:[]);
      Object.assign(it,{title,kind:raw.kind,scope:raw.scope,date,time,mailAt,
        days:raw.kind==='task'?days:[],body:String(raw.body||''),steps:list,
        startMs:time?raw.startMs:0,calendar:!!raw.calendar,
        duration:Math.max(1,Math.min(1440,Math.round(+raw.duration|| (raw.kind==='meeting'?60:30)))),
        location:String(raw.location||''),size:raw.size==='big'?'big':'small',
        tags:[...new Set((raw.tags||[]).map(v=>String(v).trim().slice(0,40)).filter(Boolean))].slice(0,20),starred:!!raw.starred,done:!!raw.done,doneAt:raw.done?(it.doneAt||Date.now()):0,
        version:(it.version||0)+1,updatedAt:Date.now()});
      if(it.done&&!it.sentAt){it.mailAt=0;delete it.mailError;}
      const delta=Math.max(0,Math.floor(Number(raw.elapsed)||0));
      it.tracked=Number(it.tracked||0)+delta;
      const todayDelta=Math.min(delta,raw.todaySec==null?delta:Math.max(0,Math.floor(Number(raw.todaySec)||0)));
      if(todayDelta)it.trackedToday={date:raw.localDay,sec:(it.trackedToday&&it.trackedToday.date===raw.localDay?it.trackedToday.sec:0)+todayDelta};
      board.items=board.items.filter(x=>x.id!==it.id);
      board.items.unshift(it);
      packBoard_(board);
      if(it.remEventId && (date||it.done||it.kind!=='task')) deleteLegacyReminder_(old);
      if(old && !old.remEventId)delete it.remEventId;
      delete it.remStartMs;
      const changed=!old||it.calendar!==Boolean(old.calendar==null?old.calEventId:old.calendar)||['date','time','title','location','duration','kind','done'].some(k=>(it[k]||'')!==(old[k]||''));
      if((!it.done||it.calEventId) && (changed||it.calErr||raw.retrySync)) {
        try { syncOne_(it,old);delete it.calErr; }
        catch(e){it.calErr=String(e.message||e).slice(0,180);}
      }
    }
    saveBoard_(board);
    if(remove||!board.items.find(i=>i.id===raw.id).calErr)clearCalendarIntent_(raw.id);
    return board;
  });
}
function deleteLegacyReminder_(it) {
  const ev=resolveCalendar_(it.scope).getEventById(it.remEventId);
  if(ev)ev.deleteEvent();
  delete it.remEventId;
}
function eventCalendar_(it){
  const id=it.calendarId || (calConfig_().routes||{})[it.scope];
  const cal=id?CalendarApp.getCalendarById(id):CalendarApp.getDefaultCalendar();
  if(!cal)throw Error('Calendar unavailable. Check settings.');
  return cal;
}
function unlinkEvent_(it) {
  const ev=eventCalendar_(it).getEventById(it.calEventId);
  if(ev)ev.deleteEvent();
  delete it.calEventId;delete it.calStartMs;delete it.calAt;delete it.calendarId;
}
function syncOne_(it,old){
  if(old&&it.calEventId&&!it.calendarId)it.calendarId=eventCalendar_(old).getId();
  const label=(it.done?'✓ ':'')+it.title;
  if(it.done && it.calEventId){
    const ev=eventCalendar_(it).getEventById(it.calEventId);
    if(!ev)throw Error('Linked event unavailable.');
    ev.setTitle(label);
    return;
  }
  if(it.calendar && it.calEventId && it.date && !it.time && (!old||(!old.time && old.date===it.date))) {
    const event=eventCalendar_(it).getEventById(it.calEventId);
    if(!event)throw Error('Linked event unavailable.');
    event.setTitle(label);
    return;
  }
  if(!it.calendar||!it.date||!it.time) {
    if(it.calEventId)unlinkEvent_(it);
    return;
  }
  const cal=eventCalendar_(it),start=new Date(it.startMs),end=new Date(it.startMs+it.duration*60000);
  if(it.calEventId) {
    const ev=cal.getEventById(it.calEventId);
    if(!ev)throw Error('Linked event unavailable. Turn Calendar off and save, then re-enable it.');
    if(!old||old.title!==it.title||old.done!==it.done||old.calErr)ev.setTitle(label);
    if(!old||old.location!==it.location||old.calErr)ev.setLocation(it.location);
    if(!old||it.calStartMs!==it.startMs||it.duration!==old.duration||old.calErr)ev.setTime(start,end);
  } else {
    const ev=createOrRecoverEvent_(it,cal,start,end);
    it.calEventId=ev.getId();it.calAt=Date.now();
    try{ev.removeAllReminders();ev.addPopupReminder(it.kind==='meeting'?15:60);}catch(ignore){}
  }
  it.calendarId=cal.getId();it.calStartMs=it.startMs;
}
function apiSyncNow(){
  if(!isUiDeployment_()) throw Error('Private app only');
 
  return attendanceLock_(function(){
    const board=getBoard_();
    let added=0,failed=0;
    board.items.filter(it=>(it.calErr||(it.calendar&&it.date&&it.time&&!it.calEventId))).forEach(it=>{
      if(it.calendar===undefined||it.done&&!it.calEventId)return;
      try{syncOne_(it,null);delete it.calErr;added++;}
      catch(e){it.calErr=String(e.message||e).slice(0,180);failed++;}
      it.version=(it.version||0)+1;
      saveBoard_(board);
      if(!it.calErr)clearCalendarIntent_(it.id);
    });
    return {added,failed};
  });
}
// Owner-only mail. The browser never supplies a destination.
// Run this read-only check once from the editor to authorize mail and timers.
function checkReminderAccess() {
  return {remaining:MailApp.getRemainingDailyQuota(),triggers:ScriptApp.getProjectTriggers().length};
}
function ensureWorker_() {
  const found=ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='deliverReminders_');
  if(!found) ScriptApp.newTrigger('deliverReminders_').timeBased().everyMinutes(1).create();
}
function pendingMail_(it) {
  return !it.done && it.mailAt && !it.sentAt && !it.mailError;
}
function deliverReminders_() {
  const p=PropertiesService.getScriptProperties();
  if(Number(p.getProperty('tbWake')||0)>Date.now()) return;
  attendanceLock_(function(){
    const board=getBoard_();
    const due=board.items.filter(it=>pendingMail_(it) && it.mailAt<=Date.now()).slice(0,5);
    for(const it of due) {
      // Persist a delivery claim before contacting MailApp. Uncertain sends require
      // a manual retry instead of generating duplicate messages on each tick.
      it.version=(it.version||0)+1;
      it.mailError='Delivery unconfirmed. Check Gmail before rescheduling.';
      saveBoard_(board);
      try {
        const title=it.title.replace(/[\r\n]+/g,' ');
        const dueText=it.date?'Due '+it.date+(it.time?' at '+it.time:''):'No due date';
        MailApp.sendEmail({to:PropertiesService.getScriptProperties().getProperty('REMINDER_EMAIL'),name:'Taskbook',
          subject:'Taskbook · '+title.slice(0,150),
          body:[title,scopeLabel_(it.scope)+' · '+dueText,'','Open Taskbook',UI_URL].join('\n')});
        it.sentAt=Date.now();
        delete it.mailError;
      } catch(e) { it.mailError='Email failed. Choose a new time to retry.'; }
      it.version+=1;
      saveBoard_(board);
    }
    if(!board.items.some(pendingMail_)) {
      ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='deliverReminders_').forEach(t=>ScriptApp.deleteTrigger(t));
    }
  });
}
/** Calendars this account can see, plus the saved routing config. */
function apiGetCalendars() {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  var cals = listCalendars_();
  var cfg = effectiveConfig_(cals);
  var def = '';
  try { def = CalendarApp.getDefaultCalendar().getId(); } catch (err) {}
  return { calendars: cals, config: cfg, defaultId: def };
}

/** Saves routing: { routes: {work:id, proj:id, pers:id}, auto: {work:true}, hidden: [id] } */
function apiSetCalConfig(cfg) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  cfg = cfg || {};
  var clean = {
    saved: true,
    routes: cfg.routes || {},
    auto: cfg.auto || {},
    hidden: cfg.hidden || []
  };
  PropertiesService.getScriptProperties().setProperty(CAL_KEY, JSON.stringify(clean));
  return { ok: true, config: clean };
}

/** Merged events from every visible calendar inside the next N days. */
function apiUpcoming(days) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  var n = Math.max(1, Math.min(30, Number(days) || 7));
  var now = new Date();
  var end = new Date(now.getTime() + n * 86400000);
  var cals = listCalendars_();
  var cfg = effectiveConfig_(cals);
  var hidden = cfg.hidden || [];
  var out = [];
  var seen = {}, partial = false;

  cals.forEach(function (c) {
    if (hidden.indexOf(c.id) >= 0) return;
    var cal = null;
    try { cal = CalendarApp.getCalendarById(c.id); } catch (err) { partial = true; return; }
    if (!cal) { partial = true; return; }
    var evs = [];
    try { evs = cal.getEvents(now, end); } catch (err) { partial = true; return; }
    evs.forEach(function (ev) {
      var key = '';
      try { key = ev.getId()+'@'+ev.getStartTime().getTime(); } catch (err) { partial = true; return; }
      if (seen[key]) return;
      seen[key] = 1;
      try {
        out.push({
          key: key,
          title: ev.getTitle(),
          start: ev.getStartTime().getTime(),
          end: ev.getEndTime().getTime(),
          allDay: ev.isAllDayEvent(),
          calId: c.id,
          calName: c.name,
          color: c.color
        });
      } catch (err) { partial = true; }
    });
  });

  out.sort(function (a, b) { return a.start - b.start; });
  return { partial: partial, items: out.slice(0, 60), now: now.getTime() };
}

/** Diagnostic: what a stored event actually looks like. */
function apiEventInfo(eventId) {
  if(!isUiDeployment_()) throw Error('Private app only');
 
  try {
    var ev = CalendarApp.getEventById(eventId);
    if (!ev) return { ok: false, error: 'Event not found' };
    return {
      ok: true,
      title: ev.getTitle(),
      start: ev.getStartTime().getTime(),
      end: ev.getEndTime().getTime(),
      popupReminders: ev.getPopupReminders(),
      emailReminders: ev.getEmailReminders(),
      calendar: calendarNameFor_(ev)
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/* ---------- internals ---------- */

function resolveCalendar_(scope) {
  var cfg = calConfig_();
  var id = (cfg.routes && cfg.routes[scope]) || '';
  if (id) {
    try {
      var c = CalendarApp.getCalendarById(id);
      if (c) return c;
    } catch (err) {}
  }
  return CalendarApp.getDefaultCalendar();
}

function listCalendars_() {
  var out = [];
  try {
    CalendarApp.getAllCalendars().forEach(function (c) {
      var color = '#5f6368';
      try { color = c.getColor() || color; } catch (err) {}
      out.push({
        id: c.getId(),
        name: c.getName(),
        primary: c.isMyPrimaryCalendar(),
        owned: c.isOwnedByMe(),
        color: color
      });
    });
  } catch (err) { throw Error('Unable to list calendars. Try refreshing.'); }
  return out;
}

function calConfig_() {
  var raw = PropertiesService.getScriptProperties().getProperty(CAL_KEY);
  if (!raw) return { saved: false, routes: {}, auto: {}, hidden: [] };
  try {
    var c = JSON.parse(raw);
    return {
      saved: true,
      routes: c.routes || {},
      auto: c.auto || {},
      hidden: c.hidden || []
    };
  } catch (err) {
    return { saved: false, routes: {}, auto: {}, hidden: [] };
  }
}

/** Before the first save, holiday and birthday feeds are hidden by default. */
function effectiveConfig_(cals) {
  var cfg = calConfig_();
  if (!cfg.saved) {
    cfg.hidden = (cals || [])
      .filter(function (c) { return /holiday|birthday/i.test(c.name); })
      .map(function (c) { return c.id; });
  }
  return cfg;
}

function calendarNameFor_(ev) {
  var id = '';
  try { id = ev.getOriginalCalendarId(); } catch (err) { return ''; }
  if (!id) return '';
  var cals = listCalendars_();
  for (var i = 0; i < cals.length; i++) {
    if (cals[i].id === id) return cals[i].name;
  }
  return '';
}

function safeName_(cal) {
  try { return cal.getName(); } catch (err) { return ''; }
}

function safeLink_(ev) {
  try { return ev.getHtmlLink() || ''; } catch (err) { return ''; }
}

function scopeLabel_(scope) {
  if (scope === 'work') return 'Work';
  if (scope === 'proj') return 'Projects';
  return 'Personal';
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


// One locked read/modify/write for a burst of edits. Each change names its
// intended state, so retrying a request never advances a day to another state.
function apiSetOfficeDays(changes) {
  if(!isUiDeployment_()) throw Error('Private app only');
  if(!Array.isArray(changes)||!changes.length||changes.length>31)throw Error('Invalid attendance update');
  changes.forEach(function(c){
    if(!c||!/^\d{4}-\d\d-\d\d$/.test(c.date)||!['','office','leave','wfh'].includes(c.kind))throw Error('Invalid day');
    const date=new Date(c.date+'T12:00:00Z');
    if(date.toISOString().slice(0,10)!==c.date||date.getUTCDay()>=5)throw Error('Choose a working day');
  });
  return attendanceLock_(function(){
    const o=officeState_(),auto=officeAuto_(o);
    const chosen=new Map(changes.map(c=>[c.date,c.kind]));
    ['office','leave','wfh'].forEach(k=>{
      if(o[k]!=null&&!Array.isArray(o[k]))throw Error('Cannot read attendance');
      o[k]=(o[k]||[]).filter(d=>!chosen.has(d));
    });
    chosen.forEach((kind,date)=>{if(kind)o[kind].push(date);delete auto[date]});
    storeDays_(o,auto);
    return {ok:true,target:OFFICE_TARGET,office:o.office,leave:o.leave,wfh:o.wfh};
  });
}

// If Calendar succeeds but the notebook write fails, a retry must recover
// the existing block. Record the intent before calling the external service.
function createOrRecoverEvent_(it,cal,start,end) {
  const p=PropertiesService.getScriptProperties(),key='tbEvent.'+it.id;
  const prev=p.getProperty(key);
  if(prev){
    const job=JSON.parse(prev);
    const prior=job.calendar===cal.getId()?cal:CalendarApp.getCalendarById(job.calendar);
    if(!prior)throw Error('Check the previous calendar before retrying.');
    const found=job.event?prior.getEventById(job.event):
      prior.getEvents(new Date(job.start),new Date(job.end)).find(ev=>String(ev.getDescription()||'').endsWith(job.mark));
    if(found){
      if(job.calendar!==cal.getId())throw Error('An earlier save used another calendar. Restore its route before retrying.');
      if(found.getTitle()!==it.title)found.setTitle(it.title);
      if((found.getLocation()||'')!==it.location)found.setLocation(it.location);
      if(found.getStartTime().getTime()!==+start||found.getEndTime().getTime()!==+end)found.setTime(start,end);
      return found;
    }
  }
  const job={calendar:cal.getId(),start:+start,end:+end,mark:'Taskbook ref '+it.id};
  p.setProperty(key,JSON.stringify(job));
  const ev=cal.createEvent(it.title,start,end,{location:it.location,description:'From Taskbook · '+scopeLabel_(it.scope)+'\n'+job.mark});
  job.event=ev.getId();
  try{p.setProperty(key,JSON.stringify(job))}catch(ignore){}
  return ev;
}
function clearCalendarIntent_(id){
  try{
    const p=PropertiesService.getScriptProperties(),key='tbEvent.'+id;
    if(p.getProperty(key))p.deleteProperty(key);
  }catch(ignore){}
}
