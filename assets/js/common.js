// Creator Utility Lab — shared helpers. No external requests. No tracking.
// Prompt 3: this file also records the tools visited in THIS browser only
// (localStorage key cul_recent_tools, last 8, no timestamps sent anywhere)
// so the Workspace dashboard can show genuinely recently-used tools.
// Nothing is uploaded; the list is per-browser and the user can clear it
// from the Workspace dashboard.
(function(){
  try{
    var KEY='cul_recent_tools';
    var path=(window.location&&window.location.pathname)||'';
    if(!path||path==='/')return; /* the homepage is not a tool */
    var title=document.title||path;
    var list=[];try{list=JSON.parse(localStorage.getItem(KEY)||'[]');}catch(e){list=[];}
    if(!Array.isArray(list))list=[];
    list=list.filter(function(x){return x&&x.path!==path;});
    list.unshift({path:path,title:title,at:new Date().toISOString()});
    localStorage.setItem(KEY,JSON.stringify(list.slice(0,8)));
  }catch(e){/* recently-used list is best-effort; the page works without it */}
})();
(function(){
  // Mobile nav toggle
  var btn=document.querySelector('.menu-btn');
  var links=document.querySelector('.nav-links');
  if(btn&&links){btn.addEventListener('click',function(){var open=links.classList.toggle('open');btn.setAttribute('aria-expanded',open?'true':'false');});}
  // Footer year
  var y=document.querySelectorAll('[data-year]'); y.forEach(function(e){e.textContent=new Date().getFullYear();});
})();
function showToast(msg){var t=document.createElement('div');t.className='toast';t.textContent=msg;document.body.appendChild(t);setTimeout(function(){t.remove();},2200);}
function copyText(text,btn){if(!text){showToast('Nothing to copy yet.');return;}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){showToast('Copied to clipboard.');}).catch(function(){fallbackCopy(text);});}else{fallbackCopy(text);}}
function fallbackCopy(text){var ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');showToast('Copied to clipboard.');}catch(e){showToast('Copy failed — select the text manually.');}ta.remove();}
function downloadText(filename,text,mime){var blob=new Blob([text],{type:mime||'text/plain;charset=utf-8'});var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=filename;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},500);}
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function setResult(id,html){var el=document.getElementById(id);if(el){el.innerHTML=html;}}

/* Google Analytics 4 (free) — set MEASUREMENT_ID to the site's G-XXXXXXXXXX
   stream ID from analytics.google.com to activate. Empty = no tracking. */
(function () {
  var MEASUREMENT_ID = ""; /* TODO(owner): paste G- ID here */
  if (!MEASUREMENT_ID) return;
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtag/js?id=" + MEASUREMENT_ID;
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;
  gtag("js", new Date());
  gtag("config", MEASUREMENT_ID, { anonymize_ip: true });
})();
