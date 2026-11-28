'use strict';
/* Connexion Google et lecture / écriture de l'onglet « Entrées » du classeur choisi. */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets/';
const FEUILLE = 'Entrées';
const RUBRIQUES = { r: 'Revenus', f: 'Fixes', p: 'Répétées', a: 'Autres' };

const memoire = {
  lire(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  ecrire(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* stockage indisponible */ } },
  oter(k) { try { localStorage.removeItem(k); } catch (e) { /* stockage indisponible */ } }
};

let jeton = null, expire = 0, client = null, refus = null, classeur = null;
try {
  const j = JSON.parse(memoire.lire('mc-jeton') || 'null');
  if (j) { jeton = j.t; expire = j.x; }
} catch (e) { /* ancien format */ }

/* Les abonnements annuels sont rangés à part (Mois = « annuel ») : le Bilan ne les compte pas. */
const ANNUEL = 'annuel';
const valide = (m, v) => m === ANNUEL ? (!v || v.c === 'n') : /^\d{4}-\d{2}$/.test(m) && (!v || !!RUBRIQUES[v.c]);

class Reconnexion extends Error {}
class ChoixFichier extends Error {}

const connecte = () => !!jeton && Date.now() < expire - 60000;
function oublierJeton() { jeton = null; expire = 0; memoire.oter('mc-jeton'); }

/** À appeler directement depuis un appui de l'utilisateur (fenêtre Google). */
function connecter() {
  return new Promise((ok, ko) => {
    if (!window.google || !google.accounts) return ko(new Error('Google indisponible'));
    if (!client) {
      client = google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.CLIENT_ID, scope: SCOPE, callback: () => {},
        error_callback: e => { if (refus) refus(e); }
      });
    }
    refus = ko;
    client.callback = r => {
      if (r.error || !google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return ko(new Error('Accès refusé'));
      jeton = r.access_token;
      expire = Date.now() + Number(r.expires_in) * 1000;
      memoire.ecrire('mc-jeton', JSON.stringify({ t: jeton, x: expire }));
      ok();
    };
    client.requestAccessToken({ prompt: '' });
  });
}

async function api(url, corps) {
  if (!connecte()) throw new Reconnexion();
  const entetes = { Authorization: 'Bearer ' + jeton };
  if (corps) entetes['Content-Type'] = 'application/json';
  const r = await fetch(url, { method: corps ? 'POST' : 'GET', headers: entetes, body: corps ? JSON.stringify(corps) : undefined, cache: 'no-store' });
  if (r.status === 401) { oublierJeton(); throw new Reconnexion(); }
  if (!r.ok) { const e = new Error('Erreur Google ' + r.status); e.status = r.status; throw e; }
  return r.json();
}

/** Renvoie { id, gid } si le classeur contient l'onglet attendu, sinon null. */
async function examiner(id) {
  try {
    const meta = await api(SHEETS + id + '?fields=sheets.properties(sheetId,title)');
    const f = (meta.sheets || []).find(s => s.properties.title === FEUILLE);
    return f ? { id, gid: f.properties.sheetId } : null;
  } catch (e) {
    if (e.status === 403 || e.status === 404) return null;
    throw e;
  }
}

async function trouverClasseur() {
  if (classeur) return classeur;
  const connu = memoire.lire('mc-fichier');
  if (connu) classeur = await examiner(connu);
  if (!classeur) {
    // Avec l'accès « drive.file », Google ne liste que les fichiers déjà confiés à l'application.
    const q = encodeURIComponent("mimeType='application/vnd.google-apps.spreadsheet' and trashed=false");
    const liste = await api('https://www.googleapis.com/drive/v3/files?q=' + q + '&orderBy=modifiedTime desc&pageSize=20&fields=files(id)');
    for (const f of liste.files || []) { classeur = await examiner(f.id); if (classeur) break; }
  }
  if (!classeur) throw new ChoixFichier();
  memoire.ecrire('mc-fichier', classeur.id);
  return classeur;
}

async function retenirClasseur(id) {
  const c = await examiner(id);
  if (!c) return false;
  classeur = c;
  memoire.ecrire('mc-fichier', id);
  return true;
}

/** Fenêtre Google de choix du fichier (une seule fois). */
function choisirFichier() {
  return new Promise((ok, ko) => {
    if (!window.gapi) return ko(new Error('Google indisponible'));
    gapi.load('picker', () => {
      const vue = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS)
        .setMode(google.picker.DocsViewMode.LIST);
      vue.setQuery('Mes comptes');
      new google.picker.PickerBuilder()
        .setAppId(CONFIG.APP_ID)
        .setDeveloperKey(CONFIG.API_KEY)
        .setOAuthToken(jeton)
        .setOrigin(location.protocol + '//' + location.host)
        .setLocale('fr')
        .addView(vue)
        .setCallback(d => {
          if (d.action === google.picker.Action.PICKED) ok(d.docs[0].id);
          else if (d.action === google.picker.Action.CANCEL) ko(new Error('Annulé'));
        })
        .build()
        .setVisible(true);
    });
  });
}

function moisDe(v) {
  // Un mois tapé à la main dans le tableur devient une date (numéro de série).
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 7);
  return String(v == null ? '' : v).trim();
}

async function lignes() {
  const c = await trouverClasseur();
  const plage = encodeURIComponent("'" + FEUILLE + "'!A2:I");
  const r = await api(SHEETS + c.id + '/values/' + plage + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
  return r.values || [];
}

async function modifier(requetes) {
  const c = await trouverClasseur();
  await api(SHEETS + c.id + ':batchUpdate', { requests: requetes });
}

function interpreter(valeurs) {
  const code = {};
  Object.keys(RUBRIQUES).forEach(k => { code[RUBRIQUES[k]] = k; });
  const mois = {}, rang = {}, sansId = [];
  valeurs.forEach((l, i) => {
    const m = moisDe(l[0]), c = m === ANNUEL ? 'n' : code[l[1]];
    if ((m !== ANNUEL && !/^\d{4}-\d{2}$/.test(m)) || !c) return;
    let id = String(l[8] || '');
    if (!id || id in rang) { id = crypto.randomUUID(); sansId.push([i + 1, id]); }
    rang[id] = i + 1; // numéro de ligne à partir de 0, l'en-tête étant la ligne 0
    if (!mois[m]) mois[m] = { e: {} };
    mois[m].e[id] = {
      c,
      j: Number(l[2]) || null,
      l: String(l[3] == null ? '' : l[3]),
      a: Number(String(l[4] == null ? 0 : l[4]).replace(',', '.')) || 0,
      d: l[5] === true,
      fin: l[6] ? moisDe(l[6]) : null,
      k: l[7] ? String(l[7]) : null
    };
  });
  return { mois, rang, sansId };
}

/** Toutes les entrées, rangées par mois. Donne un identifiant aux lignes saisies à la main. */
async function lire() {
  const etat = interpreter(await lignes());
  if (etat.sansId.length) {
    const c = await trouverClasseur();
    await modifier(etat.sansId.map(([ligne, id]) => ({
      updateCells: {
        start: { sheetId: c.gid, rowIndex: ligne, columnIndex: 8 },
        rows: [{ values: [{ userEnteredValue: { stringValue: id } }] }],
        fields: 'userEnteredValue'
      }
    })));
  }
  return etat.mois;
}

/* Les valeurs sont envoyées typées : un libellé commençant par « = » reste du texte. */
function cellules(m, id, v) {
  const texte = s => ({ userEnteredValue: s ? { stringValue: String(s).slice(0, 200) } : undefined, userEnteredFormat: { numberFormat: { type: 'TEXT' } } });
  const annuel = v.c === 'n';
  const rubrique = texte(annuel ? 'Annuels' : RUBRIQUES[v.c]);
  if (!annuel) rubrique.dataValidation = { condition: { type: 'ONE_OF_LIST', values: Object.values(RUBRIQUES).map(x => ({ userEnteredValue: x })) }, showCustomUi: true };
  return {
    values: [
      texte(m),
      rubrique,
      { userEnteredValue: v.j ? { numberValue: v.j } : undefined, userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0' } } },
      texte(v.l),
      { userEnteredValue: { numberValue: Number(v.a) || 0 }, userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '#,##0.00 €' } } },
      annuel ? {} : { userEnteredValue: { boolValue: v.d === true }, dataValidation: { condition: { type: 'BOOLEAN' } } },
      texte(v.fin),
      texte(v.k),
      texte(id)
    ]
  };
}
const CHAMPS = 'userEnteredValue,userEnteredFormat.numberFormat,dataValidation';

function ajout(gid, rows) { return { appendCells: { sheetId: gid, rows, fields: CHAMPS } }; }

/** Ajoute, modifie ou supprime (v = null) une entrée. */
async function ecrire(m, id, v) {
  if (!valide(m, v) || !id) throw new Error('Entrée invalide');
  const c = await trouverClasseur();
  const ligne = interpreter(await lignes()).rang[id];
  if (v && ligne !== undefined) {
    await modifier([{ updateCells: { start: { sheetId: c.gid, rowIndex: ligne, columnIndex: 0 }, rows: [cellules(m, id, v)], fields: CHAMPS } }]);
  } else if (v) {
    await modifier([ajout(c.gid, [cellules(m, id, v)])]);
  } else if (ligne !== undefined) {
    // La ligne est vidée et non retirée : les autres lignes ne bougent pas pendant qu'un autre appareil écrit.
    await modifier([{ updateCells: { range: { sheetId: c.gid, startRowIndex: ligne, endRowIndex: ligne + 1, startColumnIndex: 0, endColumnIndex: 9 }, fields: 'userEnteredValue' } }]);
  }
  return lire();
}

/** Marque ou démarque des dépenses fixes comme abonnements : seule la colonne « Type » change. */
async function marquer(choix) {
  const c = await trouverClasseur();
  const rang = interpreter(await lignes()).rang;
  const requetes = choix.filter(([id]) => rang[id] !== undefined).map(([id, actif]) => ({
    updateCells: {
      start: { sheetId: c.gid, rowIndex: rang[id], columnIndex: 7 },
      rows: [{ values: [actif ? { userEnteredValue: { stringValue: 'abo' } } : {}] }],
      fields: 'userEnteredValue'
    }
  }));
  if (requetes.length) await modifier(requetes);
  return lire();
}

/** Crée un mois à partir d'un mois précédent. */
async function preparer(source, cible, reprendre) {
  if (!/^\d{4}-\d{2}$/.test(cible)) throw new Error('Mois invalide');
  const c = await trouverClasseur();
  const avant = await lire();
  if (avant[cible] || !avant[source]) return avant;
  const rows = Object.values(avant[source].e)
    .filter(x => (x.c === 'f' || x.c === 'p' || (reprendre && x.c === 'a' && !x.d)) && !(x.fin && x.fin < cible))
    .map(x => cellules(cible, crypto.randomUUID(), Object.assign({}, x, { d: false })));
  if (rows.length) await modifier([ajout(c.gid, rows)]);
  return lire();
}
