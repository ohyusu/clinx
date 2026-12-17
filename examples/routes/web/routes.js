const get = selector => document.querySelector(selector);
const status = get('[role=status]');
const next = get('#next');
const retry = get('#retry');
let generation = 0, viewed, pending;
async function show(page,district) {
 const now = ++generation;
 pending = {page,district};
 next.disabled = true;
 retry.hidden = true;
 status.textContent = 'Loading…';
 delete status.dataset.loaded;
 try {
   const params=new URLSearchParams({page:String(page)});
   if (district) params.set('district',district);
   const r = await fetch('/departures?'+params);
   if(!r.ok) throw Error('Unavailable');
   const data=await r.json();
   if(now!==generation) return;
   viewed={page,district};
   status.textContent=(data.stop||'No matches')+' · '+data.total;
   status.dataset.loaded=String(page)+'-'+district;
   next.disabled=page>=data.total;
 }catch{
   if(now!==generation) return;
   status.textContent='Could not load this page.';
   retry.hidden=false;
 }
}
get('form').onsubmit=e=>{e.preventDefault();show(1,get('select').value)};
next.onclick=()=>show(viewed.page+1,viewed.district);
retry.onclick=()=>show(pending.page,pending.district);
show(1,'');
