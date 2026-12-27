/* Régie LED — file d'ouverture des vidéos. Calcul pur, testé dans tests/ouvertures.test.js.
 * Fermer une vidéo ne rend pas tout de suite la mémoire de son décodeur : la carte graphique la libère un peu plus tard. En enchaînant les colonnes toutes
 * les 300 ms, les nouvelles s'ouvraient avant que les anciennes soient rendues : 4,6 Go occupés sur les 6 du Lenovo pour 6 vidéos utiles, 7,6 Go
 * sur le HP, puis coupure de la carte graphique (25/12). Une vidéo attend donc que les précédentes soient rendues ; pendant ce temps le mur
 * garde l'image en cours. Elle ne freine qu'une VRAIE rafale (BURST lancements déjà faits dans les deux dernières secondes) : une colonne lancée normalement, même après
 * de grosses 4K ou avec quatre sorties, s'ouvre tout de suite.
 * Plusieurs sorties (HP, 26/12) : tant que la carte dessine deux murs sans arrêt et que des vidéos s'ouvrent, elle ne rend plus RIEN. Il manquait 2 à 3 Go après 80 à
 * 90 vidéos ouvertes, puis le moteur graphique s'arrêtait. Une pause du dessin de 0,6 s, toutes sorties ensemble, suffit à tout rendre (0,3 s : non). D'où un niveau
 * commun : il monte à chaque vidéo ouverte et baisse avec le temps. Passé LEVEL_MAX, et seulement si au moins trois lancements se suivent à moins de QUICK_MS, c'est une
 * rafale : les sorties gardent leur image 0,6 s à CHAQUE colonne, une fois celle-ci à l'écran (une pause toutes les quatre colonnes ne vidait pas tout). */
export const RELEASE_MS = 2000, MIN_ROOM = 12, BURST = 2, ROUND_MS = 100, FULL_HD = 1920 * 1080, LEVEL_MAX = 24, DRAIN = 1.5, SHARED_MS = 20000, BREATH_MS = 600, QUICK_MS = 2500, LAUNCH_MS = 250, SHOW_MS = 500, FOLLOW_MS = 150, HEAVY_GAP = 4000, TIGHT_GAP = 2500, PLACE = 20, JOIN_MS = 500, LEAD_MS = 400;      // DRAIN = Full HD rendues par seconde

export class Ouvertures {
  /** releaseMs = temps laissé à la carte pour rendre un décodeur ; room = nombre de Full HD fermées depuis peu à ne pas dépasser. */
  constructor({ releaseMs = RELEASE_MS, room = MIN_ROOM, burst = BURST, levelMax = LEVEL_MAX, drain = DRAIN, breathMs = BREATH_MS, heavyGap = HEAVY_GAP } = {}) { this.breathMs = breathMs; this.heavyGap = heavyGap; this.tightGap = TIGHT_GAP; this.heavy = this.sansPlace = this.mesure = false; this.poids = 0; this.freeAt = -Infinity; this.rushAt = this.launchAt = -Infinity; this.quick = 0; this.col = null; this.fresh = false; this.levelMax = levelMax; this.drain = drain; this.level = 0; this.levelAt = 0; this.sharedAt = -Infinity; this.releaseMs = releaseMs; this.room = room; this.burst = burst; this.shut = []; this.rounds = []; this.openAt = -Infinity; }
  /** Une vidéo ouverte vient d'être fermée (taille en pixels, 0 si elle n'avait pas encore d'image). Une 4K compte pour quatre Full HD. */
  closed(now, px = 0) { const n = Math.max(1, px / FULL_HD); this.shut.push({ at: now, n }); this.onClosed?.(n); }
  /** Une AUTRE sortie vient de fermer une vidéo : toutes partagent la même carte graphique, donc la même place. */
  elsewhere(now, n) { if (n > 0 && n < 100) this.shut.push({ at: now, n }); }
  /** Poids des vidéos fermées dont la mémoire n'est sans doute pas encore rendue. */
  pending(now) { this.shut = this.shut.filter(x => now - x.at < this.releaseMs && x.at <= now); return this.shut.reduce((a, x) => a + x.n, 0); }
  /** solo = ouverte à part (reprise après une erreur, calque remontré, diaporama) : pas une colonne.
   *  col = la colonne (heure de son lancement, la même sur toutes les sorties).
   *  Une vidéo vient de s'ouvrir. Celles d'un même lancement comptent pour une seule fois. */
  opened(now, solo = false, col = null) { this.fill(now, 1, !solo, col); this.onOpened?.(1, solo, col); if (!this.rounds.length || Math.abs(now - this.openAt) > ROUND_MS) this.rounds.push(now); this.openAt = now; }
  /** Cette sortie passe à la colonne col : dit aux autres même si aucune vidéo ne s'ouvre. Ses vidéos parfois encore ouvertes (colonnes A, B, A…), rien n'était annoncé et l'autre sortie
   *  en montrait une différente (26/12). */
  chosen(now, col) { this.fill(now, 0, true, col); this.onOpened?.(0, false, col); }
  /** Sa taille est connue : une 4K pèse quatre Full HD. */
  sized(now, px) { const n = px / FULL_HD - 1; if (n > 0) { this.fill(now, n, false); this.onOpened?.(n, true); } }
  /** Une AUTRE sortie vient d'ouvrir une vidéo (size : seulement la taille d'une vidéo déjà annoncée). */
  openedElsewhere(now, n, size = false, col = null) { if (!(n > 0 && n < 100) && !(n === 0 && !size && col !== null)) return; this.sharedAt = now; this.fill(now, n, !size, col); }
  /** Plus aucune autre sortie ouverte. */
  alone() { this.sharedAt = -Infinity; }
  levelNow(now) { return Math.max(0, this.level - Math.max(0, now - this.levelAt) / 1000 * this.drain); }
  fill(now, n, launch = true, col = null) {
    this.level = this.levelNow(now) + n; this.levelAt = now;
    const suite = col !== null && col === this.col; if (launch && col !== null) this.col = col;                    // la même colonne, ouverte un peu plus tard ailleurs
    if (launch && !suite && !(Math.abs(now - this.launchAt) <= LAUNCH_MS)) { this.quick = Math.abs(now - this.launchAt) <= QUICK_MS ? this.quick + 1 : 1; this.launchAt = now; this.fresh = true; }      // les deux sorties ouvrent la même colonne à peu près ensemble
    if (this.quick >= 3 && this.shared(now) && (this.rush(now) || this.level >= this.levelMax)) this.rushAt = now;
  }
  /** Mémoire de la carte : poids = vidéos ouvertes sur TOUTES les sorties, en Full HD (environ 160 Mo chacune). Windows n'accorde à la Régie que 4,3 des 6 Go du Lenovo, soit 26 Full HD.
   *  Trois colonnes ouvertes à la fois (celle du mur, la demandée, une qui se ferme) les dépassent : Windows déplace alors les images sans arrêt entre la carte et la mémoire du PC, plus rien
   *  n'est rendu et le moteur graphique s'arrête (26/12 : 1 arrêt en 5 h avec six vidéos, 5 en 16 min avec neuf et douze). */
  weigh(now, poids) { this.mesure = true; this.poids = +poids || 0; }
  /** Plus de place pour n vidéos de plus ? Celles qui viennent de se fermer comptent encore. */
  full(now, n = 1) { return !this.sansPlace && this.mesure && n > 0 && this.poids + this.pending(now) + n > PLACE; }
  /** Colonnes espacées ? Très forte surcharge à plusieurs sorties, ou plus de place : une colonne demandée moins de gap après la précédente attend alors, entière ; la dernière gagne.
   *  Une vidéo seule, ou une colonne qui tient sur la carte, part toujours tout de suite. */
  spaced(now, n = 1) { return (this.heavy && this.shared(now)) || this.full(now, n); }
  /** Rien au mur (sortie ouverte en plein show, première scène) : attendre le laisserait vide, elle s'ouvre tout de suite. Sinon l'ancienne scène reste (engine.js, retained). */
  scene(now) { this.freeAt = now; }
  get gap() { return this.heavy ? this.heavyGap : this.tightGap; }
  shared(now) { return Math.abs(now - this.sharedAt) < SHARED_MS; }
  /** Rafale en cours sur plusieurs sorties ? */
  rush(now) { return this.shared(now) && Math.abs(now - this.rushAt) < QUICK_MS; }
  /** Faut-il une pause du dessin maintenant ? (voir plus haut) */
  tired(now) { return this.fresh && this.rush(now); }
  /** Une pause commune commence, décidée ici ou par une autre sortie : la carte aura tout rendu. */
  breathed(now) { this.level = 0; this.levelAt = now; this.fresh = false; }
  /** Colonnes enchaînées : garder la précédente ouverte « au cas où » coûterait la place de la suivante. */
  busy(now) { return this.rounds.filter(t => now - t < this.releaseMs && t <= now).length >= this.burst; }
  /** Peut-on ouvrir une vidéo de plus maintenant ? */
  may(now, solo = false, col = null, n = 1) {
    this.rounds = this.rounds.filter(t => now - t < this.releaseMs && t <= now);
    const sameRound = this.rounds.length > 0 && Math.abs(now - this.openAt) <= ROUND_MS;          // une grande colonne met plus de 100 ms à se créer
    // Très forte surcharge (cadence.js, 15 dessins par seconde) : la colonne en cours reste, la dernière demandée s'ouvre HEAVY_GAP après elle. HP, six vidéos sur deux
    // sorties : à 4 s par colonne aucun arrêt, à 2 s trois par minute, pause du dessin comprise.
    // Heure du dernier lancement commune aux sorties : l'autre vient d'ouvrir cette colonne, celle-ci ouvre la même sans attendre, sinon deux écrans côte à côte en
    // montrent deux. Une AUTRE colonne attend toujours, même demandée 300 ms après (sinon une rafale rapide passait en entier).
    const same = col !== null ? col === this.col : now - this.launchAt <= JOIN_MS;
    if (!solo && this.spaced(now, n) && !same && !(now - this.freeAt < 300) && now >= this.launchAt && now - this.launchAt < this.gap) return false;
    return sameRound || this.rounds.length < this.burst || this.pending(now) < this.room;
  }
}

/** La pause elle-même, dans une sortie. Elle commence quand la colonne est à l'écran (ou après SHOW_MS) : commencée avant, chaque nouvelle colonne remplaçait la
 *  précédente sans qu'aucune ne soit jamais montrée. Les autres sorties suivent dès que la leur est montrée, FOLLOW_MS plus tard au plus. */
export class Souffle {
  constructor() { this.from = this.to = this.last = -Infinity; this.wantAt = this.order = null; }
  /** Une autre sortie commence sa pause. */
  follow(now) { if (!(now < this.to)) this.order = now; }
  /** Ordre qui n'attend pas (noir, son coupé…) ou moteur graphique arrêté : on redessine tout de suite. */
  cancel() { this.to = -Infinity; this.wantAt = this.order = null; }
  active(now) { return now >= this.from && now < this.to; }
  /** À chaque image. shown = tous les clips demandés sont à l'écran. Rend 'pause' (ne pas dessiner), 'debut' (à annoncer aux autres sorties ; cette image se dessine encore) ou ''. */
  step(now, gate, shown) {
    if (now < this.last - 1000) { this.from = -Infinity; this.cancel(); }                       // horloge de l'ordinateur reculée
    this.last = now;
    if (this.active(now)) return 'pause';
    const start = () => { this.from = now; this.to = now + gate.breathMs; this.wantAt = this.order = null; gate.breathed(now); };
    if (this.order !== null) { if (!shown && now - this.order < FOLLOW_MS) return ''; start(); return 'pause'; }
    if (!gate.tired(now)) { this.wantAt = null; return ''; }
    this.wantAt ??= now; if (!shown && now - this.wantAt < SHOW_MS) return '';
    start(); return 'debut';
  }
}
