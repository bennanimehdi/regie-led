/* Régie LED — réponse du serveur local dont le contenu ne sert pas : elle est lue quand même. Une réponse jamais lue reste en mémoire avec sa
 * connexion jusqu'à la fermeture de la fenêtre ; un envoi toutes les 3 secondes en laissait 1 200 par heure (26/12). À mettre sur tout envoi répété.
 * Une réponse refusée n'est pas touchée : celui qui appelle lit le message d'erreur ; s'il ne le lit pas, passer refus = true. */
export const lu = (r, refus = false) => { if ((r.ok || refus === true) && !r.bodyUsed) r.arrayBuffer().catch(() => {}); return r; };
