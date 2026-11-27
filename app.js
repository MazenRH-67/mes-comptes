'use strict';
const MOIS=['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
const CATS={r:['Revenus','Revenu'],f:['Fixes','Dépense fixe'],p:['Répétées','Dépense répétée'],a:['Autres','Autre dépense']};
const $=id=>document.getElementById(id);
const eur=c=>(c/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
const nom=m=>{const [y,n]=m.split('-');const s=MOIS[n-1]+' '+y;return s[0].toUpperCase()+s.slice(1)};
const shift=(m,d)=>{let [y,n]=m.split('-').map(Number);const t=y*12+n-1+d;return Math.floor(t/12)+'-'+String(t%12+1).padStart(2,'0')};
const now=new Date(), today=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
function h(tag,props,...kids){
  const el=document.createElement(tag);
  for(const [k,v] of Object.entries(props||{})){
    if(k.startsWith('on'))el[k]=v; else if(k==='class')el.className=v;
    else if(v!==false&&v!=null)el.setAttribute(k,v===true?'':v);
  }
  el.append(...kids.filter(x=>x!=null&&x!==false));
  return el;
}

let months={}, pending={}, cur=null, cat='a', view='mois', ready=false, failed='', saving=0, version=0, chain=Promise.resolve();
let besoin=null; // 'connexion' ou 'fichier' quand une action de l'utilisateur est nécessaire

function entries(m){
  const all=Object.assign({},(months[m]||{}).e,pending[m]);
  return Object.entries(all).filter(([,v])=>v&&typeof v==='object').map(([id,v])=>({...v,id}));
}
function totals(m){
  const t={r:[0,0],f:[0,0],p:[0,0],a:[0,0]};
  for(const e of entries(m)){ if(!t[e.c])continue; const c=Math.round((+e.a||0)*100); t[e.c][0]+=c; if(e.d)t[e.c][1]+=c; }
  const dep=[t.f[0]+t.p[0]+t.a[0], t.f[1]+t.p[1]+t.a[1]];
  return {...t,dep,solde:[t.r[0]-dep[0], t.r[1]-dep[1]]};
}

function status(){
  const s=$('status');
  s.className=failed?'bad':'';
  s.textContent=failed||(saving?'Enregistrement…':besoin==='connexion'?'Non connecté':besoin==='fichier'?'Fichier à choisir':ready?'Synchronisé':'Chargement…');
}
function apply(state){
  months=state||{};
  if(!cur){const k=Object.keys(months).sort();cur=months[today]?today:(k.filter(m=>m<=today).pop()||k[0]||today)}
  ready=true;
}
function traiter(err){
  if(err instanceof Reconnexion)besoin='connexion';
  else if(err instanceof ChoixFichier)besoin='fichier';
  else return false;
  return true;
}
/* Si l'accès a expiré, l'appui en cours sert à se reconnecter avant d'enregistrer. */
function avecAcces(action){
  if(connecte())return action();
  connecter().then(()=>{besoin=null;failed='';action()},
    ()=>{besoin='connexion';failed='Modification non enregistrée : reconnectez-vous puis recommencez.';render()});
}
function save(m,id,val){
  avecAcces(()=>{
    (pending[m]=pending[m]||{})[id]=val; saving++; version++; failed=''; render();
    chain=chain.then(async()=>{
      let state=null;
      try{ state=await ecrire(m,id,val); }
      catch(err){ traiter(err); failed='Modification non enregistrée. Vérifiez la connexion et recommencez.'; }
      if(pending[m]&&pending[m][id]===val)delete pending[m][id];
      if(state)apply(state);
      saving--; version++; render();
    });
  });
  render();
}
let reading=false;
async function refresh(){
  if(reading||saving||document.hidden||!CONFIG.CLIENT_ID)return;
  if(!connecte()){ if(besoin!=='connexion'){besoin='connexion';render()} return; }
  reading=true; const v=version;
  try{
    const state=await lire();
    if(v===version){
      const changed=!ready||failed||besoin||JSON.stringify(state)!==JSON.stringify(months);
      besoin=null; apply(state); failed=''; if(changed)render(); else status();
    }
  }catch(err){
    if(traiter(err))render();
    else{ failed='Connexion impossible pour le moment. Les données affichées peuvent être anciennes.'; status(); }
  }
  reading=false;
}

function panneau(){
  const reco=besoin==='connexion';
  const bouton=h('button',{class:'primary wide',onclick:()=>{
    bouton.disabled=true;
    const suite=reco?connecter():choisirFichier().then(async id=>{
      if(!await retenirClasseur(id))throw new Error('mauvais fichier');
    });
    suite.then(()=>{besoin=null;failed='';render();refresh()},err=>{
      bouton.disabled=false;
      if(err&&err.message==='mauvais fichier')failed='Ce fichier n\'a pas d\'onglet « Entrées ». Choisissez « Mes comptes (application) ».';
      else if(!(err&&err.message==='Annulé'))failed=reco?'La connexion n\'a pas abouti. Réessayez.':'Le fichier n\'a pas pu être ouvert. Réessayez.';
      status();
    });
  }},reco?'Se connecter avec Google':'Choisir mon fichier de comptes');
  return h('section',{class:'card',style:'margin-bottom:14px'},
    h('p',{},reco?'Connectez-vous à votre compte Google pour afficher et modifier vos comptes.'
      :'Choisissez une seule fois le fichier « Mes comptes (application) » de votre Drive. L\'application n\'aura accès qu\'à ce fichier.'),
    bouton);
}
function render(){
  status();
  const main=$('main');
  if(!CONFIG.CLIENT_ID){main.textContent='Configuration en cours.';return}
  if(!ready){main.textContent=''; if(besoin)main.append(panneau()); return}
  main.textContent='';
  if(besoin)main.append(panneau());
  $('toggle').hidden=false;
  $('toggle').textContent=view==='mois'?"Bilan de l'année":'Retour au mois';
  $('title').textContent=view==='mois'?nom(cur):'Année '+cur.slice(0,4);
  const exists=!!months[cur];
  $('add').hidden=!(view==='mois'&&exists);
  if(view==='annee')return renderYear(main);
  if(!exists)return renderMissing(main);

  const t=totals(cur);
  const pct=t.r[0]?Math.round(t.dep[0]/t.r[0]*100):null;
  const line=(label,a,b,cls)=>h('tr',{},h('td',{class:cls},label),h('td',{class:cls+(a<0?' neg':'')},eur(a)),h('td',{class:cls+(b<0?' neg':'')},eur(b)));
  const summary=h('section',{class:'card'},
    h('div',{class:'lbl'},'Solde actuel (montants passés en banque)'),
    h('div',{class:'big'+(t.solde[1]<0?' neg':'')},eur(t.solde[1])),
    h('div',{class:'lbl'},'Solde prévu quand tout sera passé : '+eur(t.solde[0])),
    h('div',{class:'bar'},h('i',{style:'width:'+Math.min(100,pct||0)+'%'})),
    h('div',{class:'lbl'},pct===null?'Saisissez vos revenus pour voir le pourcentage consommé.':pct+' % des revenus consommés (prévu)'),
    h('table',{},h('thead',{},h('tr',{},h('th',{},''),h('th',{},'Prévu'),h('th',{},'Passé'))),
      h('tbody',{},line('Revenus',t.r[0],t.r[1],'in'),line('Dépenses',t.dep[0],t.dep[1],'out'),line('Solde',t.solde[0],t.solde[1],'bal'))));

  const tabs=h('div',{class:'tabs',role:'tablist'},...Object.keys(CATS).map(k=>
    h('button',{class:'tab',role:'tab','aria-selected':String(k===cat),onclick:()=>{cat=k;render()}},h('b',{},CATS[k][0]),h('span',{},eur(t[k][0])))));

  const list=entries(cur).filter(e=>e.c===cat).sort((a,b)=>(a.j||99)-(b.j||99)||String(a.l).localeCompare(String(b.l),'fr'));
  const ul=h('ul',{},...list.map(e=>h('li',{class:e.d?'done':''},
    h('label',{class:'chk'},h('input',{type:'checkbox',id:'c-'+e.id,checked:!!e.d,'aria-label':'Passé en banque : '+e.l,
      onchange:ev=>{const {id,...v}=e;save(cur,id,{...v,d:ev.target.checked})}})),
    h('button',{class:'row',onclick:()=>edit(e)},
      h('span',{class:'day'},e.j?String(e.j):''),
      h('span',{class:'name'},e.l||'Sans libellé',e.fin?h('small',{},'dernier prélèvement : '+nom(e.fin)):null),
      h('span',{class:'amt'},eur(Math.round(e.a*100)))))));
  if(!list.length)ul.append(h('li',{class:'empty'},cat==='r'?'Aucun revenu saisi. Utilisez « + Ajouter ».':'Rien pour le moment. Utilisez « + Ajouter ».'));

  const right=h('section',{},tabs,ul);
  const prev=shift(cur,-1);
  if(cat==='r'&&months[prev]&&!entries(cur).some(e=>e.k==='reste')){
    const reste=totals(prev).solde[1];
    right.append(h('button',{class:'ghost wide',onclick:()=>edit({c:'r',j:1,l:'Reste mois précédent',a:reste/100,d:true,k:'reste'},true)},
      'Reporter le reste de '+nom(prev).toLowerCase()+' ('+eur(reste)+')'));
  }
  main.append(h('div',{class:'grid'},summary,right));
}

function renderYear(main){
  const y=cur.slice(0,4);
  const keys=Object.keys(months).filter(m=>m.startsWith(y)).sort();
  const rows=keys.map(m=>{const t=totals(m),p=t.r[0]?Math.round(t.dep[0]/t.r[0]*100)+' %':'–';
    return h('tr',{},h('td',{},h('button',{class:'link',onclick:()=>{cur=m;view='mois';render()}},nom(m).split(' ')[0])),
      h('td',{class:'in'},eur(t.r[0])),h('td',{class:'out'},eur(t.dep[0])),h('td',{class:'bal'+(t.solde[0]<0?' neg':'')},eur(t.solde[0])),
      h('td',{},eur(t.solde[1])),h('td',{},p))});
  main.append(h('section',{class:'card scroll'},
    h('table',{class:'year'},h('thead',{},h('tr',{},...['Mois','Revenus','Dépenses','Solde prévu','Solde passé','Consommé'].map(x=>h('th',{},x)))),h('tbody',{},...rows)),
    keys.length?null:h('p',{class:'lbl'},'Aucun mois préparé pour '+y+'.')));
}

function renderMissing(main){
  const source=Object.keys(months).filter(m=>m<cur).sort().pop();
  if(!source){main.append(h('section',{class:'card'},h('p',{},'Il n\'y a pas de données pour ce mois.')));return}
  const left=entries(source).filter(e=>e.c==='a'&&!e.d);
  const box=h('input',{type:'checkbox',id:'carry',checked:true});
  main.append(h('section',{class:'card'},
    h('p',{},nom(cur)+' n\'est pas encore préparé.'),
    h('p',{class:'lbl'},'Les dépenses fixes et répétées de '+nom(source).toLowerCase()+' seront recopiées et décochées. Vous saisirez vous-même les revenus.'),
    left.length?h('label',{class:'chk',style:'width:auto;display:flex;gap:10px;justify-content:start'},box,h('span',{},'Reprendre aussi les '+left.length+' autres dépenses non passées')):null,
    h('button',{class:'primary wide',onclick:ev=>prepare(source,cur,left.length&&box.checked,ev.target)},'Préparer '+nom(cur).toLowerCase())));
}

function prepare(source,target,carry,btn){
  avecAcces(async()=>{
    btn.disabled=true; btn.textContent='Préparation…'; version++; saving++; status();
    try{ apply(await preparer(source,target,!!carry)); failed=''; }
    catch(err){ traiter(err); failed='Le mois n\'a pas pu être préparé. Vérifiez la connexion.'; }
    saving--; version++; render();
  });
}

function close(){$('veil').hidden=true}
function edit(entry,isNew){
  isNew=isNew||!entry.id;
  const m=cur, f=$('sheet'); f.textContent='';
  const field=(id,label,el)=>[h('label',{for:id},label),el];
  const lab=h('input',{id:'f-l',value:entry.l||'',autocomplete:'off'});
  const amt=h('input',{id:'f-a',inputmode:'decimal',value:entry.a!=null?String(entry.a).replace('.',','):'',autocomplete:'off'});
  const day=h('input',{id:'f-j',type:'number',min:'1',max:'31',value:entry.j||''});
  const sel=h('select',{id:'f-c'},...Object.keys(CATS).map(k=>h('option',{value:k},CATS[k][1])));
  sel.value=entry.c;
  const fin=h('input',{id:'f-fin',type:'month',value:entry.fin||''});
  const finBox=h('div',{},...field('f-fin','Mois du dernier prélèvement (facultatif)',fin));
  const sync=()=>{finBox.hidden=!(sel.value==='p'||sel.value==='f')}; sel.onchange=sync; sync();
  const done=h('input',{type:'checkbox',id:'f-d',checked:!!entry.d});
  const err=h('p',{id:'err',role:'alert'});
  const del=isNew?null:h('button',{type:'button',class:'ghost del',onclick:ev=>{
    if(ev.target.dataset.sure){save(m,entry.id,null);close()}
    else{ev.target.dataset.sure='1';ev.target.textContent='Confirmer la suppression'}}},'Supprimer');
  f.append(h('h2',{},isNew?'Ajouter':'Modifier'),
    ...field('f-c','Rubrique',sel),...field('f-l','Libellé',lab),...field('f-a','Montant en euros',amt),...field('f-j','Jour du mois',day),finBox,
    h('label',{class:'inline'},done,'Passé en banque'),err,
    h('div',{class:'actions'},del,h('button',{type:'button',class:'ghost',onclick:close},'Annuler'),h('button',{class:'primary'},'Enregistrer')));
  f.onsubmit=ev=>{
    ev.preventDefault();
    const raw=amt.value.replace(/[\s€]/g,'').replace(',','.');
    const a=Number(raw), j=day.value?Number(day.value):null;
    if(!lab.value.trim()){err.textContent='Indiquez un libellé.';return}
    if(!raw||!isFinite(a)){err.textContent='Indiquez un montant, par exemple 12,50.';return}
    if(j!==null&&!(Number.isInteger(j)&&j>=1&&j<=31)){err.textContent='Le jour doit être compris entre 1 et 31.';return}
    const v={c:sel.value,l:lab.value.trim(),a:Math.round(a*100)/100,j,d:done.checked,fin:null,k:entry.k||null};
    if(!finBox.hidden&&/^\d{4}-\d{2}$/.test(fin.value))v.fin=fin.value;
    cat=v.c; close();
    save(m,entry.id||crypto.randomUUID(),v);
  };
  $('veil').hidden=false;
  if(isNew&&!entry.l)lab.focus();
}

$('prev').onclick=()=>{if(!ready)return;cur=shift(cur,view==='mois'?-1:-12);render()};
$('next').onclick=()=>{if(!ready)return;cur=shift(cur,view==='mois'?1:12);render()};
$('toggle').onclick=()=>{view=view==='mois'?'annee':'mois';render()};
$('add').onclick=()=>edit({c:cat,j:cur===today?now.getDate():null,d:false});
$('veil').onclick=e=>{if(e.target===$('veil'))close()};
document.addEventListener('keydown',e=>{if(e.key==='Escape')close()});

if(!connecte())besoin='connexion';
render();
refresh();
setInterval(refresh,15000);
document.addEventListener('visibilitychange',refresh);
window.addEventListener('focus',refresh);
window.addEventListener('online',refresh);
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
