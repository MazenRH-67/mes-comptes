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
  if(!cur){const k=Object.keys(months).filter(m=>m!==ANNUEL).sort();cur=months[today]?today:(k.filter(m=>m<=today).pop()||k[0]||today)}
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
/* Une écriture : affichage immédiat, puis envoi à la suite des précédentes. */
function envoyer(modifs,ecriture){
  avecAcces(()=>{
    for(const [m,id,val] of modifs)(pending[m]=pending[m]||{})[id]=val;
    saving++; version++; failed=''; render();
    chain=chain.then(async()=>{
      let state=null;
      try{ state=await ecriture(); }
      catch(err){ traiter(err); failed='Modification non enregistrée. Vérifiez la connexion et recommencez.'; }
      for(const [m,id,val] of modifs)if(pending[m]&&pending[m][id]===val)delete pending[m][id];
      if(state)apply(state);
      saving--; version++; render();
    });
  });
  render();
}
/* « marques » : autres lignes dont la marque « abonnement » doit suivre. */
function save(m,id,val,marques=[]){
  envoyer([[m,id,val],...marques.map(([mm,e,actif])=>[mm,e.id,avecMarque(e,actif)])],async()=>{
    const state=await ecrire(m,id,val);
    return marques.length?marquer(marques.map(([,e,actif])=>[e.id,actif])):state;
  });
}

/* ---------- Abonnements ---------- */
const norme=s=>String(s||'').trim().toLowerCase();
const centimes=e=>Math.round((+e.a||0)*100);
const estAbo=e=>e.c==='f'&&e.k==='abo';
const fixes=m=>entries(m).filter(e=>e.c==='f');
const avecMarque=(e,actif)=>{const {id,...v}=e;return {...v,k:actif?'abo':null}};
const moisSaisis=()=>Object.keys(months).filter(m=>m!==ANNUEL).sort();
/* La même dépense dans un autre mois : même libellé, puis même jour, puis montant le plus proche. */
function jumeau(e,liste){
  let c=liste.filter(x=>norme(x.l)===norme(e.l));
  const jour=c.filter(x=>x.j===e.j); if(jour.length)c=jour;
  return c.sort((a,b)=>Math.abs(a.a-e.a)-Math.abs(b.a-e.a))[0]||null;
}
function suivre(m,e,actif){
  return moisSaisis().filter(x=>x!==m).map(x=>{const j=jumeau(e,fixes(x));return j&&estAbo(j)!==actif?[x,j,actif]:null}).filter(Boolean);
}
function manquants(de,vers){
  if(!months[de]||!months[vers])return [];
  const present=fixes(vers);
  return entries(de).filter(e=>estAbo(e)&&!(e.fin&&e.fin<vers)&&!jumeau(e,present));
}
/* Prochaine échéance d'un abonnement annuel. */
function echeance(e){
  if(!e.fin)return null;
  const [y,mo]=e.fin.split('-').map(Number), t=new Date(), auj=new Date(t.getFullYear(),t.getMonth(),t.getDate());
  const le=an=>new Date(an,mo-1,Math.min(e.j||1,new Date(an,mo,0).getDate()));
  let an=y; while(le(an)<auj)an++;
  const date=le(an);
  return {date,jours:Math.round((date-auj)/864e5)};
}
const jourLong=d=>d.toLocaleDateString('fr-FR',{day:'numeric',month:'long',year:'numeric'});
const delai=n=>n===0?'aujourd\'hui':n===1?'demain':'dans '+n+' jours';
const annuels=()=>entries(ANNUEL).map(e=>({...e,proche:echeance(e)}))
  .sort((a,b)=>(a.proche?a.proche.date:Infinity)-(b.proche?b.proche.date:Infinity));

function alerteAnnuels(){
  const proches=annuels().filter(e=>e.proche&&e.proche.jours<=30);
  if(!proches.length)return null;
  return h('section',{class:'card alert'},h('b',{},'Renouvellement proche'),
    ...proches.map(e=>h('div',{},e.l+' : '+eur(centimes(e))+', '+delai(e.proche.jours)+' ('+jourLong(e.proche.date)+')')));
}

function renderAbos(main){
  const source=months[cur]?cur:moisSaisis().filter(m=>m<cur).pop();
  const abos=source?entries(source).filter(estAbo).sort((a,b)=>(a.j||99)-(b.j||99)||String(a.l).localeCompare(String(b.l),'fr')):[];
  const ans=annuels();
  const somme=l=>l.reduce((s,e)=>s+centimes(e),0);
  const mensuel=somme(abos), durables=somme(abos.filter(e=>!(e.fin&&e.fin<=source))), parAn=durables*12+somme(ans);

  const resume=h('section',{class:'card'},
    h('div',{class:'lbl'},'Abonnements mensuels'+(source?' – '+nom(source).toLowerCase():'')),
    h('div',{class:'big'},eur(mensuel)),
    h('div',{class:'lbl'},'Dont déjà passés en banque : '+eur(somme(abos.filter(e=>e.d)))),
    h('table',{},h('tbody',{},
      h('tr',{},h('td',{},'Sur un an, annuels compris'),h('td',{class:'bal'},eur(parAn))),
      h('tr',{},h('td',{},'Soit en moyenne par mois'),h('td',{},eur(Math.round(parAn/12)))))),
    source&&source!==cur?h('p',{class:'lbl'},nom(cur)+' n\'est pas encore préparé : voici '+nom(source).toLowerCase()+'.'):null);

  const avant=source?fixes(shift(source,-1)):[];
  const ul=h('ul',{},...abos.map(e=>{
    const j=jumeau(e,avant), change=j&&centimes(j)!==centimes(e);
    return h('li',{class:e.d?'done':''},
      h('label',{class:'chk'},h('input',{type:'checkbox',id:'s-'+e.id,checked:!!e.d,'aria-label':'Passé en banque : '+e.l,
        onchange:ev=>{const {id,...v}=e;save(source,id,{...v,d:ev.target.checked})}})),
      h('button',{class:'row',onclick:()=>edit(e,false,source)},
        h('span',{class:'day'},e.j?String(e.j):''),
        h('span',{class:'name'},e.l||'Sans libellé',
          change?h('small',{},nom(shift(source,-1))+' : '+eur(centimes(j))):null,
          e.fin?h('small',{},'dernier prélèvement : '+nom(e.fin)):null),
        h('span',{class:'amt'},eur(centimes(e)))));
  }));
  if(!abos.length)ul.append(h('li',{class:'empty'},'Aucun abonnement choisi. Touchez « Choisir mes abonnements ».'));

  const droite=h('section',{},h('h2',{class:'titre'},'Chaque mois'),ul,
    source&&fixes(source).length?h('button',{class:'ghost wide',onclick:()=>choisir(source)},'Choisir mes abonnements'):null);

  const oublis=[];
  if(source===cur){
    for(const e of manquants(shift(cur,-1),cur))oublis.push([e,cur]);
    for(const e of manquants(cur,shift(cur,1)))oublis.push([e,shift(cur,1)]);
  }
  if(oublis.length)droite.append(h('section',{class:'card alert'},
    h('b',{},'À reporter'),
    ...oublis.map(([e,cible])=>h('div',{class:'oubli'},
      h('span',{},e.l+' ('+eur(centimes(e))+') n\'est pas dans '+nom(cible).toLowerCase()+'.'),
      h('button',{class:'ghost',onclick:()=>{const {id,...v}=e;save(cible,crypto.randomUUID(),{...v,d:false})}},'Ajouter'))),
    h('div',{class:'lbl'},'Résilié ? Indiquez son « mois du dernier prélèvement ».')));

  const ulA=h('ul',{},...ans.map(e=>h('li',{},
    h('button',{class:'row annuel',onclick:()=>editAnnuel(e)},
      h('span',{class:'name'},e.l||'Sans libellé',
        e.proche?h('small',{class:e.proche.jours<=30?'':'calme'},'renouvellement le '+jourLong(e.proche.date)+(e.proche.jours<=30?' ('+delai(e.proche.jours)+')':'')):h('small',{},'date à indiquer')),
      h('span',{class:'amt'},eur(centimes(e)))))));
  if(!ans.length)ulA.append(h('li',{class:'empty'},'Aucun abonnement annuel.'));
  droite.append(h('h2',{class:'titre'},'Chaque année'),ulA,
    h('p',{class:'lbl'},'Non comptés dans le solde : le jour du prélèvement, ajoutez-le au mois en « Autre dépense ».'),
    h('button',{class:'ghost wide',onclick:()=>editAnnuel({})},'+ Abonnement annuel'));

  main.append(h('div',{class:'grid'},resume,droite));
}

/* Cocher d'un coup les dépenses fixes qui sont des abonnements. */
function choisir(m){
  const f=$('sheet'); f.textContent='';
  const liste=fixes(m).sort((a,b)=>String(a.l).localeCompare(String(b.l),'fr'));
  const cases=liste.map(e=>[e,h('input',{type:'checkbox',id:'k-'+e.id,checked:estAbo(e)})]);
  f.append(h('h2',{},'Mes abonnements'),
    h('p',{class:'lbl'},'Cochez les dépenses fixes qui sont des abonnements.'),
    ...cases.map(([e,box])=>h('label',{class:'inline choix'},box,h('span',{},e.l||'Sans libellé'),h('span',{class:'amt'},eur(centimes(e))))),
    h('div',{class:'actions'},h('button',{type:'button',class:'ghost',onclick:close},'Annuler'),h('button',{class:'primary'},'Valider')));
  f.onsubmit=ev=>{
    ev.preventDefault(); close();
    const marques=new Map();
    for(const [e,box] of cases){
      if(box.checked===estAbo(e))continue;
      for(const x of [[m,e,box.checked],...suivre(m,e,box.checked)])marques.set(x[1].id,x);
    }
    const l=[...marques.values()];
    if(l.length)envoyer(l.map(([mm,e,actif])=>[mm,e.id,avecMarque(e,actif)]),()=>marquer(l.map(([,e,actif])=>[e.id,actif])));
  };
  $('veil').hidden=false;
}

function montant(texte){const raw=texte.replace(/[\s€]/g,'').replace(',','.');const a=Number(raw);return raw&&isFinite(a)?Math.round(a*100)/100:null}

function editAnnuel(entry){
  const isNew=!entry.id, f=$('sheet'); f.textContent='';
  const lab=h('input',{id:'y-l',value:entry.l||'',autocomplete:'off'});
  const amt=h('input',{id:'y-a',inputmode:'decimal',value:entry.a!=null?String(entry.a).replace('.',','):'',autocomplete:'off'});
  const p=entry.proche, iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  const date=h('input',{id:'y-d',type:'date',value:p?iso(p.date):''});
  const err=h('p',{id:'err',role:'alert'});
  const del=isNew?null:h('button',{type:'button',class:'ghost del',onclick:ev=>{
    if(ev.target.dataset.sure){save(ANNUEL,entry.id,null);close()}
    else{ev.target.dataset.sure='1';ev.target.textContent='Confirmer la suppression'}}},'Supprimer');
  f.append(h('h2',{},isNew?'Abonnement annuel':'Modifier'),
    h('label',{for:'y-l'},'Libellé'),lab,h('label',{for:'y-a'},'Montant par an, en euros'),amt,
    h('label',{for:'y-d'},'Date du prochain renouvellement'),date,err,
    h('div',{class:'actions'},del,h('button',{type:'button',class:'ghost',onclick:close},'Annuler'),h('button',{class:'primary'},'Enregistrer')));
  f.onsubmit=ev=>{
    ev.preventDefault();
    const a=montant(amt.value);
    if(!lab.value.trim()){err.textContent='Indiquez un libellé.';return}
    if(a===null){err.textContent='Indiquez un montant, par exemple 49,90.';return}
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date.value)){err.textContent='Indiquez la date du prochain renouvellement.';return}
    close();
    save(ANNUEL,entry.id||crypto.randomUUID(),{c:'n',l:lab.value.trim(),a,j:Number(date.value.slice(8)),d:false,fin:date.value.slice(0,7),k:'abo'});
  };
  $('veil').hidden=false;
  if(isNew)lab.focus();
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
  $('views').hidden=false;
  for(const b of $('views').children)b.setAttribute('aria-pressed',String(b.dataset.v===view));
  $('title').textContent=view==='annee'?'Année '+cur.slice(0,4):nom(cur);
  const exists=!!months[cur];
  $('add').hidden=!(view==='mois'&&exists);
  if(view==='annee')return renderYear(main);
  if(view==='abos')return renderAbos(main);
  const alerte=alerteAnnuels();
  if(alerte)main.append(alerte);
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
function edit(entry,isNew,mois){
  isNew=isNew||!entry.id;
  const m=mois||cur, f=$('sheet'); f.textContent='';
  const field=(id,label,el)=>[h('label',{for:id},label),el];
  const lab=h('input',{id:'f-l',value:entry.l||'',autocomplete:'off'});
  const amt=h('input',{id:'f-a',inputmode:'decimal',value:entry.a!=null?String(entry.a).replace('.',','):'',autocomplete:'off'});
  const day=h('input',{id:'f-j',type:'number',min:'1',max:'31',value:entry.j||''});
  const sel=h('select',{id:'f-c'},...Object.keys(CATS).map(k=>h('option',{value:k},CATS[k][1])));
  sel.value=entry.c;
  const fin=h('input',{id:'f-fin',type:'month',value:entry.fin||''});
  const finBox=h('div',{},...field('f-fin','Mois du dernier prélèvement (facultatif)',fin));
  const abo=h('input',{type:'checkbox',id:'f-abo',checked:entry.k==='abo'});
  const aboBox=h('label',{class:'inline'},abo,'C\'est un abonnement');
  const sync=()=>{finBox.hidden=!(sel.value==='p'||sel.value==='f');aboBox.hidden=sel.value!=='f'}; sel.onchange=sync; sync();
  const done=h('input',{type:'checkbox',id:'f-d',checked:!!entry.d});
  const err=h('p',{id:'err',role:'alert'});
  const del=isNew?null:h('button',{type:'button',class:'ghost del',onclick:ev=>{
    if(ev.target.dataset.sure){save(m,entry.id,null);close()}
    else{ev.target.dataset.sure='1';ev.target.textContent='Confirmer la suppression'}}},'Supprimer');
  f.append(h('h2',{},isNew?'Ajouter':'Modifier'),
    ...field('f-c','Rubrique',sel),...field('f-l','Libellé',lab),...field('f-a','Montant en euros',amt),...field('f-j','Jour du mois',day),finBox,aboBox,
    h('label',{class:'inline'},done,'Passé en banque'),err,
    h('div',{class:'actions'},del,h('button',{type:'button',class:'ghost',onclick:close},'Annuler'),h('button',{class:'primary'},'Enregistrer')));
  f.onsubmit=ev=>{
    ev.preventDefault();
    const raw=amt.value.replace(/[\s€]/g,'').replace(',','.');
    const a=Number(raw), j=day.value?Number(day.value):null;
    if(!lab.value.trim()){err.textContent='Indiquez un libellé.';return}
    if(!raw||!isFinite(a)){err.textContent='Indiquez un montant, par exemple 12,50.';return}
    if(j!==null&&!(Number.isInteger(j)&&j>=1&&j<=31)){err.textContent='Le jour doit être compris entre 1 et 31.';return}
    const marque=sel.value==='f'&&abo.checked;
    const v={c:sel.value,l:lab.value.trim(),a:Math.round(a*100)/100,j,d:done.checked,fin:null,k:marque?'abo':entry.k==='abo'?null:entry.k||null};
    if(!finBox.hidden&&/^\d{4}-\d{2}$/.test(fin.value))v.fin=fin.value;
    cat=v.c; close();
    /* La marque « abonnement » suit la même dépense dans les autres mois. */
    const suite=marque!==(entry.k==='abo')&&v.c==='f'?suivre(m,isNew?v:entry,marque):[];
    save(m,entry.id||crypto.randomUUID(),v,suite);
  };
  $('veil').hidden=false;
  if(isNew&&!entry.l)lab.focus();
}

$('prev').onclick=()=>{if(!ready)return;cur=shift(cur,view==='annee'?-12:-1);render()};
$('next').onclick=()=>{if(!ready)return;cur=shift(cur,view==='annee'?12:1);render()};
for(const b of $('views').children)b.onclick=()=>{view=b.dataset.v;render()};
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
