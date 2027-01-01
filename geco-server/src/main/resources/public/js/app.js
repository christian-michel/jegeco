// ============================================================================
// Client web pour Ğeconomicus Helper (interface animateur, geco-server).
// ============================================================================
// Vanilla JS volontairement : pas de build tool nécessaire pour lancer l'app,
// dans le même esprit de simplicité que le code Java d'origine. Un seul
// fichier plutôt que des modules ES6 séparés - un choix délibéré, cohérent
// avec la philosophie "aucune étape de compilation" de tout le projet web
// (voir docs/00-vue-ensemble.md à la racine du dépôt pour le contexte complet).
//
// Plan du fichier (chercher les bannières "---------- Nom ----------") :
//   state, el()          - état global côté client + raccourci getElementById
//   API                  - fetch() vers /api/... (une fonction par route)
//   WebSocket             - canal temps réel (rafraîchissement multi-écrans)
//   Thème dynamique        - couleurs bleu (dette) / vert (libre)
//   Vue liste des parties   - écran "Nouvelle partie" + "Parties récentes"
//   Formulaires d'événement  - dialogues génériques + par joueur (voir
//                              openPlayerEventDialog, openBankForm,
//                              openPlayerQuitDialog) et la logique de saisie
//                              automatique "Ne peut pas payer" (voir
//                              computeAutoSeizure/classifyCannotPay)
//   Vue détail d'une partie   - tableau de bord animateur (le plus gros bloc)
//   Graphiques              - Chart.js (masse monétaire, répartition richesses)
//   Connexion joueurs        - détection réseau + QR code (étape 3, Phase A)
//   Documentation            - page d'aide intégrée
//   Minuteur de tour          - chrono synchronisé entre écrans
//   Assistant de fin de tour   - LE plus gros morceau : plusieurs étapes
//                                séquentielles (renderStep0, renderStep2...),
//                                voir openEndOfTurnWizard() pour le fil
//                                conducteur et le branchement dette/libre/
//                                dernier-tour
//   Navigation entre vues     - showView()
//   Dialogues                - openDialog() : la boîte de dialogue générique
//                              réutilisée partout (voir son commentaire pour
//                              les pièges déjà rencontrés - boutons qui
//                              restent cachés, soumission implicite...)
//   Actions (bindActions())  - tous les gestionnaires de clic/changement,
//                              appelée une seule fois au chargement de la page
//   Init                    - séquence de démarrage, tout en bas du fichier


// Remonté par l'utilisateur (09/09/2026) : "un ou plusieurs moyens... pour ne
// plus avoir d'erreur silencieuse et toujours avoir des logs... aussi bien
// sur le serveur que sur... l'application de l'animateur" - même mécanisme
// que côté smartphone (voir player-view.js, pushDebugLog) : utile si
// l'animateur utilise une tablette sans accès facile aux outils de
// développement, en complément (jamais en remplacement) de la vraie console
// du navigateur quand elle est disponible.
const debugLog = [];
const MAX_DEBUG_LOG_ENTRIES = 100;
// Remonté par l'utilisateur (31/12/2026) : "pour les versions release, je
// souhaite retirer le mode debug" - ce journal/badge 🐞 (visible par les
// JOUEURS/animateurs, contrairement à la vraie console du navigateur)
// tournait jusqu'ici inconditionnellement. Valeur par défaut true tant que
// GET /api/settings n'a pas encore répondu (privilégie l'affichage en cas de
// doute, plutôt que de risquer de cacher une vraie erreur pendant cette
// courte fenêtre) - mise à jour dès que la réponse arrive, voir plus bas.
// L'effectif vient de GecoServer (RELEASE_BUILD + AppSettings.
// debugModeOverride) : jamais recalculé indépendamment ici.
let debugModeEnabled = true;
fetch("/api/settings").then((r) => r.json()).then((s) => {
	debugModeEnabled = s.debugModeEnabled !== false;
	updateDebugBadge();
}).catch(() => { /* reste au défaut (true) si injoignable */ });
function pushDebugLog(pLevel, ...pArgs) {
	(pLevel === "ERREUR" ? console.error : console.log)(...pArgs);
	if (!debugModeEnabled) return;
	const text = pArgs.map((a) => {
		if (a instanceof Error) return `${a.message}\n${a.stack || ""}`;
		if (typeof a === "object") { try { return JSON.stringify(a); } catch { return String(a); } }
		return String(a);
	}).join(" ");
	debugLog.push(`[${new Date().toISOString().slice(11, 19)}] ${pLevel}: ${text}`);
	if (debugLog.length > MAX_DEBUG_LOG_ENTRIES) debugLog.shift();
	updateDebugBadge();
}
window.addEventListener("error", (e) => {
	pushDebugLog("ERREUR", "Erreur JS non attrapée :", e.error || e.message, "à", `${e.filename}:${e.lineno}`);
});
window.addEventListener("unhandledrejection", (e) => {
	pushDebugLog("ERREUR", "Promesse rejetée non attrapée :", e.reason);
});
const nativeFetch = window.fetch.bind(window);
window.fetch = async (...pArgs) => {
	try {
		const res = await nativeFetch(...pArgs);
		if (!res.ok) pushDebugLog("ERREUR", "Requête échouée :", pArgs[0], "->", res.status);
		return res;
	} catch (err) {
		pushDebugLog("ERREUR", "Requête réseau impossible :", pArgs[0], "->", err.message);
		throw err;
	}
};
function updateDebugBadge() {
	const badge = document.getElementById("debugLogBadge");
	if (!badge) return;
	badge.classList.toggle("hidden", !debugModeEnabled || debugLog.length === 0);
	badge.textContent = debugLog.length > 0 ? `🐞${debugLog.length}` : "🐞";
}
function wireDebugPanel() {
	const badge = document.getElementById("debugLogBadge");
	const panel = document.getElementById("debugLogPanel");
	if (!badge || !panel) return;
	badge.addEventListener("click", () => {
		document.getElementById("debugLogContent").textContent = debugLog.length > 0 ? debugLog.join("\n") : "(journal vide)";
		panel.classList.remove("hidden");
	});
	document.getElementById("debugLogCloseBtn").addEventListener("click", () => panel.classList.add("hidden"));
	document.getElementById("debugLogCopyBtn").addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(debugLog.join("\n"));
		} catch (err) {
			// Presse-papier indisponible - le contenu reste sélectionnable à la main.
		}
	});
}
document.addEventListener("DOMContentLoaded", wireDebugPanel);

const state = {
	currentGameId: null,
	currentGame: null,
	ws: null,
	newGame: { moneySystem: 1, players: 12, turns: 10, turnDuration: 5 },
	charts: { moneyMass: null, wealth: null },
	timer: { intervalId: null, lastTurnStartedAt: null },
	wizardOpen: false,
	turnEnded: false,
};

const el = (id) => document.getElementById(id);

// ---------- API ----------
// Remonté par un utilisateur : mémorisation du PIN d'une partie protégée, par
// appareil/navigateur (localStorage, pas sessionStorage - on veut que
// l'animateur n'ait à le saisir qu'une fois, même après avoir fermé l'onglet).
// Volontairement séparé de la logique métier ci-dessous : deux petites
// fonctions, faciles à vérifier indépendamment.
function getStoredGamePin(pGameId) {
	try { return localStorage.getItem(`gecoGamePin_${pGameId}`); } catch (err) { return null; }
}
function storeGamePin(pGameId, pPin) {
	try { localStorage.setItem(`gecoGamePin_${pGameId}`, pPin); } catch (err) { /* pas grave si indisponible (navigation privée, etc.) */ }
}

// Multi-session serveur, Phase 2 (21/09/2026) : jeton de connexion animateur
// (voir SessionService côté serveur) - même mécanisme de stockage que
// getStoredGamePin/storeGamePin ci-dessus (localStorage, un seul appareil se
// reconnecte automatiquement), même en-tête HTTP ("X-Session-Token", même
// convention que "X-Game-Pin").
function getStoredSessionToken() {
	try { return localStorage.getItem("gecoSessionToken"); } catch (err) { return null; }
}
function storeSessionToken(pToken) {
	try { localStorage.setItem("gecoSessionToken", pToken); } catch (err) { /* pas grave si indisponible */ }
}
function clearStoredSessionToken() {
	try { localStorage.removeItem("gecoSessionToken"); } catch (err) { /* pas grave si indisponible */ }
}

async function api(path, options = {}) {
	// Remonté par un utilisateur : si un PIN est déjà mémorisé pour cette partie
	// (voir storeGamePin), on l'inclut systématiquement - sans effet si la
	// partie n'est pas protégée (le serveur ignore l'en-tête dans ce cas).
	const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
	const gameIdMatch = path.match(/^\/api\/games\/(\d+)/);
	if (gameIdMatch) {
		const pin = getStoredGamePin(gameIdMatch[1]);
		if (pin) headers["X-Game-Pin"] = pin;
	}
	// Jeton de session animateur, inclus systématiquement (voir ci-dessus) -
	// sans effet sur les routes qui n'en ont pas besoin (le serveur ignore
	// l'en-tête dans ce cas, exactement comme X-Game-Pin sur une partie non
	// protégée).
	const sessionToken = getStoredSessionToken();
	if (sessionToken) headers["X-Session-Token"] = sessionToken;
	let res = await fetch(path, { ...options, headers });
	// Session expirée/invalide (ex. redémarrage du serveur - les sessions
	// sont en mémoire, voir SessionService) : plutôt que de laisser chaque
	// appelant gérer un 401 individuellement, on efface le jeton devenu
	// invalide et on relance l'écran de connexion - jamais pour les routes
	// d'authentification elles-mêmes (un login qui échoue avec le mauvais
	// mot de passe ne doit PAS provoquer ce comportement, juste remonter
	// l'erreur normalement à l'appelant, voir authLoginForm plus bas).
	if ((res.status === 401) && !path.startsWith("/api/auth/") && (mBackgroundRefreshDepth === 0)) {
		clearStoredSessionToken();
		await ensureAuthenticated();
		throw new Error("Session expirée, reconnexion nécessaire.");
	}
	if ((res.status === 403) && gameIdMatch && (mBackgroundRefreshDepth === 0)) {
		// Partie protégée, PIN manquant ou incorrect : le demande une fois via une
		// simple invite navigateur (choix pragmatique - c'est une interaction rare,
		// une seule fois par appareil, qui ne justifie pas une boîte de dialogue
		// dédiée), puis réessaie automatiquement la requête d'origine.
		const gameId = gameIdMatch[1];
		const pin = window.prompt(window.GecoI18n.t("game.pin_prompt"));
		if (pin) {
			const unlockRes = await fetch(`/api/games/${gameId}/unlock`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
			});
			if (unlockRes.ok) {
				storeGamePin(gameId, pin);
				headers["X-Game-Pin"] = pin;
				res = await fetch(path, { ...options, headers });
			} else {
				alert(window.GecoI18n.t("game.pin_incorrect"));
			}
		}
	}
	if (!res.ok) throw new Error(`API error ${res.status} on ${path}`);
	if (res.status === 204) return null;
	return res.json();
}

// ========== Multi-session serveur, Phase 2 (21/09/2026) : connexion animateur ==========
// Voir CLAUDE.md/GecoServer.java (jyt.geconomicus.helper.server.auth) pour le
// mécanisme serveur. Tout ce bloc gère l'écran #authGate (voir index.html) :
// affiché avant le reste de l'application tant qu'aucune connexion valide
// n'est établie.

let mCurrentAnimator = null;

/**
 * Vérifie la connexion au tout premier chargement (et après une session
 * expirée, voir api() ci-dessus). Bascule vers #appShell si déjà connecté,
 * sinon affiche #authGate (écran de connexion normal, ou de création du
 * tout premier compte si le serveur n'en a encore aucun - voir
 * setupNeeded, renvoyé UNIQUEMENT dans la réponse 401 de GET /api/auth/me).
 * @return {Promise<boolean>} true si déjà connecté (le reste de
 *   l'application peut s'initialiser), false sinon (l'écran de connexion
 *   est affiché, à l'utilisateur de se connecter).
 */
async function ensureAuthenticated() {
	// Appel direct (pas via Api.getMe()/api()) : on a besoin d'inspecter le
	// corps du 401 (champ setupNeeded), qu'api() ne remonte pas - elle lève
	// une simple Error pour toute réponse non-ok, par conception (voir
	// api() plus haut).
	const token = getStoredSessionToken();
	const headers = token ? { "X-Session-Token": token } : {};
	let res;
	try {
		res = await fetch("/api/auth/me", { headers });
	} catch (err) {
		// Serveur injoignable au tout premier chargement (rare, mais déjà
		// arrivé en usage réel pour d'autres requêtes - voir refreshPlayer
		// côté player-view.js) : affiche l'écran de connexion, l'utilisateur
		// pourra réessayer depuis là plutôt que de rester bloqué sur une
		// page blanche.
		showAuthScreen(false);
		return false;
	}
	if (res.ok) {
		mCurrentAnimator = await res.json();
		el("authGate").classList.add("hidden");
		el("appShell").classList.remove("hidden");
		applyRoleVisibility(mCurrentAnimator.role);
		el("currentAnimatorName").textContent = mCurrentAnimator.displayName || mCurrentAnimator.login;
		// Multi-session serveur, Phase 4 (21/09/2026) : applique la langue
		// PERSONNELLE de cet animateur si elle est connue, en priorité sur ce
		// que ce navigateur affichait jusqu'ici (choix précédent dans CE
		// navigateur, ou détection automatique) - un animateur qui se
		// connecte depuis un autre poste retrouve ainsi sa langue habituelle.
		// window.GecoI18n.setLang() écrit aussi dans localStorage (voir
		// i18n.js) : peu importe l'ordre d'exécution entre cet appel et
		// l'initialisation propre à i18n.js (DOMContentLoaded, indépendante -
		// voir sa propre auto-détection), detectLang() y relira de toute
		// façon TOUJOURS cette valeur en premier, le résultat final converge
		// donc correctement quel que soit l'ordre réel.
		if (mCurrentAnimator.preferredLanguage)
			window.GecoI18n.setLang(mCurrentAnimator.preferredLanguage);
		return true;
	}
	clearStoredSessionToken();
	let setupNeeded = false;
	try { setupNeeded = !!(await res.json()).setupNeeded; } catch (err) { /* corps vide/inattendu - traité comme "connexion normale" */ }
	showAuthScreen(setupNeeded);
	return false;
}

function showAuthScreen(pSetupNeeded) {
	el("appShell").classList.add("hidden");
	el("authGate").classList.remove("hidden");
	el("authLoginForm").classList.toggle("hidden", pSetupNeeded);
	el("authSetupForm").classList.toggle("hidden", !pSetupNeeded);
}

/**
 * Affiche/masque les sections réservées au rôle ADMIN (voir la discussion du
 * 21/09/2026 avec l'utilisateur sur le découpage des droits) - purement
 * cosmétique, le serveur refuse de toute façon ces actions à un ANIMATEUR
 * simple (voir requireAdmin côté GecoServer) : ce n'est pas ici la barrière
 * de sécurité, seulement une aide pour ne pas montrer des boutons qui
 * échoueraient de toute façon.
 */
/**
 * Multi-session serveur, Phase 4 (21/09/2026) : applique la préférence de
 * mode de jeu de l'animateur connecté (Animator.preferredGameMode) par-dessus
 * le réglage par défaut du serveur qui vient d'être chargé dans
 * mAppSettings.gameMode - à appeler après CHAQUE (re)chargement de
 * mAppSettings depuis le serveur (voir initAppAfterAuth() et
 * renderSettingsView(), qui écrase mAppSettings en entier à chaque affichage
 * de l'écran Paramètres) pour ne jamais laisser le réglage serveur brut
 * reprendre le dessus sur la préférence personnelle déjà connue.
 */
function applyEffectiveGameModeOverride() {
	if (mCurrentAnimator && mCurrentAnimator.preferredGameMode) {
		mAppSettings.gameMode = mCurrentAnimator.preferredGameMode;
	}
}

function applyRoleVisibility(pRole) {
	const isAdmin = pRole === "ADMIN";
	el("settingsAnimatorsPanel").classList.toggle("hidden", !isAdmin);
	// Multi-session serveur, Phase 4 (21/09/2026) : réglages PARTAGÉS PAR
	// TOUT LE SERVEUR (catalogues, gestion des fichiers de langue, son,
	// plugins, mises à jour, sauvegarde, protection par code) - masqués pour
	// un ANIMATEUR simple, cohérent avec le fait que le serveur les lui
	// refuse de toute façon (voir requireAdmin côté GecoServer). "Mode de
	// jeu" et "Langue par défaut" restent volontairement TOUJOURS visibles
	// (pas dans cette liste) : ils deviennent la préférence personnelle de
	// l'animateur connecté s'il n'est pas ADMIN, voir renderSettingsView().
	["settingsLanguageAdminPanel", "settingsSoundPanel", "settingsPluginsPanel", "settingsUpdatePanel",
		"settingsBackupPanel", "settingsProtectionPanel"].forEach((id) => {
		el(id).classList.toggle("hidden", !isAdmin);
	});
}

// Multi-session serveur, Phase 4 (21/09/2026) : synchronise vers le compte
// animateur connecté tout changement de langue, quelle que soit son origine
// (sélecteur de drapeaux, "Langue par défaut" côté ANIMATEUR simple - voir
// renderSettingsView) - réutilise le hook onChange déjà exposé par i18n.js
// (voir applyTranslations()) plutôt que de dupliquer la détection du
// changement à chaque point d'entrée. Enregistré une seule fois, au
// chargement du script (indépendant de la connexion : sans effet tant que
// mCurrentAnimator n'est pas encore connu).
window.GecoI18n.onChange(() => {
	const activeLang = window.GecoI18n.getActiveLang();
	if (mCurrentAnimator && (mCurrentAnimator.preferredLanguage !== activeLang)) {
		mCurrentAnimator.preferredLanguage = activeLang;
		Api.updateMyPreferences({ preferredLanguage: activeLang, preferredGameMode: null })
			.catch((err) => pushDebugLog("ERREUR", "Échec de la synchronisation de la préférence de langue :", err));
	}
});

function bindAuthForms() {
	el("authLoginForm").addEventListener("submit", async (e) => {
		e.preventDefault();
		const errorEl = el("authLoginError");
		errorEl.classList.add("hidden");
		try {
			const result = await Api.login(el("authLoginField").value, el("authPasswordField").value);
			storeSessionToken(result.token);
			el("authPasswordField").value = "";
			await ensureAuthenticated();
			initAppAfterAuth();
		} catch (err) {
			errorEl.textContent = window.GecoI18n.t("auth.login_error");
			errorEl.classList.remove("hidden");
		}
	});

	el("authSetupForm").addEventListener("submit", async (e) => {
		e.preventDefault();
		const errorEl = el("authSetupError");
		errorEl.classList.add("hidden");
		try {
			// Pas encore connecté (c'est justement le but de cet écran) :
			// POST /api/animators est exceptionnellement ouvert tant qu'aucun
			// compte n'existe encore sur le serveur (voir GecoServer, route
			// isBootstrap) - le rôle demandé ici n'a d'ailleurs aucune
			// importance, le serveur force ADMIN pour ce tout premier compte.
			await Api.createAnimator({
				login: el("authSetupLoginField").value,
				displayName: el("authSetupDisplayNameField").value,
				password: el("authSetupPasswordField").value,
				role: "ADMIN",
			});
			const result = await Api.login(el("authSetupLoginField").value, el("authSetupPasswordField").value);
			storeSessionToken(result.token);
			await ensureAuthenticated();
			initAppAfterAuth();
		} catch (err) {
			errorEl.textContent = window.GecoI18n.t("auth.setup_error");
			errorEl.classList.remove("hidden");
		}
	});

	el("btnLogout").addEventListener("click", async () => {
		try { await Api.logout(); } catch (err) { /* jeton déjà invalide côté serveur - sans importance, on nettoie quand même localement */ }
		clearStoredSessionToken();
		mCurrentAnimator = null;
		// Rechargement complet plutôt qu'un simple retour à l'écran de
		// connexion : remet à zéro tout l'état en mémoire de l'application
		// (partie ouverte, WebSocket, minuteurs...) sans avoir à réimplémenter
		// cette remise à zéro à la main pour chaque état existant.
		window.location.reload();
	});

	// Création d'un nouvel animateur (écran Paramètres, réservé ADMIN - voir
	// renderAnimatorsPanel). Lié une seule fois ici (comme le reste de
	// bindAuthForms, appelée une fois par bindActions) plutôt qu'à chaque
	// affichage de l'écran Paramètres, pour ne jamais accumuler plusieurs
	// gestionnaires sur le même formulaire.
	el("settingsNewAnimatorForm").addEventListener("submit", async (e) => {
		e.preventDefault();
		const errorEl = el("settingsNewAnimatorError");
		errorEl.classList.add("hidden");
		try {
			await Api.createAnimator({
				login: el("settingsNewAnimatorLogin").value,
				displayName: el("settingsNewAnimatorDisplayName").value,
				password: el("settingsNewAnimatorPassword").value,
				role: el("settingsNewAnimatorRole").value,
			});
			el("settingsNewAnimatorForm").reset();
			await renderAnimatorsPanel();
		} catch (err) {
			errorEl.textContent = window.GecoI18n.t("settings.animators_create_error");
			errorEl.classList.remove("hidden");
		}
	});
}

async function renderAnimatorsPanel() {
	const t = window.GecoI18n.t;
	const animators = await Api.listAnimators();
	el("settingsAnimatorsTableBody").innerHTML = animators.map((a) => `
		<tr>
			<td>${escapeHtml(a.login)}</td>
			<td>${escapeHtml(a.displayName || "")}</td>
			<td>${a.role === "ADMIN" ? escapeHtml(t("settings.animators_role_admin")) : escapeHtml(t("settings.animators_role_animateur"))}</td>
			<td><button type="button" class="btn btn-small" data-reset-password-id="${a.id}" data-reset-password-login="${escapeHtml(a.login)}">${escapeHtml(t("settings.animators_reset_password_btn"))}</button></td>
		</tr>`).join("");
	el("settingsAnimatorsTableBody").querySelectorAll("[data-reset-password-id]").forEach((btn) => {
		btn.addEventListener("click", async () => {
			const newPassword = window.prompt(t("settings.animators_reset_password_prompt").replace("{login}", btn.dataset.resetPasswordLogin));
			if (!newPassword) return;
			await Api.resetAnimatorPassword(btn.dataset.resetPasswordId, newPassword);
			alert(t("settings.animators_reset_password_done"));
		});
	});
}

const Api = {
	listGames: () => api("/api/games"),
	createGame: (body) => api("/api/games", { method: "POST", body: JSON.stringify(body) }),
	getGame: (id) => api(`/api/games/${id}`),
	getStats: (id) => api(`/api/games/${id}/stats`),
	getReport: (id, includeBank) => api(`/api/games/${id}/report?includeBank=${includeBank ? "true" : "false"}`),
	getActivity: (id) => api(`/api/games/${id}/activity`),
	deleteEvent: (gameId, eventId) => api(`/api/games/${gameId}/events/${eventId}`, { method: "DELETE" }),
	editEvent: (gameId, eventId, body) => api(`/api/games/${gameId}/events/${eventId}`, { method: "PUT", body: JSON.stringify(body) }),
	undo: (gameId) => api(`/api/games/${gameId}/undo`, { method: "POST" }),
	getSuggestedDeaths: (gameId) => api(`/api/games/${gameId}/suggested-deaths`),
	getWealthOverTime: (id) => api(`/api/games/${id}/wealth-over-time`),
	getExchangeStats: (id) => api(`/api/games/${id}/exchange-stats`),
	// Équivalent troc de getExchangeStats ci-dessus (11/10/2026, parité des
	// écrans Statistiques demandée par l'utilisateur) - voir
	// StatsService.computeTrocExchangeReport.
	getTrocExchangeStats: (id) => api(`/api/games/${id}/troc-exchange-stats`),
	getNetworkInfo: () => api(`/api/network-info`),
	deleteGame: (id) => api(`/api/games/${id}`, { method: "DELETE" }),
	addPlayer: (gameId, name) => api(`/api/games/${gameId}/players`, { method: "POST", body: JSON.stringify({ name }) }),
	renamePlayer: (gameId, playerId, name) => api(`/api/games/${gameId}/players/${playerId}`, { method: "PUT", body: JSON.stringify({ name }) }),
	deletePlayer: (gameId, playerId) => api(`/api/games/${gameId}/players/${playerId}`, { method: "DELETE" }),
	startGame: (gameId) => api(`/api/games/${gameId}/start`, { method: "POST" }),
	recordEvent: (gameId, body) => api(`/api/games/${gameId}/events`, { method: "POST", body: JSON.stringify(body) }),
	extendTurn: (gameId, seconds) => api(`/api/games/${gameId}/turn/extend?seconds=${seconds}`, { method: "POST" }),
	pauseTurn: (gameId) => api(`/api/games/${gameId}/turn/pause`, { method: "POST" }),
	resumeTurn: (gameId) => api(`/api/games/${gameId}/turn/resume`, { method: "POST" }),
	// Animation "Stop !" plein écran sur les smartphones (10/10/2026, voir
	// GecoServer.java pour le détail - endpoint sans mutation d'état, relaie
	// juste l'instant exact à tous les joueurs via WS "turn_ending").
	announceTurnEnd: (gameId) => api(`/api/games/${gameId}/turn/announce-end`, { method: "POST" }),
	getComparison: (ids) => api(`/api/games/compare?ids=${ids.join(",")}`),
	listPlugins: () => api("/api/plugins"),
	setPluginEnabled: (id, enabled) => api(`/api/plugins/${id}/enabled`, { method: "PUT", body: JSON.stringify({ enabled }) }),
	// Multi-session serveur, Phase 2 (21/09/2026) : comptes animateurs / connexion.
	login: (login, password) => api("/api/auth/login", { method: "POST", body: JSON.stringify({ login, password }) }),
	logout: () => api("/api/auth/logout", { method: "POST" }),
	getMe: () => api("/api/auth/me"),
	listAnimators: () => api("/api/animators"),
	createAnimator: (body) => api("/api/animators", { method: "POST", body: JSON.stringify(body) }),
	resetAnimatorPassword: (id, newPassword) => api(`/api/animators/${id}/password`, { method: "PUT", body: JSON.stringify({ newPassword }) }),
	updateMyPreferences: (body) => api("/api/animators/me/preferences", { method: "PUT", body: JSON.stringify(body) }),
	// Remonté par un utilisateur : écran Paramètres (langue par défaut, son,
	// langues personnalisées) - voir AppSettings/LanguageService côté serveur.
	getSettings: () => api("/api/settings"),
	updateSettings: (body) => api("/api/settings", { method: "PUT", body: JSON.stringify(body) }),
	// Étape 3, mode smartphone (écran Paramètres) : les trois tableaux de
	// gestion des visuels - voir CatalogService côté serveur. kind vaut
	// "cartes", "visuels" ou "avatars". Patch partiel des métadonnées d'une
	// entrée (jamais l'image elle-même) - voir openCatalogZoombox().
	getCatalog: (kind) => api(`/api/catalogs/${kind}`),
	patchCatalogEntry: (kind, id, fields) => api(`/api/catalogs/${kind}/${id}`, { method: "PUT", body: JSON.stringify({ fields }) }),
	// Étape 3, monnaie libre : historique des transactions smartphone d'une
	// partie (voir GameService.listTransactions côté serveur) - utilisé par
	// l'assistant de fin de tour pour pré-remplir automatiquement le bilan de
	// chaque joueur (voir renderStepAllPlayersMoney dans openEndOfTurnWizard).
	getTransactions: (gameId) => api(`/api/games/${gameId}/transactions`),
	// Étape 3, monnaie dette + smartphone : demandes de crédit envoyées par un
	// joueur depuis son téléphone (voir CreditRequestService côté serveur) -
	// ajoutées ici le 10/10/2026 (voir creditRequestsPanelCard dans index.html)
	// car jusqu'alors jamais appelées nulle part côté animateur, malgré des
	// routes serveur déjà pleinement fonctionnelles - bug trouvé pendant la
	// campagne de test dette+smartphone demandée par l'utilisateur.
	listCreditRequests: (gameId) => api(`/api/games/${gameId}/credit-requests`),
	approveCreditRequest: (gameId, requestId, principal, interest) =>
		api(`/api/games/${gameId}/credit-requests/${requestId}/approve`, { method: "POST", body: JSON.stringify({ principal, interest }) }),
	declineCreditRequest: (gameId, requestId) =>
		api(`/api/games/${gameId}/credit-requests/${requestId}/decline`, { method: "POST" }),
	// Historique complet des carrés (voir CardSquareEvent) - remonté par
	// l'utilisateur (31/08/2026) : "seront transmises à l'application de
	// l'animateur lors de l'entre-deux tour".
	getSquares: (gameId) => api(`/api/games/${gameId}/squares`),
	// "Échange avec la pioche" (18/10/2026, voir
	// docs/14-reflexion-echange-pioche.md + PileExchangeEvent) : troisième
	// journal, même principe que getSquares ci-dessus - une interaction
	// avec la pioche partagée, jamais un échange entre deux joueurs.
	getPileExchanges: (gameId) => api(`/api/games/${gameId}/pile-exchanges`),
	// Étape 3, monnaie libre smartphone : inventaire de cartes {cardTypeId:
	// quantité} d'UN joueur - même route que celle utilisée par son propre
	// smartphone (voir player-view.js), réutilisée ici côté animateur pour
	// préremplir l'inventaire de fin de partie (voir renderEndGameInventory) -
	// l'animateur connaît déjà le jeton d'accès de chaque joueur
	// (PlayerDto.accessToken), pas besoin d'une route dédiée séparée.
	getCardInventoryByToken: (gameId, token) => api(`/api/games/${gameId}/players/by-token/${token}/card-inventory`),
	checkForUpdates: () => api("/api/updates/check"),
	listLanguages: () => api("/api/languages"),
	// Le corps envoyé est le contenu BRUT du fichier .po (pas du JSON) - on
	// contourne donc api() (qui force toujours Content-Type: application/json)
	// pour utiliser fetch() directement avec le bon type de contenu.
	uploadLanguage: async (code, poContent) => {
		const res = await fetch(`/api/languages/${code}`, {
			method: "POST",
			headers: { "Content-Type": "text/plain; charset=utf-8" },
			body: poContent,
		});
		if (!res.ok) {
			let message = `HTTP ${res.status}`;
			try { message = (await res.json()).error || message; } catch (err) { /* corps non-JSON, on garde le code HTTP */ }
			throw new Error(message);
		}
	},
	deleteLanguage: (code) => api(`/api/languages/${code}`, { method: "DELETE" }),
};

// Types d'événements exposés dans l'interface (code à 1 lettre attendu par l'API,
// voir EventTypeConverter côté Java : le code est la 1ère lettre du nom de l'enum).
// Remonté par un utilisateur : les joueurs doivent toujours être listés par
// ordre alphabétique, que ce soit sur le tableau de bord ou dans les listes/
// menus déroulants de l'assistant de fin de tour.
function sortByName(players) {
	return [...players].sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

// Remonté par un utilisateur (audit i18n) : EventDto.typeLabel vient du serveur
// (EventType.getDescription(), voir Event.java) et est TOUJOURS en français, quelle
// que soit la langue choisie côté web - le mécanisme i18n.js ne peut évidemment pas
// le traduire puisqu'il ne passe jamais par le HTML. Plutôt que de rendre le
// backend Java sensible à la langue (gros chantier à part, hors périmètre de
// l'écran "Partie en cours"), la liste d'événements traduit donc elle-même le code
// de type (e.type, le nom complet de l'enum còté serveur, ex. "DEATH",
// "NEW_CREDIT") côté client, en ignorant purposefully le typeLabel du serveur.
const EVENT_TYPE_LABEL_KEYS = {
	JOIN: "event.type.JOIN",
	TURN: "event.type.TURN",
	NEW_CREDIT: "event.type.NEW_CREDIT",
	INTEREST_ONLY: "event.type.INTEREST_ONLY",
	REIMB_CREDIT: "event.type.REIMB_CREDIT",
	CANNOT_PAY: "event.type.CANNOT_PAY",
	BANKRUPT: "event.type.BANKRUPT",
	PRISON: "event.type.PRISON",
	QUIT: "event.type.QUIT",
	MM_CHANGE: "event.type.MM_CHANGE",
	END: "event.type.END",
	DEATH: "event.type.DEATH",
	XTECHNOLOGICAL_BREAKTHROUGH: "event.type.XTECHNOLOGICAL_BREAKTHROUGH",
	SIDE_INVESTMENT: "event.type.SIDE_INVESTMENT",
	ASSESSMENT_FINAL: "event.type.ASSESSMENT_FINAL",
	GOODS_TRADE: "event.type.GOODS_TRADE",
	// Manquait ici (remonté par l'utilisateur, 02/09/2026 : "WEALTH_CHECKPOINT...
	// il faudrait le remplacer par un nom plus explicite") - le repli de
	// eventTypeLabel() sur le nom brut de l'enum expliquait exactement ce qui
	// était affiché. Un libellé français correct existait pourtant déjà côté
	// serveur (voir messages_fr.properties, jamais utilisé ici : ce panneau
	// traduit toujours côté client, voir le commentaire au-dessus de
	// EVENT_TYPE_LABEL_KEYS).
	WEALTH_CHECKPOINT: "event.type.WEALTH_CHECKPOINT",
};
function eventTypeLabel(fullEnumName) {
	const key = EVENT_TYPE_LABEL_KEYS[fullEnumName];
	return key ? window.GecoI18n.t(key) : fullEnumName;
}

const EVENT_TYPES = [
	{ code: "D", i18nKey: "event.type.DEATH" },
	{ code: "N", i18nKey: "event.type.NEW_CREDIT" },
	{ code: "I", i18nKey: "event.type.INTEREST_ONLY" },
	{ code: "R", i18nKey: "event.type.REIMB_CREDIT" },
	{ code: "C", i18nKey: "event.type.CANNOT_PAY" },
	{ code: "S", i18nKey: "event.type.SIDE_INVESTMENT" },
	{ code: "A", i18nKey: "event.type.ASSESSMENT_FINAL" },
	{ code: "M", i18nKey: "event.type.MM_CHANGE" },
	{ code: "Q", i18nKey: "event.type.QUIT" },
	{ code: "X", i18nKey: "event.type.XTECHNOLOGICAL_BREAKTHROUGH" },
	{ code: "E", i18nKey: "event.type.END" },
];
// "Banqueroute" (B) et "Prison" (P) existent toujours côté moteur, mais ne sont
// plus sélectionnables manuellement : remonté par un utilisateur, c'est désormais
// le programme qui tranche automatiquement entre Saisie simple/Banqueroute/Prison
// en fonction de ce qui est récupéré par rapport au crédit du joueur (voir
// classifyCannotPay ci-dessous).

// Remonté par un utilisateur : les actions propres à un joueur (accessibles via la
// 3e icône de chaque ligne de la liste des joueurs) et les actions générales de la
// partie (accessibles directement sur la page) doivent être séparées, plutôt que
// mélangées dans un unique formulaire générique. Cette liste vaut pour la monnaie
// dette ; la variante monnaie libre reste à préciser (retour utilisateur à venir).
const PLAYER_EVENT_TYPES = ["D", "N", "I", "R", "C"];

// Remonté par un utilisateur (partie protégée par PIN) : un joueur inscrit
// depuis son smartphone n'apparaissait jamais dans le tableau de bord de
// l'animateur. Piste retenue : le rafraîchissement automatique déclenché par
// le WebSocket (ci-dessous) appelle Api.getGame(), qui - sur une partie
// protégée - peut ouvrir une popup NATIVE BLOQUANTE (window.prompt(), voir
// api() plus bas) si le PIN mémorisé est absent ou invalide. Une popup
// native bloque TOUT le JavaScript de la page (minuteries, autres
// événements...) jusqu'à ce qu'un humain la voie et y réponde - si personne
// ne regarde l'écran du PC à ce moment précis (le cas typique : l'animateur
// est en train de regarder le téléphone du joueur), la page semble
// simplement figée, sans aucun signe visible de ce qui bloque. Ce compteur
// désactive cette popup PENDANT un rafraîchissement en arrière-plan : on
// laisse simplement l'appel échouer silencieusement (voir le catch
// ci-dessous) plutôt que de risquer de geler toute la page sans prévenir.
//
// Un COMPTEUR plutôt qu'un simple booléen (remonté par un utilisateur -
// deuxième bug trouvé le 28/08/2026, en creusant un compte à rebours de fin
// de tour qui ne redémarrait pas sur une partie protégée) : plusieurs
// rafraîchissements en arrière-plan peuvent se chevaucher (plusieurs
// notifications WebSocket arrivant coup sur coup, ex. en toute fin de tour)
// - avec un simple booléen, le PREMIER à se terminer réactivait la popup
// alors qu'un SECOND rafraîchissement était encore en cours, recréant
// exactement le risque de gel qu'on voulait éviter. Le compteur ne redevient
// 0 que quand TOUS les rafraîchissements en cours sont terminés.
let mBackgroundRefreshDepth = 0;

// ---------- WebSocket temps réel ----------
function connectWs() {
	// Même protection que côté smartphone (voir connectPlayerWs dans
	// player-view.js) : ferme toute connexion précédente avant d'en ouvrir
	// une nouvelle, pour ne jamais en accumuler plusieurs vivantes en
	// parallèle (onclose neutralisé sur l'ancienne pour éviter une
	// reconnexion en cascade qu'elle déclencherait elle-même).
	if (state.ws) {
		state.ws.onclose = null;
		state.ws.close();
	}
	const proto = location.protocol === "https:" ? "wss" : "ws";
	const ws = new WebSocket(`${proto}://${location.host}/ws`);
	state.ws = ws;

	ws.onopen = () => {
		setConnStatus(true);
		// Remonté par un utilisateur (02/09/2026) : si une partie est déjà
		// sélectionnée au moment où la connexion s'ouvre (ex. rechargement de
		// page en cours de consultation), il faut le signaler tout de suite -
		// sinon aucune diffusion ne parvient tant qu'aucun changement de
		// partie n'a eu lieu (voir openGame(), où ce même message est envoyé
		// à chaque navigation).
		if (state.currentGameId != null) {
			ws.send(JSON.stringify({ type: "subscribe", gameId: state.currentGameId }));
		}
	};
	ws.onclose = () => { setConnStatus(false); setTimeout(connectWs, 2000); };
	ws.onerror = () => ws.close();

	ws.onmessage = async (evt) => {
		const msg = JSON.parse(evt.data);
		// Comparaison en chaîne plutôt qu'en nombre : élimine par précaution
		// tout risque de faux négatif si l'un des deux côtés véhiculait un
		// identifiant sous forme de texte plutôt que de nombre (jamais observé
		// ici, mais un rafraîchissement manqué est un bug silencieux difficile
		// à repérer - autant s'en prémunir).
		if (String(msg.gameId) === String(state.currentGameId)) {
			mBackgroundRefreshDepth++;
			try {
				await renderGameDetail(state.currentGameId);
			} catch (err) {
				// Échec silencieux volontaire (voir le commentaire au-dessus de
				// mBackgroundRefreshDepth) : pas de popup, juste une trace en
				// console pour le diagnostic. Le prochain rafraîchissement
				// (message WS suivant, ou action explicite de l'animateur) réessaiera.
				console.warn("Rafraîchissement automatique impossible (partie protégée ? PIN pas encore mémorisé) :", err);
			} finally {
				mBackgroundRefreshDepth--;
			}
			// Révolution économique (22/09/2026, "rotation des valeurs" - voir
			// Game.revolutionCount) : l'historique des carrés (déjà rafraîchi
			// juste au-dessus) montre bien le badge 🔄, mais un événement aussi
			// rare et global (change le prix de TOUTES les cartes) mérite un
			// signal immédiat, même si l'animateur n'a pas l'historique ouvert
			// sous les yeux - même emplacement/mécanisme que le toast "Fin de
			// tour"/"Nouveau tour" (#turnEndToast, réutilisé tel quel).
			if ((msg.type === "square") && msg.payload.triggeredRevolution) {
				const toast = el("turnEndToast");
				toast.textContent = window.GecoI18n.t("game.toast_revolution", { n: msg.payload.revolutionCountAfter });
				toast.classList.remove("hidden");
				setTimeout(() => { toast.classList.add("hidden"); toast.textContent = window.GecoI18n.t("game.toast_end_turn"); }, 3000);
			}
		}
	};
}

function setConnStatus(online) {
	const badge = el("connStatus");
	badge.textContent = online ? window.GecoI18n.t("conn.online") : window.GecoI18n.t("conn.offline");
	badge.className = "conn-status " + (online ? "conn-online" : "conn-offline");
}

// ---------- Thème dynamique (bleu = monnaie dette, vert = monnaie libre) ----------
function setMoneyTheme(moneySystem) {
	document.body.classList.toggle("money-libre", moneySystem === 0);
	// Troc (11/10/2026, parité des écrans demandée par l'utilisateur) : avant
	// ce chantier, seule .money-libre était basculée ici - une partie troc
	// retombait donc silencieusement sur le thème bleu "dette" (styles par
	// défaut implicites dans style.css) sur toute l'application, sauf aux
	// quelques endroits ponctuellement adaptés au fil du temps. Voir
	// body.money-troc dans style.css (mêmes règles que body.money-libre,
	// couleur grise déjà utilisée ailleurs pour le troc - .money-neutral-color/
	// .badge-troc - plutôt qu'une nouvelle couleur inventée ici).
	document.body.classList.toggle("money-troc", moneySystem === 2);
}

// ---------- Écran "Nouvelle partie" : mise à jour du résumé ----------
function updateNewGameSummary() {
	const { turns, turnDuration } = state.newGame;
	el("sumTurns").textContent = window.GecoI18n.t("newgame.summary_turns_value", { n: turns });
	el("sumDuration").textContent = window.GecoI18n.t("newgame.summary_duration_value", { n: turnDuration });
	el("sumYears").textContent = window.GecoI18n.t("newgame.summary_years_value", { n: turns * 8 }); // convention du jeu : 1 tour = 8 ans (80 ans / 10 tours)
}

// Pioche dans un objet {fr:"...", en:"..."} (fourni par un manifeste de plugin,
// voir docs/11-plugin-api-contrat.md) le texte de la langue active, avec repli
// sur le français si la langue active n'est pas couverte par ce plugin précis.
function localize(pI18nObject) {
	if (!pI18nObject) return "";
	const lang = window.GecoI18n.getActiveLang();
	return pI18nObject[lang] || pI18nObject.fr || "";
}

// Remonté par un utilisateur : les choix de l'écran "Nouvelle partie" doivent
// dépendre des systèmes activés dans les Paramètres, pas de deux boutons figés
// en dur - construits ici depuis les manifestes de plugins (voir
// docs/11-plugin-api-contrat.md), un par plugin activé.
// Remonté par un utilisateur (capture d'écran + logs à l'appui) : "troc" avait
// été marqué engineReady=true côté serveur, mais oublié ici - le bouton se
// réactivait bien, mais state.newGame.moneySystem restait undefined au moment
// de créer la partie, ce qui déclenchait à tort le message "pas encore
// jouable" configuré comme garde-fou. Voir Game.MONEY_TROC côté moteur (= 2).
const PLUGIN_ID_TO_MONEY_SYSTEM = { dette: 1, libre: 0, troc: 2 };
let mNewGamePlugins = [];

async function renderMoneyTypeChoices() {
	const container = el("moneyTypeChoice");
	const allPlugins = await Api.listPlugins();
	mNewGamePlugins = allPlugins.filter((p) => p.enabled);
	// Filet de sécurité : si l'animateur a désactivé tous les systèmes par
	// erreur dans les Paramètres, on retombe sur la liste complète plutôt que
	// de laisser l'écran "Nouvelle partie" sans aucun choix possible.
	if (mNewGamePlugins.length === 0) mNewGamePlugins = allPlugins;

	container.innerHTML = mNewGamePlugins.map((p, i) => {
		// hasBank -> bleu/banque (monnaie dette) ; hasMoneyMass sans banque ->
		// vert/feuille (monnaie libre) ; ni l'un ni l'autre -> icône neutre
		// (ex. le troc, échange direct sans monnaie).
		const icon = p.hasBank ? "bank" : (p.hasMoneyMass ? "leaf" : "users");
		const colorClass = p.hasBank ? "money-debt-color" : (p.hasMoneyMass ? "money-libre-color" : "money-neutral-color");
		const notReadyNote = p.engineReady ? "" : `<small class="money-choice-not-ready">${escapeHtml(window.GecoI18n.t("newgame.not_playable_yet"))}</small>`;
		return `
			<button type="button" class="money-choice ${i === 0 ? "active" : ""} ${p.engineReady ? "" : "money-choice-disabled"}" data-plugin-id="${p.id}">
				<span class="money-choice-icon ${colorClass}" data-icon="${icon}"></span>
				<span class="money-choice-text">
					<strong>${escapeHtml(localize(p.displayName))}</strong>
					<small>${escapeHtml(localize(p.shortDescription))}</small>
					${notReadyNote}
				</span>
			</button>`;
	}).join("");
	renderIcons(container);
	wireMoneyChoiceClicks();
	if (mNewGamePlugins.length > 0) selectMoneyChoice(mNewGamePlugins[0]);
}

function wireMoneyChoiceClicks() {
	document.querySelectorAll(".money-choice").forEach((btn) => {
		btn.addEventListener("click", () => {
			const plugin = mNewGamePlugins.find((p) => p.id === btn.dataset.pluginId);
			if (!plugin) return;
			document.querySelectorAll(".money-choice").forEach((b) => b.classList.remove("active"));
			btn.classList.add("active");
			selectMoneyChoice(plugin);
		});
	});
}

// ============================================================================
// Assistant d'accueil (31/12/2026) - remonté par l'utilisateur : "je souhaite
// créer un assistant d'accueil au démarrage de la partie qui permet de
// proposer les options qui se trouvent dans les paramètres, à savoir la
// partie sur smartphone, le réglage du son... et le type de partie... Puis
// je souhaite que le joueur [l'animateur] arrive sur l'écran de la partie
// toujours via l'assistant et qu'il soit guidé pour ajouter des joueurs."
// Réutilise le dialogue générique #dlg (voir openDialog()) en enchaînant
// 3 étapes (même technique que openPlayerQuitDialog : rappeler openDialog()
// depuis onSubmit() pour passer à l'étape suivante - dlgOpenSeq protège déjà
// contre une fermeture prématurée, voir le commentaire d'openDialog()).
// Lancé automatiquement une seule fois par navigateur (localStorage), et
// relançable à tout moment via le bouton dédié de l'écran "Nouvelle partie".
// ============================================================================
const ONBOARDING_DONE_KEY = "geco_onboarding_v1_done";

/** Amène visuellement l'animateur vers "+ Joueur" juste après la création
 *  d'une partie via l'assistant - voir son appel dans btnNewGame.onclick. */
function guideAnimatorToAddPlayer() {
	const isDebt = state.currentGame && (state.currentGame.moneySystem === 1); // Game.MONEY_DEBT
	if (!isDebt) {
		const playersTabBtn = document.querySelector('#navGame [data-tab="players"]');
		if (playersTabBtn) playersTabBtn.click();
	}
	const btn = el("btnAddPlayer");
	btn.scrollIntoView({ behavior: "smooth", block: "center" });
	btn.classList.add("guide-highlight");
	setTimeout(() => btn.classList.remove("guide-highlight"), 2500);
}

function openOnboardingWizard() {
	const t = window.GecoI18n.t;
	// Type de monnaie choisi à l'étape 3 (stepMoney), lu par stepPlayers() à
	// l'étape 4 pour savoir quel bouton ".money-choice" ré-appliquer sur la
	// VRAIE page une fois l'assistant terminé (voir stepMoney ci-dessous).
	let moneyChosen = null;

	function stepMode() {
		const smartphone = mAppSettings.gameMode === "smartphone";
		openDialog(t("wizard.step_mode_title"), `
			<p class="galilee-explainer">${escapeHtml(t("wizard.step_mode_intro"))}</p>
			<div class="field-row">
				<label class="checkbox-label" style="margin:0;">
					<input type="radio" name="wizGameMode" id="wizGameModeClassic" value="classique" ${smartphone ? "" : "checked"}>
					<span data-i18n="settings.game_mode_classic_label">${escapeHtml(t("settings.game_mode_classic_label"))}</span>
				</label>
				<label class="checkbox-label" style="margin:0;">
					<input type="radio" name="wizGameMode" id="wizGameModeSmartphone" value="smartphone" ${smartphone ? "checked" : ""}>
					<span data-i18n="settings.game_mode_smartphone_label">${escapeHtml(t("settings.game_mode_smartphone_label"))}</span>
				</label>
			</div>
			<p id="wizModeWifiNote" class="${smartphone ? "" : "hidden"}" style="font-size:0.82rem;color:var(--text-dim);margin-top:0.6rem;">${escapeHtml(t("wizard.step_mode_wifi_note"))}</p>`,
			async () => {
				const mode = document.querySelector("input[name=wizGameMode]:checked").value;
				mAppSettings.gameMode = mode;
				if (mCurrentAnimator.role === "ADMIN") {
					await patchServerSettings({ gameMode: mode });
				} else {
					mCurrentAnimator.preferredGameMode = mode;
					await Api.updateMyPreferences({ preferredLanguage: null, preferredGameMode: mode });
				}
				stepSound();
			});
		el("dlgOk").textContent = t("wizard.next_button");
		el("dlgCancel").textContent = t("wizard.later_button");
		// Remonté par l'utilisateur (01/01/2027) : préciser dès cette étape que
		// l'ordinateur de l'animateur et les smartphones des joueurs doivent être
		// sur le MÊME réseau WIFI pour pouvoir jouer ensemble (cause la plus
		// fréquente de "les joueurs n'arrivent pas à se connecter" - voir déjà
		// l'écran "Diagnostic réseau", qui porte ce même rappel pour un autre
		// point d'entrée). Note affichée seulement si "smartphone" est
		// actuellement sélectionné (inutile en mode classique, qui n'utilise
		// aucun téléphone) - et basculée dynamiquement au changement de radio.
		const updateWifiNote = () => {
			const isSmartphone = document.querySelector("input[name=wizGameMode]:checked").value === "smartphone";
			el("wizModeWifiNote").classList.toggle("hidden", !isSmartphone);
		};
		el("wizGameModeClassic").onchange = updateWifiNote;
		el("wizGameModeSmartphone").onchange = updateWifiNote;
	}

	function stepSound() {
		openDialog(t("wizard.step_sound_title"), `
			<p class="galilee-explainer">${escapeHtml(t("wizard.step_sound_intro"))}</p>
			<label class="checkbox-label">
				<input id="wizSoundMuted" type="checkbox" ${mAppSettings.soundMuted ? "checked" : ""}>
				<span>${escapeHtml(t("settings.sound_mute_label"))}</span>
			</label>
			<label class="field-label" style="margin-top:0.8rem;">${escapeHtml(t("settings.sound_volume_label"))}</label>
			<div class="field-row" style="align-items:center;">
				<input id="wizSoundVolume" type="range" min="0" max="100" value="${mAppSettings.soundVolume}" style="flex:1;" ${mAppSettings.soundMuted ? "disabled" : ""}>
				<button type="button" class="btn btn-small" id="wizTestSound">${escapeHtml(t("settings.sound_test_btn"))}</button>
			</div>`,
			async () => {
				stepMoney();
			});
		el("dlgOk").textContent = t("wizard.next_button");
		el("dlgCancel").textContent = t("wizard.later_button");
		// Bug remonté par l'utilisateur (01/01/2027) : "le réglage et le test du
		// son ne fonctionne pas" - playWhistle() (voir plus bas dans ce fichier)
		// se base sur mAppSettings.soundMuted/soundVolume, jamais sur l'état des
		// champs de CETTE boîte de dialogue. L'ancien code n'enregistrait ces
		// deux réglages qu'au moment de "Suivant" (onSubmit) : cliquer sur
		// "Tester le son" AVANT de passer à l'étape suivante utilisait donc
		// TOUJOURS l'ancienne valeur enregistrée (ex. : décocher "Muet" puis
		// tester ne jouait aucun son tant que mAppSettings.soundMuted n'avait
		// pas été réellement mis à jour) - exactement le même symptôme que
		// l'utilisateur a remonté. Corrigé en enregistrant CHAQUE changement
		// immédiatement (comme le fait déjà l'écran Paramètres,
		// el("settingsSoundMuted").onchange/el("settingsSoundVolume").onchange
		// plus bas dans ce fichier - même pattern repris ici) plutôt qu'une
		// seule fois à la toute fin de l'étape.
		async function saveSound() {
			mAppSettings = await patchServerSettings({
				soundMuted: el("wizSoundMuted").checked,
				soundVolume: parseInt(el("wizSoundVolume").value, 10),
			});
		}
		el("wizSoundMuted").onchange = () => {
			el("wizSoundVolume").disabled = el("wizSoundMuted").checked;
			saveSound();
		};
		el("wizSoundVolume").onchange = () => saveSound();
		el("wizTestSound").onclick = () => playWhistle("start");
	}

	async function stepMoney() {
		if (mNewGamePlugins.length === 0) await renderMoneyTypeChoices();
		let chosen = mNewGamePlugins[0];
		openDialog(t("wizard.step_money_title"), `
			<p class="galilee-explainer">${escapeHtml(t("wizard.step_money_intro"))}</p>
			<div id="wizMoneyChoice" class="money-type-choice"></div>`,
			async () => {
				moneyChosen = chosen;
				stepOptions();
			});
		el("dlgOk").textContent = t("wizard.next_button");
		el("dlgCancel").textContent = t("wizard.later_button");
		const container = el("wizMoneyChoice");
		container.innerHTML = mNewGamePlugins.map((p, i) => {
			const icon = p.hasBank ? "bank" : (p.hasMoneyMass ? "leaf" : "users");
			const colorClass = p.hasBank ? "money-debt-color" : (p.hasMoneyMass ? "money-libre-color" : "money-neutral-color");
			const notReadyNote = p.engineReady ? "" : `<small class="money-choice-not-ready">${escapeHtml(t("newgame.not_playable_yet"))}</small>`;
			return `
				<button type="button" class="money-choice ${i === 0 ? "active" : ""} ${p.engineReady ? "" : "money-choice-disabled"}" data-plugin-id="${p.id}">
					<span class="money-choice-icon ${colorClass}" data-icon="${icon}"></span>
					<span class="money-choice-text">
						<strong>${escapeHtml(localize(p.displayName))}</strong>
						<small>${escapeHtml(localize(p.shortDescription))}</small>
						${notReadyNote}
					</span>
				</button>`;
		}).join("");
		renderIcons(container);
		// Écouteurs scopés à CE conteneur (jamais wireMoneyChoiceClicks(), qui
		// re-sélectionne TOUS les ".money-choice" du document et ré-attacherait
		// un second gestionnaire sur les boutons déjà existants de l'écran
		// "Nouvelle partie" en arrière-plan).
		container.querySelectorAll(".money-choice").forEach((btn) => {
			btn.addEventListener("click", () => {
				const plugin = mNewGamePlugins.find((p) => p.id === btn.dataset.pluginId);
				if (!plugin) return;
				chosen = plugin;
				container.querySelectorAll(".money-choice").forEach((b) => b.classList.remove("active"));
				btn.classList.add("active");
			});
		});
	}

	// Étape 4/5 - Remonté par l'utilisateur (01/01/2027) : "l'assistant d'accueil
	// doit poser plus de questions [...] ajouter le remplissage des champs liés
	// aux options de la partie en monnaie dette, monnaie libre ou troc selon le
	// type de partie que l'animateur a choisi de faire jouer." Reprend les mêmes
	// champs que l'écran "Nouvelle partie" (voir index.html, #fDesc et
	// suivants), avec des id propres à l'assistant (évite les id dupliqués dans
	// le document) - copiés dans les VRAIS champs au passage à l'étape suivante,
	// jamais de logique de création dupliquée (même principe que stepPlayers()
	// ci-dessous). Visibilité des champs propres à un système monétaire
	// volontairement simplifiée par rapport à selectMoneyChoice() (pas de
	// déplacement animé entre "Réglages avancés" et le premier niveau) : seule
	// la PRÉSENCE du champ compte ici, son positionnement exact sur l'écran
	// "Nouvelle partie" est recalculé de toute façon par le clic réel sur le
	// bouton de choix de monnaie (voir stepPlayers()).
	function stepOptions() {
		const pluginId = moneyChosen.id;
		const smartphoneMode = mAppSettings.gameMode === "smartphone";
		const isDebt = pluginId === "dette";
		const isLibre = pluginId === "libre";
		const isTroc = pluginId === "troc";
		const libreSmartphone = isLibreSmartphoneNewGame(pluginId);

		openDialog(t("wizard.step_options_title"), `
			<p class="galilee-explainer">${escapeHtml(t("wizard.step_options_intro"))}</p>
			<label class="field-label">${escapeHtml(t("newgame.desc_label"))}</label>
			<input id="wizDesc" type="text" class="field-input" value="${escapeHtml(el("fDesc").value)}" placeholder="${escapeHtml(t("newgame.desc_placeholder"))}">

			<label class="field-label">${escapeHtml(t("newgame.location_label"))}</label>
			<input id="wizLoc" type="text" class="field-input" value="${escapeHtml(el("fLoc").value)}" placeholder="${escapeHtml(t("newgame.location_placeholder"))}">

			<div class="field-row">
				<div>
					<label class="field-label">${escapeHtml(t("newgame.animator_label"))}</label>
					<input id="wizAnimatorName" type="text" class="field-input"
						value="${escapeHtml(el("fAnimatorName").value || (mCurrentAnimator ? (mCurrentAnimator.displayName || mCurrentAnimator.login) : ""))}">
				</div>
				<div>
					<label class="field-label">${escapeHtml(t("newgame.turn_duration_label"))}</label>
					<select id="wizTurnDuration" class="field-input">
						<option value="3" ${state.newGame.turnDuration === 3 ? "selected" : ""}>3 minutes</option>
						<option value="5" ${state.newGame.turnDuration === 5 ? "selected" : ""}>5 minutes</option>
						<option value="10" ${state.newGame.turnDuration === 10 ? "selected" : ""}>10 minutes</option>
					</select>
				</div>
			</div>

			<label class="field-label">${escapeHtml(t("newgame.turns_label"))}</label>
			<select id="wizTurns" class="field-input">
				<option value="8" ${state.newGame.turns === 8 ? "selected" : ""}>8 tours (~64 ans)</option>
				<option value="10" ${state.newGame.turns === 10 ? "selected" : ""}>10 tours (~80 ans)</option>
				<option value="12" ${state.newGame.turns === 12 ? "selected" : ""}>12 tours (~96 ans)</option>
			</select>

			<div class="field-row ${isDebt ? "" : "hidden"}">
				<div>
					<label class="field-label" title="${escapeHtml(t("newgame.factor_title"))}">${escapeHtml(t("newgame.factor_label"))}</label>
					<input id="wizMoneyCardsFactor" type="number" class="field-input" value="1" min="1">
				</div>
			</div>

			<div class="field-row ${isTroc ? "hidden" : ""}">
				<div>
					<label class="field-label" title="${escapeHtml(t("newgame.weak_coin_title"))}">${escapeHtml(t("newgame.weak_coin_label"))}</label>
					<input id="wizWeakCoinValue" type="number" class="field-input" value="1" min="0.1" step="0.1">
				</div>
				<div class="${libreSmartphone ? "" : "hidden"}">
					<label class="field-label" title="${escapeHtml(t("newgame.weak_card_value_du_title"))}">${escapeHtml(t("newgame.weak_card_value_du_label"))}</label>
					<input id="wizWeakCardValueInDU" type="number" class="field-input" value="0.4" min="0.1" step="0.1">
				</div>
			</div>

			<div class="${isLibre ? "" : "hidden"}">
				<label class="checkbox-label" title="${escapeHtml(t("newgame.token_penalty_title"))}">
					<input id="wizTokenPenalty" type="checkbox">
					<span>${escapeHtml(t("newgame.token_penalty_label"))}</span>
				</label>
				<label class="checkbox-label ${libreSmartphone ? "hidden" : ""}" title="${escapeHtml(t("newgame.strict_trm_title"))}">
					<input id="wizStrictTrm" type="checkbox">
					<span>${escapeHtml(t("newgame.strict_trm_label"))}</span>
				</label>
			</div>`,
			async () => {
				// Recopie vers les VRAIS champs (voir le commentaire de la fonction) -
				// jamais de logique de création dupliquée, celle-ci reste dans
				// createGameFromForm(), qui lit exclusivement ces champs réels.
				el("fDesc").value = el("wizDesc").value;
				el("fLoc").value = el("wizLoc").value;
				el("fAnimatorName").value = el("wizAnimatorName").value;
				el("fTurnDuration").value = el("wizTurnDuration").value;
				el("fTurnDuration").dispatchEvent(new Event("change"));
				el("fTurns").value = el("wizTurns").value;
				el("fTurns").dispatchEvent(new Event("change"));
				if (isDebt)
					el("fMoneyCardsFactor").value = el("wizMoneyCardsFactor").value;
				if (!isTroc)
					el("fWeakCoinValue").value = el("wizWeakCoinValue").value;
				if (libreSmartphone)
					el("fWeakCardValueInDU").value = el("wizWeakCardValueInDU").value;
				if (isLibre) {
					el("fTokenPenalty").checked = el("wizTokenPenalty").checked;
					if (!libreSmartphone)
						el("fStrictTrm").checked = el("wizStrictTrm").checked;
				}
				stepPlayers();
			});
		el("dlgOk").textContent = t("wizard.next_button");
		el("dlgCancel").textContent = t("wizard.later_button");
	}

	// Étape 5/5 - Remonté par l'utilisateur (31/12/2026) : "il peut s'agir soit
	// d'une nouvelle partie avec de nouveaux joueurs, soit d'une nouvelle partie
	// avec des joueurs ayant déjà joué une autre partie dans un autre système
	// monétaire [...] l'assistant doit leur proposer de pouvoir choisir une
	// nouvelle partie en reprenant les mêmes joueurs de la partie précédente ou
	// d'une autre partie passée." Réutilise le mécanisme "Reprendre d'une partie
	// existante" déjà existant sur l'écran "Nouvelle partie" (voir
	// #fPlayerSourceReuse/#fReuseGameSelect/#fReusePlayersList plus bas dans ce
	// fichier, et createGameFromForm() qui les lit à la création) : cette étape
	// se contente d'appliquer le choix fait ici sur ces mêmes champs réels
	// (cachés derrière cette boîte de dialogue, déjà rendus au moins une fois
	// par renderGamesList() au chargement de la page), jamais de dupliquer la
	// logique de création elle-même. Complété le 01/01/2027 ("une fois le
	// paramétrage de l'assistant d'accueil terminé, la pop-up se ferme et
	// l'animateur est redirigé sur l'écran 'Partie en cours'") : crée désormais
	// réellement la partie (voir createGameFromForm()) plutôt que de se
	// contenter de préremplir le formulaire pour un clic manuel ultérieur.
	async function stepPlayers() {
		const games = await Api.listGames();
		let reuseGameId = games.length > 0 ? games[games.length - 1].id : null; // la plus récente

		async function renderChecklist(gameId) {
			const listEl = el("wizReusePlayersList");
			if (!gameId) { listEl.innerHTML = ""; return; }
			const game = await Api.getGame(gameId);
			listEl.innerHTML = game.players.length === 0
				? `<li>${escapeHtml(t("newgame.reuse_no_players"))}</li>`
				: game.players.map((p) => `
					<li><label><input type="checkbox" class="wizReusePlayerCheck" value="${escapeHtml(p.name)}" checked> ${escapeHtml(p.name)}</label></li>`).join("");
		}

		openDialog(t("wizard.step_players_title"), `
			<p class="galilee-explainer">${escapeHtml(t("wizard.step_players_intro"))}</p>
			<div class="field-row" style="margin-bottom:0.6rem;">
				<label class="checkbox-label" style="margin:0;">
					<input type="radio" name="wizPlayerSource" id="wizPlayerSourceNew" value="new" checked>
					<span>${escapeHtml(t("newgame.players_new"))}</span>
				</label>
				<label class="checkbox-label" style="margin:0;">
					<input type="radio" name="wizPlayerSource" id="wizPlayerSourceReuse" value="reuse" ${games.length === 0 ? "disabled" : ""}>
					<span>${escapeHtml(t("newgame.players_reuse"))}</span>
				</label>
			</div>
			<div id="wizReusePlayersBlock" class="hidden">
				<label class="field-label">${escapeHtml(t("newgame.reuse_source_label"))}</label>
				<select id="wizReuseGameSelect" class="field-input"></select>
				<label class="field-label" style="margin-top:0.6rem;">${escapeHtml(t("newgame.reuse_players_label"))}</label>
				<ul id="wizReusePlayersList" class="wizard-checklist"></ul>
			</div>`,
			async () => {
				const reuse = el("wizPlayerSourceReuse").checked;
				// Applique le choix sur le VRAI formulaire (voir commentaire plus
				// haut) - jamais de nouvelle route, jamais de logique de
				// soumission dupliquée : btnNewGame.onclick lit ces mêmes champs
				// tel quel, que l'animateur soit passé par l'assistant ou non.
				if (reuse) {
					const checkedNames = [...document.querySelectorAll("#wizReusePlayersList .wizReusePlayerCheck:checked")].map((cb) => cb.value);
					el("fPlayerSourceReuse").checked = true;
					el("fReusePlayersBlock").classList.remove("hidden");
					el("fReuseGameSelect").innerHTML = games
						.map((g) => `<option value="${g.id}">${escapeHtml(g.description || "Partie #" + g.id)}</option>`).join("");
					el("fReuseGameSelect").value = String(reuseGameId);
					const game = await Api.getGame(reuseGameId);
					el("fReusePlayersList").innerHTML = game.players.length === 0
						? `<li>${escapeHtml(t("newgame.reuse_no_players"))}</li>`
						: game.players.map((p) => `
							<li><label><input type="checkbox" class="fReusePlayerCheck" value="${escapeHtml(p.name)}" ${checkedNames.includes(p.name) ? "checked" : ""}> ${escapeHtml(p.name)}</label></li>`).join("");
				} else {
					el("fPlayerSourceNew").checked = true;
					el("fReusePlayersBlock").classList.add("hidden");
				}

				localStorage.setItem(ONBOARDING_DONE_KEY, "1");
				// Remonté par l'utilisateur (01/01/2027) : "une fois le paramétrage
				// de l'assistant d'accueil terminé, la pop-up se ferme et
				// l'animateur est redirigé sur l'écran 'Partie en cours' [...] si
				// l'animateur a sélectionné l'option partie avec le smartphone et
				// qu'il s'agit d'une nouvelle partie, il faut que la section
				// Joueurs affiche le QRcode" - voir createGameFromForm(), qui lit ce
				// drapeau une fois la partie réellement créée. Jamais posé pour une
				// reprise de joueurs existants (déjà ajoutés par createGameFromForm,
				// rien à inviter/guider de plus).
				const smartphoneMode = mAppSettings.gameMode === "smartphone";
				state.onboardingGuideAddPlayer = reuse ? false : (smartphoneMode ? "qr" : "manual");
				// Voir le commentaire équivalent dans stepMoney ci-dessus : même
				// bug de course déjà corrigé là-bas (renderMoneyTypeChoices()
				// fire-and-forget depuis renderGamesList()) - même parade ici.
				await renderGamesList();
				await renderMoneyTypeChoices();
				const realBtn = document.querySelector(`#moneyTypeChoice .money-choice[data-plugin-id="${moneyChosen.id}"]`);
				if (realBtn) realBtn.click();
				// Crée réellement la partie (voir createGameFromForm(), qui
				// redirige aussi vers l'écran "Partie en cours" et ouvre le
				// panneau QR/guide d'ajout de joueur) - jamais de clic manuel sur
				// "Créer la partie" à attendre de l'animateur.
				await createGameFromForm();
			});
		el("dlgOk").textContent = t("wizard.finish_button");
		el("dlgCancel").textContent = t("wizard.later_button");

		el("wizPlayerSourceNew").onchange = () => el("wizReusePlayersBlock").classList.add("hidden");
		el("wizPlayerSourceReuse").onchange = () => el("wizReusePlayersBlock").classList.remove("hidden");

		if (games.length > 0) {
			el("wizReuseGameSelect").innerHTML = games
				.map((g) => `<option value="${g.id}">${escapeHtml(g.description || "Partie #" + g.id)}</option>`).join("");
			el("wizReuseGameSelect").value = String(reuseGameId);
			el("wizReuseGameSelect").onchange = (e) => {
				reuseGameId = parseInt(e.target.value, 10);
				renderChecklist(reuseGameId);
			};
			await renderChecklist(reuseGameId);
		}
	}

	stepMode();
}

function findConfigFieldDefault(pPlugin, pKey) {
	if (!Array.isArray(pPlugin.configFields)) return null;
	const field = pPlugin.configFields.find((f) => f.key === pKey);
	return field ? field.default : null;
}

// Remonté par l'utilisateur (PDF du 13/09/2026) : plusieurs réglages de
// l'écran "Nouvelle partie" (case "Mode strict TRM", champ "Facteur
// carte/monnaie" vs "Valeur d'une carte faible en DU") ne concernent QUE la
// monnaie libre suivie par smartphone (Player.jetonWeak&co, prix des cartes
// fixé en DU - voir Game.cardPriceInDU) - jamais la monnaie libre "classique"
// (suivi manuel par l'animateur, sans smartphone), qui garde le comportement
// historique inchangé. mAppSettings.gameMode reflète le choix fait sur
// l'écran Paramètres (voir renderSettingsView), toujours à jour ici puisque
// mis à jour directement en mémoire dès qu'il change, sans besoin de le
// recharger depuis le serveur.
function isLibreSmartphoneNewGame(pPluginId) {
	return (pPluginId === "libre") && (mAppSettings.gameMode === "smartphone");
}

// Bascule les champs/libellés de l'écran "Nouvelle partie" qui dépendent du
// mode "monnaie libre + smartphone" (voir isLibreSmartphoneNewGame
// ci-dessus) : libellé de "Valeur d'une pièce faible" clarifié (risque de
// confusion jeton/unité monétaire remonté par l'utilisateur), champ "Valeur
// d'une carte faible en DU" affiché à la place du "Facteur carte/monnaie"
// (masqué séparément, voir selectMoneyChoice), case "Mode strict TRM" cochée
// automatiquement et masquée (une masse monétaire strictement croissante est
// indispensable pour qu'un smartphone qui trace chaque jeton individuellement
// reste cohérent - il n'y a plus de raison de laisser ce choix à l'animateur
// dans ce mode précis).
function updateNewGameAdvancedFields(pLibreSmartphone) {
	// BUG TROUVÉ ET CORRIGÉ (remonté par l'utilisateur, PDF "Retours -
	// 20260919" : "Attention aux erreurs de label par moment" - capture
	// d'écran montrant littéralement la clé brute
	// "newgame.weak_coin_label_smartphone" affichée au lieu du texte traduit).
	// Cause : ce libellé est réécrit ICI en JS (textContent = t(clé)),
	// APPELÉ dès que renderMoneyTypeChoices() reçoit la liste des plugins -
	// une requête réseau indépendante de celle qui charge les traductions
	// (i18n.js, loadLang()). Si cette dernière n'a pas encore fini (page tout
	// juste ouverte), t() retombe sur la clé BRUTE (voir i18n.js, t() :
	// "currentTranslations[key] || key") - et comme cet élément n'était mis à
	// jour QUE cette fois-ci, rien ne le corrigeait plus jamais ensuite,
	// même une fois les traductions chargées. Corrigé en tenant aussi à jour
	// l'attribut data-i18n (déjà présent dans index.html pour le cas par
	// défaut) : la prochaine applyTranslations() de i18n.js - déclenchée dès
	// que le fichier .po termine de charger, ou à chaque changement de langue
	// - retrouve alors la BONNE clé et corrige le libellé toute seule, quel
	// que soit l'ordre d'arrivée des deux requêtes réseau.
	const weakCoinLabelKey = pLibreSmartphone ? "newgame.weak_coin_label_smartphone" : "newgame.weak_coin_label";
	el("fWeakCoinValueLabel").setAttribute("data-i18n", weakCoinLabelKey);
	el("fWeakCoinValueLabel").textContent = window.GecoI18n.t(weakCoinLabelKey);
	el("fWeakCardValueInDUWrap").classList.toggle("hidden", !pLibreSmartphone);

	const strictTrmLabel = el("fStrictTrm").parentElement;
	strictTrmLabel.classList.toggle("hidden", pLibreSmartphone);
	if (pLibreSmartphone) el("fStrictTrm").checked = true;

	// Même verrouillage que le gestionnaire "change" manuel de fStrictTrm
	// (voir plus bas) - reproduit ici pour le cas où la case vient d'être
	// cochée par CE code (mode libre + smartphone) plutôt que par un clic de
	// l'animateur.
	const factorField = el("fMoneyCardsFactor");
	factorField.disabled = el("fStrictTrm").checked;
	if (factorField.disabled) factorField.value = "1";

	// Remonté par l'utilisateur (13/09/2026, PDF "Retours_-_20260913_2.pdf") :
	// "en partie monnaie libre avec le smartphone, ne pas afficher cette case
	// à cocher [pénalité d'un jeton]". Ce réglage n'a d'ailleurs jamais eu
	// d'effet dans le moteur (voir Game.tokenPenalty : stocké mais jamais lu
	// par Event.applyEvent) - masquer ne change donc aucun comportement de
	// jeu, seulement le bruit visuel d'une case sans effet dans ce mode.
	// Décochée en même temps qu'elle est masquée, par cohérence (jamais
	// envoyée à true depuis un champ que l'animateur ne peut plus voir).
	const tokenPenaltyLabel = el("fTokenPenalty").parentElement;
	tokenPenaltyLabel.classList.toggle("hidden", pLibreSmartphone);
	if (pLibreSmartphone) el("fTokenPenalty").checked = false;
}

function selectMoneyChoice(pPlugin) {
	state.newGame.pluginId = pPlugin.id;
	// undefined pour un plugin pas encore "engineReady" (ex. le troc) : le
	// bouton "Créer la partie" reste désactivé dans ce cas, voir plus bas.
	state.newGame.moneySystem = PLUGIN_ID_TO_MONEY_SYSTEM[pPlugin.id];

	// Remonté par un utilisateur : la case "Pénalité d'un jeton" (règles
	// officielles de la monnaie libre) n'a de sens qu'en monnaie libre - pas
	// une propriété générique de "hasBank=false" (le troc n'en a pas besoin
	// non plus). Toujours visible en libre, classique comme smartphone -
	// inchangé par le correctif du 18/09/2026 ci-dessous.
	el("fLibreOptions").classList.toggle("hidden", pPlugin.id !== "libre");

	const smartphoneMode = mAppSettings.gameMode === "smartphone";
	const libreSmartphone = isLibreSmartphoneNewGame(pPlugin.id);
	// Remonté par l'utilisateur (17/09/2026) : la monnaie dette suivie par
	// smartphone a, elle aussi, un réglage avancé propre ("Facteur
	// carte/monnaie", voir plus bas) - au même titre que la monnaie libre +
	// smartphone ci-dessus.
	const debtSmartphone = (pPlugin.id === "dette") && smartphoneMode;

	// Remonté par l'utilisateur (PDF du 18/09/2026, "Ajustements... smartphone
	// et classique") : le panneau "Réglages avancés" n'a de raison d'être
	// qu'en mode smartphone (dette ou libre) - en classique, les champs qu'il
	// pouvait contenir ("Facteur carte/monnaie", "Valeur d'une pièce faible")
	// remontent tous les deux au premier niveau (#fMoneyValueRow), toujours
	// visibles, et l'accordéon, alors vide, est masqué dans son ensemble. Le
	// troc n'a jamais eu ces champs, dans aucun mode (voir
	// plugins/troc/manifest.json).
	const showAdvancedSection = (pPlugin.id !== "troc") && smartphoneMode;
	el("advancedSettingsSection").classList.toggle("hidden", !showAdvancedSection);
	// La ligne du premier niveau devient vide dès que les deux champs
	// rejoignent "Réglages avancés" (tout mode smartphone, dette ou libre) ou
	// est sans objet (troc) - seule la monnaie dette/libre CLASSIQUE l'affiche
	// encore.
	el("fMoneyValueRow").classList.toggle("hidden", (pPlugin.id === "troc") || smartphoneMode);

	// Déplace physiquement les deux champs entre le premier niveau
	// (#fMoneyValueRow) et le panneau avancé (#advancedSettingsContent) selon
	// la combinaison plugin/mode - chacun n'existe qu'une fois dans le DOM (un
	// seul id, pas de duplication de balisage), on le déplace donc plutôt que
	// de le recréer. Idempotent : recalculé à chaque sélection de plugin, y
	// compris en resélectionnant le même plugin ou en revenant en arrière.
	const topRow = el("fMoneyValueRow");
	const advancedFieldRow = el("advancedSettingsContent").querySelector(".field-row");
	const factorWrap = el("fMoneyCardsFactorWrap");
	const coinWrap = el("fWeakCoinValueWrap");
	const weakCardDuWrap = el("fWeakCardValueInDUWrap");
	// Ordre important : coinWrap est déplacé EN PREMIER, en le positionnant
	// relativement à weakCardDuWrap qui, lui, ne bouge jamais (toujours enfant
	// de #advancedSettingsContent) - un repère stable. factorWrap est ensuite
	// positionné relativement à coinWrap, qui n'est un repère fiable qu'une
	// fois déplacé à son emplacement final par l'étape précédente
	// (insertBefore exige que le nœud de référence soit déjà enfant du
	// conteneur cible, sans quoi il lève une NotFoundError).
	if (smartphoneMode) {
		advancedFieldRow.insertBefore(coinWrap, weakCardDuWrap);
	} else {
		topRow.appendChild(coinWrap);
	}
	if (debtSmartphone) {
		advancedFieldRow.insertBefore(factorWrap, coinWrap);
	} else {
		topRow.insertBefore(factorWrap, topRow.firstChild);
	}

	updateNewGameAdvancedFields(libreSmartphone);

	el("btnNewGame").disabled = !pPlugin.engineReady;
	el("btnNewGame").title = pPlugin.engineReady ? "" : window.GecoI18n.t("newgame.not_playable_yet_title");

	// Remonté par un utilisateur, avec un document de spécification détaillé :
	// facteur carte/monnaie pré-rempli selon la valeur par défaut déclarée par
	// le plugin lui-même (voir configFields dans le manifeste), modifiable par
	// l'animateur - on ne touche donc au champ que s'il est encore à une
	// valeur par défaut connue, pour ne jamais écraser une valeur déjà
	// personnalisée.
	const factorField = el("fMoneyCardsFactor");
	const configFactor = findConfigFieldDefault(pPlugin, "moneyCardsFactor");
	if (configFactor != null && ["1", "2", "3"].includes(factorField.value)) {
		factorField.value = String(configFactor);
	}
	// Même principe pour la valeur d'une pièce faible : le troc n'a pas ce
	// champ (masqué juste au-dessus), mais dette/libre peuvent chacun déclarer
	// leur propre valeur par défaut dans leur manifeste.
	const coinField = el("fWeakCoinValue");
	const configCoinValue = findConfigFieldDefault(pPlugin, "weakCoinValue");
	if (configCoinValue != null && ["1", "0.5"].includes(coinField.value)) {
		coinField.value = String(configCoinValue);
	}
}

// Remonté par un utilisateur : écran "Paramètres", pour choisir quels systèmes
// d'échange (plugins) proposer sur l'écran "Nouvelle partie" - voir
// docs/11-plugin-api-contrat.md. Un plugin peut être chargé (visible ici) sans
// être encore réellement jouable (badge "pas encore jouable" à côté, mais
// activable/désactivable quand même : ça permet de vérifier que la sélection
// fonctionne de bout en bout côté interface avant même que le moteur ne sache
// le faire tourner).
async function renderSettingsView() {
	stopTurnTimer();
	showView("view-settings");
	el("navHome").classList.remove("hidden");
	el("navGame").classList.add("hidden");
	document.querySelectorAll("#navHome .active").forEach((b) => b.classList.remove("active"));
	el("navSettings").classList.add("active");
	state.currentGameId = null;
	const t = window.GecoI18n.t;

	// --- Langue ---
	// Remonté par un utilisateur : réutilise directement la liste déjà connue de
	// i18n.js (intégrées + personnalisées, avec drapeau/libellé) plutôt que de
	// la reconstruire à part - une seule source de vérité pour "quelles langues
	// existent", cohérente avec le sélecteur de drapeaux en haut à droite.
	const settings = await Api.getSettings();
	mAppSettings = settings; // reflète immédiatement les réglages actuels (son inclus)
	applyEffectiveGameModeOverride();

	// --- Mode de jeu (étape 3) ---
	// Remonté par un utilisateur : bouton radio exclusif, pas une case à
	// cocher indépendante - voir AppSettings.gameMode côté serveur. Le bloc
	// des trois tableaux (Cartes/Visuels/Avatars) n'a de sens qu'en mode
	// smartphone, il est donc masqué/affiché en fonction du choix courant.
	// Multi-session serveur, Phase 4 (21/09/2026) : le mode de jeu EFFECTIF
	// pour cet animateur (sa propre préférence si elle est définie, sinon le
	// réglage par défaut du serveur) - voir mAppSettings.gameMode, déjà mis à
	// jour en conséquence dans initAppAfterAuth() juste après
	// refreshAppSettings(). Les radios "Mode de jeu" ci-dessous affichent et
	// modifient TOUJOURS cette valeur effective, jamais directement le
	// réglage serveur brut.
	function applyGameModeVisibility(mode) {
		// Le tableau de gestion des catalogues reste réservé à ADMIN (réglage
		// partagé par tout le serveur), quel que soit le mode de jeu -
		// applyRoleVisibility() l'a déjà masqué pour un ANIMATEUR simple, on
		// ne le ré-affiche donc jamais ici pour ce rôle.
		const isAdmin = mCurrentAnimator && (mCurrentAnimator.role === "ADMIN");
		el("settingsCatalogsPanel").classList.toggle("hidden", (mode !== "smartphone") || !isAdmin);
		if ((mode === "smartphone") && isAdmin) renderCatalogsPanel();
	}
	el("settingsGameModeClassic").checked = mAppSettings.gameMode !== "smartphone";
	el("settingsGameModeSmartphone").checked = mAppSettings.gameMode === "smartphone";
	applyGameModeVisibility(mAppSettings.gameMode);
	// Multi-session serveur, Phase 4 (21/09/2026) : le texte d'intro précise
	// explicitement "votre préférence personnelle" pour un ANIMATEUR simple -
	// sans ça, rien ne distingue visuellement ce contrôle de celui d'un ADMIN
	// (même titre, même emplacement), qui modifie lui le réglage partagé par
	// tout le serveur.
	el("settingsGameModeIntro").textContent = t(mCurrentAnimator.role === "ADMIN"
		? "settings.game_mode_intro" : "settings.game_mode_intro_personal");

	// --- Mode debug (31/12/2026) ---
	// Remonté par l'utilisateur : "pour les versions release, je souhaite
	// retirer le mode debug" - voir AppSettings.debugModeOverride/
	// GecoServer.RELEASE_BUILD. Réglage global du serveur (comme protectionEnabled),
	// pas une préférence personnelle - réservé à ADMIN comme les Catalogues.
	el("settingsDebugModePanel").classList.toggle("hidden", !mCurrentAnimator || (mCurrentAnimator.role !== "ADMIN"));
	if (mCurrentAnimator && (mCurrentAnimator.role === "ADMIN")) {
		const override = settings.debugModeOverride || "auto";
		el("settingsDebugModeAuto").checked = override === "auto";
		el("settingsDebugModeOn").checked = override === "true";
		el("settingsDebugModeOff").checked = override === "false";
		document.querySelectorAll("input[name=settingsDebugMode]").forEach((radio) => {
			radio.onchange = async () => {
				const value = document.querySelector("input[name=settingsDebugMode]:checked").value;
				await patchServerSettings({ debugModeOverride: value });
				// Effet immédiat sur CET écran (badge/journal) sans attendre un
				// rechargement de page - debugModeEnabled est le même module-level
				// var utilisée par pushDebugLog() en tête de fichier.
				debugModeEnabled = value === "auto" ? !mAppSettings.releaseBuild : (value === "true");
				updateDebugBadge();
			};
		});
	}

	// Multi-session serveur, Phase 2 (21/09/2026) : comptes animateurs -
	// visibilité déjà posée par applyRoleVisibility() à la connexion, on ne
	// recharge la liste que si la section est effectivement visible (rôle
	// ADMIN), pour ne pas faire un appel réseau inutile pour un ANIMATEUR
	// simple qui de toute façon ne verrait rien.
	if (mCurrentAnimator && (mCurrentAnimator.role === "ADMIN"))
		renderAnimatorsPanel();
	document.querySelectorAll("input[name=settingsGameMode]").forEach((radio) => {
		radio.onchange = async () => {
			const mode = document.querySelector("input[name=settingsGameMode]:checked").value;
			mAppSettings.gameMode = mode;
			// Multi-session serveur, Phase 4 (21/09/2026) : un ADMIN change le
			// réglage PAR DÉFAUT du serveur (comme avant) ; un ANIMATEUR simple
			// change SA PROPRE préférence (PUT /api/animators/me/preferences,
			// jamais /api/settings qui lui est de toute façon refusé - voir
			// requireAdmin côté GecoServer).
			if (mCurrentAnimator.role === "ADMIN") {
				await patchServerSettings({ gameMode: mode });
			} else {
				mCurrentAnimator.preferredGameMode = mode;
				await Api.updateMyPreferences({ preferredLanguage: null, preferredGameMode: mode });
			}
			applyGameModeVisibility(mode);
		};
	});

	// Remonté par un utilisateur : après un import réussi, le sélecteur de
	// drapeaux (haut à droite) proposait bien la nouvelle langue, mais pas
	// "Langue par défaut" ici - cause réelle : la liste des langues était lue
	// UNE SEULE FOIS au chargement de cet écran (variable figée), pas relue à
	// chaque appel. renderLangOptions() relit donc maintenant
	// getSupportedLangs() à chaque fois qu'elle est appelée.
	function renderLangOptions(selectEl, selectedCode) {
		const langs = window.GecoI18n.getSupportedLangs();
		selectEl.innerHTML = langs.map((l) => `<option value="${l.code}" ${l.code === selectedCode ? "selected" : ""}>${l.flag} ${escapeHtml(l.label)}</option>`).join("");
	}
	// Multi-session serveur, Phase 4 (21/09/2026) : présélectionne la valeur
	// EFFECTIVE pour cet animateur - sa propre préférence si elle est
	// définie, sinon le réglage par défaut du serveur (même logique que
	// mAppSettings.gameMode, voir applyEffectiveGameModeOverride ci-dessus).
	// Les rafraîchissements plus bas (après import/suppression d'une langue,
	// réservés à ADMIN) continuent, eux, d'utiliser settings.defaultLanguage
	// directement - cohérent, ADMIN édite toujours le réglage serveur brut.
	renderLangOptions(el("settingsDefaultLanguage"), mCurrentAnimator.preferredLanguage || settings.defaultLanguage);
	renderLangOptions(el("settingsExportLanguage"), window.GecoI18n.getActiveLang());
	el("settingsLanguageIntro").textContent = t(mCurrentAnimator.role === "ADMIN"
		? "settings.language_intro" : "settings.language_intro_personal");

	// Remonté par un utilisateur : changer le menu déroulant ne faisait rien de
	// visible - un bouton "Valider" explicite est nécessaire pour (1) enregistrer
	// le choix comme langue par défaut de l'installation (utilisée à la
	// prochaine ouverture, sur un navigateur qui n'a encore fait aucun choix),
	// ET (2) appliquer immédiatement cette langue à l'écran en cours. Réutilise
	// directement window.GecoI18n.setLang() plutôt que de dupliquer sa logique :
	// c'est la même fonction qui gère déjà le sélecteur de drapeaux en haut à
	// droite, donc les deux restent automatiquement synchronisés ("les deux
	// boutons gèrent la même fonction", comme demandé).
	el("btnValidateDefaultLanguage").onclick = async () => {
		const code = el("settingsDefaultLanguage").value;
		// Multi-session serveur, Phase 4 (21/09/2026) : un ADMIN change le
		// réglage PAR DÉFAUT du serveur (comme avant) ; un ANIMATEUR simple
		// change SA PROPRE préférence - la synchronisation vers son compte se
		// fait de toute façon automatiquement via le hook onChange plus haut
		// (déclenché par setLang() ci-dessous dans les deux cas), donc rien
		// de plus à faire explicitement ici pour son cas.
		if (mCurrentAnimator.role === "ADMIN") {
			await patchServerSettings({ defaultLanguage: code });
		}
		window.GecoI18n.setLang(code);
	};

	el("btnExportLanguage").onclick = async () => {
		// Remonté par un utilisateur : "télécharger un fichier de langue (modèle
		// ou à modifier)" - on récupère le .po tel que servi (intégré ou
		// personnalisé, i18n.js gère déjà ce repli côté chargement, on fait
		// pareil ici) et on déclenche un téléchargement classique du navigateur.
		const code = el("settingsExportLanguage").value;
		let res = await fetch(`/lang/${code}.po`);
		if (!res.ok) res = await fetch(`/lang-custom/${code}.po`);
		if (!res.ok) { alert(t("settings.export_error")); return; }
		const blob = await res.blob();
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${code}.po`;
		a.click();
		URL.revokeObjectURL(url);
	};

	// Remonté par un utilisateur : en choisissant un fichier nommé "es.po" sans
	// avoir rempli le champ "code de langue" (pas évident qu'il faille le
	// renseigner à la main), le clic sur "Importer" échouait avec un message
	// qui ne laissait pas deviner que le champ était simplement resté vide -
	// le code est donc maintenant pré-rempli automatiquement depuis le nom du
	// fichier choisi, tant que l'animateur n'a rien tapé lui-même.
	el("settingsImportLanguageFile").addEventListener("change", () => {
		const codeField = el("settingsImportLanguageCode");
		const file = el("settingsImportLanguageFile").files[0];
		if (!file || codeField.value.trim() !== "") return;
		const guessedCode = file.name.replace(/\.po$/i, "").toLowerCase().replace(/[^a-z0-9-]/g, "");
		if (guessedCode) codeField.value = guessedCode;
	});

	el("btnImportLanguage").onclick = async () => {
		const code = el("settingsImportLanguageCode").value.trim().toLowerCase();
		const fileInput = el("settingsImportLanguageFile");
		const msgEl = el("settingsImportLanguageMessage");
		msgEl.style.display = "none";
		if (!/^[a-z0-9-]{2,10}$/.test(code)) {
			// Message distinct pour le cas "champ vide" - c'est le cas qui a
			// concrètement induit un utilisateur en erreur (voir ci-dessus).
			msgEl.textContent = code === "" ? t("settings.import_empty_code") : t("settings.import_invalid_code");
			msgEl.style.color = "var(--danger)";
			msgEl.style.display = "block";
			return;
		}
		if (!fileInput.files || fileInput.files.length === 0) {
			msgEl.textContent = t("settings.import_no_file");
			msgEl.style.color = "var(--danger)";
			msgEl.style.display = "block";
			return;
		}
		try {
			const text = await fileInput.files[0].text();
			await Api.uploadLanguage(code, text);
			// Rafraîchit la liste connue de i18n.js (sélecteur de drapeaux inclus)
			// sans recharger la page, puis les deux menus déroulants de cet écran.
			await window.GecoI18n.refreshLanguages();
			renderLangOptions(el("settingsDefaultLanguage"), settings.defaultLanguage);
			renderLangOptions(el("settingsExportLanguage"), code);
			renderLanguagesList();
			msgEl.textContent = t("settings.import_success", { code });
			msgEl.style.color = "var(--accent-libre)";
			msgEl.style.display = "block";
			fileInput.value = "";
		} catch (err) {
			msgEl.textContent = t("settings.import_error", { error: err.message });
			msgEl.style.color = "var(--danger)";
			msgEl.style.display = "block";
		}
	};

	// Remonté par un utilisateur : liste de toutes les langues installées
	// (intégrées ET personnalisées), avec un bouton de suppression uniquement
	// pour les personnalisées - le français et l'anglais, fournis avec
	// l'application, ne peuvent jamais être supprimés (refusé aussi côté
	// serveur si jamais cette route était appelée directement).
	function renderLanguagesList() {
		const langs = window.GecoI18n.getSupportedLangs();
		const container = el("settingsLanguagesList");
		container.innerHTML = langs.map((l) => {
			const isBuiltin = l.code === "fr" || l.code === "en";
			return `
			<div class="compare-game-item">
				<span>${l.flag} <strong>${escapeHtml(l.label)}</strong> <span class="compare-game-meta">(${escapeHtml(l.code)})</span>${isBuiltin ? ` <span class="compare-game-meta">· ${escapeHtml(t("settings.language_builtin"))}</span>` : ""}</span>
				<span class="event-row-actions">
					<button type="button" class="event-action-btn settingsLanguageEdit" data-code="${escapeHtml(l.code)}" data-flag="${escapeHtml(l.flag)}" data-label="${escapeHtml(l.label)}" title="${escapeHtml(t("settings.language_edit_title"))}">✎</button>
					${isBuiltin ? "" : `<button type="button" class="event-action-btn event-action-delete settingsLanguageDelete" data-code="${escapeHtml(l.code)}" title="${escapeHtml(t("settings.language_delete_title"))}">✕</button>`}
				</span>
			</div>`;
		}).join("");
		container.querySelectorAll(".settingsLanguageDelete").forEach((btn) => {
			btn.addEventListener("click", async () => {
				if (!confirm(t("settings.language_delete_confirm", { code: btn.dataset.code }))) return;
				try {
					await Api.deleteLanguage(btn.dataset.code);
					await window.GecoI18n.refreshLanguages();
					renderLangOptions(el("settingsDefaultLanguage"), settings.defaultLanguage);
					renderLangOptions(el("settingsExportLanguage"), window.GecoI18n.getActiveLang());
					renderLanguagesList();
				} catch (err) {
					alert(t("settings.language_delete_error", { error: err.message }));
				}
			});
		});
		// Remonté par un utilisateur : le drapeau/libellé d'une langue est deviné
		// automatiquement (une même langue pouvant être parlée dans plusieurs
		// pays, la déduction peut se tromper) - ce réglage manuel permet de
		// corriger au cas par cas, pour n'importe quelle langue y compris fr/en.
		container.querySelectorAll(".settingsLanguageEdit").forEach((btn) => {
			btn.addEventListener("click", () => {
				const { code, flag, label } = btn.dataset;
				openDialog(t("settings.language_edit_dialog_title", { code }), `
					<label>${t("settings.language_edit_flag_label")}</label>
					<input id="fLanguageFlag" type="text" value="${escapeHtml(flag)}" maxlength="8">
					<label>${t("settings.language_edit_name_label")}</label>
					<input id="fLanguageName" type="text" value="${escapeHtml(label)}" maxlength="60">
					<p style="font-size:0.78rem;color:var(--text-dim);margin-top:0.4rem;">${t("settings.language_edit_reset_hint")}</p>
				`, async () => {
					await api(`/api/languages/${code}/display`, {
						method: "PUT",
						body: JSON.stringify({ flag: el("fLanguageFlag").value.trim(), label: el("fLanguageName").value.trim() }),
					});
					await window.GecoI18n.refreshLanguages();
					renderLangOptions(el("settingsDefaultLanguage"), settings.defaultLanguage);
					renderLangOptions(el("settingsExportLanguage"), window.GecoI18n.getActiveLang());
					renderLanguagesList();
				});
			});
		});
	}
	renderLanguagesList();

	// --- Son ---
	el("settingsSoundMuted").checked = settings.soundMuted;
	el("settingsSoundVolume").value = settings.soundVolume;
	el("settingsSoundVolume").disabled = settings.soundMuted;
	el("settingsSoundVolumeValue").textContent = `${settings.soundVolume}%`;

	async function saveSoundSettings() {
		await patchServerSettings({
			soundMuted: el("settingsSoundMuted").checked,
			soundVolume: parseInt(el("settingsSoundVolume").value, 10),
		});
	}
	el("settingsSoundMuted").onchange = () => {
		el("settingsSoundVolume").disabled = el("settingsSoundMuted").checked;
		saveSoundSettings();
	};
	el("settingsSoundVolume").oninput = () => {
		el("settingsSoundVolumeValue").textContent = `${el("settingsSoundVolume").value}%`;
	};
	el("settingsSoundVolume").onchange = () => saveSoundSettings();
	el("btnTestSound").onclick = () => playWhistle("start");

	// --- Mises à jour ---
	// Remonté par un utilisateur : vérification en lecture seule uniquement -
	// jamais de téléchargement ni d'installation automatique, voir
	// UpdateCheckService côté serveur. L'animateur garde la main sur la suite.
	// Remonté par l'utilisateur (31/12/2026) : "je souhaite que ce champ soit
	// préremplie mais toujours éditable avec l'URL GitHub de la dernière
	// version release" - préremplissage SIMPLE affichage (jamais enregistré
	// tant que l'animateur n'a pas lui-même cliqué "Enregistrer", comme tous
	// les autres préremplissages de ce projet) de l'API GitHub native
	// (comprise nativement par UpdateCheckService depuis ce même chantier),
	// uniquement si aucune URL n'a encore été configurée.
	const DEFAULT_UPDATE_CHECK_URL = "https://api.github.com/repos/christian-michel/jegeco/releases/latest";
	el("settingsCurrentVersion").textContent = settings.currentVersion || "—";
	el("settingsUpdateCheckUrl").value = settings.updateCheckUrl || DEFAULT_UPDATE_CHECK_URL;

	el("btnSaveUpdateUrl").onclick = async () => {
		const url = el("settingsUpdateCheckUrl").value.trim();
		await patchServerSettings({ updateCheckUrl: url });
		settings.updateCheckUrl = url;
	};

	el("btnCheckUpdate").onclick = async () => {
		const resultEl = el("settingsUpdateResult");
		resultEl.className = "";
		resultEl.textContent = t("settings.update_checking");
		resultEl.classList.remove("hidden");
		const result = await Api.checkForUpdates();
		if (!result.checkConfigured) {
			resultEl.textContent = t("settings.update_not_configured");
			resultEl.style.color = "var(--text-dim)";
		} else if (!result.success) {
			resultEl.textContent = t("settings.update_check_error", { error: result.error || "" });
			resultEl.style.color = "var(--danger)";
		} else if (result.updateAvailable) {
			resultEl.innerHTML = `
				<p style="color:var(--accent-libre);font-weight:600;">${escapeHtml(t("settings.update_available", { version: result.latestVersion }))}</p>
				${result.releaseNotes ? `<p style="font-size:0.85rem;color:var(--text-dim);">${escapeHtml(result.releaseNotes)}</p>` : ""}
				${result.downloadUrl ? `<a href="${escapeHtml(result.downloadUrl)}" target="_blank" rel="noopener" class="btn btn-small btn-accent">${escapeHtml(t("settings.update_download_btn"))}</a>` : ""}`;
		} else {
			resultEl.textContent = t("settings.update_up_to_date", { version: result.currentVersion });
			resultEl.style.color = "var(--accent-libre)";
		}
	};

	// --- Sauvegarde ---
	// Remonté par un utilisateur, pour finaliser l'étape 2 : simple navigation
	// (pas de fetch+blob nécessaire, comme pour l'export de plugin) - le
	// serveur renvoie déjà les bons en-têtes Content-Disposition pour
	// déclencher le téléchargement du navigateur.
	el("btnDownloadBackup").onclick = () => {
		window.location.href = "/api/backup";
	};

	// --- Protection par code ---
	el("settingsProtectionEnabled").checked = settings.protectionEnabled;
	el("settingsProtectionEnabled").onchange = async () => {
		await patchServerSettings({ protectionEnabled: el("settingsProtectionEnabled").checked });
	};

	// --- Plugins (systèmes d'échange) ---
	const plugins = await Api.listPlugins();
	const container = el("settingsPluginsList");
	container.innerHTML = plugins.map((p) => {
		// Remonté par un utilisateur : même oubli que PLUGIN_ID_TO_MONEY_SYSTEM/
		// buildGameCard/renderCompareView ci-dessus.
		const badgeClass = p.hasBank ? "debt" : (p.hasMoneyMass ? "libre" : "troc");
		// Remonté par un utilisateur : icônes télécharger/supprimer en bout de
		// ligne - la suppression est masquée pour les deux systèmes fournis par
		// défaut (dette/libre), jamais supprimables (voir PluginRegistry.isBuiltin
		// côté serveur, qui refuse aussi la requête si elle est tout de même
		// envoyée). Les boutons sont volontairement en dehors du <label> de la
		// case à cocher, pour ne jamais déclencher son activation/désactivation
		// en cliquant dessus.
		return `
		<div class="compare-game-item" data-plugin-id="${p.id}">
			<label style="display:flex;align-items:center;gap:0.6rem;flex:1;min-width:0;cursor:pointer;">
				<input type="checkbox" class="settingsPluginToggle" data-plugin-id="${p.id}" ${p.enabled ? "checked" : ""}>
				<span class="compare-game-badge ${badgeClass}">${escapeHtml(p.id)}</span>
				<span><strong>${escapeHtml(localize(p.displayName))}</strong>
				<span class="compare-game-meta"> — ${escapeHtml(localize(p.shortDescription))}${p.engineReady ? "" : ` · ${escapeHtml(t("settings.not_playable_yet"))}`}</span></span>
			</label>
			<span class="event-row-actions">
				<button type="button" class="event-action-btn settingsPluginDownload" data-plugin-id="${p.id}" title="${escapeHtml(t("settings.plugin_download_title"))}">⬇</button>
				${p.isBuiltin ? "" : `<button type="button" class="event-action-btn event-action-delete settingsPluginDelete" data-plugin-id="${p.id}" title="${escapeHtml(t("settings.plugin_delete_title"))}">✕</button>`}
			</span>
		</div>`;
	}).join("");
	container.querySelectorAll(".settingsPluginToggle").forEach((cb) => {
		cb.addEventListener("change", () => Api.setPluginEnabled(cb.dataset.pluginId, cb.checked));
	});
	container.querySelectorAll(".settingsPluginDownload").forEach((btn) => {
		btn.addEventListener("click", () => {
			// Téléchargement direct via une navigation (pas de fetch+blob
			// nécessaire ici, contrairement à l'export de langue) : le serveur
			// renvoie déjà les bons en-têtes Content-Disposition pour déclencher
			// le téléchargement du navigateur.
			window.location.href = `/api/plugins/${btn.dataset.pluginId}/download`;
		});
	});
	container.querySelectorAll(".settingsPluginDelete").forEach((btn) => {
		btn.addEventListener("click", async () => {
			if (!confirm(t("settings.plugin_delete_confirm", { id: btn.dataset.pluginId }))) return;
			try {
				await api(`/api/plugins/${btn.dataset.pluginId}`, { method: "DELETE" });
				renderSettingsView();
			} catch (err) {
				alert(t("settings.plugin_delete_error", { error: err.message }));
			}
		});
	});
}

// ---------- Étape 3, mode smartphone : tableaux Cartes/Visuels/Avatars ----------
// Voir §5.3 du cahier des charges : trois catalogues distincts (le catalogue
// "cartes" ne fait qu'assigner un visuel par id, jamais dupliquer sa
// description), chaque ligne cliquable ouvre une zoombox d'édition des
// métadonnées (jamais l'image elle-même - pas de recadrage/retouche ici).

// Valeurs fixes (niveau/secteur/règle/genre/tranche d'âge) : un ensemble
// connu à l'avance, traduit via des clés .po dédiées - si une valeur ne s'y
// trouve pas encore (ex. un secteur inventé plus tard par l'animateur), on
// retombe simplement sur le code brut plutôt que d'afficher la clé technique.
function catalogEnumLabel(pPrefix, pCode) {
	if (!pCode) return "";
	const key = `catalog.${pPrefix}.${pCode}`;
	const translated = window.GecoI18n.t(key);
	return translated === key ? pCode : translated;
}

// Champs de texte libre affichés au joueur (nom de carte, étiquette de
// visuel) : une table {code langue -> texte} stockée DANS le catalogue lui-
// même (pas dans les .po de l'application, voir CatalogSeeds côté serveur) -
// l'animateur les édite directement depuis la zoombox, dans toutes les
// langues actuellement installées. On affiche la langue active, puis le
// français en repli, puis la première valeur trouvée - jamais une clé vide.
function catalogTextValue(pValue) {
	if (!pValue || typeof pValue !== "object") return pValue || "";
	const activeLang = window.GecoI18n.getActiveLang ? window.GecoI18n.getActiveLang() : "fr";
	if (pValue[activeLang]) return pValue[activeLang];
	if (pValue.fr) return pValue.fr;
	const firstValue = Object.values(pValue).find((v) => v);
	return firstValue || "";
}

// Construit un input texte par langue installée pour un champ multilingue de
// catalogue (voir catalogTextValue ci-dessus) - utilisé dans la zoombox.
function catalogTextFieldsHtml(pFieldName, pValue) {
	const langs = window.GecoI18n.getSupportedLangs();
	const current = (pValue && typeof pValue === "object") ? pValue : {};
	return langs.map((l) => `
		<label class="field-label" style="margin-top:0.6rem;">${l.flag} ${escapeHtml(l.label)}</label>
		<input type="text" class="field-input catalogTextField" data-field="${pFieldName}" data-lang="${l.code}" value="${escapeHtml(current[l.code] || "")}">
	`).join("");
}

// Relit les champs construits par catalogTextFieldsHtml() pour reconstituer
// la table {code langue -> texte} à envoyer au serveur (voir Api.patchCatalogEntry).
function readCatalogTextFields(pFieldName) {
	const result = {};
	document.querySelectorAll(`.catalogTextField[data-field="${pFieldName}"]`).forEach((input) => {
		result[input.dataset.lang] = input.value;
	});
	return result;
}

// Vignette d'une entrée (carte/visuel/avatar) - un simple <img>, avec repli
// visuel (icône générique) si le fichier n'existe pas encore sur le disque :
// c'est le cas attendu tant que les vraies images n'ont pas été déposées (voir
// CatalogSeeds, catalogues de démonstration).
function catalogThumbHtml(pUrl, pClass) {
	if (!pUrl) return `<div class="${pClass || "catalog-row-thumb"}-fallback">🖼️</div>`;
	return `<img src="${escapeHtml(pUrl)}" class="${pClass || "catalog-row-thumb"}" `
		+ `onerror="this.outerHTML='<div class=&quot;${pClass || "catalog-row-thumb"}-fallback&quot;>🖼️</div>'">`;
}

// Étape 3, mode smartphone : groupes repliables (accordéon) par table - vu le
// volume réel (104 cartes/visuels, 76 avatars), tout afficher à plat rendait
// l'écran interminable. Regroupement par le champ le plus naturel de chaque
// catalogue (niveau pour cartes/visuels, genre pour avatars) ; conservé PAR
// onglet (changer d'onglet et revenir garde les groupes ouverts tels quels).
// "fonds" n'a que 4 entrées fixes : pas de regroupement, affichage à plat.
const mSettingsCatalogExpanded = { cartes: new Set(), visuels: new Set(), avatars: new Set(), fonds: new Set() };

// Clé de regroupement d'une entrée pour un type de catalogue donné, ou null
// si ce catalogue ne se regroupe pas (fonds).
function catalogGroupKey(pKind, pEntry) {
	if ((pKind === "cartes") || (pKind === "visuels")) return pEntry.niveau || "";
	if (pKind === "avatars") return pEntry.genre || "";
	return null;
}

// Libellé + ordre d'affichage des groupes pour un type de catalogue donné.
function catalogGroupOrder(pKind) {
	if ((pKind === "cartes") || (pKind === "visuels")) return ["faible", "moyenne", "forte", "tresforte"];
	if (pKind === "avatars") return ["homme", "femme", "neutre"];
	return [];
}

function catalogGroupLabel(pKind, pGroupKey) {
	if ((pKind === "cartes") || (pKind === "visuels")) return catalogEnumLabel("level", pGroupKey);
	if (pKind === "avatars") return catalogEnumLabel("avatar_genre", pGroupKey);
	return pGroupKey;
}

async function renderCatalogsPanel() {
	const t = window.GecoI18n.t;
	document.querySelectorAll(".settings-catalog-tab").forEach((btn) => {
		btn.classList.toggle("active", btn.dataset.catalogKind === mSettingsCatalogKind);
		btn.onclick = () => { mSettingsCatalogKind = btn.dataset.catalogKind; renderCatalogsPanel(); };
	});

	const container = el("settingsCatalogTable");
	container.textContent = t("settings.catalog_loading");

	const entries = await Api.getCatalog(mSettingsCatalogKind);
	// Le tableau "Cartes" affiche la vignette du visuel qui lui est assigné
	// (voir "visualId") : il faut donc aussi le catalogue "Visuels" pour
	// résoudre le nom de fichier correspondant.
	const visuals = (mSettingsCatalogKind === "cartes") ? await Api.getCatalog("visuels") : null;

	if (entries.length === 0) {
		container.innerHTML = `<p class="galilee-explainer">${escapeHtml(t("settings.catalog_empty"))}</p>`;
		return;
	}

	const expanded = mSettingsCatalogExpanded[mSettingsCatalogKind];

	if (mSettingsCatalogKind === "fonds") {
		// Pas de regroupement : 4 entrées fixes, affichage à plat comme avant.
		container.innerHTML = entries.map((entry) => renderCatalogRowHtml(mSettingsCatalogKind, entry, visuals)).join("");
	} else {
		const order = catalogGroupOrder(mSettingsCatalogKind);
		container.innerHTML = order
			.map((groupKey) => {
				const groupEntries = entries.filter((e) => catalogGroupKey(mSettingsCatalogKind, e) === groupKey);
				if (groupEntries.length === 0) return ""; // groupe vide (ex. "neutre" sans avatar) : pas affiché du tout
				const isOpen = expanded.has(groupKey);
				return `
				<div class="catalog-group">
					<button type="button" class="catalog-group-header" data-group="${escapeHtml(groupKey)}">
						<span class="catalog-group-chevron">${isOpen ? "▾" : "▸"}</span>
						<span class="catalog-group-title">${escapeHtml(catalogGroupLabel(mSettingsCatalogKind, groupKey))}</span>
						<span class="catalog-group-count">${groupEntries.length}</span>
					</button>
					<div class="catalog-group-body ${isOpen ? "" : "hidden"}">
						${groupEntries.map((entry) => renderCatalogRowHtml(mSettingsCatalogKind, entry, visuals)).join("")}
					</div>
				</div>`;
			})
			.join("");

		container.querySelectorAll(".catalog-group-header").forEach((header) => {
			header.addEventListener("click", () => {
				const key = header.dataset.group;
				if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
				renderCatalogsPanel();
			});
		});
	}

	container.querySelectorAll(".catalog-row").forEach((row) => {
		row.addEventListener("click", () => {
			const entry = entries.find((e) => e.id === row.dataset.id);
			openCatalogZoombox(mSettingsCatalogKind, entry, visuals);
		});
	});
}

function renderCatalogRowHtml(pKind, pEntry, pVisuals) {
	const t = window.GecoI18n.t;
	if (pKind === "cartes") {
		const visual = pVisuals ? pVisuals.find((v) => v.id === pEntry.visualId) : null;
		const thumbUrl = visual ? `/cartes/${visual.filename}` : null;
		const title = catalogTextValue(pEntry.nom) || pEntry.id;
		const meta = [catalogEnumLabel("level", pEntry.niveau), catalogEnumLabel("sector", pEntry.secteur)]
			.filter(Boolean).join(" · ");
		return `
		<button type="button" class="catalog-row" data-id="${escapeHtml(pEntry.id)}">
			${catalogThumbHtml(thumbUrl)}
			<span class="catalog-row-main">
				<span class="catalog-row-title">${escapeHtml(title)}</span>
				<span class="catalog-row-meta">${escapeHtml(meta)}</span>
			</span>
		</button>`;
	}
	if (pKind === "visuels") {
		const title = catalogTextValue(pEntry.etiquette) || pEntry.filename;
		const meta = [catalogEnumLabel("level", pEntry.niveau), pEntry.filename].filter(Boolean).join(" · ");
		return `
		<button type="button" class="catalog-row" data-id="${escapeHtml(pEntry.id)}">
			${catalogThumbHtml(`/cartes/${pEntry.filename}`)}
			<span class="catalog-row-main">
				<span class="catalog-row-title">${escapeHtml(title)}</span>
				<span class="catalog-row-meta">${escapeHtml(meta)}</span>
			</span>
		</button>`;
	}
	if (pKind === "fonds") {
		return `
		<button type="button" class="catalog-row" data-id="${escapeHtml(pEntry.id)}">
			${catalogThumbHtml(`/cartes/${pEntry.filename}`)}
			<span class="catalog-row-main">
				<span class="catalog-row-title">${escapeHtml(catalogEnumLabel("level", pEntry.niveau))}</span>
				<span class="catalog-row-meta">${escapeHtml(pEntry.filename)}</span>
			</span>
		</button>`;
	}
	// pKind === "avatars"
	const meta = [catalogEnumLabel("avatar_genre", pEntry.genre), catalogEnumLabel("avatar_age", pEntry.ageCategory)]
		.filter(Boolean).join(" · ");
	return `
	<button type="button" class="catalog-row" data-id="${escapeHtml(pEntry.id)}">
		${catalogThumbHtml(`/avatars/${pEntry.filename}`)}
		<span class="catalog-row-main">
			<span class="catalog-row-title">${escapeHtml(pEntry.id)}</span>
			<span class="catalog-row-meta">${escapeHtml(meta)}</span>
		</span>
	</button>`;
}

// Zoombox (agrandissement + édition des métadonnées, jamais l'image) - voir
// §5.3 du cahier des charges. Réutilise openDialog(), comme toutes les autres
// éditions de l'écran Paramètres (langue, plugins...).
function openCatalogZoombox(pKind, pEntry, pVisuals) {
	const t = window.GecoI18n.t;
	let previewUrl = null;
	let bodyHtml = "";

	if (pKind === "cartes") {
		const visual = pVisuals ? pVisuals.find((v) => v.id === pEntry.visualId) : null;
		previewUrl = visual ? `/cartes/${visual.filename}` : null;
		const levelOptions = ["faible", "moyenne", "forte", "tresforte"]
			.map((lvl) => `<option value="${lvl}" ${pEntry.niveau === lvl ? "selected" : ""}>${escapeHtml(catalogEnumLabel("level", lvl))}</option>`).join("");
		const visualOptions = [`<option value="">${escapeHtml(t("settings.catalog_no_visual"))}</option>`]
			.concat((pVisuals || []).map((v) => `<option value="${escapeHtml(v.id)}" ${pEntry.visualId === v.id ? "selected" : ""}>${escapeHtml(catalogTextValue(v.etiquette) || v.filename)}</option>`))
			.join("");
		bodyHtml = `
			<label class="field-label">${escapeHtml(t("settings.catalog_field_level"))}</label>
			<select id="catalogFieldNiveau" class="field-input">${levelOptions}</select>
			<label class="field-label" style="margin-top:0.6rem;">${escapeHtml(t("settings.catalog_field_sector"))}</label>
			<input type="text" id="catalogFieldSecteur" class="field-input" value="${escapeHtml(pEntry.secteur || "")}">
			<label class="field-label" style="margin-top:0.6rem;">${escapeHtml(t("settings.catalog_field_visual"))}</label>
			<select id="catalogFieldVisualId" class="field-input">${visualOptions}</select>
			<p class="galilee-explainer" style="margin-top:1rem;">${escapeHtml(t("settings.catalog_field_name_intro"))}</p>
			${catalogTextFieldsHtml("nom", pEntry.nom)}
		`;
	} else if (pKind === "visuels") {
		previewUrl = `/cartes/${pEntry.filename}`;
		const levelOptions = ["faible", "moyenne", "forte", "tresforte"]
			.map((lvl) => `<option value="${lvl}" ${pEntry.niveau === lvl ? "selected" : ""}>${escapeHtml(catalogEnumLabel("level", lvl))}</option>`).join("");
		bodyHtml = `
			<p class="galilee-explainer">${escapeHtml(t("settings.catalog_field_filename_label"))} : <strong>${escapeHtml(pEntry.filename)}</strong></p>
			<label class="field-label">${escapeHtml(t("settings.catalog_field_level"))}</label>
			<select id="catalogFieldNiveau" class="field-input">${levelOptions}</select>
			<p class="galilee-explainer" style="margin-top:1rem;">${escapeHtml(t("settings.catalog_field_label_intro"))}</p>
			${catalogTextFieldsHtml("etiquette", pEntry.etiquette)}
		`;
	} else if (pKind === "fonds") {
		// Un fond de carte est structurellement lié à son niveau (id = niveau,
		// voir CatalogSeeds.seedBackgrounds côté serveur) : rien à réassigner
		// ni à renommer ici, uniquement un agrandissement pour vérifier que le
		// bon fichier a bien été déposé au bon endroit.
		previewUrl = `/cartes/${pEntry.filename}`;
		bodyHtml = `
			<p class="galilee-explainer">${escapeHtml(t("settings.catalog_field_level"))} : <strong>${escapeHtml(catalogEnumLabel("level", pEntry.niveau))}</strong></p>
			<p class="galilee-explainer">${escapeHtml(t("settings.catalog_field_filename_label"))} : <strong>${escapeHtml(pEntry.filename)}</strong></p>
			<p class="galilee-explainer">${escapeHtml(t("settings.catalog_background_readonly"))}</p>
		`;
	} else {
		// avatars
		previewUrl = `/avatars/${pEntry.filename}`;
		const genreOptions = ["homme", "femme", "neutre"]
			.map((g) => `<option value="${g}" ${pEntry.genre === g ? "selected" : ""}>${escapeHtml(catalogEnumLabel("avatar_genre", g))}</option>`).join("");
		const ageOptions = ["enfant", "adulte", "senior"]
			.map((a) => `<option value="${a}" ${pEntry.ageCategory === a ? "selected" : ""}>${escapeHtml(catalogEnumLabel("avatar_age", a))}</option>`).join("");
		bodyHtml = `
			<p class="galilee-explainer">${escapeHtml(t("settings.catalog_field_filename_label"))} : <strong>${escapeHtml(pEntry.filename)}</strong></p>
			<label class="field-label">${escapeHtml(t("settings.catalog_field_genre"))}</label>
			<select id="catalogFieldGenre" class="field-input">${genreOptions}</select>
			<label class="field-label" style="margin-top:0.6rem;">${escapeHtml(t("settings.catalog_field_age"))}</label>
			<select id="catalogFieldAge" class="field-input">${ageOptions}</select>
		`;
	}

	const previewHtml = `<div class="catalog-zoombox-preview">${catalogThumbHtml(previewUrl, "catalog-row-thumb")}</div>`;
	openDialog(t("settings.catalog_zoombox_title"), previewHtml + bodyHtml, async () => {
		if (pKind === "fonds") return; // rien à éditer, la zoombox ne sert qu'à l'agrandissement
		let fields;
		if (pKind === "cartes") {
			fields = {
				niveau: el("catalogFieldNiveau").value,
				secteur: el("catalogFieldSecteur").value,
				visualId: el("catalogFieldVisualId").value || null,
				nom: readCatalogTextFields("nom"),
			};
		} else if (pKind === "visuels") {
			fields = { niveau: el("catalogFieldNiveau").value, etiquette: readCatalogTextFields("etiquette") };
		} else {
			fields = { genre: el("catalogFieldGenre").value, ageCategory: el("catalogFieldAge").value };
		}
		await Api.patchCatalogEntry(pKind, pEntry.id, fields);
		renderCatalogsPanel();
	});
}



// Construit une carte de partie, réutilisée par l'écran "Nouvelle partie" (5
// dernières) et l'écran "Parties récentes" (toutes, avec suppression).
function buildGameCard(g, withDelete) {
	const card = document.createElement("div");
	card.className = "game-card";
	const t = window.GecoI18n.t;
	// Remonté par un utilisateur (capture d'écran à l'appui) : même oubli que
	// PLUGIN_ID_TO_MONEY_SYSTEM ci-dessus - ce badge ne connaissait que deux
	// systèmes et aurait affiché "Monnaie libre" pour une partie en troc.
	const badgeClass = g.moneySystem === 1 ? "badge-debt" : (g.moneySystem === 2 ? "badge-troc" : "badge-libre");
	const badgeLabel = g.moneySystem === 1 ? t("money.debt") : (g.moneySystem === 2 ? t("money.troc") : t("money.libre"));
	card.innerHTML = `
		${withDelete ? `<button type="button" class="game-card-delete" title="${escapeHtml(t("games.delete_btn_title"))}">✕</button>` : ""}
		<h4>${escapeHtml(g.description || t("games.untitled", { id: g.id }))}</h4>
		<div class="meta">${escapeHtml(g.location || "")} · ${t("games.turn_meta", { turn: g.turnNumber, total: g.nbTurnsPlanned })}</div>
		<span class="badge ${badgeClass}">${badgeLabel}</span>`;
	card.onclick = () => renderGameDetail(g.id);

	if (withDelete) {
		const delBtn = card.querySelector(".game-card-delete");
		delBtn.onclick = (evt) => {
			// Empêche le clic de "remonter" jusqu'à la carte (qui ouvrirait la partie).
			evt.stopPropagation();
			confirmDeleteGame(g);
		};
	}
	return card;
}

function confirmDeleteGame(g) {
	const t = window.GecoI18n.t;
	openDialog(t("games.delete_confirm_title"), `
		<p>${t("games.delete_confirm_body", { name: escapeHtml(g.description || t("games.untitled", { id: g.id })) })}</p>
	`, async () => {
		await Api.deleteGame(g.id);
		// Rafraîchit la vue actuellement affichée (l'une des deux liste les parties).
		if (!el("view-all-games").classList.contains("hidden")) {
			renderAllGames();
		} else {
			renderGamesList();
		}
	});
	// Le bouton "Valider" par défaut du dialogue générique convient ici, mais son
	// libellé "Valider" est trompeur pour une suppression - on le personnalise.
	el("dlgOk").textContent = t("games.delete_confirm_btn");
}

// Édition d'un événement existant (principal/intérêt/date) : réservé aux corrections
// de saisie en cours de partie (typo, oubli...) - recalcule intégralement l'état de
// la partie côté serveur, comme le faisait le menu "Recalcul" de l'app originale.
function openEditEventDialog(e) {
	const t = window.GecoI18n.t;
	const localDatetime = new Date(e.timestamp - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
	// Remonté par l'utilisateur (02/09/2026) : "en monnaie libre il n'y a ni
	// principal ni intérêt. Il faut les retirer... il faut ajouter la
	// possibilité de modifier le nom" - le formulaire générique proposait
	// systématiquement principal/intérêt, y compris pour un événement JOIN en
	// monnaie libre où ces deux notions n'ont aucun sens, et ne permettait
	// jamais de corriger le prénom saisi à l'inscription (une simple faute de
	// frappe restait bloquée). isJoinEvent : seul ce type d'événement porte un
	// prénom modifiable - les autres (crédit, remboursement...) n'en ont pas.
	const isJoinEvent = e.type === "JOIN";
	const isLibre = state.currentGame && (state.currentGame.moneySystem === 0); // Game.MONEY_LIBRE
	const showPrincipalInterest = !(isJoinEvent && isLibre);
	openDialog(t("game.edit_event_title", { type: eventTypeLabel(e.type) }) + (e.playerName ? " — " + e.playerName : ""), `
		${isJoinEvent ? `
		<label>${t("game.field_player_name")}</label>
		<input id="fEditPlayerName" type="text" value="${escapeHtml(e.playerName || "")}">
		` : ""}
		${showPrincipalInterest ? `
		<label>${t("game.field_principal")}</label>
		<input id="fEditPrincipal" type="number" value="${e.principal}">
		<label>${t("game.field_interest")}</label>
		<input id="fEditInterest" type="number" value="${e.interest}">
		` : ""}
		<label>${t("game.edit_event_datetime_label")}</label>
		<input id="fEditTstamp" type="datetime-local" value="${localDatetime}">
		<p style="font-size:0.78rem;color:var(--text-dim);margin-top:0.5rem">
			⚠️ ${t("game.edit_event_warning")}</p>
	`, async () => {
		const tstampInput = el("fEditTstamp").value;
		await Api.editEvent(state.currentGameId, e.id, {
			principal: showPrincipalInterest ? parseInt(el("fEditPrincipal").value || "0", 10) : e.principal,
			interest: showPrincipalInterest ? parseInt(el("fEditInterest").value || "0", 10) : e.interest,
			tstamp: tstampInput ? new Date(tstampInput).toISOString() : null,
			name: isJoinEvent ? el("fEditPlayerName").value.trim() : null,
		});
		renderGameDetail(state.currentGameId);
	});
}

function confirmDeleteEvent(e) {
	const t = window.GecoI18n.t;
	openDialog(t("game.delete_event_title"), `
		<p>${t("game.delete_event_body")}</p>
	`, async () => {
		await Api.deleteEvent(state.currentGameId, e.id);
		renderGameDetail(state.currentGameId);
	});
	el("dlgOk").textContent = t("games.delete_confirm_btn");
}

// ---------- Formulaires d'événement (généraux + par joueur) ----------
// Remonté par un utilisateur : les actions générales de la partie (pas liées à un
// joueur précis) doivent être directement accessibles sur la page, chacune avec son
// propre petit formulaire adapté - plutôt qu'un unique formulaire générique listant
// tous les types d'événements mélangés.
//
// playerMode : "none" (aucun joueur, ex. investissement banque) | "required"
// (sélection obligatoire dans une liste déroulante, ex. un joueur quitte la partie).
function openGeneralEventForm(title, eventType, playerMode) {
	const game = state.currentGame;
	const t = window.GecoI18n.t;
	const playerFieldHtml = playerMode === "required" ? `
		<label>${t("game.field_player_concerned")}</label>
		<select id="fEvtPlayer">
			${sortByName(game.players).map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}
		</select>` : "";

	openDialog(title, `
		${playerFieldHtml}
		<label>${t("game.field_principal")}</label>
		<input id="fEvtPrincipal" type="number" value="0">
		<label>${t("game.field_interest")}</label>
		<input id="fEvtInterest" type="number" value="0">
	`, async () => {
		const playerId = playerMode === "required" ? parseInt(el("fEvtPlayer").value, 10) : null;
		await Api.recordEvent(state.currentGameId, {
			type: eventType,
			playerId,
			principal: parseInt(el("fEvtPrincipal").value || "0", 10),
			interest: parseInt(el("fEvtInterest").value || "0", 10),
		});
		renderGameDetail(state.currentGameId);
	});
}

// "Investissement banque" et "Bilan final banque" ont un comportement particulier,
// retrouvé en lisant le code source du programme original (HelperUI.java + Event.java
// sur https://gitlab.com/jytou/geconomicus_helper) : contrairement aux autres
// événements, le montant saisi par l'animateur est stocké dans le champ "intérêt" de
// l'événement (le principal reste toujours à 0), car cette somme provient des
// intérêts déjà gagnés par la banque (pas d'une nouvelle création de monnaie-dette).
// Le formulaire original propose aussi les cartes saisies (faibles/moyennes/fortes),
// absentes de notre ancien formulaire générique - ce qui faisait que le montant saisi
// n'était, en pratique, jamais correctement enregistré. Corrigé ici.
function openBankForm(title, eventType, amountLabel) {
	const t = window.GecoI18n.t;
	openDialog(title, `
		<label>${amountLabel}</label>
		<input id="fBankAmount" type="number" value="0">
		<label>${t("game.field_weak_cards")}</label>
		<input id="fBankWeakCards" type="number" value="0">
		<label>${t("game.field_medium_cards")}</label>
		<input id="fBankMediumCards" type="number" value="0">
		<label>${t("game.field_strong_cards")}</label>
		<input id="fBankStrongCards" type="number" value="0">
	`, async () => {
		await Api.recordEvent(state.currentGameId, {
			type: eventType,
			playerId: null,
			principal: 0,
			interest: parseInt(el("fBankAmount").value || "0", 10),
			weakCards: parseInt(el("fBankWeakCards").value || "0", 10),
			mediumCards: parseInt(el("fBankMediumCards").value || "0", 10),
			strongCards: parseInt(el("fBankStrongCards").value || "0", 10),
		});
		renderGameDetail(state.currentGameId);
	});
}

// "Un joueur quitte la partie" (monnaie dette), précisé par un utilisateur : le
// joueur commence par rembourser la banque s'il a un crédit en cours, PUIS
// l'animateur fait l'inventaire de ce qu'il lui reste (monnaie + cartes par
// valeur) avant qu'il ne quitte réellement. Deux étapes chaînées plutôt qu'un
// simple formulaire générique.
// Remonté par un utilisateur : contrairement aux autres actions générales, un
// échange de troc se fait typiquement EN PLEIN TOUR (voir son câblage sur
// btnTrocTrade, jamais masqué en cours de tour) - c'est le cœur du jeu, pas une
// étape de l'entre-deux-tours. Couvre les deux natures d'échange définies avec
// l'utilisateur (voir docs/10-etape-plugins-troc.md, règles 3 et 4) : bien-
// contre-bien (librement négocié, sans limite de temps) et bien-contre-service
// (seul le fournisseur dépense du temps de vie, jamais le bénéficiaire).
// Remonté par un utilisateur : contrairement aux autres actions générales, un
// échange de troc se fait typiquement EN PLEIN TOUR (voir son câblage sur
// btnTrocTrade, jamais masqué en cours de tour) - c'est le cœur du jeu, pas une
// étape de l'entre-deux-tours. Retour utilisateur : uniquement des
// transactions d'échange bien-contre-bien - jamais de don sans contrepartie,
// jamais de monnaie ni de jeton d'aucune sorte (les échanges de service et le
// temps de vie ont été retirés après un premier essai).
function openTrocTradeDialog() {
	const game = state.currentGame;
	const t = window.GecoI18n.t;
	const activePlayers = sortByName(game.players.filter((p) => p.active));
	if (activePlayers.length < 2) {
		alert(t("game.troc_trade_need_two_players"));
		return;
	}

	// Détail par niveau des DEUX côtés (voir Event.java/Player.java, repris le
	// 28/08/2026) : nécessaire pour que le suivi en direct des biens par
	// niveau (weakGoods/mediumGoods/strongGoods) reste exact - sans ce
	// détail, seul le TOTAL (goodsCount) était juste, le détail par niveau
	// (dont dépend maintenant le calcul de richesse, voir
	// StatsService.computeGain) restait figé sur la dotation de départ tant
	// qu'aucun échange ne le mettait à jour.
	openDialog(t("game.action_troc_trade"), `
		<label>${t("game.troc_initiator_label")}</label>
		<select id="trocPlayerA">
			${activePlayers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}
		</select>
		<label>${t("game.troc_counterparty_label")}</label>
		<select id="trocPlayerB">
			${activePlayers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}
		</select>
		<p style="font-weight:600;margin:0.6rem 0 0.2rem;">${t("game.troc_initiator_label")}</p>
		<div class="field-row">
			<div><label>${t("game.field_weak_cards")}</label><input id="trocAWeak" type="number" value="0" min="0"></div>
			<div><label>${t("game.field_medium_cards")}</label><input id="trocAMedium" type="number" value="0" min="0"></div>
			<div><label>${t("game.field_strong_cards")}</label><input id="trocAStrong" type="number" value="0" min="0"></div>
		</div>
		<p style="font-weight:600;margin:0.6rem 0 0.2rem;">${t("game.troc_counterparty_label")}</p>
		<div class="field-row">
			<div><label>${t("game.field_weak_cards")}</label><input id="trocBWeak" type="number" value="0" min="0"></div>
			<div><label>${t("game.field_medium_cards")}</label><input id="trocBMedium" type="number" value="0" min="0"></div>
			<div><label>${t("game.field_strong_cards")}</label><input id="trocBStrong" type="number" value="0" min="0"></div>
		</div>
		<p id="trocValidationError" style="color:var(--danger);font-size:0.8rem;display:none;margin-top:0.4rem;"></p>
	`, async () => {
		const playerAId = parseInt(el("trocPlayerA").value, 10);
		const playerBId = parseInt(el("trocPlayerB").value, 10);
		if (playerAId === playerBId) {
			alert(t("game.troc_same_player_error"));
			throw new Error("validation"); // empêche openDialog de fermer la boîte de dialogue
		}
		const aWeak = parseInt(el("trocAWeak").value || "0", 10);
		const aMedium = parseInt(el("trocAMedium").value || "0", 10);
		const aStrong = parseInt(el("trocAStrong").value || "0", 10);
		const bWeak = parseInt(el("trocBWeak").value || "0", 10);
		const bMedium = parseInt(el("trocBMedium").value || "0", 10);
		const bStrong = parseInt(el("trocBStrong").value || "0", 10);
		const goodsFromA = aWeak + aMedium + aStrong;
		const goodsFromB = bWeak + bMedium + bStrong;
		// Remonté par un utilisateur : uniquement des transactions d'échange -
		// jamais de don sans contrepartie. Les deux joueurs doivent donner
		// quelque chose.
		if ((goodsFromA <= 0) || (goodsFromB <= 0)) {
			const msgEl = el("trocValidationError");
			msgEl.textContent = t("game.troc_one_sided_error");
			msgEl.style.display = "block";
			throw new Error("validation");
		}
		await Api.recordEvent(state.currentGameId, {
			type: "G", playerId: playerAId, counterpartyPlayerId: playerBId,
			goodsFromPlayer: goodsFromA, goodsFromCounterparty: goodsFromB,
			weakCards: aWeak, mediumCards: aMedium, strongCards: aStrong,
			weakGoodsFromCounterparty: bWeak, mediumGoodsFromCounterparty: bMedium, strongGoodsFromCounterparty: bStrong,
		});
		renderGameDetail(state.currentGameId);
	});
}

function openPlayerQuitDialog() {
	const game = state.currentGame;
	const dlg = el("dlg");
	const t = window.GecoI18n.t;

	function renderPlayerSelect() {
		const activePlayers = sortByName(game.players.filter((p) => p.active));
		openDialog(t("game.action_player_quit"), `
			<label>${t("game.quit_player_label")}</label>
			<select id="fQuitPlayer">
				${activePlayers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}
			</select>
		`, async () => {
			const playerId = parseInt(el("fQuitPlayer").value, 10);
			const player = activePlayers.find((p) => p.id === playerId);
			// "await" indispensable depuis que renderInventory() est devenue
			// asynchrone (préremplissage dette+smartphone, 11/10/2026) : SANS lui,
			// ce onSubmit() (lui-même déjà "await"-é par le gestionnaire générique
			// d'openDialog(), voir mySeq/dlgOpenSeq) renverrait la main AVANT que
			// renderInventory() ait eu le temps d'ouvrir sa propre boîte (son
			// premier "await" interne, computeCannotPayPrefill, n'a pas encore
			// posé la nouvelle génération sur dlgOpenSeq) - reproduirait exactement
			// le même bug de fermeture prématurée que le correctif mySeq vient de
			// résoudre, pour la toute nouvelle raison qui vient d'être introduite.
			if (player.curDebt > 0) renderDebtSettlement(player); else await renderInventory(player);
		});
	}

	function renderDebtSettlement(player) {
		openDialog(t("game.quit_debt_title", { name: escapeHtml(player.name) }), `
			<p>${t("game.quit_debt_body", { name: escapeHtml(player.name), debt: player.curDebt, interest: player.curInterest })}</p>
			<div style="display:flex;gap:0.6rem;">
				<button type="button" class="btn btn-small" id="fQuitRepay">${t("game.quit_repay_btn")}</button>
				<button type="button" class="btn btn-small" id="fQuitCannotPay">${t("event.type.CANNOT_PAY")}</button>
			</div>
		`, async () => {});
		el("dlgOk").classList.add("hidden"); // deux actions dédiées ci-dessus, pas de "Valider" générique
		el("fQuitRepay").onclick = async () => {
			await Api.recordEvent(state.currentGameId, {
				type: "R", playerId: player.id, principal: player.curDebt, interest: player.curInterest,
			});
			state.currentGame = await Api.getGame(state.currentGameId);
			await renderInventory(state.currentGame.players.find((p) => p.id === player.id));
		};
		el("fQuitCannotPay").onclick = () => {
			dlg.close();
			// Réutilise le même formulaire de saisie automatique qu'ailleurs dans
			// l'app - pas de logique dupliquée. L'animateur peut recliquer sur
			// "Un joueur quitte la partie" ensuite pour finaliser l'inventaire de
			// départ une fois la saisie faite. "Annuler" revient à cette étape.
			openPlayerEventDialog(player, { allowedTypes: ["C"], onCancel: () => renderDebtSettlement(player) });
		};
	}

	// Remonté par un utilisateur : cette boîte de dialogue est atteignable
	// depuis n'importe quel système (le test ci-dessus sur curDebt ne
	// déclenche naturellement jamais pour la monnaie libre/le troc, qui n'ont
	// pas de dette - mais la suite du parcours reste la même) - elle affichait
	// pourtant toujours le même formulaire "dette" (monnaie + cartes), jamais
	// adapté. Corrigé pour suivre les mêmes règles que les autres étapes de
	// l'assistant (renderStepAllPlayersMoney / renderEndGameInventory).
	const isDebt = game.moneySystem === 1;
	const isTroc = game.moneySystem === 2;

	async function renderInventory(player) {
		if (isTroc) {
			openDialog(t("game.quit_inventory_title", { name: escapeHtml(player.name) }), `
				<p>${t("game.quit_inventory_body", { name: escapeHtml(player.name) })}</p>
				<label>${t("game.field_weak_cards")}</label>
				<input id="fQuitWeak" type="number" value="0" min="0">
				<label>${t("game.field_medium_cards")}</label>
				<input id="fQuitMedium" type="number" value="0" min="0">
				<label>${t("game.field_strong_cards")}</label>
				<input id="fQuitStrong" type="number" value="0" min="0">
			`, async () => {
				const weak = parseInt(el("fQuitWeak").value || "0", 10);
				const medium = parseInt(el("fQuitMedium").value || "0", 10);
				const strong = parseInt(el("fQuitStrong").value || "0", 10);
				await Api.recordEvent(state.currentGameId, {
					type: "Q", playerId: player.id, goodsFromPlayer: weak + medium + strong,
				});
				renderGameDetail(state.currentGameId);
			});
			return;
		}
	// Dette : un seul champ "Monnaie restante" - contrairement aux cartes
	// valeurs (trois niveaux dans les deux systèmes), la monnaie dette n'a
	// jamais eu qu'un seul type de jeton. Vérifié dans le code de l'app Swing
	// d'origine (StatsFrame.addFromEvent) après une tentative erronée
	// d'alignement sur un tableur transmis qui ne reflétait pas fidèlement les
	// règles réelles - voir StatsService.computeGain pour l'historique complet.
	if (isDebt) {
		// BUG TROUVÉ ET CORRIGÉ (11/10/2026, seconde relecture indépendante,
		// scénario explicitement demandé par l'utilisateur final : "vérifie que
		// les comptages de cartes et des jetons sont bons même lorsqu'un joueur
		// quitte la partie") : ces 4 champs ("Monnaie restante" + 3 cartes)
		// restaient figés à 0 par défaut, JAMAIS préremplis depuis le VRAI
		// solde/inventaire smartphone du joueur - contrairement à la boîte
		// "Ne peut pas payer" (voir computeCannotPayPrefill, même source de
		// données, déjà utilisée pour ce cas précis depuis le 18/09/2026).
		// Risque concret en dette+smartphone : si l'animateur valide sans
		// connaître/vérifier le VRAI solde du joueur sur son téléphone (rien
		// dans le tableau de bord n'affiche son jetonWeak ligne par ligne, lui
		// seul le voit), "principal" envoyé au serveur vaut 0 alors que son
		// jetonWeak réel peut être largement positif. Or Event.applyEvent()
		// remet INCONDITIONNELLEMENT jetonWeak à 0 pour un vrai QUIT (voir le
		// commentaire du 10/10/2026 un peu plus bas dans ce fichier côté moteur,
		// Event.java) - mais ne réduit la masse monétaire globale QUE du
		// "principal" déclaré ici. Un "principal" sous-déclaré par erreur crée
		// donc une masse monétaire FANTÔME (trop élevée par rapport à ce que les
		// joueurs actifs possèdent réellement) - l'inverse exact du déficit déjà
		// documenté pour le bouton rapide "Rembourser le crédit" (voir le
		// commentaire du 10/10/2026 sur REIMB_CREDIT/BANKRUPT/PRISON/CANNOT_PAY
		// un peu plus haut). Reproduit et vérifié en conditions réelles
		// (Playwright, partie réelle) : masse monétaire globale ET jetonWeak de
		// l'ex-joueur strictement cohérents (0 partout) une fois ce préremplissage
		// en place, APRÈS avoir aussi corrigé le bug de fermeture prématurée de
		// la boîte de dialogue elle-même (voir le commentaire de mySeq/
		// dlgOpenSeq dans openDialog()) qui empêchait jusqu'ici d'atteindre cette
		// étape pour un joueur sans dette en cours. Repli à 0 inchangé pour la
		// dette CLASSIQUE (computeCannotPayPrefill renvoie null quand
		// !hasStartingAllocation) - comportement historique préservé.
		const prefill = await computeCannotPayPrefill(player);
		const pfMoney = prefill ? prefill.money : 0;
		const pfWeak = prefill ? prefill.weak : 0;
		const pfMedium = prefill ? prefill.medium : 0;
		const pfStrong = prefill ? prefill.strong : 0;
		openDialog(t("game.quit_inventory_title", { name: escapeHtml(player.name) }), `
			<p>${t("game.quit_inventory_body", { name: escapeHtml(player.name) })}</p>
			<label>${t("game.field_remaining_money")}</label>
			<input id="fQuitMoney" type="number" value="${pfMoney}">
			<label>${t("game.field_weak_cards")}</label>
			<input id="fQuitWeak" type="number" value="${pfWeak}">
			<label>${t("game.field_medium_cards")}</label>
			<input id="fQuitMedium" type="number" value="${pfMedium}">
			<label>${t("game.field_strong_cards")}</label>
			<input id="fQuitStrong" type="number" value="${pfStrong}">
		`, async () => {
			await Api.recordEvent(state.currentGameId, {
				type: "Q", playerId: player.id,
				principal: parseInt(el("fQuitMoney").value || "0", 10), interest: 0,
				weakCards: parseInt(el("fQuitWeak").value || "0", 10),
				mediumCards: parseInt(el("fQuitMedium").value || "0", 10),
				strongCards: parseInt(el("fQuitStrong").value || "0", 10),
			});
			renderGameDetail(state.currentGameId);
		});
		return;
	}
	// Monnaie libre : jetons ET cartes valeurs séparément - ça, en revanche,
	// correspond bien aux règles réelles (voir StatsService.computeGain,
	// branche libre inchangée). Remonté par l'utilisateur (08/09/2026) :
	// "il n'y a que des jetons de valeur faible que l'on appellera
	// simplement jetons" - un seul champ de jetons désormais, les cartes
	// (par niveau) restent inchangées, un système distinct.
	openDialog(t("game.quit_inventory_title", { name: escapeHtml(player.name) }), `
		<p>${t("game.quit_inventory_body", { name: escapeHtml(player.name) })}</p>
		<p class="cannot-pay-inventory-title">${t("wiz.death_du_tokens_subtitle")}</p>
		<label>${t("wiz.field_tokens_simple")}</label>
		<input id="fQuitCoinWeak" type="number" value="0" min="0">
		<p class="cannot-pay-inventory-title" style="margin-top:0.6rem;">${t("wiz.death_du_cards_subtitle")}</p>
		<label>${t("game.field_weak_cards")}</label>
		<input id="fQuitWeak" type="number" value="0" min="0">
		<label>${t("game.field_medium_cards")}</label>
		<input id="fQuitMedium" type="number" value="0" min="0">
		<label>${t("game.field_strong_cards")}</label>
		<input id="fQuitStrong" type="number" value="0" min="0">
	`, async () => {
		await Api.recordEvent(state.currentGameId, {
			type: "Q", playerId: player.id,
			weakCoins: parseInt(el("fQuitCoinWeak").value || "0", 10),
			mediumCoins: 0,
			strongCoins: 0,
			weakCards: parseInt(el("fQuitWeak").value || "0", 10),
			mediumCards: parseInt(el("fQuitMedium").value || "0", 10),
			strongCards: parseInt(el("fQuitStrong").value || "0", 10),
		});
		renderGameDetail(state.currentGameId);
	});
}

	renderPlayerSelect();
}

// Formulaire d'événement propre à UN joueur précis (3e icône de sa ligne) : le
// joueur est déjà déterminé (pas de sélecteur), et seuls les types d'événements
// pertinents pour un joueur individuel sont proposés (voir PLAYER_EVENT_TYPES).

// Algorithme de saisie automatique ("Ne peut pas payer"), précisé par un
// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", pages 4-5) :
// nouvel algorithme de saisie, remplace l'ordre glouton fort->moyen->faible
// d'origine. Étant donné ce que le joueur possède (jetons + cartes faibles/
// moyennes/fortes, valeurs 1/2/4) et le montant visé par la banque :
//   1. saisir d'abord TOUS les jetons (monnaie) du joueur - inchangé ;
//   2. puis compléter via les cartes de façon OPTIMALE : une combinaison qui
//      atteint EXACTEMENT le reste si c'est possible, sinon la combinaison la
//      plus proche qui le DÉPASSE au minimum (jamais en dessous) - recherche
//      exhaustive sur les comptes de cartes fortes/moyennes (petits nombres
//      par joueur), le nombre de faibles nécessaire s'en déduisant
//      directement plutôt que d'être lui aussi énuméré.
// HYPOTHÈSE documentée (le barème de ce point n'a pas été précisé dans le
// PDF) : à overshoot égal entre plusieurs combinaisons, on préfère celle qui
// saisit le MOINS de cartes au total (plus simple à exécuter physiquement/
// moins de cartes à retirer au joueur) - n'affecte jamais le résultat
// recherché (reste couvert au mieux), seulement lequel de plusieurs optima
// équivalents est choisi quand il y en a plusieurs.
// Niveau "tresforte" : toujours fusionné avec "forte" dans holdings.strongCards
// (même choix que l'ancien algorithme et que computeCannotPayPrefill, qui
// alimente holdings depuis l'inventaire réel du joueur) - une carte tresforte
// vaut donc ici 4, comme une forte, jamais 8. Limite préexistante, non
// réintroduite par ce correctif : aucune partie réelle observée jusqu'ici
// n'active ce niveau en dette+smartphone (voir plugins/dette/manifest.json).
function bestCardCombinationForRemaining(holdings, remaining) {
	if (remaining <= 0) return { strong: 0, medium: 0, weak: 0 };
	let best = null;
	for (let s = 0; s <= holdings.strongCards; s++) {
		const afterStrong = remaining - (4 * s);
		for (let m = 0; m <= holdings.mediumCards; m++) {
			const afterMedium = afterStrong - (2 * m);
			// Nombre minimal de cartes faibles pour atteindre/dépasser la cible avec
			// ce choix de (s, m) - jamais plus que ce que le joueur possède.
			const w = Math.max(0, Math.min(holdings.weakCards, afterMedium));
			const value = (4 * s) + (2 * m) + w;
			const totalCards = s + m + w;
			const candidate = { strong: s, medium: m, weak: w, value, totalCards };
			if (!best) { best = candidate; continue; }
			const bestReaches = best.value >= remaining;
			const candReaches = candidate.value >= remaining;
			if (candReaches && !bestReaches) { best = candidate; continue; }
			if (!candReaches && bestReaches) continue;
			if (candReaches && bestReaches) {
				// Les deux atteignent la cible : on préfère le plus petit dépassement
				// (0 = exact), puis, à égalité, le moins de cartes au total.
				if (candidate.value < best.value
					|| ((candidate.value === best.value) && (candidate.totalCards < best.totalCards)))
					best = candidate;
			} else {
				// Ni l'un ni l'autre n'atteint la cible (le joueur n'a tout simplement
				// pas assez de cartes) : on se rapproche le plus possible PAR LE HAUT
				// de ce qui est atteignable, donc on préfère la plus grande valeur
				// récupérée (jamais moins que ce que le joueur peut réellement donner).
				if (candidate.value > best.value) best = candidate;
			}
		}
	}
	return best;
}

function computeAutoSeizure(holdings, targetAmount) {
	let remaining = targetAmount;
	const seizedCoins = Math.max(0, Math.min(remaining, holdings.money));
	remaining -= seizedCoins;

	const combo = bestCardCombinationForRemaining(holdings, remaining);
	const seizedStrong = combo.strong;
	const seizedMedium = combo.medium;
	const seizedWeak = combo.weak;

	const recoveredValue = seizedCoins + seizedStrong * 4 + seizedMedium * 2 + seizedWeak;
	// Remonté par un utilisateur, avec un document de spécification détaillé : une
	// carte saisie en entier peut faire dépasser le montant visé (ex. une carte
	// forte de 4 saisie pour couvrir un reste de 1) - la banque doit alors rendre
	// la différence. L'algorithme ci-dessus minimise déjà ce dépassement (exact
	// quand c'est possible) - on expose le reliquat éventuel tel quel, l'animateur
	// choisit physiquement comment le rendre.
	const overshoot = Math.max(0, recoveredValue - targetAmount);

	return {
		seizedCoins, seizedStrong, seizedMedium, seizedWeak,
		recoveredValue,
		cardsRemaining: (holdings.weakCards - seizedWeak) + (holdings.mediumCards - seizedMedium)
			+ (holdings.strongCards - seizedStrong),
		overshoot,
	};
}

// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 4) :
// calcule automatiquement la "Valeur que la banque décide de saisir"
// (préremplissage de fSeizureTarget, toujours modifiable par l'animateur) :
//   - intérêt ET principal non remboursés : principal + intérêt + 2 (ex. 3+1+2=6) ;
//   - intérêt déjà remboursé, principal restant : principal + 2 (ex. 3+2=5).
// Les deux formules se réduisent en réalité à UNE SEULE : player.curDebt/
// curInterest ne contiennent déjà QUE ce qui reste dû (REIMB_CREDIT les
// décrémente au fur et à mesure, voir Event.java) - "intérêt déjà remboursé"
// correspond exactement à curInterest===0, donc "principal + intérêt + 2"
// avec curInterest=0 redonne directement "principal + 2", sans disjonction de
// cas nécessaire dans le code.
// Plusieurs crédits en cours (règle 3 du PDF) : le moteur agrège déjà tous les
// crédits d'un joueur en un seul total (curDebt/curInterest, toujours des
// +=/-=, jamais de crédits distincts stockés séparément - voir NEW_CREDIT/
// REIMB_CREDIT dans Event.java) - la pénalité de 2 s'applique donc UNE SEULE
// FOIS sur ce total agrégé, jamais une fois par crédit individuel (le moteur
// ne permettant pas de les distinguer). Depuis le correctif du 20/10/2026
// ("un joueur déjà endetté ne peut plus redemander de crédit par
// smartphone"), ce cas à plusieurs crédits ne peut en pratique plus survenir
// que via la voie manuelle animateur (qui peut cumuler plusieurs NEW_CREDIT
// sans cette garde) - la formule reste correcte dans ce cas aussi (toujours
// une seule pénalité sur le total agrégé), seulement moins fréquente.
function computeSeizureTargetPrefill(player) {
	const owed = Math.max(0, player.curDebt) + Math.max(0, player.curInterest);
	return owed > 0 ? owed + 2 : 0;
}

// Classification automatique Saisie / Banqueroute / Prison, confirmée par
// l'utilisateur avec un exemple précis : une fois la saisie automatique
// calculée (voir computeAutoSeizure ci-dessus) :
//   - si la valeur récupérée ne couvre pas la CIBLE visée par la banque
//     → PRISON, le joueur perd tout ce qu'il lui restait ;
//   - sinon, si moins de 4 cartes lui restent → BANQUEROUTE (faillite
//     personnelle, passe un tour) ;
//   - sinon → simple SAISIE, il continue de jouer normalement.
// Précisé par l'utilisateur, avec un document de spécification détaillé : "si un
// joueur qui meurt n'a pas de quoi payer la banque, la banque lui prend tout, le
// joueur ne va pas en prison puisqu'il meurt" - et "on ne retrouve pas le concept
// de banqueroute ou de prison après le dernier tour de la partie" (tout le monde
// quitte de toute façon). Dans ces deux cas, exemptOfStatus=true : la banque
// saisit toujours, mais jamais de classification banqueroute/prison.
// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 6) :
// la comparaison se fait désormais contre pTargetAmount (la "Valeur que la
// banque décide de saisir", champ fSeizureTarget - préremplie par
// computeSeizureTargetPrefill mais toujours modifiable par l'animateur),
// jamais contre owed=curDebt+curInterest seul - page 6, cas 3 : "la saisie ne
// suffit pas à couvrir LA CIBLE", qui inclut la pénalité de 2, plus stricte
// que la seule dette due.
function classifyCannotPay(player, seizureResult, exemptOfStatus, pTargetAmount) {
	const t = window.GecoI18n.t;
	if (exemptOfStatus)
		return { code: "C", label: t("event.outcome.seizure_simple_label"), reason: t("event.outcome.seizure_simple_reason") };
	if (seizureResult.recoveredValue < pTargetAmount)
		return { code: "P", label: t("event.outcome.prison_label"), reason: t("event.outcome.prison_reason") };
	if (seizureResult.cardsRemaining < 4)
		return { code: "B", label: t("event.outcome.bankrupt_label"), reason: t("event.outcome.bankrupt_reason") };
	return { code: "C", label: t("event.outcome.seizure_normal_label"), reason: t("event.outcome.seizure_normal_reason") };
}

// Remonté par un utilisateur : la liste des types proposés dans cette boîte de
// dialogue doit s'adapter au moment de la partie où elle est ouverte - inutile
// (voire trompeur) de proposer "Mort/Renaissance" avant même que la partie ait
// commencé, ou "Ne peut pas payer" en plein milieu d'un tour (ces deux actions
// n'ont de sens qu'à la fin d'un tour, dans l'assistant dédié).
//
// Étape 3, monnaie dette + smartphone (18/09/2026, remonté par l'utilisateur :
// "oui vas-y corrige. Sachant que la validation reste entre les mains de
// l'animateur du jeu") - préremplit les champs "inventaire du joueur" de la
// boîte "Ne peut pas payer" depuis son VRAI solde/inventaire smartphone
// (même source que computeEndGamePrefill, utilisée pour la mort/sortie de
// fin de partie, voir plus haut) - jamais un envoi automatique : l'animateur
// garde la main pour corriger/valider avant de confirmer, exactement comme
// pour la mort/sortie. Retourne null pour un joueur non suivi par
// smartphone (dette classique) : les champs restent alors à 0, comportement
// historique inchangé.
async function computeCannotPayPrefill(pPlayer) {
	if (!pPlayer.hasStartingAllocation) return null;
	const game = state.currentGame;
	let weak = 0, medium = 0, strong = 0;
	try {
		const [catalog, inventory] = await Promise.all([
			Api.getCatalog("cartes"),
			Api.getCardInventoryByToken(state.currentGameId, pPlayer.accessToken),
		]);
		const levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
		for (const [cardId, qty] of Object.entries(inventory)) {
			const level = levelById.get(cardId);
			if (level === "faible") weak += qty;
			else if (level === "moyenne") medium += qty;
			else if ((level === "forte") || (level === "tresforte")) strong += qty; // même repli que computeEndGamePrefill
		}
	} catch (err) {
		pushDebugLog("ERREUR", "computeCannotPayPrefill: échec du chargement de l'inventaire de cartes -", err);
	}
	return { money: Math.max(0, Math.round(pPlayer.jetonWeak * (game.weakCoinValue || 1))), weak, medium, strong };
}

// options :
//   allowedTypes  - sous-ensemble de PLAYER_EVENT_TYPES à proposer (défaut : tous)
//   defaultType   - code présélectionné dans la liste (défaut : le premier proposé)
//   prefillPrincipal / prefillInterest - valeurs pré-remplies mais éditables
async function openPlayerEventDialog(player, options = {}) {
	const game = state.currentGame;
	const t = window.GecoI18n.t;
	const allowed = options.allowedTypes || PLAYER_EVENT_TYPES;
	const playerTypes = EVENT_TYPES.filter((et) => allowed.includes(et.code));
	const defaultType = options.defaultType && allowed.includes(options.defaultType) ? options.defaultType : playerTypes[0]?.code;
	const typeOptions = playerTypes.map((et) =>
		`<option value="${et.code}" ${et.code === defaultType ? "selected" : ""}>${escapeHtml(t(et.i18nKey))}</option>`).join("");
	const prefillPrincipal = options.prefillPrincipal ?? 0;
	const prefillInterest = options.prefillInterest ?? 0;
	// Calculé AVANT l'ouverture du dialogue (comme renderEndGameInventory) :
	// évite de faire clignoter les champs à une valeur puis une autre - null
	// si "C" ne fait pas partie des types proposés ou si le joueur n'est pas
	// suivi par smartphone, auquel cas les champs restent à 0 comme avant.
	const cannotPayPrefill = allowed.includes("C") ? await computeCannotPayPrefill(player) : null;
	const pfMoney = cannotPayPrefill ? cannotPayPrefill.money : 0;
	const pfWeak = cannotPayPrefill ? cannotPayPrefill.weak : 0;
	const pfMedium = cannotPayPrefill ? cannotPayPrefill.medium : 0;
	const pfStrong = cannotPayPrefill ? cannotPayPrefill.strong : 0;
	// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 4) :
	// préremplit la cible de saisie automatiquement (voir
	// computeSeizureTargetPrefill ci-dessus) au lieu de 0 - toujours
	// modifiable par l'animateur ensuite, comme les autres champs préremplis.
	const pfSeizureTarget = allowed.includes("C") ? computeSeizureTargetPrefill(player) : 0;

	openDialog(t("game.player_dialog_title", { name: escapeHtml(player.name) }), `
		${playerTypes.length > 1 ? `<label>${t("game.field_event_type")}</label><select id="fEvtType">${typeOptions}</select>`
			: `<input type="hidden" id="fEvtType" value="${defaultType}">
			   <p style="font-size:0.85rem;color:var(--text-dim);margin:0 0 0.6rem;">${escapeHtml(playerTypes[0] ? t(playerTypes[0].i18nKey) : "")}</p>`}
		<div id="fNormalFields">
			<label>${t("game.field_principal")}</label>
			<input id="fEvtPrincipal" type="number" value="${prefillPrincipal}">
			<label>${t("game.field_interest")}</label>
			<input id="fEvtInterest" type="number" value="${prefillInterest}">
			<p id="fEvtValidationError" style="color:var(--danger);font-size:0.8rem;display:none;margin-top:0.4rem;"></p>
		</div>
		<div id="fCannotPayFields" class="hidden">
			<p class="cannot-pay-intro"><strong>${t("game.cannotpay_intro")}</strong></p>
			<label>${t("game.field_player_money")}</label>
			<input id="fPlayerMoney" type="number" value="${pfMoney}">
			<label>${t("game.field_player_weak")}</label>
			<input id="fPlayerWeakCards" type="number" value="${pfWeak}">
			<label>${t("game.field_player_medium")}</label>
			<input id="fPlayerMediumCards" type="number" value="${pfMedium}">
			<label>${t("game.field_player_strong")}</label>
			<input id="fPlayerStrongCards" type="number" value="${pfStrong}">
			<label>${t("game.field_seizure_target")}</label>
			<input id="fSeizureTarget" type="number" value="${pfSeizureTarget}">
			<p class="cannot-pay-inventory-title">${t("game.cannotpay_inventory_title")}</p>
			<p id="cannotPaySeizureDetail" style="font-size:0.82rem;color:var(--text-dim)"></p>
			<p id="cannotPayOutcome" style="font-size:0.85rem;font-weight:700;margin-top:0.4rem;"></p>
		</div>
	`, async () => {
		const type = el("fEvtType").value;
		if (type === "C") {
			const holdings = {
				money: parseInt(el("fPlayerMoney").value || "0", 10),
				weakCards: parseInt(el("fPlayerWeakCards").value || "0", 10),
				mediumCards: parseInt(el("fPlayerMediumCards").value || "0", 10),
				strongCards: parseInt(el("fPlayerStrongCards").value || "0", 10),
			};
			const target = parseInt(el("fSeizureTarget").value || "0", 10);
			const seizure = computeAutoSeizure(holdings, target);
			const outcome = classifyCannotPay(player, seizure, options.exemptOfStatus, target);
			await Api.recordEvent(state.currentGameId, {
				type: outcome.code, playerId: player.id, principal: seizure.seizedCoins, interest: 0,
				weakCards: seizure.seizedWeak, mediumCards: seizure.seizedMedium, strongCards: seizure.seizedStrong,
			});
		} else {
			const principal = parseInt(el("fEvtPrincipal").value || "0", 10);
			const interest = parseInt(el("fEvtInterest").value || "0", 10);
			// Remonté par un utilisateur : un remboursement (intérêt seul ou crédit) ne
			// peut pas dépasser ce que le joueur doit réellement, ni dépasser la masse
			// monétaire actuellement en circulation dans le jeu (il ne peut pas exister
			// plus de monnaie que ce qui circule). Bloque la validation avec un message
			// explicite tant que ce n'est pas corrigé, sans fermer le dialogue.
			if (type === "I" || type === "R") {
				const errors = [];
				if (principal > player.curDebt)
					errors.push(t("game.validation_principal_exceeds", { principal, debt: player.curDebt }));
				if (interest > player.curInterest)
					errors.push(t("game.validation_interest_exceeds", { interest, due: player.curInterest }));
				// BUG TROUVÉ ET CORRIGÉ (20/10/2026, même cause et même correctif que
				// renderIndebtedRow ci-dessus - voir son commentaire pour le détail
				// complet du PDF "Retours - 20261020") : ce contrôle comparait
				// systématiquement à game.moneyMass (la masse monétaire GLOBALE,
				// pertinente pour la dette CLASSIQUE - un unique pot commun de
				// jetons physiques), jamais au solde RÉEL du joueur (jetonWeak) en
				// dette+SMARTPHONE - bloquant ici aussi, via ce formulaire manuel de
				// secours ("+" sur une ligne de joueur), le remboursement le plus
				// courant qui soit (un seul crédit en cours dans toute la partie,
				// où moneyMass = principal seul est TOUJOURS < principal+intérêt).
				const availableFunds = player.hasStartingAllocation ? player.jetonWeak : game.moneyMass;
				if (principal + interest > availableFunds)
					errors.push(t("game.validation_total_exceeds", { total: principal + interest, mass: availableFunds }));
				if (errors.length > 0) {
					const msgEl = el("fEvtValidationError");
					msgEl.textContent = t("game.validation_error_prefix") + errors.join(" ; ") + ".";
					msgEl.style.display = "block";
					throw new Error("validation"); // empêche openDialog de fermer la boîte de dialogue
				}
			}
			await Api.recordEvent(state.currentGameId, { type, playerId: player.id, principal, interest });
		}
		// Remonté par un utilisateur : traitée depuis le bilan des joueurs endettés
		// de l'assistant (ex. "Ne peut pas payer" aboutissant à une banqueroute ou
		// une prison), cette boîte de dialogue ne doit PAS fermer tout l'assistant -
		// elle doit reprendre le bilan là où il en était, sinon on se retrouve dans
		// une boucle où l'assistant se referme puis se rouvre automatiquement dès
		// que le compte à rebours est déjà à 0 (endToastShown est réinitialisé par
		// startTurnTimer(), rappelé par renderGameDetail()).
		if (options.onSuccess) {
			await options.onSuccess();
			// Empêche openDialog (qui a appelé cette fonction) de fermer le dialogue
			// après ce onSubmit : on vient de le remettre à jour nous-même (via
			// onSuccess), il doit rester ouvert tel quel.
			throw new Error("handled-by-onSuccess");
		}
		renderGameDetail(state.currentGameId);
	}, options.onCancel);

	// Remonté par un utilisateur : passer à "Remboursement intérêt seul" doit
	// remettre automatiquement le principal à 0 (un remboursement d'intérêt seul
	// ne concerne par définition pas le principal).
	el("fEvtType").addEventListener("change", () => {
		if (el("fEvtType").value === "I") el("fEvtPrincipal").value = "0";
	});

	// Bascule entre les champs "normaux" (principal/intérêt, pour crédit/
	// remboursement...) et les champs dédiés à "Ne peut pas payer" (inventaire du
	// joueur + montant visé par la banque), avec calcul de la saisie automatique et
	// de la classification en direct à chaque saisie.
	function updateCannotPayVisibility() {
		const isCannotPay = el("fEvtType").value === "C";
		el("fCannotPayFields").classList.toggle("hidden", !isCannotPay);
		el("fNormalFields").classList.toggle("hidden", isCannotPay);
	}
	function updateOutcome() {
		if (el("fEvtType").value !== "C") return;
		const holdings = {
			money: parseInt(el("fPlayerMoney").value || "0", 10),
			weakCards: parseInt(el("fPlayerWeakCards").value || "0", 10),
			mediumCards: parseInt(el("fPlayerMediumCards").value || "0", 10),
			strongCards: parseInt(el("fPlayerStrongCards").value || "0", 10),
		};
		const target = parseInt(el("fSeizureTarget").value || "0", 10);
		const seizure = computeAutoSeizure(holdings, target);
		const outcome = classifyCannotPay(player, seizure, options.exemptOfStatus, target);
		el("cannotPaySeizureDetail").textContent = t("game.seizure_detail", {
			coins: seizure.seizedCoins, strong: seizure.seizedStrong, medium: seizure.seizedMedium,
			weak: seizure.seizedWeak, recovered: seizure.recoveredValue, remaining: seizure.cardsRemaining,
		}) + (seizure.overshoot > 0 ? t("game.seizure_overshoot", { overshoot: seizure.overshoot }) : "");
		el("cannotPayOutcome").textContent = t("game.outcome_line", { label: outcome.label, reason: outcome.reason });
	}
	el("fEvtType").addEventListener("change", () => { updateCannotPayVisibility(); updateOutcome(); });
	document.getElementById("fCannotPayFields").addEventListener("input", updateOutcome);
	updateCannotPayVisibility();
	updateOutcome();
}

// Renommage d'un joueur (icône crayon) : la modification est envoyée au serveur, qui
// fait foi pour tout le monde - pas de copie locale du nom à synchroniser ensuite.
function openRenamePlayerDialog(player) {
	const t = window.GecoI18n.t;
	openDialog(t("game.rename_player_title", { name: escapeHtml(player.name) }), `
		<label>${t("game.rename_player_label")}</label>
		<input id="fNewPlayerName" type="text" value="${escapeHtml(player.name)}">
		<p id="renameError" style="color:var(--danger);font-size:0.8rem;display:none;margin-top:0.5rem;"></p>
	`, async () => {
		try {
			await Api.renamePlayer(state.currentGameId, player.id, el("fNewPlayerName").value.trim());
			renderGameDetail(state.currentGameId);
		} catch (err) {
			// Erreur la plus probable : nom déjà pris - on la montre sans fermer le
			// dialogue, pour laisser une nouvelle chance de corriger la saisie.
			const msgEl = el("renameError");
			msgEl.textContent = t("game.rename_player_error");
			msgEl.style.display = "block";
			throw err; // empêche openDialog de fermer la boîte de dialogue
		}
	});
}

function confirmDeletePlayer(player) {
	const t = window.GecoI18n.t;
	openDialog(t("game.delete_player_title", { name: escapeHtml(player.name) }), `
		<p>${t("game.delete_player_body", { name: escapeHtml(player.name) })}</p>
	`, async () => {
		await Api.deletePlayer(state.currentGameId, player.id);
		renderGameDetail(state.currentGameId);
	});
	el("dlgOk").textContent = t("games.delete_confirm_btn");
}

async function renderGamesList() {
	stopTurnTimer();
	setMoneyTheme(1); // écran neutre : thème par défaut (dette)
	showView("view-games");
	el("navHome").classList.remove("hidden");
	el("navGame").classList.add("hidden");
	document.querySelectorAll("#navHome .active").forEach((b) => b.classList.remove("active"));
	el("navNewGame").classList.add("active");
	state.currentGameId = null;
	updateNewGameSummary();
	renderMoneyTypeChoices();

	const games = await Api.listGames();
	const container = el("gamesList");
	container.innerHTML = "";
	if (games.length === 0) {
		container.innerHTML = `<p style="color:var(--text-dim)">${window.GecoI18n.t("games.empty_new")}</p>`;
		el("btnSeeAllGames").classList.add("hidden");
		return;
	}
	// Les 5 parties les plus récentes seulement ici (l'ID croissant reflète l'ordre
	// de création) ; le reste est accessible via "Voir + →" -> renderAllGames().
	const recent = [...games].reverse().slice(0, 5);
	for (const g of recent) {
		container.appendChild(buildGameCard(g, false));
	}
	el("btnSeeAllGames").classList.toggle("hidden", games.length <= 5);
}

// ---------- Vue "Parties récentes" complète (toutes les parties, avec suppression) ----------
async function renderAllGames() {
	stopTurnTimer();
	setMoneyTheme(1);
	showView("view-all-games");
	el("navHome").classList.remove("hidden");
	el("navGame").classList.add("hidden");
	document.querySelectorAll("#navHome .active").forEach((b) => b.classList.remove("active"));
	el("navRecent").classList.add("active");
	state.currentGameId = null;

	const games = await Api.listGames();
	const container = el("allGamesList");
	container.innerHTML = "";
	if (games.length === 0) {
		container.innerHTML = `<p style="color:var(--text-dim)">${window.GecoI18n.t("games.empty_all")}</p>`;
		return;
	}
	const sorted = [...games].reverse(); // plus récentes en premier
	for (const g of sorted) {
		container.appendChild(buildGameCard(g, true));
	}
}

// ---------- Vue "Comparer des parties" (menu Statistiques, hors partie) ----------
// Équivalent web de ChooseGamesDialog + StatsFrame(List<Game>) côté Swing : compare
// N parties (typiquement une en monnaie dette et une en monnaie libre, jouées avec
// le même groupe de joueurs) joueur par joueur, en les recoupant par nom.
let compareReport = null;
let compareMode = "standard"; // "standard" | "corrected"

async function renderCompareView() {
	stopTurnTimer();
	showView("view-compare");
	el("navHome").classList.remove("hidden");
	el("navGame").classList.add("hidden");
	document.querySelectorAll("#navHome .active").forEach((b) => b.classList.remove("active"));
	el("navCompare").classList.add("active");
	state.currentGameId = null;
	compareReport = null;
	el("compareResults").classList.add("hidden");
	const t = window.GecoI18n.t;

	const games = await Api.listGames();
	const container = el("compareGamesList");
	const runBtn = el("btnRunComparison");
	container.innerHTML = "";
	runBtn.disabled = true;
	if (games.length === 0) {
		container.innerHTML = `<p style="color:var(--text-dim)">${t("games.empty_all")}</p>`;
		return;
	}
	const sorted = [...games].reverse(); // plus récentes en premier
	for (const g of sorted) {
		const isDebt = g.moneySystem === 1; // Game.MONEY_DEBT = 1 côté moteur
		const isTroc = g.moneySystem === 2; // Game.MONEY_TROC = 2 côté moteur
		// Remonté par un utilisateur : même oubli que PLUGIN_ID_TO_MONEY_SYSTEM et
		// buildGameCard ci-dessus - ce badge ne connaissait que deux systèmes.
		const badgeClass = isDebt ? "debt" : (isTroc ? "troc" : "libre");
		const badgeLabel = isDebt ? t("compare.badge_debt") : (isTroc ? t("compare.badge_troc") : t("compare.badge_libre"));
		const label = document.createElement("label");
		label.className = "compare-game-item";
		label.innerHTML = `
			<input type="checkbox" value="${g.id}">
			<span class="compare-game-badge ${badgeClass}">${badgeLabel}</span>
			<span><strong>${escapeHtml(g.description || t("compare.unnamed_game"))}</strong>
			<span class="compare-game-meta"> — ${escapeHtml(g.curdate || "")}${g.location ? " · " + escapeHtml(g.location) : ""}</span></span>`;
		container.appendChild(label);
	}
	container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
		cb.addEventListener("change", () => {
			runBtn.disabled = container.querySelectorAll('input[type="checkbox"]:checked').length === 0;
		});
	});
	runBtn.onclick = async () => {
		const ids = [...container.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
		runBtn.disabled = true;
		runBtn.textContent = t("compare.running");
		try {
			compareReport = await Api.getComparison(ids);
			compareMode = "standard";
			el("compareResults").classList.remove("hidden");
			renderComparisonChart();
		} finally {
			runBtn.disabled = false;
			runBtn.textContent = t("compare.run_btn");
		}
	};
}

// Dessine l'histogramme groupé (une barre par joueur et par partie), sur le modèle
// des onglets "Aggrégés standards"/"Aggrégés corrigés" de StatsFrame - la banque
// (si présente, seulement pour les parties en monnaie dette) apparaît toujours en
// dernière position, comme dans l'original.
function renderComparisonChart() {
	if (!compareReport) return;
	const t = window.GecoI18n.t;
	const rows = compareMode === "standard" ? compareReport.standard : compareReport.corrected;
	el("btnCompareStandard").classList.toggle("btn-accent", compareMode === "standard");
	el("btnCompareCorrected").classList.toggle("btn-accent", compareMode === "corrected");
	el("compareExplainer").textContent = compareMode === "standard"
		? t("compare.explainer_standard")
		: t("compare.explainer_corrected");

	const labels = rows.map((r) => r.playerName);
	const datasets = compareReport.games.map((g, i) => ({
		label: g.label,
		data: rows.map((r) => r.valuesPerGame[i]),
		// Remonté par un utilisateur : couleurs alignées sur celles utilisées partout
		// ailleurs dans l'application (bleu pour la monnaie dette, vert pour la
		// monnaie libre - voir --accent-debt/--accent-libre dans style.css), plutôt
		// que les couleurs orange/vert de l'app Swing d'origine utilisées ici par
		// erreur de cohérence.
		// Troc (18/10/2026, campagne de test) : couleur propre (ambre) - jusqu'ici
		// vert comme la libre, rendant une comparaison libre/troc illisible
		// (deux séries de même couleur, de surcroît toutes deux étiquetées
		// "Libre" côté serveur, voir StatsService.gameLabel).
		backgroundColor: g.isDebt ? "#2563eb" : (g.moneySystem === 2 ? "#d97706" : "#16a34a"),
	}));

	if (reportCharts.compare) reportCharts.compare.destroy();
	reportCharts.compare = trackChart(el("chartCompare"), {
		type: "bar",
		data: { labels, datasets },
		options: {
			responsive: true,
			maintainAspectRatio: false,
			plugins: { legend: { display: true, position: "top" } },
			scales: { y: { beginAtZero: true } },
		},
	});
}

// Statut d'un joueur, remonté par un utilisateur (prison, banqueroute, saisie,
// crédit, mort/renaissance...). Dérivé des événements survenus DEPUIS le dernier
// tour (pas d'un champ persistant : DEATH/PRISON/BANKRUPT ne modifient pas
// "active" dans le moteur - vérifié dans le code - seul QUIT le fait). Un
// joueur mort/en prison/en banqueroute ce tour-ci "passe son tour" jusqu'au
// prochain événement TURN, qui efface ce statut.
//
// BUG TROUVÉ ET CORRIGÉ (20/10/2026, campagne de validation du correctif
// "remboursement de crédit" - console du navigateur surveillée en continu
// via Playwright comme demandé par l'utilisateur) : cette fonction vivait
// JUSQU'ICI comme une closure imbriquée DANS renderGameDetail() - jamais
// accessible depuis openEndOfTurnWizard()/renderStepCredits() (une fonction
// de plus haut niveau complètement SÉPARÉE, voir plus bas), qui l'appelle
// pourtant explicitement depuis le 11/10/2026 ("Porthos en prison") pour
// exclure du choix "Nouveaux crédits" un joueur venant de passer en
// prison/banqueroute/décès CE TOUR-CI. Chaque ouverture de l'étape
// "Nouveaux crédits" de l'assistant de fin de tour levait donc
// systématiquement `ReferenceError: getPlayerStatusBadge is not defined`
// (reproduit en HTTP+Playwright réel, console du navigateur capturée) -
// avalée par le `try/catch` déjà présent (repli voulu pour un échec
// "inattendu"), MAIS ce repli ignore justement le filtrage par statut : un
// joueur fraîchement envoyé en prison restait proposé pour un nouveau
// crédit, exactement le cas que ce filtre devait empêcher. Jamais détecté
// par les tests automatisés (logique purement côté navigateur, aucune
// vérification de endOfTurnWizard en JS pur dans la suite Java). Corrigé en
// remontant cette fonction au niveau module (plus une closure propre à
// renderGameDetail) : accessible aux deux appelants, jamais de divergence
// possible entre "le badge affiché sur une ligne" et "le filtre de l'étape
// crédits" qui doit réutiliser EXACTEMENT la même détection (c'est le sens
// même du commentaire d'origine à l'appel, "reutilise directement
// getPlayerStatusBadge... plutôt que de dupliquer la logique une troisième
// fois").
function getPlayerStatusBadge(player, game) {
	const t = window.GecoI18n.t;
	const sorted = [...game.events].sort((a, b) => a.timestamp - b.timestamp);
	let lastTurnIndex = -1;
	sorted.forEach((e, i) => { if (e.type === "TURN") lastTurnIndex = i; });
	const sinceLastTurn = sorted.slice(lastTurnIndex + 1).filter((e) => e.playerId === player.id);
	const hasType = (type) => sinceLastTurn.some((e) => e.type === type);

	if (hasType("DEATH")) return { text: "💀 " + t("game.status_dead"), cls: "status-dead" };
	if (hasType("PRISON")) return { text: "🔒 " + t("game.status_prison"), cls: "status-prison" };
	if (hasType("BANKRUPT")) return { text: "📉 " + t("game.status_bankrupt"), cls: "status-bankrupt" };
	if (player.curDebt > 0 && !player.visitedBank) return { text: "🔴 " + t("game.status_must_visit_bank"), cls: "status-bank" };
	if (player.curDebt > 0) return { text: "💳 " + t("game.status_has_credit"), cls: "status-credit" };
	return null;
}

// ---------- Vue détail d'une partie ----------
async function renderGameDetail(gameId) {
	// state.turnEnded n'est pas propre à une partie précise (simple indicateur
	// côté client) : en cas de navigation vers une AUTRE partie sans recharger la
	// page, on le réinitialise pour ne pas hériter par erreur de l'état de la
	// partie précédemment consultée. On repart sur l'hypothèse la plus prudente
	// ("en plein tour", options restreintes) plutôt que "entre-deux-tours"
	// (toutes options), pour ne jamais proposer par erreur des actions qui
	// n'auraient pas de sens à ce moment précis.
	if (state.currentGameId !== gameId)
	{
		state.turnEnded = false;
		// BUG TROUVÉ ET CORRIGÉ (18/10/2026, remonté par l'utilisateur sur une
		// vraie campagne de test : "je lance une partie dette+smartphone en
		// reprenant les joueurs d'une partie libre+smartphone... le QR code
		// affiché indique la même url" - sur les smartphones des joueurs,
		// l'affichage restait bloqué sur l'ancienne partie, impossible de
		// rejoindre la nouvelle) : les panneaux "Inviter" (QR/lien d'inscription)
		// et "Historique des échanges" ne se réinitialisaient QUE si le nouveau
		// réglage "mode smartphone" était désactivé (voir Api.getSettings()
		// ci-dessous) - jamais simplement parce que la partie CONSULTÉE avait
		// changé. Si l'animateur avait laissé le panneau "Inviter" ouvert sur
		// l'ancienne partie (toujours en mode smartphone, comme ici), son
		// contenu (l'URL/QR de CETTE ancienne partie) restait affiché tel quel
		// après avoir navigué vers la nouvelle partie - et pire, un simple clic
		// sur "Inviter" pour "rafraîchir" le fermait au lieu de le régénérer
		// (renderInviteQr() considère le panneau déjà visible comme "ouvert",
		// donc à FERMER, jamais comme "à rafraîchir" - il aurait fallu cliquer
		// DEUX fois, une pour fermer puis une pour rouvrir, pour obtenir le bon
		// lien). Les joueurs scannant ce QR périmé atterrissaient donc
		// toujours sur l'ANCIENNE partie, jamais la nouvelle. Corrigé en
		// réinitialisant ces deux panneaux dès que la partie consultée change,
		// inconditionnellement (plus seulement quand le mode smartphone est
		// désactivé) - le prochain clic sur "Inviter"/"Historique des échanges"
		// régénère alors forcément un contenu à jour pour la partie CONSULTÉE.
		el("inviteQrPanel").classList.add("hidden");
		el("inviteQrPanel").innerHTML = "";
		el("transactionsPanelBody").classList.add("hidden");
		el("transactionsPanelBody").innerHTML = "";
		el("btnToggleTransactions").textContent = window.GecoI18n.t("game.transactions_toggle_btn");
	}
	state.currentGameId = gameId;
	// Remonté par un utilisateur (02/09/2026, anticipation d'un hébergement
	// internet) : la connexion WebSocket reste ouverte en continu (voir
	// connectWs, connectée une seule fois au démarrage) - sans ce message,
	// le serveur ne saurait jamais qu'on vient de changer de partie
	// consultée, et continuerait à filtrer les diffusions selon l'ANCIENNE
	// partie (voir GecoServer.mSessionGameIds côté serveur).
	if (state.ws && (state.ws.readyState === WebSocket.OPEN)) {
		state.ws.send(JSON.stringify({ type: "subscribe", gameId }));
	}
	showView("view-game");
	el("navHome").classList.add("hidden");
	el("navGame").classList.remove("hidden");

	const game = await Api.getGame(gameId);
	state.currentGame = game;
	setMoneyTheme(game.moneySystem);
	const t = window.GecoI18n.t;

	// Étape 3 : le bouton "Inviter" (QR d'inscription joueur) n'a de sens
	// qu'en mode smartphone - remonté par l'utilisateur ("il faudrait que ce
	// QR code n'apparaisse que si on a cliqué la partie au smartphone dans le
	// paramètre"). Relit les réglages à chaque affichage plutôt que de se
	// fier à un état mis en cache : ce bouton doit refléter le réglage
	// COURANT même si l'animateur ne s'est jamais rendu sur l'écran
	// Paramètres depuis le démarrage de l'application.
	Api.getSettings().then((settings) => {
		const isSmartphoneMode = settings.gameMode === "smartphone";
		el("btnInvitePlayers").classList.toggle("hidden", !isSmartphoneMode);
		if (!isSmartphoneMode) {
			el("inviteQrPanel").classList.add("hidden");
			el("inviteQrPanel").innerHTML = "";
		}
		// Étape 3 : historique des échanges par QR - même filtre que le bouton
		// "Inviter" ci-dessus (voir renderTransactionsPanel).
		el("transactionsPanelCard").classList.toggle("hidden", !isSmartphoneMode);
		if (!isSmartphoneMode) {
			el("transactionsPanelBody").classList.add("hidden");
			el("transactionsPanelBody").innerHTML = "";
		}
		// Demandes de crédit (10/10/2026) : même filtre - voir le commentaire du
		// panneau dans index.html pour le raisonnement complet (bug trouvé :
		// aucune UI animateur n'existait jusqu'ici pour cette fonctionnalité).
		const showCreditRequests = isSmartphoneMode && (game.moneySystem === 1);
		el("creditRequestsPanelCard").classList.toggle("hidden", !showCreditRequests);
		if (showCreditRequests) renderCreditRequestsPanel(gameId);
	});

	const isDebt = game.moneySystem === 1;
	// Troc (voir Game.MONEY_TROC, plugins/troc/manifest.json) : ni banque, ni
	// masse monétaire, ni crédits - plusieurs blocs du tableau de bord n'ont donc
	// aucun sens dans ce système et sont masqués ci-dessous.
	const isTroc = game.moneySystem === 2;
	el("gameTitle").textContent = game.description || t("games.untitled", { id: game.id });
	el("gameMoneyIcon").dataset.icon = isDebt ? "bank" : (isTroc ? "users" : "leaf");
	el("gameMoneyIcon").className = "money-choice-icon " + (isDebt ? "money-debt-color" : (isTroc ? "money-neutral-color" : "money-libre-color"));
	renderIcons(el("gameMoneyIcon"));
	el("turnBadge").textContent = t("game.turn_badge", { turn: game.turnNumber, total: game.nbTurnsPlanned });

	// Remonté par un utilisateur : affiche le code PIN de cette partie (si elle
	// en a un - voir Game.pin), pour que l'animateur puisse le communiquer
	// facilement (co-animateur, changement d'appareil...) sans avoir à le
	// retrouver ailleurs. Cliquer copie le code dans le presse-papiers.
	const pinBadge = el("gamePinBadge");
	if (game.pin) {
		pinBadge.textContent = `🔒 ${game.pin}`;
		pinBadge.classList.remove("hidden");
		pinBadge.onclick = () => {
			navigator.clipboard.writeText(game.pin).then(() => {
				pinBadge.textContent = `✓ ${t("game.pin_copied")}`;
				setTimeout(() => { pinBadge.textContent = `🔒 ${game.pin}`; }, 1500);
			});
		};
	} else {
		pinBadge.classList.add("hidden");
	}

	// Remonté par un utilisateur : le chrono ne doit être visible/actif qu'une fois
	// la partie explicitement démarrée (turnStartedAtEpochMs vaut 0 tant que ça n'a
	// pas été fait), pas dès l'arrivée sur cet écran.
	const started = game.turnStartedAtEpochMs > 0;
	// Remonté par un utilisateur (capture d'écran à l'appui) : une fois l'événement
	// "Fin de partie" enregistré (via l'assistant de fin de partie au dernier
	// tour), rien n'empêchait jusqu'ici de continuer à utiliser les contrôles de
	// tour comme si de rien n'était - la partie semblait "reprendre" un nouveau
	// tour alors qu'elle est définitivement terminée. Détecté ici directement
	// depuis l'historique (présence d'un événement de type "E"), plutôt que
	// d'ajouter un nouveau champ côté serveur pour ça.
	const gameEnded = game.events.some((e) => e.type === "END");
	el("btnStartGame").classList.toggle("hidden", started || gameEnded);
	el("turnTimer").classList.toggle("hidden", !started || gameEnded);
	el("btnTimerPause").classList.toggle("hidden", !started || gameEnded);
	el("btnTimerExtend").classList.toggle("hidden", !started || gameEnded);
	if (started && !gameEnded) {
		startTurnTimer(game);
	} else {
		stopTurnTimer();
	}

	// Remonté par un utilisateur (avec un schéma très clair à l'appui) : "Fin de
	// tour" et "Nouveau tour" sont deux actions bien distinctes, pas une seule.
	// "Fin de tour" ouvre le bilan (remboursements/morts/nouveaux crédits) ;
	// "Nouveau tour" est un simple bouton, sans popup, qui enregistre l'événement
	// et relance le chrono. Le serveur ne distingue pas encore ces deux états
	// (rien ne change côté API entre "tour en cours" et "bilan de tour terminé,
	// en attente du prochain tour") : state.turnEnded est donc un indicateur
	// purement côté client, remis à false à chaque chargement frais de la partie.
	if (started && !gameEnded) {
		el("btnEndTurn").classList.toggle("hidden", state.turnEnded);
		el("btnStartNewTurn").classList.toggle("hidden", !state.turnEnded);
		el("btnStartNewTurn").disabled = false; // réactivé à chaque rendu frais de la partie
	} else {
		el("btnEndTurn").classList.add("hidden");
		el("btnStartNewTurn").classList.add("hidden");
	}
	// Remonté par un utilisateur : "Un joueur quitte la partie" et "Fin de partie"
	// n'ont de sens qu'à l'entre-deux-tours, pas en plein milieu d'un tour actif -
	// et plus du tout une fois la partie officiellement terminée.
	const midTurn = started && !state.turnEnded;
	el("btnPlayerQuit").classList.toggle("hidden", midTurn || gameEnded);
	el("btnEndGame").classList.toggle("hidden", midTurn || gameEnded);
	// Les 4 autres actions générales (masse monétaire, rupture techno,
	// investissement/bilan banque) n'ont pas non plus de raison d'être une fois la
	// partie terminée.
	el("btnMoneyMassChange").classList.toggle("hidden", gameEnded || isTroc);
	el("btnTechBreakthrough").classList.toggle("hidden", gameEnded || isTroc);
	// Remonté par un utilisateur, avec un document de spécification détaillé :
	// pas de banque en monnaie libre ni en troc (pas de crédit, pas d'intérêts) -
	// ces deux boutons n'ont donc jamais de sens dans ces systèmes, indépendamment
	// de la fin de partie.
	el("btnBankInvestment").classList.toggle("hidden", gameEnded || !isDebt);
	el("btnBankAssessment").classList.toggle("hidden", gameEnded || !isDebt);
	// Remplace la zone du chrono par un message explicite, pour que ce soit
	// visuellement évident que la partie est terminée plutôt que de laisser un
	// vide silencieux à la place du chrono habituel.
	let endedBanner = el("gameEndedBanner");
	if (gameEnded) {
		if (!endedBanner) {
			endedBanner = document.createElement("span");
			endedBanner.id = "gameEndedBanner";
			endedBanner.className = "badge-pill game-ended-banner";
			el("turnBadge").insertAdjacentElement("afterend", endedBanner);
		}
		endedBanner.textContent = "🏁 " + t("game.ended_banner");
	} else if (endedBanner) {
		endedBanner.remove();
	}

	// Cartes statistiques (données réelles - voir Dtos.GameDetailDto côté serveur)
	el("statPlayers").textContent = game.activePlayersCount;
	// Remonté par un utilisateur : l'âge suivi côté serveur (GameDetailDto.avgAge)
	// est un nombre de TOURS écoulés depuis la naissance/renaissance - affiché ici
	// converti en années simulées (convention du jeu : 1 tour = 8 ans, la même
	// que pour "années de vie" ailleurs dans l'appli), pour ne jamais afficher un
	// chiffre ambigu sans préciser son unité.
	el("statAge").textContent = (game.avgAge * 8).toFixed(1);
	el("statMass").textContent = game.moneyMass;
	el("statCredits").textContent = game.totalCreditsOutstanding;
	// Remonté par un utilisateur : ni masse monétaire ni banque en troc - cette
	// carte n'a de sens qu'en monnaie dette/libre.
	el("statMassCard").classList.toggle("hidden", isTroc);
	// Remonté par un utilisateur, avec un document de spécification détaillé :
	// pas de crédit en monnaie libre ni en troc - cette carte n'a donc de sens
	// qu'en monnaie dette.
	el("statCreditsCard").classList.toggle("hidden", !isDebt);
	// Remonté par un utilisateur : statistique propre à la monnaie dette (la
	// monnaie libre a déjà son propre suivi via le module Galilée du rapport,
	// et le troc n'a pas de monnaie du tout).
	el("statAvgMoneyCard").classList.toggle("hidden", !isDebt);
	if (isDebt) {
		const avg = game.activePlayersCount > 0 ? Math.round(game.moneyMass / game.activePlayersCount) : 0;
		el("statAvgMoney").textContent = avg;
	}
	// Remonté par un utilisateur : "Reste à changer" d'un point de vue global,
	// puisqu'on connaît le DU. Calcul retrouvé dans le moteur (voir le traitement
	// de l'événement TOUR en monnaie libre) : la masse monétaire converge vers une
	// cible théorique de 7 × facteur carte/monnaie × nombre de joueurs actifs -
	// "reste à changer" est l'écart restant entre la masse actuelle et cette
	// cible. Vue globale pour l'instant (pas encore par joueur individuellement,
	// ce que permettra le suivi individuel prévu à l'étape 3). N'a de sens qu'en
	// monnaie libre (ni en dette, ni en troc qui n'a pas de masse monétaire).
	// 18/10/2026 (campagne de test 2/6/16 joueurs, capture d'écran : "-278 Reste
	// à changer" au tour 6 d'une partie libre+smartphone) : cette carte mesure
	// l'écart à une CIBLE vers laquelle la masse CONVERGE - notion propre au
	// mode libre NON strict (voir Event.java, cas TURN). En strict TRM, la
	// masse ne converge vers rien (elle croît du DU à chaque tour) : la valeur
	// affichée, de plus en plus négative, n'avait aucun sens (et mélangeait des
	// jetons - weakJetonsPerDU - avec une masse en unités monétaires). Masquée
	// dans ce mode.
	el("statChangeCard").classList.toggle("hidden", isDebt || isTroc || game.strictTrm);
	if (!isDebt && !isTroc) {
		// Remonté par l'utilisateur (09/09/2026) : même référence
		// weakCoinValue-dépendante que partout ailleurs (voir
		// computeWeakJetonsPerDU, portée directement ici plutôt qu'appelée -
		// cette fonction vit dans une portée différente, propre à
		// l'assistant, jamais accessible depuis cet écran de tableau de
		// bord).
		const weakJetonsPerDU = Math.max(1, Math.round(7 / (game.weakCoinValue || 1)));
		const target = weakJetonsPerDU * game.moneyCardsFactor * game.activePlayersCount;
		el("statChange").textContent = target - game.moneyMass;
	}
	// Troc : pas de masse monétaire, mais un chiffre qui lui est propre - le
	// nombre total de biens en circulation (somme des inventaires de tous les
	// joueurs actifs).
	el("statGoodsCard").classList.toggle("hidden", !isTroc);
	if (isTroc) {
		const activePlayers = game.players.filter((p) => p.active);
		el("statGoods").textContent = activePlayers.reduce((s, p) => s + p.goodsCount, 0);
	}
	// Bouton "Échange entre joueurs" : propre au troc. Contrairement aux autres
	// actions générales ci-dessus, un échange se fait typiquement EN PLEIN TOUR
	// (c'est le cœur du jeu) - jamais masqué en cours de tour, seulement en fin
	// de partie.
	el("btnTrocTrade").classList.toggle("hidden", gameEnded || !isTroc);
	// Remonté par un utilisateur : les onglets "Joueurs" et "Événements" ne font
	// que masquer l'un des deux panneaux déjà visibles sur "Partie en cours" - en
	// monnaie dette, jugés redondants et retirés. Si on quitte ces onglets alors
	// qu'ils étaient actifs (changement de partie), on s'assure de revenir sur
	// "Partie en cours" pour ne pas laisser le panneau masqué.
	el("navTabPlayers").classList.toggle("hidden", isDebt);
	el("navTabEvents").classList.toggle("hidden", isDebt);
	if (isDebt) {
		document.querySelectorAll(".game-layout > .panel-card").forEach((panel) => panel.classList.remove("hidden"));
		document.querySelectorAll("#navGame .active").forEach((b) => b.classList.remove("active"));
		document.querySelector('#navGame [data-tab="overview"]').classList.add("active");
	}

	// getPlayerStatusBadge : remontée au niveau module le 20/10/2026 (voir son
	// commentaire juste avant renderGameDetail pour le détail complet du bug
	// que ce déplacement corrige) - utilisée ci-dessous comme avant.

	const playersList = el("playersList");
	playersList.innerHTML = "";
	// Remonté par un utilisateur : toujours afficher les joueurs par ordre
	// alphabétique, en début de partie comme en cours de jeu.
	const sortedPlayers = [...game.players].sort((a, b) => a.name.localeCompare(b.name, "fr"));
	for (const p of sortedPlayers) {
		const li = document.createElement("li");
		// p.quit (04/10/2026, voir Player.quit) prioritaire sur les badges dette
		// ci-dessous - jamais vrai pour une partie dette (voir Event.java, cas
		// QUIT, scopé à libre+strict TRM+smartphone), donc sans effet pour elles.
		// Décision utilisateur : "garde-le visible mais distingué" - jamais
		// masqué de la liste, toujours ce badge neutre plutôt qu'un badge
		// d'alerte (il n'a rien fait de mal, il a juste quitté la partie).
		const status = p.quit
			? { text: "🔄 " + t("game.status_quit_still_receiving_du"), cls: "status-quit" }
			: isDebt ? getPlayerStatusBadge(p, game) : null;
		const meta = isTroc
			? t("game.player_meta_troc", { goods: p.goodsCount })
			: isDebt
				? t("game.player_meta", { age: p.age, debt: p.curDebt, interest: p.curInterest })
				: t("game.player_meta_libre", { age: p.age });
		li.innerHTML = `
			<span class="player-name ${p.active ? "" : "player-inactive"}">${escapeHtml(p.name)}</span>
			<span class="event-row-actions">
				${status ? `<span class="status-badge ${status.cls}">${status.text}</span>` : ""}
				<span class="event-meta">${meta}</span>
				<button type="button" class="event-action-btn" title="${escapeHtml(t("game.player_rename_title"))}">✎</button>
				<button type="button" class="event-action-btn event-action-delete" title="${escapeHtml(t("game.player_delete_title"))}">✕</button>
				${isDebt ? `<button type="button" class="event-action-btn" title="${escapeHtml(t("game.player_add_event_title"))}">+</button>` : ""}
				${p.accessToken ? `<button type="button" class="event-action-btn" title="${escapeHtml(t("game.player_copy_link_title"))}">🔗</button>` : ""}
				${p.accessToken ? `<button type="button" class="event-action-btn" title="${escapeHtml(t("game.player_qr_title"))}">📱</button>` : ""}
			</span>`;
		const buttons = li.querySelectorAll(".event-action-btn");
		const renameBtn = buttons[0];
		const deleteBtn = buttons[1];
		// Remonté par un utilisateur : lien individuel du joueur (voir Player.accessToken)
		// - le bouton "+" (événement pour ce joueur) n'existe qu'en monnaie dette, donc sa
		// position dans la liste des boutons dépend du système ; on prend toujours les
		// DEUX DERNIERS boutons présents pour le lien/QR (jamais un index fixe qui se
		// déciderait mal selon les cas).
		// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 10) :
		// "au démarrage d'une nouvelle partie en reprenant les joueurs d'une partie
		// précédente... il n'existe pas de moyen de resynchroniser le téléphone de
		// CHAQUE joueur vers cette nouvelle partie" - le lien personnel
		// (Player.accessToken, déjà utilisé par le bouton 🔗 existant) est GÉNÉRIQUE
		// aux trois systèmes monétaires (p.accessToken n'est jamais conditionné au
		// système, voir Player.java) : ce nouveau bouton 📱 (QR de ce même lien,
		// même bibliothèque vendorisée que renderInviteQr()) l'est donc aussi, sans
		// aucune condition sur isDebt/isTroc/isLibre.
		const qrBtn = p.accessToken ? buttons[buttons.length - 1] : null;
		const linkBtn = p.accessToken ? buttons[buttons.length - 2] : null;
		const eventBtn = isDebt ? buttons[2] : null; // absent (undefined) en monnaie libre/troc
		renameBtn.onclick = () => openRenamePlayerDialog(p);
		deleteBtn.onclick = () => confirmDeletePlayer(p);
		if (linkBtn) linkBtn.onclick = async () => {
			const link = await buildPlayerLink(game.id, p.accessToken);
			navigator.clipboard.writeText(link).then(() => {
				linkBtn.textContent = "✓";
				setTimeout(() => { linkBtn.textContent = "🔗"; }, 1500);
			});
		};
		if (qrBtn) qrBtn.onclick = () => openPlayerQrDialog(game.id, p);
		// Remonté par un utilisateur, avec un document de spécification détaillé :
		// pas de crédit/remboursement/mort géré au niveau d'un joueur individuel en
		// monnaie libre (tout passe par l'assistant de fin de tour, étape DU) -
		// l'icône "+" n'a donc pas lieu d'être dans ce système monétaire.
		if (eventBtn) eventBtn.onclick = () => {
			// Remonté par un utilisateur : la partie n'a pas encore commencé (avant le
			// premier "Démarrer la partie") -> seul un nouveau crédit a du sens (pas de
			// mort/renaissance ni de remboursement possible avant que la partie tourne).
			if (!started) {
				openPlayerEventDialog(p, { allowedTypes: ["N"], prefillPrincipal: 3, prefillInterest: 1 });
				return;
			}
			// Remonté par un utilisateur : pour un remboursement, pré-remplir avec ce
			// que le joueur doit RÉELLEMENT (pas un générique 3/1) - s'il doit 0
			// d'intérêt, le champ affiche bien 0, pas une valeur par défaut trompeuse.
			// Le générique 3/1 ne reste utile que pour "Nouveau crédit", où il n'y a par
			// définition rien à déduire de l'état actuel du joueur.
			// Remonté par un utilisateur : si sa dette totale dépasse la masse
			// monétaire actuellement en circulation (il ne peut de toute façon pas
			// rembourser plus que ce qui existe dans le jeu), les champs restent vides
			// par défaut plutôt que pré-remplis - une valeur pré-remplie mais
			// impossible à honorer serait trompeuse.
			const isRepay = p.curDebt > 0;
			// BUG TROUVÉ ET CORRIGÉ (20/10/2026, même cause que renderIndebtedRow/
			// openPlayerEventDialog ci-dessus) : comparait systématiquement à
			// game.moneyMass (pertinent seulement pour la dette CLASSIQUE) -
			// toujours vrai pour le cas le plus courant en dette+SMARTPHONE (un
			// seul crédit en cours, moneyMass=principal < principal+intérêt),
			// laissant les champs vides en permanence au lieu de pré-remplir le
			// montant réellement dû pour un joueur qui a pourtant largement de
			// quoi le rembourser sur son téléphone.
			const availableFundsForPrefill = p.hasStartingAllocation ? p.jetonWeak : game.moneyMass;
			const debtExceedsMoneyMass = p.curDebt + p.curInterest > availableFundsForPrefill;
			// Remonté par un utilisateur : à l'entre-deux-tours (assistant terminé, ou
			// fermé prématurément et donc administré manuellement), TOUTES les options
			// redeviennent accessibles - sinon l'animateur serait bloqué. "Banqueroute"
			// et "Prison" restent volontairement absents de la liste manuelle (décision
			// confirmée précédemment : c'est le programme qui les détermine
			// automatiquement via "Ne peut pas payer", pas l'animateur).
			openPlayerEventDialog(p, {
				allowedTypes: state.turnEnded ? PLAYER_EVENT_TYPES : ["N", "I", "R"],
				defaultType: isRepay ? "R" : "N",
				prefillPrincipal: debtExceedsMoneyMass ? "" : (isRepay ? p.curDebt : 3),
				prefillInterest: debtExceedsMoneyMass ? "" : (isRepay ? p.curInterest : 1),
			});
		};
		playersList.appendChild(li);
	}

	const eventsList = el("eventsList");
	eventsList.innerHTML = "";
	const sortedEvents = [...game.events].sort((a, b) => b.timestamp - a.timestamp);
	for (const e of sortedEvents) {
		const li = document.createElement("li");
		li.innerHTML = `
			<span><span class="event-type">${escapeHtml(eventTypeLabel(e.type))}</span>
				${e.playerName ? " — " + escapeHtml(e.playerName) : ""}</span>
			<span class="event-row-actions">
				<span class="event-meta">${new Date(e.timestamp).toLocaleTimeString()}</span>
				<button type="button" class="event-action-btn" title="${escapeHtml(t("game.event_edit_title"))}">✎</button>
				<button type="button" class="event-action-btn event-action-delete" title="${escapeHtml(t("game.event_delete_title"))}">✕</button>
			</span>`;
		const [editBtn, deleteBtn] = li.querySelectorAll(".event-action-btn");
		editBtn.onclick = () => openEditEventDialog(e);
		deleteBtn.onclick = () => confirmDeleteEvent(e);
		eventsList.appendChild(li);
	}

	// Graphiques (Phase B) : requête séparée, calculée à la volée côté serveur à
	// partir de l'historique réel des événements (voir StatsService.java).
	try {
		const stats = await Api.getStats(gameId);
		renderCharts(stats, isDebt, game);
	} catch (err) {
		console.error("Impossible de charger les statistiques :", err);
	}
}

// ---------- Graphiques (Chart.js, hébergé localement dans js/vendor/ - voir index.html) ----------
function renderCharts(stats, isDebt, game) {
	const t = window.GecoI18n.t;
	// Garde défensive : si le CDN de Chart.js est bloqué (pare-feu, proxy d'entreprise,
	// absence de connexion internet...), "Chart" n'existe pas. Plutôt qu'une zone
	// blanche silencieuse et incompréhensible, on l'indique clairement.
	if (typeof Chart === "undefined") {
		document.querySelectorAll(".chart-container, .chart-container-small").forEach((c) => {
			c.innerHTML = `<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("game.chart_unavailable")}</p>`;
		});
		return;
	}

	const isTroc = game.moneySystem === 2;
	const accent = isDebt ? "#2563eb" : (isTroc ? "#6b7280" : "#16a34a");
	const accentBg = isDebt ? "rgba(37,99,235,0.12)" : "rgba(22,163,74,0.12)";

	// Troc (voir Game.MONEY_TROC) : pas de masse monétaire du tout - ce graphique
	// n'a donc pas de sens dans ce système, contrairement aux deux autres.
	el("chartMoneyMassPanel").classList.toggle("hidden", isTroc);

	// Remonté par un utilisateur : "les graphiques semblent ne pas fonctionner...
	// soit le faire fonctionner, soit les masquer". Le typeof Chart ci-dessus ne
	// couvre que le cas "bibliothèque pas chargée" ; ce try/catch couvre TOUTE
	// autre erreur possible (donnée inattendue, etc.) - dans tous les cas, on
	// n'affiche jamais une zone vide sans explication : soit le graphique
	// fonctionne, soit un message clair apparaît à la place.
	try {
		if (!isTroc) {
			// Détruire l'instance précédente avant d'en recréer une (Chart.js lève une
			// erreur "Canvas is already in use" sinon, puisqu'on réutilise le même
			// <canvas> à chaque rafraîchissement de la vue de partie). La courbe de
			// masse monétaire a une échelle temporelle (un point par tour) qui ne se
			// prête pas à une simple mise à jour en place, contrairement au diagramme
			// crédits/dettes ci-dessous.
			if (state.charts.moneyMass) state.charts.moneyMass.destroy();

			state.charts.moneyMass = trackChart(el("chartMoneyMass"), {
				type: "line",
				data: {
					labels: stats.moneyMassHistory.map((p) => t("game.chart_turn_label", { n: p.turn })),
					datasets: [{
						data: stats.moneyMassHistory.map((p) => p.moneyMass),
						borderColor: accent,
						backgroundColor: accentBg,
						fill: true,
						tension: 0.3,
						pointRadius: 2,
					}],
				},
				options: {
					plugins: { legend: { display: false } },
					scales: { y: { beginAtZero: true } },
					maintainAspectRatio: false,
				},
			});
		}

		// Remonté par un utilisateur, avec un document de spécification détaillé :
		// même style "camembert" nommé (part en %) que la richesse par joueur en
		// monnaie libre ci-dessous, plutôt qu'un simple diagramme en barres - la
		// donnée réellement suivie en direct en monnaie dette est le crédit en
		// cours de chaque joueur (voir la limite honnête documentée plus bas pour
		// la monnaie libre, où c'est la richesse évaluée), donc c'est elle qui
		// alimente ce camembert : il s'ajuste de façon animée au fur et à mesure
		// que les crédits sont remboursés.
		if (isDebt) {
			el("chartWealthTitle").textContent = t("game.chart_wealth_title_debt");
			el("chartWealthInfo").title = t("game.chart_wealth_info_debt");
			const activePlayers = sortByName(game.players.filter((p) => p.active));
			const debts = activePlayers.map((p) => p.curDebt);
			const totalDebt = debts.reduce((s, d) => s + d, 0);
			const palette = ["#2563eb", "#93c5fd", "#f59e0b", "#fbbf24", "#dc2626", "#f87171", "#16a34a", "#86efac", "#7c3aed", "#c4b5fd"];
			const colors = activePlayers.map((p, i) => palette[i % palette.length]);
			if (state.charts.wealth && state.charts.wealth.config.type === "doughnut") {
				state.charts.wealth.data.labels = activePlayers.map((p) => p.name);
				state.charts.wealth.data.datasets[0].data = debts;
				state.charts.wealth.data.datasets[0].backgroundColor = colors;
				state.charts.wealth.update();
			} else {
				if (state.charts.wealth) state.charts.wealth.destroy();
				state.charts.wealth = trackChart(el("chartWealth"), {
					type: "doughnut",
					data: {
						labels: activePlayers.map((p) => p.name),
						datasets: [{ data: debts, backgroundColor: colors, borderWidth: 0 }],
					},
					options: { plugins: { legend: { display: false } }, maintainAspectRatio: false, cutout: "65%",
						animation: { duration: 500 } },
				});
			}
			const legend = el("wealthLegend");
			legend.innerHTML = activePlayers.length === 0
				? `<li style="color:var(--text-dim);font-size:0.8rem;">${t("game.legend_no_active_players")}</li>`
				: (totalDebt === 0
					? `<li style="color:var(--text-dim);font-size:0.8rem;">${t("game.legend_no_credit")}</li>`
					: activePlayers.map((p, i) => {
						const pct = Math.round((debts[i] / totalDebt) * 1000) / 10;
						return `<li><span><span class="swatch" style="background:${colors[i]}"></span>${escapeHtml(p.name)}</span>
							<strong>${pct}%</strong></li>`;
					}).join(""));
		} else if (isTroc) {
			// Troc : le nombre d'objets possédés est suivi en direct sur chaque
			// joueur (voir Player.goodsCount, mis à jour à chaque échange) - même
			// principe que le crédit en monnaie dette ci-dessus, en temps réel.
			el("chartWealthTitle").textContent = t("game.chart_wealth_title_troc");
			el("chartWealthInfo").title = t("game.chart_wealth_info_troc");
			const activePlayers = sortByName(game.players.filter((p) => p.active));
			const goods = activePlayers.map((p) => p.goodsCount);
			const totalGoods = goods.reduce((s, g) => s + g, 0);
			const palette = ["#6b7280", "#9ca3af", "#f59e0b", "#fbbf24", "#dc2626", "#f87171", "#16a34a", "#86efac", "#7c3aed", "#c4b5fd"];
			const colors = activePlayers.map((p, i) => palette[i % palette.length]);
			if (state.charts.wealth && state.charts.wealth.config.type === "doughnut") {
				state.charts.wealth.data.labels = activePlayers.map((p) => p.name);
				state.charts.wealth.data.datasets[0].data = goods;
				state.charts.wealth.data.datasets[0].backgroundColor = colors;
				state.charts.wealth.update();
			} else {
				if (state.charts.wealth) state.charts.wealth.destroy();
				state.charts.wealth = trackChart(el("chartWealth"), {
					type: "doughnut",
					data: {
						labels: activePlayers.map((p) => p.name),
						datasets: [{ data: goods, backgroundColor: colors, borderWidth: 0 }],
					},
					options: { plugins: { legend: { display: false } }, maintainAspectRatio: false, cutout: "65%",
						animation: { duration: 500 } },
				});
			}
			const legend = el("wealthLegend");
			legend.innerHTML = activePlayers.length === 0
				? `<li style="color:var(--text-dim);font-size:0.8rem;">${t("game.legend_no_active_players")}</li>`
				: (totalGoods === 0
					? `<li style="color:var(--text-dim);font-size:0.8rem;">${t("game.legend_no_goods")}</li>`
					: activePlayers.map((p, i) => {
						const pct = Math.round((goods[i] / totalGoods) * 1000) / 10;
						return `<li><span><span class="swatch" style="background:${colors[i]}"></span>${escapeHtml(p.name)}</span>
							<strong>${pct}%</strong></li>`;
					}).join(""));
		} else {
			// Remonté par un utilisateur : les tranches "Top 20% / 20-80% / Bottom
			// 20%" n'étaient pas assez parlantes - remplacées par une tranche par
			// joueur, nommée, montrant sa part personnelle de la richesse totale.
			// Limite honnête à connaître : cette donnée vient de la richesse évaluée
			// à la mort/sortie de partie d'un joueur (voir la note dans
			// StatsService.computeWealthByPlayer), pas d'un suivi continu - un
			// joueur encore actif et jamais mort/sorti affichera donc 0% ici tant
			// qu'il n'a pas connu au moins une évaluation.
			el("chartWealthTitle").textContent = t("game.chart_wealth_title_libre");
			el("chartWealthInfo").title = t("game.chart_wealth_info_libre");
			if (state.charts.wealth) state.charts.wealth.destroy();
			const wd = stats.wealthDistribution;
			const totalWealth = wd.playerWealths.reduce((s, p) => s + p.wealth, 0);
			const palette = ["#16a34a", "#86efac", "#2563eb", "#93c5fd", "#f59e0b", "#fbbf24", "#dc2626", "#f87171", "#7c3aed", "#c4b5fd"];
			const colors = wd.playerWealths.map((p, i) => palette[i % palette.length]);
			state.charts.wealth = trackChart(el("chartWealth"), {
				type: "doughnut",
				data: {
					labels: wd.playerWealths.map((p) => p.playerName),
					datasets: [{
						data: wd.playerWealths.map((p) => p.wealth),
						backgroundColor: colors,
						borderWidth: 0,
					}],
				},
				options: { plugins: { legend: { display: false } }, maintainAspectRatio: false, cutout: "65%" },
			});
			const legend = el("wealthLegend");
			legend.innerHTML = wd.playerWealths.length === 0
				? `<li style="color:var(--text-dim);font-size:0.8rem;">${t("game.legend_no_evaluated_players")}</li>`
				: wd.playerWealths.map((p, i) => {
					const pct = totalWealth > 0 ? Math.round((p.wealth / totalWealth) * 1000) / 10 : 0;
					return `<li><span><span class="swatch" style="background:${colors[i]}"></span>${escapeHtml(p.playerName)}</span>
						<strong>${pct}%</strong></li>`;
				}).join("");
		}
	} catch (err) {
		// On journalise l'erreur réelle dans la console (utile pour la diagnostiquer
		// précisément - voir le retour "console F12" demandé lors de précédents bugs)
		// plutôt que de la laisser passer silencieusement.
		console.error("Erreur lors de l'affichage des graphiques :", err);
		document.querySelectorAll(".chart-container, .chart-container-small").forEach((c) => {
			c.innerHTML = '<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">'
				+ "Graphique indisponible pour le moment (voir la Console du navigateur, F12, pour le détail).</p>";
		});
	}
}

// ---------- Connexion joueurs (étape 3, Phase A) ----------
// ---------- Documentation ----------
// Vue entièrement statique (pas d'appel API) : reste consultable même sans accès
// internet côté PC, contrairement aux liens externes qu'elle contient (voir la
// note "connexion internet requise" affichée à côté).
function renderDocs() {
	stopTurnTimer();
	showView("view-docs");
	// Accessible aussi bien depuis l'écran d'accueil que pendant une partie :
	// on ne masque/affiche pas navHome/navGame, contrairement aux autres vues,
	// pour ne pas perdre le contexte "en partie" si on y accède depuis là.
	document.querySelectorAll("#navHome .active, #navGame .active").forEach((b) => b.classList.remove("active"));
	if (!el("navHome").classList.contains("hidden")) el("navDocsHome").classList.add("active");
	if (!el("navGame").classList.contains("hidden")) el("navDocsGame").classList.add("active");

	// Lien vers la page HTML complète "Règles du jeu" (docs/<langue>/html/...),
	// dans la langue actuellement active de l'application.
	const t = window.GecoI18n.t;
	const lang = (window.GecoI18n && window.GecoI18n.getActiveLang()) || "fr";
	el("fullRulesLink").href = `/docs/${lang}/html/regles-du-jeu.html`;
	el("statsDocLink").href = `/docs/${lang}/html/statistiques.html`;

	// Remonté par un utilisateur : quand une partie est ouverte, affiche en plus
	// le fragment de règles propre à SON système d'échange (voir manifeste,
	// champ "documentation") - plutôt que de toujours rappeler indifféremment
	// tous les systèmes existants.
	const card = el("docsCurrentSystemCard");
	if (state.currentGameId && state.currentGame) {
		const pluginId = Object.keys(PLUGIN_ID_TO_MONEY_SYSTEM)
			.find((id) => PLUGIN_ID_TO_MONEY_SYSTEM[id] === state.currentGame.moneySystem);
		if (pluginId) {
			fetch(`/api/plugins/${pluginId}/docs/${lang}`)
				.then((res) => (res.ok ? res.text() : Promise.reject()))
				.then((html) => {
					el("docsCurrentSystemTitle").textContent = t("docs.current_system_title", { name: state.currentGame.description || pluginId });
					el("docsCurrentSystemContent").innerHTML = html;
					card.classList.remove("hidden");
				})
				.catch(() => card.classList.add("hidden"));
		} else {
			card.classList.add("hidden");
		}
	} else {
		card.classList.add("hidden");
	}

	// Détecte si le PDF de la TRM a été déposé localement (voir
	// public/docs-offline/README.md) pour proposer un lien fonctionnel même sans
	// connexion internet, plutôt qu'un lien mort si le fichier n'est pas encore là.
	// Remonté par l'utilisateur (18/09/2026) : "le jeu doit être 100%
	// multilangue" - ces trois textes étaient en dur en français, jamais
	// passés par t() (contrairement au reste de l'écran, converti en
	// data-i18n le même jour) puisqu'ils écrasent entièrement le contenu du
	// <p> dès que ce fetch répond, quel que soit son texte HTML initial.
	const pdfPath = "/docs-offline/TheorieRelativedelaMonnaie.pdf";
	fetch(pdfPath, { method: "HEAD" })
		.then((res) => {
			el("docsOfflineStatus").innerHTML = res.ok
				? `<a href="${pdfPath}" target="_blank" class="btn btn-small">${escapeHtml(t("docs.offline_pdf_open"))}</a>`
				: `<span style="color:var(--text-dim);font-size:0.85rem">${t("docs.offline_pdf_missing_with_readme")}</span>`;
		})
		.catch(() => {
			el("docsOfflineStatus").innerHTML =
				`<span style="color:var(--text-dim);font-size:0.85rem">${escapeHtml(t("docs.offline_pdf_missing_simple"))}</span>`;
		});
}

async function renderConnect() {
	showView("view-connect");
	el("navHome").classList.remove("hidden");
	el("navGame").classList.add("hidden");
	// Accessible uniquement depuis Paramètres (31/12/2026, plus de bouton
	// dédié dans la barre latérale) - on garde "Paramètres" actif, le bouton
	// "← Retour aux paramètres" de cette vue ramène vers renderSettingsView().
	document.querySelectorAll("#navHome .active").forEach((b) => b.classList.remove("active"));
	el("navSettings").classList.add("active");

	const container = el("connectAddresses");
	container.innerHTML = '<p style="color:var(--text-dim)">Détection des adresses réseau...</p>';

	let networkInfo;
	try {
		networkInfo = await Api.getNetworkInfo();
	} catch (err) {
		container.innerHTML = '<p style="color:var(--danger)">Impossible de détecter les adresses réseau. '
			+ "Vérifiez votre configuration ou consultez docs/05-etape3-connectivite.md.</p>";
		return;
	}
	const addresses = networkInfo.addresses;
	if (!addresses || addresses.length === 0) {
		container.innerHTML = '<p style="color:var(--danger)">Aucune adresse réseau détectée. '
			+ "Vérifiez que l'ordinateur est bien connecté à un réseau (Wifi local ou partage de connexion).</p>";
		return;
	}

	const port = location.port || "7000";
	container.innerHTML = "";
	for (const addr of addresses) {
		const url = `http://${addr.address}:${port}`;
		const card = document.createElement("div");
		card.className = "connect-card" + (addr.likelyHotspotOrLan ? " likely" : "");
		card.innerHTML = `
			${addr.likelyHotspotOrLan ? '<span class="connect-badge">Probable</span>' : ""}
			<div class="connect-qr" id="qr-${addr.address.replace(/\./g, "-")}"></div>
			<div class="connect-url">${url}</div>
			<div class="connect-interface">Interface : ${addr.interfaceName}</div>`;
		container.appendChild(card);

		// QRCode.js (chargé en CDN, voir index.html) dessine directement dans l'élément
		// cible - pas besoin d'attendre un retour, le rendu est synchrone.
		if (typeof QRCode !== "undefined") {
			new QRCode(document.getElementById(`qr-${addr.address.replace(/\./g, "-")}`), {
				text: url, width: 160, height: 160,
			});
		} else {
			document.getElementById(`qr-${addr.address.replace(/\./g, "-")}`).textContent =
				"QR indisponible (bibliothèque non chargée)";
		}
	}

	// Remonté par un utilisateur (test réel avec un téléphone, 27/08/2026) :
	// rappelle explicitement que le scan caméra d'achat de cartes (étape 3)
	// exige HTTPS - la connexion "Rejoindre la partie" ci-dessus, elle, n'en a
	// pas besoin (voir docs/05-etape3-connectivite.md). Sans ce rappel, rien
	// n'indique qu'une IP différente doit être utilisée pour ce cas précis.
	const noteEl = document.createElement("p");
	noteEl.className = "galilee-explainer";
	noteEl.style.marginTop = "1rem";
	if (networkInfo.httpsPort) {
		const preferred = addresses.find((a) => a.likelyHotspotOrLan) || addresses[0];
		noteEl.innerHTML = `📷 Pour que l'<strong>achat de cartes par scan caméra</strong> fonctionne (mode smartphone), `
			+ `chaque joueur doit ouvrir son lien personnel en <strong>https://</strong> (pas http://), par exemple `
			+ `<code>https://${escapeHtml(preferred.address)}:${networkInfo.httpsPort}</code> - un avertissement de sécurité `
			+ `apparaîtra la première fois (certificat auto-signé), c'est normal : choisissez "Continuer quand même" / "Avancé".`;
	} else {
		noteEl.innerHTML = `⚠️ Le certificat HTTPS n'a pas pu être généré sur cette installation : `
			+ `le scan caméra d'achat de cartes (mode smartphone) ne fonctionnera pas. Consultez les logs du serveur au démarrage.`;
	}
	container.appendChild(noteEl);
}

// Étape 3 : QR/lien d'invitation propre à UNE partie (join.html?gameId=...) -
// distinct de renderConnect() ci-dessus, qui ne fait que tester la
// joignabilité réseau sans connaître de partie précise. Bascule
// affiché/masqué (voir btnInvitePlayers) plutôt qu'une modale.
// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 10) :
// QR code personnel par joueur, pour resynchroniser SON téléphone vers une
// nouvelle partie après une "reprise des joueurs" (le QR/lien d'inscription
// partagé ne concerne qu'un nouveau joueur, jamais un joueur déjà repris -
// voir buildPlayerLink()/Player.accessToken, déjà générique aux trois
// systèmes monétaires). Même bibliothèque QR vendorisée que renderInviteQr()
// ci-dessous, affichée dans la boîte de dialogue générique plutôt qu'un
// nouveau panneau dédié (usage ponctuel, un seul joueur à la fois).
async function openPlayerQrDialog(gameId, player) {
	const t = window.GecoI18n.t;
	openDialog(t("game.player_qr_dialog_title", { name: player.name }), `
		<p style="font-size:0.85rem;color:var(--text-dim);">${escapeHtml(t("game.player_qr_dialog_intro"))}</p>
		<div class="invite-qr-box" id="playerQrCode" style="margin:0.5rem auto;"></div>
		<div class="invite-qr-url" id="playerQrUrl" style="word-break:break-all;font-size:0.78rem;"></div>
		<button type="button" id="btnCopyPlayerQrLink" class="btn btn-small">📋 ${escapeHtml(t("common.copy_link"))}</button>
	`, async () => {}, null);
	el("dlgOk").classList.add("hidden");
	el("dlgCancel").textContent = t("common.close");
	const link = await buildPlayerLink(gameId, player.accessToken);
	el("playerQrUrl").textContent = link;
	if (typeof QRCode !== "undefined") {
		new QRCode(el("playerQrCode"), { text: link, width: 180, height: 180 });
	} else {
		el("playerQrCode").textContent = t("game.qr_unavailable");
	}
	el("btnCopyPlayerQrLink").onclick = () => {
		navigator.clipboard.writeText(link).then(() => {
			el("btnCopyPlayerQrLink").textContent = "✓ " + t("common.copied");
			setTimeout(() => { el("btnCopyPlayerQrLink").textContent = "📋 " + t("common.copy_link"); }, 1500);
		});
	};
}

async function renderInviteQr(gameId) {
	const panel = el("inviteQrPanel");
	const isOpening = panel.classList.contains("hidden");
	if (!isOpening) {
		panel.classList.add("hidden");
		panel.innerHTML = "";
		return;
	}
	panel.classList.remove("hidden");
	panel.innerHTML = '<p style="color:var(--text-dim);font-size:0.85rem;">Détection des adresses réseau...</p>';

	let networkInfo;
	try {
		networkInfo = await Api.getNetworkInfo();
	} catch (err) {
		panel.innerHTML = '<p style="color:var(--danger);font-size:0.85rem;">Impossible de détecter les adresses réseau.</p>';
		return;
	}
	const addresses = networkInfo.addresses || [];
	if (addresses.length === 0) {
		panel.innerHTML = '<p style="color:var(--danger);font-size:0.85rem;">Aucune adresse réseau détectée. '
			+ "Vérifiez que l'ordinateur est bien connecté à un réseau (Wifi local ou partage de connexion).</p>";
		return;
	}
	// L'inscription elle-même n'a pas besoin de HTTPS (voir
	// docs/05-etape3-connectivite.md) : HTTP suffit, plus simple (pas
	// d'avertissement de certificat à faire accepter avant même d'avoir
	// rejoint la partie). Seul l'achat de cartes par caméra en a besoin,
	// plus tard, une fois inscrit (voir buildPlayerLink()).
	const preferred = addresses.find((a) => a.likelyHotspotOrLan) || addresses[0];
	const port = location.port || "7000";
	const url = `http://${preferred.address}:${port}/join.html?gameId=${gameId}`;

	panel.innerHTML = `
		<div class="invite-qr-box" id="inviteQrCode"></div>
		<div class="invite-qr-url">${escapeHtml(url)}</div>
		<button type="button" id="btnCopyInviteLink" class="btn btn-small">📋 Copier le lien</button>`;
	if (typeof QRCode !== "undefined") {
		new QRCode(el("inviteQrCode"), { text: url, width: 180, height: 180 });
	} else {
		el("inviteQrCode").textContent = "QR indisponible (bibliothèque non chargée)";
	}
	el("btnCopyInviteLink").onclick = () => {
		navigator.clipboard.writeText(url).then(() => {
			el("btnCopyInviteLink").textContent = "✓ Copié";
			setTimeout(() => { el("btnCopyInviteLink").textContent = "📋 Copier le lien"; }, 1500);
		});
	};
}

// Étape 3, monnaie dette + smartphone (10/10/2026) : panneau "Demandes de
// crédit" - voir le commentaire du panneau dans index.html (creditRequestsPanelCard)
// pour le bug trouvé et le raisonnement complet. Contrairement au panneau des
// échanges ci-dessous (ouvert/fermé à la demande), celui-ci se rafraîchit à
// chaque rendu de la partie (déjà appelé à chaque message WebSocket pertinent,
// voir connectWs) : une demande en attente doit être visible sans action
// supplémentaire de l'animateur, c'est tout l'objet de ce correctif.
async function renderCreditRequestsPanel(gameId) {
	const t = window.GecoI18n.t;
	const list = el("creditRequestsList");
	let requests;
	try {
		requests = await Api.listCreditRequests(gameId);
	} catch (err) {
		list.innerHTML = `<li style="color:var(--danger)">${t("game.transactions_load_error")}</li>`;
		return;
	}
	if (requests.length === 0) {
		list.innerHTML = `<li style="color:var(--text-dim);font-size:0.85rem;">${t("game.credit_requests_empty")}</li>`;
		return;
	}
	// listCreditRequests ne renvoie QUE les demandes "pending" (voir
	// CreditRequestService.listPending côté serveur) - pas besoin de filtrer
	// ici, une fois traitée (approuvée/refusée) une demande disparaît
	// naturellement de cette liste au prochain rafraîchissement.
	list.innerHTML = requests.map((r) => `
		<li data-request-id="${r.id}">
			<strong>${escapeHtml(r.playerName)}</strong>
			<span class="event-meta">${t("game.credit_requests_amount_meta", { amount: r.requestedPrincipal })}</span>
			<span class="wizard-inline-actions">
				<input type="number" class="creditRequestInterestInput" value="1" min="0" title="${escapeHtml(t("game.field_interest"))}" style="width:3.5rem;">
				<button type="button" class="btn btn-small creditRequestApproveBtn" data-i18n="game.credit_requests_approve_btn">${t("game.credit_requests_approve_btn")}</button>
				<button type="button" class="btn btn-small creditRequestDeclineBtn" data-i18n="game.credit_requests_decline_btn">${t("game.credit_requests_decline_btn")}</button>
			</span>
		</li>`).join("");
	list.querySelectorAll(".creditRequestApproveBtn").forEach((btn) => {
		btn.onclick = async () => {
			const li = btn.closest("[data-request-id]");
			const requestId = parseInt(li.dataset.requestId, 10);
			const request = requests.find((r) => r.id === requestId);
			const interest = parseInt(li.querySelector(".creditRequestInterestInput").value || "0", 10);
			btn.disabled = true;
			await Api.approveCreditRequest(gameId, requestId, request.requestedPrincipal, interest);
			renderGameDetail(gameId);
		};
	});
	list.querySelectorAll(".creditRequestDeclineBtn").forEach((btn) => {
		btn.onclick = async () => {
			const li = btn.closest("[data-request-id]");
			btn.disabled = true;
			await Api.declineCreditRequest(gameId, parseInt(li.dataset.requestId, 10));
			renderGameDetail(gameId);
		};
	});
}

// Étape 3, mode smartphone : historique des échanges par QR code (voir
// GameService.listTransactions côté serveur) - remonté par l'utilisateur
// ("historisation de toutes les transactions de tous les joueurs... qui
// échange avec qui, quand, combien"). Bascule affiché/masqué comme le
// panneau d'invitation ci-dessus : évite de charger cette donnée à chaque
// affichage de la vue partie si l'animateur ne la consulte pas.
async function toggleTransactionsPanel(gameId) {
	const body = el("transactionsPanelBody");
	const btn = el("btnToggleTransactions");
	const isOpening = body.classList.contains("hidden");
	if (!isOpening) {
		body.classList.add("hidden");
		body.innerHTML = "";
		btn.textContent = window.GecoI18n.t("game.transactions_toggle_btn");
		return;
	}
	body.classList.remove("hidden");
	btn.textContent = window.GecoI18n.t("game.transactions_toggle_btn_hide");
	await renderTransactionsPanel(gameId);
}

async function renderTransactionsPanel(gameId) {
	const t = window.GecoI18n.t;
	const body = el("transactionsPanelBody");
	body.innerHTML = `<p style="color:var(--text-dim);font-size:0.85rem;">${t("settings.catalog_loading")}</p>`;

	let transactions;
	let squares;
	let pileExchanges;
	let cardsCatalog;
	try {
		// "Échange avec la pioche" (18/10/2026) : troisième journal, voir
		// Api.getPileExchanges + docs/14-reflexion-echange-pioche.md.
		[transactions, squares, pileExchanges, cardsCatalog] = await Promise.all([
			Api.getTransactions(gameId), Api.getSquares(gameId), Api.getPileExchanges(gameId), Api.getCatalog("cartes"),
		]);
	} catch (err) {
		body.innerHTML = `<p style="color:var(--danger)">${t("game.transactions_load_error")}</p>`;
		return;
	}

	if ((transactions.length === 0) && (squares.length === 0) && (pileExchanges.length === 0)) {
		body.innerHTML = `<p style="color:var(--text-dim);font-size:0.85rem;">${t("game.transactions_empty")}</p>`;
		return;
	}

	// Nom d'affichage d'une carte (langue courante) - repli sur son
	// identifiant technique si elle a été retirée du catalogue depuis.
	function cardName(cardTypeId) {
		const entry = cardsCatalog.find((c) => c.id === cardTypeId);
		return entry ? (catalogTextValue(entry.nom) || cardTypeId) : cardTypeId;
	}

	// Agrégats par joueur (voir .activity-table, déjà utilisé pour le rapport
	// de fin de partie - même style, nouvelle donnée). "Partenaire principal"
	// : celui avec qui ce joueur a le plus échangé, tous rôles confondus -
	// répond directement au besoin "qui échange le plus avec qui".
	const byPlayer = new Map(); // name -> { sellCount, buyCount, sellVolume, buyVolume, partners: Map(name -> count) }
	function ensurePlayer(name) {
		if (!byPlayer.has(name)) byPlayer.set(name, { sellCount: 0, buyCount: 0, sellVolume: 0, buyVolume: 0, partners: new Map() });
		return byPlayer.get(name);
	}
	function bumpPartner(stats, partnerName) {
		stats.partners.set(partnerName, (stats.partners.get(partnerName) || 0) + 1);
	}
	for (const tx of transactions) {
		const seller = ensurePlayer(tx.sellerPlayerName);
		seller.sellCount++;
		seller.sellVolume += tx.totalCoinsValue;
		bumpPartner(seller, tx.buyerPlayerName);
		const buyer = ensurePlayer(tx.buyerPlayerName);
		buyer.buyCount++;
		buyer.buyVolume += tx.totalCoinsValue;
		bumpPartner(buyer, tx.sellerPlayerName);
	}
	function topPartner(stats) {
		let best = null;
		let bestCount = 0;
		stats.partners.forEach((count, name) => { if (count > bestCount) { best = name; bestCount = count; } });
		return best ? `${escapeHtml(best)} (${bestCount})` : "—";
	}

	const totalVolume = transactions.reduce((s, tx) => s + tx.totalCoinsValue, 0);
	const sortedPlayers = [...byPlayer.entries()].sort((a, b) => (b[1].sellCount + b[1].buyCount) - (a[1].sellCount + a[1].buyCount));

	// Remonté par l'utilisateur (18/09/2026) : "en troc, tu peux nettoyer les
	// historiques 'volume cumulé de 0 jetons'" - totalVolume/sellVolume/
	// buyVolume dérivent tous de tx.totalCoinsValue, TOUJOURS 0 en troc (ni
	// l'ancien mécanisme à quantité négociée ni le nouvel échange direct,
	// voir Transaction.isCardSwap, n'ont jamais renseigné ce champ, propre
	// aux jetons dette/libre) - un "volume" en jetons n'a d'ailleurs aucun
	// sens pour un système qui n'en a par principe aucun (voir
	// docs/10-etape-plugins-troc.md, règle 3). Résumé réduit au seul
	// décompte, colonnes "volume" retirées du tableau (les décomptes
	// vente/achat restent pertinents, eux) - jamais pour dette/libre,
	// inchangés.
	const isTroc = state.currentGame && (state.currentGame.moneySystem === 2); // Game.MONEY_TROC
	const summaryHtml = `
		<p style="font-size:0.85rem;color:var(--text-dim);margin-bottom:0.9rem;">
			${isTroc ? t("game.transactions_summary_troc", { count: transactions.length })
				: t("game.transactions_summary", { count: transactions.length, volume: totalVolume })}
		</p>`;

	const activityHtml = `
		<table class="activity-table" style="margin-bottom:1.2rem;">
			<thead><tr>
				<th>${t("game.transactions_col_player")}</th>
				<th>${t("game.transactions_col_sells")}</th>
				<th>${t("game.transactions_col_buys")}</th>
				${isTroc ? "" : `<th>${t("game.transactions_col_sell_volume")}</th>
				<th>${t("game.transactions_col_buy_volume")}</th>`}
				<th>${t("game.transactions_col_top_partner")}</th>
			</tr></thead>
			<tbody>
				${sortedPlayers.map(([name, s], i) => `
				<tr class="${i === 0 ? "top-player" : ""}">
					<td>${escapeHtml(name)}</td>
					<td>${s.sellCount}</td>
					<td>${s.buyCount}</td>
					${isTroc ? "" : `<td>${s.sellVolume}</td>
					<td>${s.buyVolume}</td>`}
					<td>${topPartner(s)}</td>
				</tr>`).join("")}
			</tbody>
		</table>`;

	// Historique brut, du plus récent au plus ancien (déjà l'ordre renvoyé par
	// GameService.listTransactions) - qui a échangé quoi, avec qui, à quel
	// tour, pour quel montant.
	// Étape 3, troc + smartphone (18/09/2026) : une transaction "échange" (voir
	// Transaction.isCardSwap()) n'a pas de valeur en jetons (toujours 0, voir
	// totalCoinsValue - jamais renseignée pour un swap) - afficher "0 jetons"
	// serait trompeur pour un système qui n'en a par principe aucun (voir
	// docs/10-etape-plugins-troc.md, règle 3). Montre à la place les deux
	// cartes échangées, dans les deux sens.
	const historyHtml = `
		<ul class="events-list">
			${transactions.map((tx) => `
			<li>
				<strong>${escapeHtml(tx.sellerPlayerName)} → ${escapeHtml(tx.buyerPlayerName)}</strong>
				<span class="event-meta">${tx.isCardSwap
					? `${escapeHtml(cardName(tx.cardTypeId))} ⇄ ${escapeHtml(cardName(tx.swapCardTypeId))} · ${t("game.transactions_turn_label", { n: tx.turnNumber })}`
					: `${escapeHtml(cardName(tx.cardTypeId))} · ${t("game.transactions_turn_label", { n: tx.turnNumber })} · ${t("game.transactions_amount", { n: tx.totalCoinsValue })}`}</span>
			</li>`).join("")}
		</ul>`;

	// Historique des carrés (voir CardSquareEvent) - remonté par l'utilisateur
	// (31/08/2026) : "seront transmises à l'application de l'animateur lors
	// de l'entre-deux tour puis conservés dans les données des stats du
	// jeu". Section distincte de l'historique des transactions ci-dessus :
	// un carré n'est pas un échange entre deux joueurs, c'est une
	// interaction avec la pioche partagée (voir CardSquareEvent.java).
	const squaresHtml = (squares.length === 0) ? "" : `
		<h4 style="margin:1.2rem 0 0.5rem;font-size:0.85rem;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.02em;">
			${t("game.squares_section_title", { count: squares.length })}
		</h4>
		<ul class="events-list">
			${squares.map((sq) => `
			<li>
				<strong>${escapeHtml(sq.playerName)}</strong>
				<span class="event-meta">
					${t("game.squares_detail", { cashed: escapeHtml(cardName(sq.cashedCardTypeId)), promoted: escapeHtml(cardName(sq.promotedCardTypeId)) })}
					· ${t("game.transactions_turn_label", { n: sq.turnNumber })}
					${sq.triggeredBreakthrough ? ` · ⚡ ${escapeHtml(t("game.squares_breakthrough"))}` : ""}
					${sq.triggeredRevolution ? ` · 🔄 ${escapeHtml(t("game.squares_revolution", { n: sq.revolutionCountAfter }))}` : ""}
				</span>
			</li>`).join("")}
		</ul>`;

	// Historique des échanges avec la pioche (18/10/2026, voir
	// PileExchangeEvent.java) - section distincte des carrés ci-dessus : ici
	// UNE SEULE carte rendue contre UNE SEULE carte piochée (jamais 4 contre
	// 5, jamais de changement de niveau), neutre en richesse comme un carré.
	const pileExchangesHtml = (pileExchanges.length === 0) ? "" : `
		<h4 style="margin:1.2rem 0 0.5rem;font-size:0.85rem;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.02em;">
			${t("game.pile_exchanges_section_title", { count: pileExchanges.length })}
		</h4>
		<ul class="events-list">
			${pileExchanges.map((px) => `
			<li>
				<strong>${escapeHtml(px.playerName)}</strong>
				<span class="event-meta">
					${t("game.pile_exchanges_detail", { given: escapeHtml(cardName(px.givenCardTypeId)), received: escapeHtml(cardName(px.receivedCardTypeId)) })}
					· ${t("game.transactions_turn_label", { n: px.turnNumber })}
				</span>
			</li>`).join("")}
		</ul>`;

	body.innerHTML = summaryHtml + activityHtml + historyHtml + squaresHtml + pileExchangesHtml;
}


// Charts dédiés à cette vue (instances séparées de celles du tableau de bord, pour
// pouvoir naviguer entre les deux vues sans conflit sur les mêmes <canvas>).
const reportCharts = {
	histogram: null, moneyMass: null, galilee: null, compare: null, bankProfit: null,
	exchangeByTurn: null, exchangeByPlayer: null, moneyMassDelta: null, moneyMassPerPlayer: null,
	// Équivalent troc des deux premiers ci-dessus (11/10/2026, parité des
	// écrans Statistiques) - voir renderTrocExchangeStatsSection.
	trocExchangeByTurn: null, trocExchangeByPlayer: null,
	// Étape 3, 04/10/2026 : richesse dans le temps désormais éclatée en 3
	// graphiques distincts (voir renderGalileeChart/renderWealthCombinedChart/
	// renderWealthCardsOnlyChart) plutôt qu'un seul mélangeant jetons et cartes.
	wealthCombined: null, wealthCards: null,
};

// Remonté par un utilisateur, avec la trace d'erreur exacte de la console
// ("TypeError: t.startsWith is not a function" dans chart.umd.js, déclenché
// depuis openChartZoom) : le zoom plein écran réutilisait `sourceChart.options`,
// qui n'est PAS un objet normal une fois le graphique construit - Chart.js le
// transforme en interne en un Proxy de résolution des options (scriptable/
// indexable), incompatible avec une réutilisation telle quelle dans un nouveau
// graphique. La solution : conserver à part une référence vers l'objet
// `options` D'ORIGINE (celui écrit tel quel dans le code, avant que Chart.js ne
// le transforme), pour chaque <canvas>, et s'en servir pour le zoom plutôt que
// d'introspecter l'instance Chart.js déjà construite.
const mChartOriginalConfigs = new WeakMap(); // canvas -> { type, data, options }
function trackChart(canvas, config) {
	mChartOriginalConfigs.set(canvas, config);
	return new Chart(canvas, config);
}

// Palette cyclique pour distinguer les courbes de plusieurs joueurs.
const GALILEE_PALETTE = ["#2563eb", "#16a34a", "#f97316", "#e11d48", "#7c3aed", "#0891b2", "#ca8a04", "#db2777"];

function renderGalileeChart(wealthOverTime, mode) {
	const t = window.GecoI18n.t;
	// Boutons de bascule : mise à jour visuelle de l'état actif.
	el("btnGalileeAbsolute").className = "btn btn-small" + (mode === "absolute" ? " active-mode" : "");
	el("btnGalileeRelative").className = "btn btn-small" + (mode === "relative" ? " active-mode" : "");

	if (typeof Chart === "undefined") {
		el("chartGalilee").parentElement.innerHTML =
			`<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("game.chart_unavailable")}</p>`;
		return;
	}
	if (!wealthOverTime || !wealthOverTime.series || wealthOverTime.series.length === 0) {
		el("chartGalilee").parentElement.innerHTML =
			`<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("report.galilee_no_data")}</p>`;
		return;
	}

	if (reportCharts.galilee) reportCharts.galilee.destroy();

	// Chaque joueur peut avoir un nombre de points différent (un point de plus à
	// chaque mort/bilan) : on donne à chaque point son propre {x, y} plutôt que de
	// s'appuyer sur un tableau de labels partagé construit depuis une seule série,
	// qui désalignerait les courbes dès que les morts surviennent à des tours
	// différents d'un joueur à l'autre.
	// Remonté par l'utilisateur (13/09/2026) : la courbe ne démarre plus
	// artificiellement au tour 0 (voir StatsService.computeWealthOverTime) - un
	// joueur qui n'a encore aucun tour joué (partie tout juste créée) peut donc
	// avoir une série entièrement VIDE ; Math.max(...[]) vaudrait alors -Infinity
	// sans ce repli à 0.
	const allTurns = wealthOverTime.series.flatMap((s) => s.points.map((p) => p.turn));
	const maxTurn = allTurns.length > 0 ? Math.max(...allTurns) : 0;

	// Étape 3, 04/10/2026 (remonté par un utilisateur) : ce graphique est
	// désormais STRICTEMENT la composante monétaire (p.monetaryValue, jamais
	// les cartes) - voir StatsService.PlayerWealthPoint. C'est la seule des
	// trois grandeurs pour laquelle la convergence vers 1.0 en valeur relative
	// a un sens théorique (la TRM porte sur la monnaie, jamais sur la valeur
	// des cartes détenues) - les deux autres graphiques (richesse combinée,
	// cartes seules) n'ont donc jamais de bascule "valeur relative".
	// quitEarly (04/10/2026, voir StatsService.PlayerWealthSeries/Player.quit) :
	// un joueur qui a quitté continue de toucher le DU, sa courbe reste donc
	// pleinement affichée (jamais masquée) - distinguée en pointillés plutôt
	// que retirée, décision utilisateur ("garde-le visible mais distingué").
	const datasets = wealthOverTime.series.map((s, i) => ({
		label: s.playerName + (s.quitEarly ? ` (${t("game.status_quit_short")})` : ""),
		data: s.points.map((p) => ({ x: p.turn, y: mode === "relative" ? p.relativeToAverage : p.monetaryValue })),
		borderColor: GALILEE_PALETTE[i % GALILEE_PALETTE.length],
		backgroundColor: "transparent",
		tension: 0.25,
		pointRadius: 2,
		borderDash: s.quitEarly ? [6, 4] : undefined,
	}));

	// En mode relatif, une ligne pointillée à 1.0 matérialise "la moyenne" vers
	// laquelle les comptes convergent (le point central de la démonstration Galilée).
	if (mode === "relative") {
		datasets.push({
			label: t("report.galilee_average_reference"),
			// Remonté par l'utilisateur (13/09/2026) : les courbes des joueurs ne
			// démarrent plus au tour 0 (voir StatsService.computeWealthOverTime) -
			// cette ligne de référence commence donc aussi au tour 1, jamais au
			// tour 0, pour ne pas laisser croire qu'elle représente une donnée
			// que les courbes réelles n'ont plus.
			data: [{ x: 1, y: 1 }, { x: maxTurn, y: 1 }],
			borderColor: "#9ca3af",
			borderDash: [6, 4],
			pointRadius: 0,
			borderWidth: 1.5,
		});
	}

	reportCharts.galilee = trackChart(el("chartGalilee"), {
		type: "line",
		data: { datasets },
		options: {
			plugins: { legend: { display: true, position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } },
			scales: {
				x: { type: "linear", ticks: { stepSize: 1, callback: (v) => t("game.chart_turn_label", { n: v }) } },
				y: { beginAtZero: mode === "absolute" },
			},
			maintainAspectRatio: false,
			// Clic sur un nom de la légende : Chart.js isole/masque nativement la
			// courbe correspondante (comportement par défaut), ce qui répond au besoin
			// de pouvoir comparer les joueurs individuellement sans code supplémentaire.
		},
	});
}

/**
 * Les deux graphiques "richesse dans le temps" complémentaires au module
 * Galilée ci-dessus (04/10/2026, demande utilisateur - voir
 * StatsService.PlayerWealthPoint) : factorisés dans une seule fonction (même
 * structure {x,y} par point, même palette, pas de bascule absolu/relatif -
 * contrairement au module Galilée, la convergence vers 1.0 n'a de sens
 * théorique que pour la composante monétaire pure).
 */
function renderSimpleWealthChart(wealthOverTime, pChartKey, pCanvasId, pValueField) {
	const t = window.GecoI18n.t;
	if (typeof Chart === "undefined") {
		el(pCanvasId).parentElement.innerHTML =
			`<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("game.chart_unavailable")}</p>`;
		return;
	}
	if (!wealthOverTime || !wealthOverTime.series || wealthOverTime.series.length === 0) {
		el(pCanvasId).parentElement.innerHTML =
			`<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("report.galilee_no_data")}</p>`;
		return;
	}

	if (reportCharts[pChartKey]) reportCharts[pChartKey].destroy();

	// quitEarly : même distinction en pointillés que renderGalileeChart
	// ci-dessus, pour les mêmes raisons (04/10/2026, voir Player.quit).
	const datasets = wealthOverTime.series.map((s, i) => ({
		label: s.playerName + (s.quitEarly ? ` (${t("game.status_quit_short")})` : ""),
		data: s.points.map((p) => ({ x: p.turn, y: p[pValueField] })),
		borderColor: GALILEE_PALETTE[i % GALILEE_PALETTE.length],
		backgroundColor: "transparent",
		tension: 0.25,
		pointRadius: 2,
		borderDash: s.quitEarly ? [6, 4] : undefined,
	}));

	reportCharts[pChartKey] = trackChart(el(pCanvasId), {
		type: "line",
		data: { datasets },
		options: {
			plugins: { legend: { display: true, position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } },
			scales: {
				x: { type: "linear", ticks: { stepSize: 1, callback: (v) => t("game.chart_turn_label", { n: v }) } },
				y: { beginAtZero: true },
			},
			maintainAspectRatio: false,
		},
	});
}

async function renderReport(gameId, includeBank = false) {
	stopTurnTimer();
	showView("view-report");
	const t = window.GecoI18n.t;

	const game = state.currentGame && state.currentGame.id === gameId ? state.currentGame : await Api.getGame(gameId);
	const report = await Api.getReport(gameId, includeBank);
	const activity = await Api.getActivity(gameId).catch(() => null);
	const wealthOverTime = await Api.getWealthOverTime(gameId).catch(() => null);
	const exchangeReport = await Api.getExchangeStats(gameId).catch(() => null);
	// Équivalent troc de exchangeReport ci-dessus (11/10/2026, parité des
	// écrans Statistiques demandée par l'utilisateur) - voir
	// renderTrocExchangeStatsSection plus bas.
	const trocExchangeReport = await Api.getTrocExchangeStats(gameId).catch(() => null);
	const isDebt = game.moneySystem === 1;
	const isTroc = game.moneySystem === 2;
	// Corrigé le 27/09/2026 (relecture indépendante) : un bloc de commentaire
	// placé ici annonçait "BUG TROUVÉ ET CORRIGÉ" (section "Activité par
	// joueur" masquée à tort en libre smartphone) et déclarait deux variables
	// (isSmartphoneTracked/isLibreSmartphone) jamais utilisées nulle part -
	// alors que cette hypothèse a été vérifiée puis INFIRMÉE (voir le
	// commentaire sur activitySection plus bas, et le message du commit
	// 7e2f7fb) et qu'aucun comportement n'avait changé. Retirés pour ne pas
	// induire en erreur une prochaine lecture. Le masquage de la nouvelle
	// section "Échanges monétaires" ne dépend d'ailleurs pas du client : il
	// suit exchangeReport.applicable, décidé côté serveur
	// (StatsService.computeExchangeAndMoneyReport, même discriminant
	// startingCardsJson que hasStartingAllocation).
	// BUG TROUVÉ ET CORRIGÉ (11/10/2026, parité des écrans Statistiques
	// demandée par l'utilisateur) : ce binaire isDebt ? X : Y n'avait jamais
	// de branche troc - une partie troc retombait donc silencieusement sur
	// l'accent vert ET l'icône "leaf" de la monnaie LIBRE sur tout cet écran
	// (icône du titre, barres de l'histogramme, courbe "masse monétaire"...),
	// pourtant un système totalement différent. Même motif à 3 voies que
	// celui déjà en place et déjà correct ailleurs dans ce fichier (voir
	// renderCharts(), tableau de bord "Partie en cours") - gris, cohérent
	// avec .money-neutral-color/.badge-troc utilisés ailleurs pour le troc.
	const accent = isDebt ? "#2563eb" : (isTroc ? "#6b7280" : "#16a34a");
	setMoneyTheme(game.moneySystem);

	el("reportTitle").textContent = `${t("report.title")} ${game.description || ""}`;
	el("reportMoneyIcon").dataset.icon = isDebt ? "bank" : (isTroc ? "repeat" : "leaf");
	el("reportMoneyIcon").className = "money-choice-icon "
		+ (isDebt ? "money-debt-color" : (isTroc ? "money-neutral-color" : "money-libre-color"));
	renderIcons(el("reportMoneyIcon"));

	// Remonté par un utilisateur, avec un document de spécification détaillé
	// (concept déjà présent dans l'app Swing originale, StatsFrame.java) : deux
	// vues possibles en monnaie dette - "sans banque" (uniquement les joueurs) et
	// "avec banque" (la banque comptée comme un joueur de plus, montrant sa part
	// réelle dans la richesse produite). N'a de sens qu'en monnaie dette (la
	// monnaie libre n'a pas de banque qui accumule un profit de la même façon).
	const bankToggle = el("reportBankToggle");
	bankToggle.classList.toggle("hidden", !isDebt);
	if (isDebt) {
		bankToggle.innerHTML = `
			<button type="button" class="btn btn-small ${!includeBank ? "active" : ""}" id="reportNoBankBtn">${t("report.toggle_no_bank")}</button>
			<button type="button" class="btn btn-small ${includeBank ? "active" : ""}" id="reportWithBankBtn">${t("report.toggle_with_bank")}</button>`;
		el("reportNoBankBtn").onclick = () => renderReport(gameId, false);
		el("reportWithBankBtn").onclick = () => renderReport(gameId, true);
	}

	// Avertissement si des joueurs encore actifs n'ont pas été "clôturés" (voir la
	// note dans StatsService.computeFinalReport : leur richesse n'est comptabilisée
	// qu'au moment de leur événement Mort/Fin de partie).
	const warning = el("reportWarning");
	if (report.notYetFinalizedPlayers > 0) {
		warning.textContent = "⚠ " + t("report.not_finalized_warning", { count: report.notYetFinalizedPlayers });
		warning.classList.remove("hidden");
	} else {
		warning.classList.add("hidden");
	}

	// BUG TROUVÉ ET CORRIGÉ (11/10/2026, parité des écrans Statistiques
	// demandée par l'utilisateur) : la carte "Masse monétaire finale"
	// affichait TOUJOURS 0 en troc (aucune masse monétaire dans ce système,
	// voir plugins/troc/manifest.json, hasMoneyMass: false) - remplacée pour
	// lui par le nombre total d'échanges carte-contre-carte réalisés
	// (trocExchangeReport, déjà récupéré plus haut), une statistique qui, elle,
	// a un sens pour le troc. Inchangé pour dette/libre.
	const fourthStatCard = isTroc
		? `<div class="stat-card"><span class="stat-icon" data-icon="repeat"></span><div><span class="stat-value">${(trocExchangeReport && trocExchangeReport.applicable) ? trocExchangeReport.exchangeStats.globalCount : 0}</span><span class="stat-label">${t("report.troc_stat_final_exchanges")}</span></div></div>`
		: `<div class="stat-card"><span class="stat-icon" data-icon="bank"></span><div><span class="stat-value">${report.finalMoneyMass}</span><span class="stat-label">${t("report.stat_final_mass")}</span></div></div>`;
	el("reportStatCards").innerHTML = `
		<div class="stat-card"><span class="stat-icon" data-icon="clock"></span><div><span class="stat-value">${report.yearsSimulated}</span><span class="stat-label">${t("report.stat_years")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="calendar"></span><div><span class="stat-value">${report.nbTurnsPlanned}</span><span class="stat-label">${t("report.stat_turns")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="users"></span><div><span class="stat-value">${report.totalPlayers}</span><span class="stat-label">${t("game.stat_players")}</span></div></div>
		${fourthStatCard}
		<div class="stat-card"><span class="stat-icon" data-icon="credit"></span><div><span class="stat-value">${report.totalProduction}</span><span class="stat-label">${t("report.stat_total_production")}</span></div></div>`;
	renderIcons(el("reportStatCards"));

	el("reportMetrics").innerHTML = `
		<div><span class="stat-value">${report.average}</span><span class="stat-label">${t("report.metric_average")}</span></div>
		<div><span class="stat-value">${report.median}</span><span class="stat-label">${t("report.metric_median")}</span></div>
		<div><span class="stat-value">${report.stdDev}</span><span class="stat-label">${t("report.metric_stddev")}</span></div>
		<div><span class="stat-value">${report.giniIndex}</span><span class="stat-label">${t("report.metric_gini")}</span></div>
		<div><span class="stat-value">${report.povertyThreshold}</span><span class="stat-label">${t("report.metric_poverty")} <span class="info-icon" title="${escapeHtml(t("report.metric_poverty_info"))}">ⓘ</span></span></div>
		<div><span class="stat-value">${report.playersUnderThreshold}</span><span class="stat-label">${t("report.metric_poor_players")}</span></div>
		<div><span class="stat-value">${report.modestThreshold}</span><span class="stat-label">${t("report.metric_modest")} <span class="info-icon" title="${escapeHtml(t("report.metric_modest_info"))}">ⓘ</span></span></div>
		<div><span class="stat-value">${report.playersModest}</span><span class="stat-label">${t("report.metric_modest_players")}</span></div>`;

	// Activité par joueur : qui a fait le plus de transactions, le plus emprunté,
	// brassé le plus de volume - triée par volume brassé décroissant (déjà fait
	// côté serveur), on met juste en valeur la première ligne (le "plus actif").
	// BUG TROUVÉ ET CORRIGÉ (11/10/2026, parité des écrans Statistiques demandée
	// par l'utilisateur) : cette section restait affichée pour le troc
	// (`!isDebt && !isTroc`, donc visible dès que l'un OU l'autre), mais
	// computeActivityReport ne rejoue QUE les événements liés au CRÉDIT
	// (NEW_CREDIT/INTEREST_ONLY/REIMB_CREDIT/CANNOT_PAY/BANKRUPT/PRISON,
	// exactement la raison pour laquelle elle est DÉJÀ masquée pour la libre,
	// voir le commentaire conservé ci-dessous) - un système sans aucune dette
	// ni crédit comme le troc affichait donc un tableau "0 transaction, 0 volume
	// brassé" pour CHAQUE joueur, aussi vide et trompeur que pour la libre.
	// Recentrée sur la dette SEULE (comme la colonne "Emprunté" déjà juste en
	// dessous) : le troc a désormais sa PROPRE section équivalente,
	// "Échanges troc" (voir renderTrocExchangeStatsSection plus bas, basée sur
	// les vraies Transaction carte-contre-carte - jamais les événements CRÉDIT,
	// qui n'existent pas en troc).
	// Vérifié le 27/09/2026 (à la demande d'un utilisateur qui soupçonnait cette
	// section injustement masquée en libre smartphone) : computeActivityReport ne rejoue QUE les événements liés au
	// CRÉDIT (NEW_CREDIT/INTEREST_ONLY/REIMB_CREDIT/CANNOT_PAY/BANKRUPT/PRISON),
	// jamais les Transaction d'achat/vente de cartes - la monnaie libre n'a
	// aucun de ces événements, avec ou sans smartphone. La démasquer pour la
	// libre afficherait donc un tableau à zéro partout, pas un vrai correctif :
	// le masquage reste juste pour ce système. L'activité d'ÉCHANGE (achat/
	// vente de cartes) propre à la libre/dette smartphone est couverte par la
	// nouvelle section "Échanges monétaires" plus bas (voir renderExchangeStatsSection,
	// basée sur les vraies Transaction). La colonne "Emprunté" n'a de sens
	// qu'en monnaie dette (ni la monnaie libre ni le troc n'ont de crédit).
	el("activitySection").classList.toggle("hidden", !isDebt);
	el("activityBorrowedCol").classList.toggle("hidden", !isDebt);
	if (activity && isDebt) {
		el("activityGlobalVolume").textContent =
			t("report.activity_global", { count: activity.globalTransactionCount, volume: activity.globalVolumeMoved });
		el("activityTableBody").innerHTML = activity.byPlayer
			.map((p, i) => `
				<tr class="${i === 0 && p.volumeMoved > 0 ? "top-player" : ""}">
					<td>${escapeHtml(p.playerName)}${i === 0 && p.volumeMoved > 0 ? " 🏆" : ""}</td>
					<td>${p.transactionCount}</td>
					${isDebt ? `<td>${p.creditsTaken}</td>` : ""}
					<td>${p.volumeMoved}</td>
				</tr>`)
			.join("");
	} else if (isDebt) {
		// Toujours 4 colonnes ici désormais : cette branche n'est plus atteinte
		// que pour la dette (voir le correctif ci-dessus, section recentrée
		// dette seule) - le troc n'y tombe plus jamais.
		el("activityTableBody").innerHTML = `<tr><td colspan="4" style="color:var(--text-dim)">${t("report.activity_unavailable")}</td></tr>`;
	}

	renderGalileeChart(wealthOverTime, "relative");
	el("btnGalileeAbsolute").onclick = () => renderGalileeChart(wealthOverTime, "absolute");
	el("btnGalileeRelative").onclick = () => renderGalileeChart(wealthOverTime, "relative");
	renderSimpleWealthChart(wealthOverTime, "wealthCombined", "chartWealthCombined", "combinedValue");
	renderSimpleWealthChart(wealthOverTime, "wealthCards", "chartWealthCards", "cardsValue");

	// Export réel du rapport en JSON téléchargeable (pas une simple décoration) :
	// utile pour le "compte rendu" que la notice officielle recommande de publier.
	// Placé avant la garde Chart.js ci-dessous pour rester fonctionnel même si les
	// graphiques n'ont pas pu se charger.
	el("btnExportReport").onclick = () => {
		const blob = new Blob([JSON.stringify({ game: game.description, moneySystem: game.moneySystem, report }, null, 2)],
			{ type: "application/json" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `rapport-${game.description || game.id}.json`.replace(/\s+/g, "_");
		a.click();
		URL.revokeObjectURL(url);
	};

	// Remonté par un utilisateur, pour finaliser l'étape 2 : redemande les
	// données brutes complètes au serveur (contrairement à l'export du rapport
	// ci-dessus, déjà calculé et disponible localement). Passe par un fetch
	// (via getStoredGamePin) plutôt qu'une simple navigation directe - une
	// partie protégée par PIN a besoin de l'en-tête X-Game-Pin, qu'une
	// navigation ne peut pas envoyer.
	el("btnExportGameData").onclick = async () => {
		const headers = {};
		const pin = getStoredGamePin(gameId);
		if (pin) headers["X-Game-Pin"] = pin;
		const res = await fetch(`/api/games/${gameId}/export`, { headers });
		if (!res.ok) {
			alert(`Erreur ${res.status}`);
			return;
		}
		const blob = await res.blob();
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `geconomicus-partie-${gameId}-${(game.description || "partie").replace(/\s+/g, "_")}.json`;
		a.click();
		URL.revokeObjectURL(url);
	};

	if (typeof Chart === "undefined") {
		document.querySelectorAll("#view-report .chart-container").forEach((c) => {
			c.innerHTML = `<p style="color:var(--text-dim);font-size:0.8rem;padding:1rem">${t("game.chart_unavailable")}</p>`;
		});
		return;
	}

	if (reportCharts.histogram) reportCharts.histogram.destroy();
	if (reportCharts.moneyMass) reportCharts.moneyMass.destroy();
	if (reportCharts.bankProfit) { reportCharts.bankProfit.destroy(); reportCharts.bankProfit = null; }

	// Remonté par un utilisateur, avec une capture d'écran de l'app Swing
	// originale à l'appui (StatsFrame.AggregatedStats) : "l'histogramme" montre
	// en réalité une barre par JOUEUR (nommé), pas des tranches groupées comme
	// on l'avait fait initialement - avec 3 lignes de référence horizontales
	// (moyenne, écart-type, seuil de pauvreté), sur la même échelle que les
	// barres. Repris à l'identique dans l'esprit (couleurs et style modernisés,
	// à la demande explicite de l'utilisateur), via un graphique Chart.js mixte
	// barres + lignes plutôt que le dessin Graphics2D bas niveau de l'original.
	const meanMinusStdDev = Math.max(0, report.average - report.stdDev);
	// quitEarly (04/10/2026, voir Player.quit) : une couleur de barre distincte
	// plutôt qu'un simple suffixe de texte - plus visible au premier coup d'œil
	// sur un histogramme que sur une courbe (décision utilisateur : "garde-le
	// visible mais distingué").
	const QUIT_BAR_COLOR = "#8aa5e8";
	reportCharts.histogram = trackChart(el("chartHistogram"), {
		data: {
			labels: report.playerWealths.map((p) => p.playerName + (p.quitEarly ? ` (${t("game.status_quit_short")})` : "")),
			datasets: [
				{
					type: "bar",
					label: t("report.legend_wealth"),
					data: report.playerWealths.map((p) => p.wealth),
					backgroundColor: report.playerWealths.map((p) => (p.quitEarly ? QUIT_BAR_COLOR : accent)),
					order: 3,
				},
				{
					type: "line",
					label: t("report.legend_average"),
					data: report.playerWealths.map(() => report.average),
					borderColor: "#1f2430",
					borderWidth: 2,
					pointRadius: 0,
					order: 1,
				},
				{
					type: "line",
					label: t("report.legend_stddev"),
					data: report.playerWealths.map(() => meanMinusStdDev),
					borderColor: "#1f2430",
					borderWidth: 2,
					borderDash: [6, 4],
					pointRadius: 0,
					order: 1,
				},
				{
					type: "line",
					label: t("report.legend_poverty_threshold"),
					data: report.playerWealths.map(() => report.povertyThreshold),
					borderColor: "#dc2626",
					borderWidth: 2,
					borderDash: [2, 3],
					pointRadius: 0,
					order: 1,
				},
			],
		},
		options: {
			plugins: { legend: { display: true, position: "top", labels: { boxWidth: 20, font: { size: 11 } } } },
			scales: { y: { beginAtZero: true }, x: { ticks: { autoSkip: false, maxRotation: 60, minRotation: 45 } } },
			maintainAspectRatio: false,
		},
	});

	// BUG TROUVÉ ET CORRIGÉ (11/10/2026, parité des écrans Statistiques
	// demandée par l'utilisateur) : ce graphique restait affiché pour le
	// troc (aucun garde jusqu'ici), montrant une courbe plate à 0 du début à
	// la fin - le troc n'a AUCUNE masse monétaire (voir plugins/troc/
	// manifest.json, hasMoneyMass: false). Même garde déjà en place et déjà
	// correcte pour le graphique équivalent du tableau de bord "Partie en
	// cours" (voir chartMoneyMassPanel dans renderCharts()).
	el("chartReportMoneyMassPanel").classList.toggle("hidden", isTroc);
	if (!isTroc) {
		reportCharts.moneyMass = trackChart(el("chartReportMoneyMass"), {
			type: "line",
			data: {
				labels: report.moneyMassHistory.map((p) => t("game.chart_turn_label", { n: p.turn })),
				datasets: [{ data: report.moneyMassHistory.map((p) => p.moneyMass), borderColor: accent, fill: false, tension: 0.3 }],
			},
			options: {
				plugins: { legend: { display: false } },
				// Remonté par l'utilisateur (13/09/2026) : clarifie que l'axe Y est une
				// VALEUR MONÉTAIRE (ex. G1) - voir aussi l'explication textuelle
				// juste au-dessus du graphique (report.chart_money_mass_explainer).
				scales: { y: { beginAtZero: true, title: { display: true, text: t("report.chart_money_mass_axis") } } },
				maintainAspectRatio: false,
			},
		});
	}

	// Remonté par un utilisateur : histogramme dédié à la banque uniquement
	// (monnaie dette, "Avec banque" activé) - part des bénéfices (intérêts
	// perçus + valeurs saisies) dans sa richesse totale, distincte de la
	// richesse des joueurs déjà montrée plus haut. Voir
	// StatsService.computeBankProfitBreakdown, null pour les deux autres
	// systèmes ou si le rapport ne compte pas la banque.
	const bankPanel = el("chartBankProfitPanel");
	if (report.bankProfitBreakdown && report.bankProfitBreakdown.total > 0) {
		bankPanel.classList.remove("hidden");
		const bp = report.bankProfitBreakdown;
		reportCharts.bankProfit = trackChart(el("chartBankProfit"), {
			type: "doughnut",
			data: {
				labels: [t("report.bank_profit_label"), t("report.bank_reinvested_label")],
				datasets: [{ data: [bp.profit, bp.reinvested], backgroundColor: ["#16a34a", "#93c5fd"], borderWidth: 0 }],
			},
			options: {
				plugins: { legend: { display: true, position: "bottom" } },
				maintainAspectRatio: false,
				cutout: "60%",
			},
		});
	} else {
		bankPanel.classList.add("hidden");
	}

	renderExchangeStatsSection(exchangeReport, accent);
	renderTrocExchangeStatsSection(trocExchangeReport, accent);
}

/**
 * Section "Échanges monétaires" (dette/libre + smartphone uniquement, voir
 * StatsService.computeExchangeAndMoneyReport) - demandée par un utilisateur
 * (27/09/2026) : nombre global d'échanges et sa répartition dans le temps et
 * parmi les joueurs, valeur des échanges par tour, masse monétaire détaillée
 * (création/destruction par tour) et "accès à la monnaie" (ratio masse/
 * joueurs actifs), avec moyennes et médianes partout où c'est demandé.
 * `exchangeReport` vaut `null` si l'appel a échoué (jeu ancien sans cette
 * route côté serveur, etc.) et `exchangeReport.applicable` vaut faux pour le
 * troc ou toute partie sans smartphone - dans les deux cas, la section entière
 * reste masquée plutôt que de montrer un graphique vide.
 */
function renderExchangeStatsSection(exchangeReport, accent) {
	const t = window.GecoI18n.t;
	const section = el("exchangeStatsSection");
	const applicable = exchangeReport && exchangeReport.applicable;
	section.classList.toggle("hidden", !applicable);
	if (!applicable) return;

	const stats = exchangeReport.exchangeStats;
	const massDetail = exchangeReport.moneyMassDetail;

	el("exchangeStatCards").innerHTML = `
		<div class="stat-card"><span class="stat-icon" data-icon="credit"></span><div><span class="stat-value">${stats.globalCount}</span><span class="stat-label">${t("report.exchange_stat_count")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bank"></span><div><span class="stat-value">${stats.globalValue}</span><span class="stat-label">${t("report.exchange_stat_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.averageValuePerExchange}</span><span class="stat-label">${t("report.exchange_stat_avg_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.medianValuePerExchange}</span><span class="stat-label">${t("report.exchange_stat_median_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.averageCountPerTurn}</span><span class="stat-label">${t("report.exchange_stat_avg_per_turn")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.medianCountPerTurn}</span><span class="stat-label">${t("report.exchange_stat_median_per_turn")}</span></div></div>`;
	renderIcons(el("exchangeStatCards"));

	el("moneyMassDetailStatCards").innerHTML = `
		<div class="stat-card"><span class="stat-icon" data-icon="users"></span><div><span class="stat-value">${massDetail.averageMassPerPlayer}</span><span class="stat-label">${t("report.mass_stat_avg_per_player")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="users"></span><div><span class="stat-value">${massDetail.medianMassPerPlayer}</span><span class="stat-label">${t("report.mass_stat_median_per_player")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bank"></span><div><span class="stat-value">${massDetail.averageMassDelta}</span><span class="stat-label">${t("report.mass_stat_avg_delta")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bank"></span><div><span class="stat-value">${massDetail.medianMassDelta}</span><span class="stat-label">${t("report.mass_stat_median_delta")}</span></div></div>`;
	renderIcons(el("moneyMassDetailStatCards"));

	if (typeof Chart === "undefined") return;

	if (reportCharts.exchangeByTurn) reportCharts.exchangeByTurn.destroy();
	if (reportCharts.exchangeByPlayer) reportCharts.exchangeByPlayer.destroy();
	if (reportCharts.moneyMassDelta) reportCharts.moneyMassDelta.destroy();
	if (reportCharts.moneyMassPerPlayer) reportCharts.moneyMassPerPlayer.destroy();

	// Nombre d'échanges (barres) + valeur des échanges (ligne, second axe) par
	// tour - deux mesures demandées ensemble par l'utilisateur ("la répartition
	// de ces échanges dans le temps... la valeur des échanges... à chaque tour").
	reportCharts.exchangeByTurn = trackChart(el("chartExchangeByTurn"), {
		data: {
			labels: stats.byTurn.map((p) => t("game.chart_turn_label", { n: p.turn })),
			datasets: [
				{
					type: "bar", label: t("report.exchange_chart_count_legend"),
					data: stats.byTurn.map((p) => p.count), backgroundColor: accent, yAxisID: "y", order: 2,
				},
				{
					type: "line", label: t("report.exchange_chart_value_legend"),
					data: stats.byTurn.map((p) => p.totalValue), borderColor: "#f97316", yAxisID: "y1",
					tension: 0.3, order: 1,
				},
			],
		},
		options: {
			plugins: { legend: { display: true, position: "top", labels: { boxWidth: 20, font: { size: 11 } } } },
			scales: {
				y: { beginAtZero: true, position: "left", title: { display: true, text: t("report.exchange_chart_count_axis") } },
				y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: t("report.exchange_chart_value_axis") } },
			},
			maintainAspectRatio: false,
		},
	});

	// Répartition des échanges parmi les joueurs (une transaction compte une
	// fois pour l'acheteur ET une fois pour le vendeur - voir la Javadoc de
	// StatsService.PlayerExchangeStat).
	reportCharts.exchangeByPlayer = trackChart(el("chartExchangeByPlayer"), {
		type: "bar",
		data: {
			labels: stats.byPlayer.map((p) => p.playerName),
			datasets: [{ label: t("report.exchange_chart_count_legend"), data: stats.byPlayer.map((p) => p.count), backgroundColor: accent }],
		},
		options: {
			plugins: { legend: { display: false } },
			scales: { y: { beginAtZero: true }, x: { ticks: { autoSkip: false, maxRotation: 60, minRotation: 45 } } },
			maintainAspectRatio: false,
		},
	});

	// Création/destruction monétaire par tour (variation de la masse depuis le
	// tour précédent) - barres positives = création nette, négatives =
	// destruction nette. Demandé explicitement : "la masse monétaire globale
	// en circulation (création et destruction) au cours de la partie et à
	// chaque tour".
	reportCharts.moneyMassDelta = trackChart(el("chartMoneyMassDelta"), {
		type: "bar",
		data: {
			labels: massDetail.points.map((p) => t("game.chart_turn_label", { n: p.turn })),
			datasets: [{
				label: t("report.mass_chart_delta_legend"), data: massDetail.points.map((p) => p.massDelta),
				backgroundColor: massDetail.points.map((p) => (p.massDelta >= 0 ? "#16a34a" : "#dc2626")),
			}],
		},
		options: {
			plugins: { legend: { display: false } },
			scales: { y: { title: { display: true, text: t("report.chart_money_mass_axis") } } },
			maintainAspectRatio: false,
		},
	});

	// "Accès à la monnaie" : ratio masse monétaire globale / joueurs actifs à
	// chaque tour - demandé explicitement par l'utilisateur.
	reportCharts.moneyMassPerPlayer = trackChart(el("chartMoneyMassPerPlayer"), {
		type: "line",
		data: {
			labels: massDetail.points.map((p) => t("game.chart_turn_label", { n: p.turn })),
			datasets: [{ data: massDetail.points.map((p) => p.massPerPlayer), borderColor: accent, fill: false, tension: 0.3 }],
		},
		options: {
			plugins: { legend: { display: false } },
			scales: { y: { beginAtZero: true, title: { display: true, text: t("report.chart_money_mass_axis") } } },
			maintainAspectRatio: false,
		},
	});
}

/**
 * Section "Échanges troc" (11/10/2026, parité des écrans Statistiques
 * demandée par l'utilisateur - voir docs/03-architecture-technique.md) :
 * équivalent troc de renderExchangeStatsSection ci-dessus - échanges
 * carte-contre-carte individuels, jamais de sous-section "masse monétaire
 * détaillée" (le troc n'en a aucune, voir plugins/troc/manifest.json,
 * hasMoneyMass: false). `trocExchangeReport` vaut `null` si l'appel a
 * échoué et `trocExchangeReport.applicable` vaut faux pour tout système
 * autre que le troc, ou un troc sans smartphone - dans les deux cas, la
 * section entière reste masquée plutôt que de montrer un graphique vide.
 */
function renderTrocExchangeStatsSection(trocExchangeReport, accent) {
	const t = window.GecoI18n.t;
	const section = el("trocExchangeStatsSection");
	const applicable = trocExchangeReport && trocExchangeReport.applicable;
	section.classList.toggle("hidden", !applicable);
	if (!applicable) return;

	const stats = trocExchangeReport.exchangeStats;

	el("trocExchangeStatCards").innerHTML = `
		<div class="stat-card"><span class="stat-icon" data-icon="repeat"></span><div><span class="stat-value">${stats.globalCount}</span><span class="stat-label">${t("report.troc_exchange_stat_count")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="repeat"></span><div><span class="stat-value">${stats.globalValue}</span><span class="stat-label">${t("report.troc_exchange_stat_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.averageValuePerExchange}</span><span class="stat-label">${t("report.troc_exchange_stat_avg_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.medianValuePerExchange}</span><span class="stat-label">${t("report.troc_exchange_stat_median_value")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.averageCountPerTurn}</span><span class="stat-label">${t("report.troc_exchange_stat_avg_per_turn")}</span></div></div>
		<div class="stat-card"><span class="stat-icon" data-icon="bar-chart"></span><div><span class="stat-value">${stats.medianCountPerTurn}</span><span class="stat-label">${t("report.troc_exchange_stat_median_per_turn")}</span></div></div>`;
	renderIcons(el("trocExchangeStatCards"));

	if (typeof Chart === "undefined") return;

	if (reportCharts.trocExchangeByTurn) reportCharts.trocExchangeByTurn.destroy();
	if (reportCharts.trocExchangeByPlayer) reportCharts.trocExchangeByPlayer.destroy();

	// Même structure que chartExchangeByTurn (dette/libre) - nombre d'échanges
	// (barres) + valeur troc des échanges (ligne, second axe) par tour.
	reportCharts.trocExchangeByTurn = trackChart(el("chartTrocExchangeByTurn"), {
		data: {
			labels: stats.byTurn.map((p) => t("game.chart_turn_label", { n: p.turn })),
			datasets: [
				{
					type: "bar", label: t("report.exchange_chart_count_legend"),
					data: stats.byTurn.map((p) => p.count), backgroundColor: accent, yAxisID: "y", order: 2,
				},
				{
					type: "line", label: t("report.troc_exchange_chart_value_legend"),
					data: stats.byTurn.map((p) => p.totalValue), borderColor: "#f97316", yAxisID: "y1",
					tension: 0.3, order: 1,
				},
			],
		},
		options: {
			plugins: { legend: { display: true, position: "top", labels: { boxWidth: 20, font: { size: 11 } } } },
			scales: {
				y: { beginAtZero: true, position: "left", title: { display: true, text: t("report.exchange_chart_count_axis") } },
				y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: t("report.troc_exchange_chart_value_axis") } },
			},
			maintainAspectRatio: false,
		},
	});

	// Répartition des échanges parmi les joueurs - une transaction compte une
	// fois pour l'acheteur ET une fois pour le vendeur (même convention que
	// StatsService.PlayerExchangeStat/TrocPlayerExchangeStat).
	reportCharts.trocExchangeByPlayer = trackChart(el("chartTrocExchangeByPlayer"), {
		type: "bar",
		data: {
			labels: stats.byPlayer.map((p) => p.playerName),
			datasets: [{ label: t("report.exchange_chart_count_legend"), data: stats.byPlayer.map((p) => p.count), backgroundColor: accent }],
		},
		options: {
			plugins: { legend: { display: false } },
			scales: { y: { beginAtZero: true }, x: { ticks: { autoSkip: false, maxRotation: 60, minRotation: 45 } } },
			maintainAspectRatio: false,
		},
	});
}

// ---------- Minuteur de tour synchronisé (Phase C) ----------
// Le temps restant se calcule à partir de deux valeurs partagées par le serveur
// (turnDurationSeconds, turnStartedAtEpochMs) plutôt que d'un décompte local : ainsi,
// deux navigateurs ouverts sur la même partie affichent le même temps restant, à la
// seconde près, sans avoir à échanger de messages "tick" en continu.
const TIMER_RING_CIRCUMFERENCE = 2 * Math.PI * 52;

// Remonté par un utilisateur (écran Paramètres) : réglages globaux (langue par
// défaut déjà gérée par i18n.js, son ici) - rafraîchis au démarrage et après
// toute modification depuis l'écran Paramètres, voir renderSettingsView().
let mAppSettings = { defaultLanguage: "fr", soundMuted: false, soundVolume: 100, protectionEnabled: false };

// BUG TROUVÉ ET CORRIGÉ (21/09/2026, remonté par l'utilisateur : "le son du
// sifflet sur l'application de l'animateur n'est pas constant [...] il
// arrive un moment où le son repasse à son niveau le plus fort, au cours de
// la partie"). Cause racine : chaque écran Paramètres réutilisait la copie
// EN MÉMOIRE de mAppSettings (chargée à l'ouverture de CET onglet) pour
// reconstruire l'objet complet attendu par PUT /api/settings (voir
// Dtos.UpdateSettingsRequest, aucun champ optionnel côté serveur) - un AUTRE
// onglet/appareil resté ouvert plus longtemps, avec donc une copie plus
// ancienne (ex. soundVolume avant qu'on le baisse depuis un autre poste),
// écrasait silencieusement TOUT réglage changé entretemps ailleurs dès qu'il
// enregistrait lui-même un changement, même totalement indépendant (ex.
// changer la langue par défaut réécrivait un soundVolume périmé). Repart
// désormais systématiquement de l'état RÉEL du serveur juste avant d'écrire,
// plutôt que de la copie potentiellement obsolète déjà en mémoire - seul le
// champ réellement modifié est fourni par l'appelant, tout le reste vient de
// cette lecture fraîche.
async function patchServerSettings(pPartialUpdate) {
	const current = await Api.getSettings();
	// Ne garde que les six champs attendus par Dtos.UpdateSettingsRequest -
	// current contient aussi currentVersion (lecture seule, jamais accepté en
	// écriture), qu'il ne faut donc jamais renvoyer tel quel.
	const merged = {
		defaultLanguage: current.defaultLanguage, soundMuted: current.soundMuted,
		soundVolume: current.soundVolume, updateCheckUrl: current.updateCheckUrl,
		protectionEnabled: current.protectionEnabled, gameMode: current.gameMode,
		debugModeOverride: current.debugModeOverride,
		...pPartialUpdate,
	};
	await Api.updateSettings(merged);
	mAppSettings = { ...current, ...merged };
	return mAppSettings;
}
// Étape 3, mode smartphone (écran Paramètres) : onglet actif du panneau des
// trois tableaux (Cartes/Visuels/Avatars) - voir renderCatalogsPanel().
let mSettingsCatalogKind = "cartes";
// Cache du GET /api/network-info (adresses locales + port HTTPS) - remonté par
// un utilisateur (27/08/2026, premier test réel sur téléphone) : le lien
// personnel d'un joueur ne doit JAMAIS être construit à partir de
// window.location.origin (ça vaudrait "localhost" si l'animateur consulte le
// tableau de bord via localhost - inutilisable depuis un autre appareil).
// Voir buildPlayerLink() ci-dessous. Mis en cache car appelé à chaque clic sur
// le lien "🔗" d'un joueur, pas seulement depuis l'écran "Connexion joueurs".
let mNetworkInfoCache = null;
async function getCachedNetworkInfo() {
	if (!mNetworkInfoCache) mNetworkInfoCache = await Api.getNetworkInfo();
	return mNetworkInfoCache;
}
// Construit le lien personnel d'un joueur (voir Player.accessToken) en HTTPS
// + IP locale quand c'est possible (nécessaire pour que le scan caméra
// d'achat de cartes, étape 3, fonctionne directement depuis ce lien - une
// page chargée en HTTPS peut tout faire qu'une page HTTP peut faire, jamais
// l'inverse) ; repli en HTTP si le certificat n'a pas pu être généré sur
// cette installation (le reste de la page fonctionne quand même, seul le
// scan caméra serait alors indisponible).
async function buildPlayerLink(gameId, accessToken) {
	const info = await getCachedNetworkInfo();
	const addr = (info.addresses || []).find((a) => a.likelyHotspotOrLan) || (info.addresses || [])[0];
	if (!addr) {
		// Aucune adresse réseau détectée : dernier recours, l'origine actuelle
		// (mieux qu'un lien qui ne se construit pas du tout, même si ce sera
		// "localhost" si c'est ce que l'animateur utilise).
		return `${window.location.origin}/player-view.html?gameId=${gameId}&token=${accessToken}`;
	}
	const scheme = info.httpsPort ? "https" : "http";
	const port = info.httpsPort || (location.port || "7000");
	return `${scheme}://${addr.address}:${port}/player-view.html?gameId=${gameId}&token=${accessToken}`;
}
async function refreshAppSettings() {
	try {
		const res = await fetch("/api/settings");
		if (res.ok) mAppSettings = await res.json();
	} catch (err) {
		console.warn("Réglages indisponibles, valeurs par défaut conservées.", err);
	}
}

// Remonté par un utilisateur : un coup de sifflet (comme dans un match de foot)
// doit accompagner chaque démarrage/arrêt du compte à rebours. Fichier fourni par
// l'utilisateur, déposé dans public/sounds/whistle.mp3 - joué directement, un seul
// et même son pour le démarrage et l'arrêt (la demande décrit un seul coup de
// sifflet, pas deux sons distincts).
function playWhistle(kind) {
	// Remonté par un utilisateur (écran Paramètres) : le son peut être coupé
	// entièrement, ou son volume réglé - s'applique aussi bien au fichier fourni
	// qu'au secours synthétisé (voir playSynthesizedWhistle).
	if (mAppSettings.soundMuted) return;
	try {
		// new Audio() à chaque appel plutôt qu'une instance unique réutilisée :
		// permet à deux sifflets rapprochés (ex. Pause puis Reprendre coup sur
		// coup) de se superposer proprement, sans que le second coupe le premier
		// en cours de lecture.
		const audio = new Audio("/sounds/whistle.mp3");
		audio.volume = Math.max(0, Math.min(100, mAppSettings.soundVolume)) / 100;
		audio.play().catch((err) => {
			// Lecture bloquée (ex. navigateur qui exige une interaction utilisateur
			// préalable) ou fichier introuvable : secours synthétisé plutôt que de
			// rester silencieux.
			console.error("Lecture du sifflet impossible, secours synthétisé :", err);
			playSynthesizedWhistle(kind);
		});
	} catch (err) {
		playSynthesizedWhistle(kind);
	}
}

// Secours si le fichier audio ne peut pas être lu (voir playWhistle ci-dessus) :
// un sifflet synthétisé directement via l'API Web Audio (une tonalité brève et
// aiguë), pour ne jamais rester silencieux.
let mAudioCtx = null;
function playSynthesizedWhistle(kind) {
	try {
		if (!mAudioCtx) mAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
		if (mAudioCtx.state === "suspended") mAudioCtx.resume();
		const now = mAudioCtx.currentTime;
		// Remonté par un utilisateur (écran Paramètres) : le volume réglé s'applique
		// aussi au secours synthétisé - 0.25 était le pic de gain d'origine (volume
		// 100%), mis à l'échelle du réglage courant.
		const peakGain = 0.25 * (Math.max(0, Math.min(100, mAppSettings.soundVolume)) / 100);
		function blast(startAt, durationSec) {
			const osc = mAudioCtx.createOscillator();
			const gain = mAudioCtx.createGain();
			osc.connect(gain);
			gain.connect(mAudioCtx.destination);
			osc.type = "square";
			osc.frequency.setValueAtTime(2200, startAt);
			gain.gain.setValueAtTime(0.0001, startAt);
			gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peakGain), startAt + 0.02);
			gain.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);
			osc.start(startAt);
			osc.stop(startAt + durationSec);
		}
		if (kind === "start")
		// Un seul coup de sifflet, comme un coup d'envoi.
			blast(now, 0.35);
		else
		// Deux coups brefs, comme un coup de sifflet final.
		{
			blast(now, 0.18);
			blast(now + 0.25, 0.2);
		}
	} catch (err) {
		// Le son est un agrément, pas une fonctionnalité critique : une erreur ici
		// (navigateur trop ancien, API Web Audio bloquée...) ne doit jamais empêcher
		// le chrono lui-même de fonctionner.
		console.error("Son du chrono indisponible :", err);
	}
}

// Remonté par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 8) :
// l'animation plein écran "Stop !" ne se déclenche pas sur les téléphones au
// tout DERNIER tour d'une partie dette+smartphone. Relecture complète des
// deux chemins qui l'annoncent (clic manuel "Fin de tour" et expiration
// naturelle du chrono, ci-dessous) ainsi que de isTradingAllowed/
// markTurnEndAnnounced côté serveur : aucune des deux ne teste explicitement
// turnNumber par rapport à nbTurnsPlanned avant d'appeler Api.announceTurnEnd
// - le chemin est donc, par construction, identique pour le dernier tour et
// pour les précédents. Hypothèse retenue, documentée ici plutôt que de
// laisser le correctif en suspens (non reproduit en conditions contrôlées
// dans cet environnement, sans plusieurs vrais téléphones/WebSocket) :
// Api.announceTurnEnd(...) était un appel "fire-and-forget" SANS AUCUNE
// nouvelle tentative - une seule erreur réseau (déjà documentée comme un cas
// fréquent dans ce projet, voir CLAUDE.md "accrocs wifi") suffit à perdre
// silencieusement la diffusion WS "turn_ending" vers les téléphones, sans
// aucun indice visible pour l'animateur (juste une ligne dans la console du
// navigateur). Le DERNIER tour d'une partie est statistiquement le moment le
// plus chargé (plusieurs achats/ventes de dernière minute, bilan des
// crédits, inventaires de fin de partie, souvent beaucoup de trafic réseau
// simultané) - un échec transitoire y est donc plus probable qu'à un tour
// ordinaire, ce qui correspondrait au symptôme observé ("au tout dernier
// tour" plutôt que "parfois, n'importe quand"). Corrigé en ajoutant une
// nouvelle tentative (une seule, après un court délai) avant d'abandonner -
// la même robustesse que ce fire-and-forget méritait déjà, dernier tour ou
// pas.
async function announceTurnEndWithRetry(gameId) {
	try {
		await Api.announceTurnEnd(gameId);
	} catch (err) {
		console.error("Annonce \"fin de tour\" (animation smartphone) : premier essai échoué, nouvelle tentative :", err);
		try {
			await new Promise((r) => setTimeout(r, 800));
			await Api.announceTurnEnd(gameId);
		} catch (err2) {
			console.error("Annonce \"fin de tour\" (animation smartphone) impossible après 2 tentatives :", err2);
		}
	}
}

function startTurnTimer(game) {
	stopTurnTimer();
	// Remonté par un utilisateur : coup de sifflet parasite en cliquant sur
	// "Valider et faire renaître" dans l'assistant, une fois le tour déjà
	// terminé. Cause réelle : chaque enregistrement d'événement déclenche une
	// notification WebSocket qui rafraîchit le tableau de bord (renderGameDetail
	// -> startTurnTimer), et endToastShown était réinitialisé à CHAQUE appel -
	// pas seulement quand un nouveau tour démarre vraiment. Résultat : tant que
	// le compte à rebours restait à 0 (le tour suivant n'a pas encore démarré),
	// chaque étape validée dans l'assistant rejouait le sifflet de fin de tour
	// et retentait de rouvrir l'assistant. Ne réinitialiser que si on suit
	// effectivement un tour différent de la dernière fois (turnStartedAtEpochMs
	// a changé) règle ça sans perdre le sifflet "une fois par vraie fin de tour".
	if (state.timer.lastTurnStartedAt !== game.turnStartedAtEpochMs) {
		state.timer.endToastShown = false;
		state.timer.lastTurnStartedAt = game.turnStartedAtEpochMs;
	}
	// Remonté par un utilisateur : la pause est désormais un vrai état partagé,
	// stocké côté serveur (game.pausedRemainingSeconds), plutôt qu'un indicateur
	// purement local à ce navigateur - le libellé du bouton reflète cet état.
	el("btnTimerPause").textContent = game.pausedRemainingSeconds != null ? "Reprendre" : "Pause";

	const update = () => {
		let remaining;
		if (game.pausedRemainingSeconds != null) {
			// En pause : le temps restant est figé côté serveur, on ne le recalcule
			// pas depuis turnStartedAtEpochMs (qui ne représente plus le temps réel
			// écoulé pendant que la pause est active).
			remaining = game.pausedRemainingSeconds;
		} else {
			const elapsedSeconds = (Date.now() - game.turnStartedAtEpochMs) / 1000;
			remaining = Math.max(0, game.turnDurationSeconds - elapsedSeconds);
		}
		const mins = Math.floor(remaining / 60);
		const secs = Math.floor(remaining % 60);
		el("timerText").textContent = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
		const fraction = game.turnDurationSeconds > 0 ? remaining / game.turnDurationSeconds : 0;
		el("timerRingProgress").style.strokeDashoffset = TIMER_RING_CIRCUMFERENCE * (1 - fraction);

		// Remonté par un utilisateur : une info-bulle "Fin de tour" doit apparaître
		// 3 secondes à chaque fois que le compte à rebours arrive à 0 - une seule fois
		// par tour (endToastShown évite de la redéclencher à chaque tick suivant, le
		// compte restant bloqué à 0 jusqu'à ce que l'animateur agisse). L'assistant de
		// fin de tour s'ouvre aussi automatiquement à ce moment-là - mais jamais
		// pendant une pause (le compte à rebours étant figé, ce serait un
		// déclenchement à retardement dès la reprise, pas immédiat).
		if (remaining <= 0 && !state.timer.endToastShown && game.pausedRemainingSeconds == null) {
			state.timer.endToastShown = true;
			playWhistle("stop");
			// Animation "Stop !" plein écran sur les smartphones (10/10/2026) -
			// remonté par l'utilisateur. `update` n'est pas async (appelée à
			// chaque tick par setInterval) : appel "fire-and-forget", comme les
			// autres notifications WebSocket de ce fichier - une erreur réseau
			// ne doit jamais bloquer l'affichage local de l'info-bulle/
			// l'ouverture de l'assistant juste en dessous, qui restent
			// strictement inchangés quoi qu'il arrive côté serveur.
			announceTurnEndWithRetry(state.currentGameId);
			const toast = el("turnEndToast");
			// Remonté par un utilisateur, avec un document de spécification détaillé :
			// au dernier tour de la partie, l'info-bulle affiche "Fin du dernier tour"
			// plutôt que le "Fin de tour" habituel.
			toast.textContent = game.turnNumber >= game.nbTurnsPlanned
				? window.GecoI18n.t("game.toast_end_last_turn") : window.GecoI18n.t("game.toast_end_turn");
			toast.classList.remove("hidden");
			setTimeout(() => { toast.classList.add("hidden"); toast.textContent = window.GecoI18n.t("game.toast_end_turn"); }, 3000);
			openEndOfTurnWizard();
		}
	};
	update();
	state.timer.intervalId = setInterval(update, 1000);
}

function stopTurnTimer() {
	if (state.timer.intervalId) clearInterval(state.timer.intervalId);
	state.timer.intervalId = null;
}

// ---------- Assistant de fin de tour (Phase C) ----------
// Remplace l'ancien bouton "Nouveau tour" qui enregistrait l'événement immédiatement :
// suit maintenant la séquence de la maquette (résumé du tour -> décès -> nouveaux-nés
// -> préparation) avant de réellement faire avancer le tour.
async function openEndOfTurnWizard() {
	// Remonté par un utilisateur (avec capture d'écran à l'appui) : "boucle
	// infinie" qui repropose sans arrêt le bilan des joueurs endettés. Vraie
	// cause trouvée : le canal WebSocket renvoie ses messages à TOUS les clients
	// connectés, y compris celui qui vient de provoquer le changement lui-même
	// (ex: un enregistrement d'événement depuis l'assistant) - chaque message
	// reçu rappelle renderGameDetail(), qui rappelle startTurnTimer(), qui
	// réinitialise le indicateur "info-bulle déjà affichée pour ce tour". Tant
	// que le compte à rebours reste bloqué à 0 (aucun nouveau tour enregistré,
	// ce qui est précisément le cas pendant tout l'entre-deux-tours), le tick
	// suivant du minuteur redéclenchait donc l'assistant depuis le début. Garde-
	// fou direct ici : ne jamais rouvrir l'assistant s'il est déjà ouvert, quelle
	// que soit la cause qui a tenté de le redéclencher.
	if (state.wizardOpen) return;
	state.wizardOpen = true;

	// BUG TROUVÉ (remonté par l'utilisateur, 07/09/2026 : "les résultats sont
	// tous faux dès le premier tour", touchant TOUS les joueurs à la fois, pas
	// un joueur en particulier) : cette fonction lisait state.currentGame
	// directement, sans jamais le rafraîchir à cet instant précis - avec des
	// tours courts (3 minutes dans le cas testé), le minuteur du NOUVEAU tour
	// peut retomber à 0 et redéclencher automatiquement cet assistant AVANT que
	// la diffusion temps réel du tour précédent (qui vient tout juste
	// d'enregistrer les points de contrôle WEALTH_CHECKPOINT de chaque joueur,
	// voir renderStep4) n'ait eu le temps de rafraîchir state.currentGame côté
	// client - computeLastKnownLibreCoins() travaillait alors sur un
	// game.events INCOMPLET, manquant les tout derniers points de contrôle,
	// pour TOUS les joueurs à la fois (pas un seul en particulier, cohérent
	// avec le symptôme observé). Corrigé : une récupération fraîche explicite
	// ici, avant tout calcul de pré-remplissage - jamais de dépendance à un
	// état potentiellement pas encore synchronisé.
	state.currentGame = await Api.getGame(state.currentGameId);

	const game = state.currentGame;
	const dlg = el("dlg");
	const t = window.GecoI18n.t;

	// Les boutons génériques de la boîte de dialogue (Annuler/Valider) ne conviennent
	// pas à un assistant à plusieurs étapes : on les masque et on injecte nos propres
	// boutons "Continuer" à l'intérieur de #dlgBody, étape par étape.
	// Remonté par un utilisateur (à plusieurs reprises) : pas de bouton "Fermer"
	// pendant l'entre-deux-tours - l'assistant doit être suivi jusqu'au bout, sans
	// échappatoire qui laisserait la partie dans un état à moitié traité. Ça n'est
	// plus nécessaire maintenant que la cause réelle du blocage ("Ne peut pas
	// payer" fermant tout l'assistant par erreur) est corrigée : il n'y a plus de
	// raison de vouloir sortir en cours de route.
	el("dlgOk").classList.add("hidden");
	el("dlgCancel").classList.add("hidden");
	const restoreDefaultButtons = () => {
		el("dlgOk").classList.remove("hidden");
		el("dlgCancel").classList.remove("hidden");
		el("dlgCancel").textContent = t("common.cancel");
	};

	// Bug réel trouvé suite à un retour utilisateur (capture d'écran à l'appui) :
	// un "Valider" fantôme, sans effet, restait visible en revenant à une étape de
	// l'assistant depuis un sous-formulaire (ex. "Ne peut pas payer") - car ce
	// sous-formulaire passe par openDialog(), qui rend systématiquement "Valider"
	// visible (comportement voulu pour les dialogues normaux), sans que rien ne le
	// recache au retour dans l'assistant. Chaque étape de l'assistant appelle
	// désormais cette fonction en tout premier, plutôt que de compter sur le seul
	// appel initial fait par openEndOfTurnWizard() - une garantie plus robuste,
	// qui tient peu importe le chemin emprunté pour atteindre l'étape.
	const hideGenericButtons = () => {
		el("dlgOk").classList.add("hidden");
		el("dlgCancel").classList.add("hidden");
	};

	// Bug réel trouvé suite à un retour utilisateur : contrairement à openDialog(),
	// cet assistant ne réinitialise jamais le gestionnaire de soumission du
	// formulaire #dlgForm - il restait donc accroché à celui laissé par la
	// DERNIÈRE boîte de dialogue ouverte via openDialog() (ex: "+ Joueur",
	// "Renommer"...). Une simple touche Entrée dans un champ de l'assistant
	// (ex: le montant d'un nouveau crédit) déclenchait alors une soumission
	// implicite du formulaire, exécutant ce gestionnaire périmé et fermant tout,
	// sans jamais exécuter le vrai code de l'étape en cours. On neutralise
	// explicitement toute soumission pendant la durée de l'assistant : chaque
	// étape gère elle-même ses propres boutons (tous en type="button").
	el("dlgForm").onsubmit = (e) => e.preventDefault();

	let selectedDeathIds = [];
	// Remonté par un utilisateur : nouvel ordre des étapes en monnaie libre -
	// l'inventaire en JETONS de TOUS les joueurs actifs (mourants ET survivants)
	// se fait maintenant en premier, avant même de savoir qui meurt vraiment
	// (au sens "déclenche un événement de mort") - ainsi le contrôle de collecte
	// (déclaré vs masse monétaire réelle) se vérifie AVANT que quoi que ce soit
	// ne modifie la masse monétaire, plutôt qu'en même temps que la mort/
	// renaissance comme précédemment (source de confusion : la mort applique
	// à la fois un retrait ET un bonus, les deux mélangés dans une seule
	// étape rendaient le contrôle difficile à interpréter). Clé = id joueur,
	// valeur = { weak, medium, strong }.
	let allPlayersMoneyInventory = {};

	// Étape 3, monnaie libre : historique des transactions smartphone de cette
	// partie (voir Api.getTransactions), chargé une seule fois à l'ouverture de
	// l'assistant plutôt qu'à chaque passage par renderStepAllPlayersMoney -
	// utilisé pour pré-remplir automatiquement le bilan de chaque joueur (voir
	// computeLibrePrefill ci-dessous). Tableau vide (pas d'erreur bloquante) si
	// le chargement échoue - l'assistant reste utilisable, juste sans pré-
	// remplissage, comme avant cette fonctionnalité.
	let allTransactionsThisGame = [];

	// Étape 3, monnaie libre : dernier solde en jetons connu d'un joueur, à
	// partir du plus récent événement WEALTH_CHECKPOINT/DEATH/QUIT le
	// concernant dans l'historique (voir game.events, déjà chargé). Renvoie
	// {weak:0, medium:0, strong:0} si aucun de ces événements n'existe encore
	// pour ce joueur (avant le tout premier tour où cette automatisation est
	// utilisée sur cette partie, ou joueur qui vient de rejoindre) - point de
	// départ honnête plutôt qu'une valeur inventée : l'animateur peut toujours
	// corriger le champ pré-rempli si la réalité physique diffère.
	function computeLastKnownLibreCoins(playerId) {
		const relevant = game.events
			.filter((e) => (e.playerId === playerId)
				&& ["WEALTH_CHECKPOINT", "DEATH", "QUIT"].includes(e.type))
			.sort((a, b) => b.timestamp - a.timestamp);
		if (relevant.length > 0) {
			const latest = relevant[0];
			return { weak: latest.weakCoins, medium: latest.mediumCoins, strong: latest.strongCoins };
		}
		// Aucun point de contrôle encore posé pour ce joueur (typiquement : tout
		// premier tour) - remonté par l'utilisateur, avec les règles officielles
		// à l'appui (geconomicus.glibre.org/libre_money.html) : la mise en place
		// donne une dotation de départ de VALEUR 7 (voir
		// PlayerDto.hasStartingAllocation, posé par
		// GameService.dealStartingHandsForLibreIfNeeded), pas un solde de zéro.
		// BUG TROUVÉ ET CORRIGÉ (remonté par l'utilisateur, 09/09/2026) :
		// donnait un décompte par dénomination (via computeTokenBreakdown,
		// grosses coupures privilégiées) - mais en mode smartphone, la
		// dotation de départ est TOUJOURS en jetons faibles uniquement (voir
		// dealStartingHandsForLibreIfNeeded/computeDuBreakdown), et leur
		// NOMBRE suit désormais la même référence weakCoinValue-dépendante
		// que partout ailleurs (voir computeWeakJetonsPerDU) plutôt qu'une
		// simple valeur 7 à décomposer.
		const player = game.players.find((p) => p.id === playerId);
		if (player && player.hasStartingAllocation) return { weak: computeWeakJetonsPerDU(), medium: 0, strong: 0 };
		return { weak: 0, medium: 0, strong: 0 };
	}

	// Étape 3, monnaie libre : mouvement net de jetons d'un joueur pour le tour
	// EN COURS (celui que l'assistant est en train de clôturer) via les
	// transactions smartphone - vendeur : +valeur reçue, acheteur : -valeur
	// payée. Ne regarde QUE les transactions de ce tour précis (Transaction.
	// turnNumber, déjà posé côté serveur) : celles des tours précédents sont
	// déjà reflétées dans le dernier solde connu (computeLastKnownLibreCoins),
	// les compter à nouveau serait un double comptage.
	function computeThisTurnTransactionDelta(playerId) {
		return allTransactionsThisGame
			.filter((tx) => tx.turnNumber === game.turnNumber)
			.reduce((sum, tx) => {
				if (tx.sellerPlayerId === playerId) return sum + tx.totalCoinsValue;
				if (tx.buyerPlayerId === playerId) return sum - tx.totalCoinsValue;
				return sum;
			}, 0);
	}

	// Pré-remplissage complet pour un joueur (monnaie libre uniquement) :
	// dernier solde connu + mouvements smartphone de ce tour, décomposé en
	// jetons faibles/moyens/forts via le même algorithme déjà utilisé pour les
	// suggestions de DU (computeTokenBreakdown, plus bas dans ce fichier).
	function computeLibrePrefill(playerId) {
		const last = computeLastKnownLibreCoins(playerId);
		const lastValue = (last.weak + (2 * last.medium) + (4 * last.strong)) * game.weakCoinValue;
		// BUG TROUVÉ (remonté par l'utilisateur, 07/09/2026, confirmé par
		// correspondance numérique exacte sur 4 joueurs d'une vraie partie) :
		// computeThisTurnTransactionDelta() renvoie une valeur en unités
		// ABSTRAITES (voir Transaction.totalCoinsValue - jamais mise à
		// l'échelle nulle part, le système d'échange smartphone opère
		// entièrement dans cet espace abstrait) - alors que lastValue,
		// juste au-dessus, est déjà multipliée par weakCoinValue. Les
		// additionner telles quelles mélangeait deux échelles différentes :
		// sans incidence quand un joueur n'avait fait AUCUN échange ce
		// tour (delta=0, d'où "Anne"/"CC" corrects dans le rapport), mais
		// un écart exactement égal à ce delta dès qu'un échange avait eu
		// lieu (confirmé algébriquement : écart = delta, vérifié exact
		// pour les 4 joueurs du rapport - "Franck" +6, "Céline" -4).
		const total = Math.max(0, lastValue + (computeThisTurnTransactionDelta(playerId) * game.weakCoinValue));
		return computeTokenBreakdown(total, game.weakCoinValue);
	}

	// Partagée entre renderStep0() (affichage) et le retour après "Ne peut pas
	// payer" (pour savoir s'il reste encore quelqu'un à traiter) - même logique
	// dans les deux cas, un seul endroit à maintenir.
	// Recalcule à chaque appel depuis game.events (plutôt que d'utiliser une seule
	// fois turnEvents/sumBy, périmés dès que game est rafraîchi en cours de route -
	// même défaut que celui déjà corrigé pour l'inventaire des morts).
	function computeEventsSinceLastTurn() {
		const sorted = [...game.events].sort((a, b) => a.timestamp - b.timestamp);
		let lastTurnIndex = -1;
		sorted.forEach((e, i) => { if (e.type === "TURN") lastTurnIndex = i; });
		return sorted.slice(lastTurnIndex + 1);
	}

	function computeIndebtedPlayers() {
		// Remonté par un utilisateur (vrai bug, pas un souci d'affichage) : cette
		// exemption ("payé ses intérêts ce tour-ci, sera tenu de tout régler au
		// tour SUIVANT") n'a plus de sens au DERNIER tour - il n'y a pas de tour
		// suivant vers lequel reporter. Un joueur qui n'a réglé que ses intérêts
		// doit impérativement solder son crédit maintenant, avant de quitter la
		// partie, sans quoi il disparaissait purement et simplement de la liste.
		const alreadyPaidInterestThisTurn = isLastTurn ? new Set() : new Set(
			computeEventsSinceLastTurn().filter((e) => e.type === "INTEREST_ONLY").map((e) => e.playerId));
		return sortByName(game.players.filter((p) =>
			p.active && p.curDebt > 0 && !alreadyPaidInterestThisTurn.has(p.id)));
	}

	const isDebt = game.moneySystem === 1;
	// Troc (voir Game.MONEY_TROC, plugins/troc/manifest.json) : entre deux tours,
	// pas de crédits à gérer ni de DU à calculer - seulement les morts/
	// renaissances (biens) puis le renouvellement du temps de vie. Les échanges
	// eux-mêmes se font en plein tour (voir btnTrocTrade sur le tableau de bord),
	// pas ici.
	const isTroc = game.moneySystem === 2;
	// Remonté par un utilisateur : au dernier tour, l'assistant ne propose plus les
	// étapes habituelles (remboursements normaux, décès, nouveaux crédits, DU) -
	// il enchaîne directement sur la sortie de tous les joueurs puis la fin de
	// partie (voir renderEndGameInventory/renderEndGameSummary plus bas).
	const isLastTurn = game.turnNumber >= game.nbTurnsPlanned;

	// Remonté par l'utilisateur (13/09/2026, PDF "Retours_-_20260913_2.pdf") :
	// plusieurs champs de l'assistant doivent basculer en unités monétaires
	// (au lieu de jetons) SPÉCIFIQUEMENT en monnaie libre suivie par
	// smartphone - jamais en monnaie libre CLASSIQUE (sans smartphone),
	// où l'animateur compte de VRAIS jetons physiques sur la table et
	// saisit ce compte tel quel (voir CLAUDE.md, "Mode classique"). Même
	// détection que côté moteur (Event.isSmartphoneTrackedGame()) : au moins
	// un joueur actif avec une dotation de départ smartphone (voir
	// PlayerDto.hasStartingAllocation) - jamais une simple lecture de
	// AppSettings.gameMode, qui ne reflète que le réglage GLOBAL courant,
	// pas forcément celui utilisé quand CETTE partie a été créée.
	const isSmartphoneLibre = !isDebt && !isTroc
		&& game.players.some((p) => p.active && p.hasStartingAllocation);

	// Étape 3, monnaie dette + smartphone (17/09/2026, remonté par l'utilisateur :
	// "les étapes de l'assistant à l'entre deux tour sont les mêmes que pour la
	// partie en monnaie dette classique... on parle d'unités monétaires, pas de
	// jetons... il faut aussi que l'assistant ait la proposition de l'inventaire
	// des cartes des joueurs, au moment où ils meurent, au moment où ils
	// quittent la partie en fin de partie") - même détection exacte que
	// isSmartphoneLibre ci-dessus (au moins un joueur actif avec une dotation de
	// départ smartphone, voir hasStartingAllocation), jamais une lecture du
	// réglage global AppSettings.gameMode. La dette CLASSIQUE (isSmartphoneDebt
	// === false) garde le déroulé de l'assistant totalement inchangé - voir
	// renderStepDeathInventory/renderEndGameInventory ci-dessous, qui ne
	// changent de comportement QUE pour les joueurs individuellement suivis
	// (p.hasStartingAllocation), jamais pour la partie entière.
	const isSmartphoneDebt = isDebt && game.players.some((p) => p.active && p.hasStartingAllocation);

	// Étape 3, monnaie libre uniquement : charge l'historique des transactions
	// smartphone une seule fois, avant toute étape de l'assistant (voir
	// allTransactionsThisGame plus haut) - inutile en dette/troc, qui n'ont pas
	// (encore, pour le troc) cette automatisation.
	if (!isDebt && !isTroc) {
		try {
			allTransactionsThisGame = await Api.getTransactions(state.currentGameId);
		} catch (err) {
			allTransactionsThisGame = [];
		}
	}

	// Remonté par un utilisateur, avec la formule précisée (et confirmée via les
	// règles officielles - geconomicus.glibre.org/libre_money.html, qui indique
	// une moyenne de monnaie par joueur de 7 DU) : DU(t) = masse monétaire /
	// (7 × nombre de joueurs actifs), tronqué. Pur outil de calcul pour aider
	// l'animateur à distribuer physiquement les jetons - ne touche jamais
	// game.moneyMass, qui continue d'être suivi séparément par la formule de
	// convergence déjà existante (pas de double comptage).
	// Remonté par l'utilisateur (09/09/2026) : "au départ, 1 DU = 7 unités
	// monétaires" - la dotation de départ (voir la règle officielle :
	// "chaque joueur reçoit 1 billet de chacune des 3 couleurs", soit
	// 1+2+4=7) reste une constante FIXE de 7 unités monétaires par joueur -
	// weakCoinValue sert uniquement à convertir cette valeur réelle en un
	// nombre de jetons faibles physiques (voir l'appelant), jamais à mettre
	// à l'échelle la référence elle-même. Portage exact de
	// Game.computeStartingJetonsPerPlayer côté moteur.
	function computeStartingJetonsPerPlayer() {
		return Math.max(1, Math.round(7 / (game.weakCoinValue || 1)));
	}

	// (Note historique, 09/09/2026 : cette section calculait autrefois ici,
	// côté client, le taux de croissance du DU (formule TRM complète) -
	// désormais calculé UNE SEULE FOIS côté serveur, voir Game.
	// computeDuGrowthRatePerTurn/computeCurrentDU, et simplement LU depuis
	// game.currentDuValue (voir computeCurrentDU ci-dessous) - jamais
	// recalculé séparément ici, pour écarter tout risque de divergence
	// entre les deux applications si l'une des deux formules venait à être
	// mise à jour sans l'autre.)

	function computeCurrentDU() {
		// Remonté par l'utilisateur (09/09/2026) : "il faut fixer le prix
		// d'une carte de monnaie libre en DU" - le smartphone a lui aussi
		// besoin de connaître cette même valeur pour calculer ses prix.
		// Calculée désormais UNE SEULE FOIS côté serveur (voir
		// Game.computeCurrentDU) et exposée aux DEUX applications via
		// game.currentDuValue - jamais recalculée séparément ici, pour
		// écarter tout risque de divergence entre les deux si l'une des
		// deux formules venait à être mise à jour sans l'autre.
		return game.currentDuValue || 0;
	}

	// Remonté par un utilisateur, avec le document de spécification détaillé à
	// l'appui (Déroulement_partie.pdf) : l'assistant doit d'abord faire gérer le ou
	// les morts (inventaire, puis renaissance avec le DU seul), et SEULEMENT ENSUITE
	// faire gérer l'évolution du DU des autres joueurs - deux étapes bien séparées,
	// pas un seul écran combiné. Le joueur mort ne doit plus apparaître dans l'étape
	// suivante ("il a été traité à part en tout premier", cf. le document).
	// Remonté par un utilisateur : décompose une valeur (en unités de jeton
	// faible) en une suggestion concrète de jetons faibles/moyens/forts à donner
	// - pour que l'animateur sache exactement quoi remettre physiquement au
	// joueur, plutôt qu'un simple total qu'il doit reconvertir de tête. Algorithme
	// glouton (priorité aux jetons forts, puis moyens, puis faibles) : ce n'est
	// qu'une SUGGESTION qui minimise le nombre de jetons, l'animateur reste libre
	// de composer autrement du moment que la valeur totale donnée est la même.
	function computeTokenBreakdown(pTotalValue, pWeakCoinValue) {
		let units = Math.max(0, Math.round(pTotalValue / (pWeakCoinValue || 1)));
		const strong = Math.floor(units / 4);
		units -= strong * 4;
		const medium = Math.floor(units / 2);
		units -= medium * 2;
		return { weak: units, medium, strong };
	}

	// Remonté par l'utilisateur (08/09/2026) : "je pense qu'il faut changer la
	// règle de distribution du DU en commençant par les cartes fortes... il
	// n'y a qu'à distribuer le DU... qu'avec des jetons dont la valeur vaut 1
	// unité monétaire." Proposition testée par simulation (voir le fil de la
	// conversation) : la proposition initiale (jeton dont la valeur = 1 unité
	// RÉELLE, dépendant de weakCoinValue) AGGRAVAIT en réalité le problème -
	// simulation sur 5 scénarios : rejets "impossible de rendre la monnaie"
	// passés de ~9 à ~34 avec weakCoinValue=0.5, car le jeton moyen (seule
	// dénomination valant alors 1 unité réelle) ne peut JAMAIS composer une
	// valeur impaire, et le prix d'une carte faible (3, en unités ABSTRAITES,
	// FIXE quel que soit weakCoinValue) EST impair.
	// Alternative retenue après cette simulation : le DU est TOUJOURS
	// distribué en jetons FAIBLES (valeur ABSTRAITE 1, jamais 2 ni 4) -
	// la SEULE dénomination qui divise exactement tous les prix de carte
	// (3, 6, 12, 24) quelle que soit weakCoinValue.
	//
	// CONCEPTION FINALE, confirmée par l'utilisateur (09/09/2026), après
	// plusieurs itérations sur ce sujet précis cette même session : le DU
	// est une VALEUR MONÉTAIRE (voir computeCurrentDU/Game.
	// computeDuGrowthRatePerTurn - la vraie formule de la TRM, DU = c ×
	// masse monétaire / joueurs vivants), JAMAIS un nombre de jetons
	// directement. "Une fois le DU calculé (en unités monétaires), comment
	// les jetons faibles du smartphone doivent-ils en découler ?" -
	// réponse : "DU divisé par Valeur d'une pièce faible = nombre de
	// jetons à donner." Toujours en jetons FAIBLES uniquement (jamais
	// moyens ni forts - conclusion d'une itération précédente, toujours
	// valable : seule cette dénomination divise exactement tous les prix
	// de carte quelle que soit weakCoinValue).
	function computeDuBreakdown(pDuValue) {
		const weak = Math.max(0, Math.round(pDuValue / (game.weakCoinValue || 1)));
		return { weak, medium: 0, strong: 0 };
	}

	// BUG TROUVÉ ET CORRIGÉ (11/09/2026, audit + test réel bout-en-bout) :
	// cette fonction était appelée à deux endroits (computeLibrePrefill,
	// renderStepOtherDU) mais n'était plus définie nulle part dans ce fichier -
	// "ReferenceError: computeWeakJetonsPerDU is not defined", plantant
	// SYSTÉMATIQUEMENT l'étape "Distribution du DU" dès qu'il restait au moins
	// un survivant (donc à quasiment CHAQUE tour d'une partie en monnaie libre
	// smartphone) - confirmé en pilotant l'app réelle dans un navigateur,
	// jamais détecté par les seuls appels API directs (qui contournent ce
	// code JS). Portage EXACT de Game.computeStartingJetonsPerPlayer() côté
	// moteur (même formule, même garde-fou weakCoinValue==0) : la dotation de
	// départ fixe de 7 unités monétaires, convertie en nombre de jetons
	// faibles via "Valeur d'une pièce faible" - jamais recalculée séparément
	// ici avec une formule qui pourrait diverger de celle du serveur.
	function computeWeakJetonsPerDU() {
		return Math.max(1, Math.round(7 / (game.weakCoinValue || 1)));
	}

	// Arrondi à 2 décimales pour l'affichage d'une valeur monétaire (jamais
	// utilisé pour un compte de jetons, toujours entier) - évite les longues
	// décimales binaires (ex. 0.30000000000000004) quand weakCoinValue n'est
	// pas un nombre "rond".
	function round2(pValue) {
		return Math.round(pValue * 100) / 100;
	}

	// Remonté par un utilisateur (21/09/2026, retour après une vraie partie en
	// monnaie libre + smartphone) : "sur l'écran de l'assistant et sur l'écran
	// des joueurs qui ont un score avec xxx,5 arrondi à l'entier supérieur.
	// Par exemple : 53,5 devient 54". Vise à tomber juste avec la masse
	// monétaire globale une fois affiché à l'animateur/au joueur (l'arrondi
	// EXACT à .5 vient de weakCoinValue fractionnaire, ex. 0.5, combiné à un
	// nombre impair de jetons faibles). Volontairement ciblé sur le cas
	// EXACT ".5" plutôt qu'un arrondi général à l'entier : ne touche donc
	// jamais un montant qui n'est pas pile sur une moitié d'unité (ex. 53,3
	// reste 53,3) - round2() reste la seule fonction utilisée pour tout le
	// reste (fin de partie, inventaire de mort individuelle...), volontairement
	// PAS modifiée ici pour ne pas changer ces autres écrans, non concernés
	// par ce retour.
	function roundUpIfExactlyHalf(pValue) {
		const rounded = round2(pValue);
		const fraction = rounded - Math.floor(rounded);
		return Math.abs(fraction - 0.5) < 1e-9 ? Math.ceil(rounded) : rounded;
	}

	// Étape 1 (nouvel ordre demandé par un utilisateur) : inventaire en JETONS de
	// TOUS les joueurs actifs, mourants et survivants confondus - avant même de
	// déclencher quoi que ce soit. Objectif : établir un contrôle de collecte
	// propre (déclaré vs masse monétaire réelle) AVANT que la mort ne vienne
	// modifier la masse monétaire (retrait de l'inventaire + bonus de
	// renaissance), ce qui rendait le contrôle difficile à interpréter quand
	// les deux étaient mélangés dans la même étape.
	function renderStepAllPlayersMoney() {
		hideGenericButtons();
		// BUG TROUVÉ ET CORRIGÉ (04/10/2026, voir PlayerDto.quit) : un joueur qui
		// a quitté en libre+strict TRM+smartphone continue de toucher le DU
		// chaque tour (décision utilisateur) - exclu d'ici (p.active seul), son
		// solde RÉEL n'était jamais lu dans allPlayersMoneyInventory, repliant
		// silencieusement sur {weak:0,...} au moment d'ajouter le DU plus bas
		// (voir wizFinish.onclick) : son solde réel était alors ÉCRASÉ par le
		// seul montant du DU du tour, au lieu de s'y ajouter - perdant tout ce
		// qu'il avait accumulé jusque-là à chaque tour. Élargi à `p.active ||
		// p.quit` pour que son fieldset (et donc son vrai solde pré-rempli)
		// reste présent dans cette étape, comme n'importe quel joueur actif.
		const activePlayers = sortByName(game.players.filter((p) => p.active || p.quit));
		allPlayersMoneyInventory = {};

		// BUG TROUVÉ ET CORRIGÉ (13/09/2026, PDF "Retours_-_20260913_2.pdf") :
		// "remplacer le comptage en jetons par le comptage en unités
		// monétaires" - en monnaie libre suivie par smartphone UNIQUEMENT
		// (voir isSmartphoneLibre plus haut). En monnaie libre CLASSIQUE
		// (sans smartphone), l'animateur compte de VRAIS jetons physiques sur
		// la table - le champ reste donc "Jetons" tel quel dans ce mode, seul
		// le libellé/l'affichage changent, jamais la donnée stockée
		// (allPlayersMoneyInventory reste TOUJOURS un compte de jetons en
		// interne, seule unité que renderStepDyingCardsDU/renderStepOtherDU
		// savent utiliser - voir leur "coins.weak" ci-dessous).
		el("dlgTitle").textContent = t(isSmartphoneLibre
			? "wiz.all_players_money_title_monetary" : "wiz.all_players_money_title");
		el("dlgBody").innerHTML = `
			<p>${t(isSmartphoneLibre ? "wiz.all_players_money_intro_monetary" : "wiz.all_players_money_intro")}</p>
			<p class="galilee-explainer">${t("wiz.all_players_money_prefill_note")}</p>
			${activePlayers.length === 0 ? `<p>${t("game.legend_no_active_players")}</p>` : activePlayers.map((p) => {
				// Remonté par l'utilisateur (07/09/2026) : "il faut que chaque
				// jeton en circulation puisse être traçable et à un seul endroit
				// à la fois" - en monnaie libre suivie par smartphone, on lit
				// désormais le VRAI compte par dénomination du joueur (voir
				// PlayerDto.jetonWeak&co, tenu à jour en direct côté serveur à
				// chaque mouvement réel), jamais une reconstruction après coup
				// depuis une simple valeur (computeLibrePrefill, qui pouvait
				// faire apparaître ou disparaître des jetons une fois plusieurs
				// joueurs additionnés - conservé ci-dessous comme repli pour un
				// joueur pas encore suivi par smartphone, ou en dette).
				// Remonté par l'utilisateur (08/09/2026) : depuis que le DU n'est
				// plus jamais distribué qu'en jetons faibles (voir
				// computeDuBreakdown), les jetons moyens/forts ne sont plus JAMAIS
				// réellement en circulation - un seul champ "Jetons" suffit
				// désormais, jamais trois. medium/strong restent à 0 en interne
				// (jamais retirés du modèle de données, seulement de cet
				// affichage) - au cas où une évolution future les réintroduirait.
				const prefill = p.hasStartingAllocation
					? { weak: p.jetonWeak, medium: p.jetonMedium, strong: p.jetonStrong }
					: computeLibrePrefill(p.id);
				const totalTokens = prefill.weak + (2 * prefill.medium) + (4 * prefill.strong);
				// L'INPUT affiche/attend des unités monétaires en mode
				// smartphone (totalTokens × weakCoinValue), des jetons bruts
				// sinon - reconverti en jetons au clic sur "Continuer" (voir
				// wizNextAllPlayersMoney.onclick ci-dessous), jamais stocké
				// tel quel dans ce cas.
				const displayValue = isSmartphoneLibre ? roundUpIfExactlyHalf(totalTokens * game.weakCoinValue) : totalTokens;
				// BUG TROUVÉ PAR L'AGENT DE CONTRÔLE (21/09/2026, second passage de
				// relecture indépendante demandé par l'utilisateur) : si l'animateur
				// laisse la valeur telle quelle (ce que la consigne du PDF encourage
				// explicitement - "tomber juste" avec l'arrondi affiché), l'ancien
				// code reconvertissait CETTE valeur arrondie en jetons au clic sur
				// "Continuer" (voir onclick ci-dessous), donc l'arrondi vers le haut
				// ("53,5" -> "54") était réellement PERSISTÉ via l'événement "W"
				// (WEALTH_CHECKPOINT) qui suit - de la monnaie créée à partir de
				// rien, en violation du strict TRM (voir CLAUDE.md). Correctif : on
				// mémorise ici le VRAI compte de jetons non arrondi (data-true-weak)
				// et la valeur affichée d'origine (data-prefill-display) ; au clic,
				// si le champ n'a pas été retouché par l'animateur on réutilise le
				// vrai compte directement (dérive nulle), et seulement s'il a été
				// modifié à la main on reconvertit la valeur saisie comme avant.
				return `
			<fieldset class="death-inventory-player" data-player-id="${p.id}">
				<legend>${escapeHtml(p.name)}${selectedDeathIds.includes(p.id) ? ` <span class="status-badge status-bank">${t("wiz.mandatory_dying_badge")}</span>` : ""}${p.quit ? ` <span class="status-badge status-quit">${t("game.status_quit_still_receiving_du")}</span>` : ""}</legend>
				<label>${t(isSmartphoneLibre ? "wiz.field_monetary_units_simple" : "wiz.field_tokens_simple")}</label>
				<input type="number" class="amWeak" value="${displayValue}" min="0" step="${isSmartphoneLibre ? "0.1" : "1"}" data-true-weak="${prefill.weak}" data-prefill-display="${displayValue}">
			</fieldset>`;
			}).join("")}
			<!-- Remonté par un utilisateur (21/09/2026, retour après une vraie
			     partie) : le contrôle d'écart avec la masse monétaire globale
			     ("Écart : X sur une masse de Y...") reste calculé (voir
			     updateCheck() ci-dessous, inchangé - sans effet de bord ailleurs)
			     mais n'est plus affiché à l'animateur - masqué plutôt que
			     supprimé, pour rester réversible. -->
			<div id="allPlayersMoneyCheckBlock" class="hidden" style="margin-top:0.8rem;padding-top:0.6rem;border-top:1px solid var(--border);">
				<p class="am-remaining" style="font-weight:600;"></p>
			</div>
			<button type="button" class="btn btn-primary btn-block" id="wizNextAllPlayersMoney">${t("wiz.continue_btn")}</button>`;
		el("wizNextAllPlayersMoney").onclick = () => {
			document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
				const playerId = parseInt(fieldset.dataset.playerId, 10);
				const input = fieldset.querySelector(".amWeak");
				const entered = parseFloat(input.value || "0");
				// Correctif (21/09/2026, bug trouvé par l'agent de contrôle
				// indépendant - voir commentaire au prefill ci-dessus) : si le
				// champ affiche encore exactement la valeur pré-remplie (arrondie
				// éventuellement vers le haut pour l'affichage), on réutilise le
				// VRAI compte de jetons non arrondi stocké au rendu (dérive
				// nulle), au lieu de reconvertir l'arrondi affiché - qui aurait pu
				// créer 0,5 unité monétaire de trop à chaque arrondi laissé tel
				// quel. Seule une saisie manuelle de l'animateur (valeur ≠ du
				// prefill) déclenche la reconversion classique.
				const prefillDisplay = parseFloat(input.dataset.prefillDisplay || "0");
				const trueWeak = parseInt(input.dataset.trueWeak || "0", 10);
				const untouched = Math.abs(entered - prefillDisplay) < 1e-9;
				// Reconversion en jetons (unité interne, voir commentaire plus
				// haut) - seulement nécessaire en mode smartphone, où l'animateur
				// vient de saisir une valeur monétaire, pas un compte de jetons.
				const weak = isSmartphoneLibre
					? (untouched ? trueWeak : Math.max(0, Math.round(entered / (game.weakCoinValue || 1))))
					: Math.max(0, Math.round(entered));
				allPlayersMoneyInventory[playerId] = { weak, medium: 0, strong: 0 };
			});
			if (selectedDeathIds.length > 0) renderStepDyingCardsDU();
			else renderStepOtherDU();
		};

		function updateCheck() {
			// CONCEPTION FINALE, confirmée par l'utilisateur (09/09/2026) : le DU
			// est une VRAIE valeur monétaire (formule TRM, voir
			// computeCurrentDU/Game.computeDuGrowthRatePerTurn) - game.moneyMass
			// se mesure donc en UNITÉS MONÉTAIRES réelles, jamais en nombre de
			// jetons. Le champ saisi ici représente soit un NOMBRE de jetons
			// faibles physiques (mode classique - reconverti en unités
			// monétaires via × weakCoinValue avant la comparaison), soit DÉJÀ
			// une valeur monétaire (mode smartphone, depuis le correctif du
			// 13/09/2026 - additionnée telle quelle, sans reconversion).
			let collected = 0;
			document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
				const entered = parseFloat(fieldset.querySelector(".amWeak").value || "0");
				collected += isSmartphoneLibre ? entered : entered * game.weakCoinValue;
			});
			const remaining = game.moneyMass - collected;
			const elc = document.querySelector(".am-remaining");
			elc.textContent = t("wiz.collection_check_result", { remaining, mass: game.moneyMass, collected });
			elc.style.color = remaining === 0 ? "var(--accent-libre)" : "var(--text-dim)";
		}
		document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
			fieldset.addEventListener("input", updateCheck);
		});
		updateCheck();
	}

	// Étape 2 : inventaire des CARTES (uniquement) des joueurs qui meurent ce
	// tour - leurs jetons ont déjà été collectés à l'étape précédente. Une fois
	// validé, déclenche réellement la mort/renaissance (l'événement DEATH,
	// jamais enregistré avant ce point).
	async function renderStepDyingCardsDU() {
		hideGenericButtons();
		const du = computeCurrentDU();
		const dying = sortByName(game.players.filter((p) => p.active && selectedDeathIds.includes(p.id)));

		// Remonté par un utilisateur (21/09/2026, retour après une vraie partie
		// en monnaie libre + smartphone) : "préremplir l'inventaire des cartes
		// du joueur qui meurt en indiquant le nombre de cartes de valeur
		// faible, de valeur moyenne et de valeur forte qu'il détient au moment
		// de sa mort" - jusqu'ici les trois champs partaient toujours de 0,
		// obligeant l'animateur à compter/ressaisir à la main un inventaire que
		// l'application connaît déjà (voir computeEndGamePrefill, même
		// mécanisme déjà utilisé pour le bilan de fin de PARTIE ci-dessous -
		// réutilisé tel quel ici, générique, plutôt que dupliqué).
		let levelById = new Map();
		if (dying.some((p) => p.hasStartingAllocation)) {
			try {
				const catalog = await Api.getCatalog("cartes");
				levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
			} catch (err) {
				pushDebugLog("ERREUR", "renderStepDyingCardsDU: échec du chargement du catalogue -", err);
			}
		}
		const prefills = await Promise.all(dying.map((p) => computeEndGamePrefill(p, levelById)));
		const prefillByPlayerId = new Map(dying.map((p, i) => [p.id, prefills[i]]));

		el("dlgTitle").textContent = t("wiz.death_du_title");
		el("dlgBody").innerHTML = `
			<p>${t("wiz.death_du_intro", { du })}</p>
			${dying.map((p) => {
				const pre = prefillByPlayerId.get(p.id);
				return `
			<fieldset class="death-inventory-player" data-player-id="${p.id}">
				<legend>${t("wiz.dying_this_turn", { name: escapeHtml(p.name) })}</legend>
				<label>${t("game.field_weak_cards")}</label>
				<input type="number" class="duCardWeak" value="${pre.weak}" min="0">
				<label>${t("game.field_medium_cards")}</label>
				<input type="number" class="duCardMedium" value="${pre.medium}" min="0">
				<label>${t("game.field_strong_cards")}</label>
				<input type="number" class="duCardStrong" value="${pre.strong}" min="0">
				<p class="du-result" style="font-size:0.82rem;color:var(--text-dim);margin-top:0.4rem;"></p>
			</fieldset>`;
			}).join("")}
			<button type="button" class="btn btn-primary btn-block" id="wizNextDeathDU">${t("wiz.validate_rebirth_btn")}</button>`;
		el("wizNextDeathDU").onclick = async () => {
			// Enregistré comme un vrai événement de mort (même principe que
			// l'inventaire des morts en monnaie dette), pas seulement un calcul.
			// BUG TROUVÉ (remonté par l'utilisateur, 07/09/2026 : "les résultats
			// sont tous faux dès le premier tour" + "la valeur du DU me semble
			// par moment très faible pour les joueurs qui renaissent") :
			// weakCoins/mediumCoins/strongCoins réenregistraient le solde
			// D'AVANT LA MORT (coins.weak/medium/strong, tel que collecté à
			// l'étape précédente) au lieu du DU affiché juste au-dessus comme
			// suggestion (computeTokenBreakdown(du, ...)) - contredisant
			// exactement ce qui est documenté et avait été testé
			// (docs/03-architecture-technique.md : "un joueur qui meurt...
			// doit repartir avec le DU seul = 3, pas 12") : la renaissance
			// n'effaçait donc jamais réellement l'ancien solde, qui continuait
			// de se propager tel quel dans tous les calculs suivants
			// (computeLastKnownLibreCoins/computeTradeBalance) comme si la mort
			// n'avait aucun effet monétaire.
			const duBreakdown = computeDuBreakdown(du);
			for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
				const playerId = parseInt(fieldset.dataset.playerId, 10);
				const weakCards = parseInt(fieldset.querySelector(".duCardWeak").value || "0", 10);
				const mediumCards = parseInt(fieldset.querySelector(".duCardMedium").value || "0", 10);
				const strongCards = parseInt(fieldset.querySelector(".duCardStrong").value || "0", 10);
				await Api.recordEvent(state.currentGameId, {
					type: "D", playerId, principal: 0, interest: 0,
					weakCoins: duBreakdown.weak, mediumCoins: duBreakdown.medium, strongCoins: duBreakdown.strong,
					weakCards, mediumCards, strongCards,
				});
			}
			// Rafraîchit l'état local avant l'étape suivante, qui a besoin de savoir qui
			// est encore actif (mêmes précautions que renderStepDeathInventory côté dette).
			state.currentGame = await Api.getGame(state.currentGameId);
			Object.assign(game, state.currentGame);
			renderStepOtherDU();
		};

		function updatePlayerResult(fieldset) {
			const playerId = parseInt(fieldset.dataset.playerId, 10);
			const coins = allPlayersMoneyInventory[playerId] || { weak: 0, medium: 0, strong: 0 };
			// CONCEPTION FINALE (remonté par l'utilisateur, 09/09/2026) : "coins"
			// est un décompte de jetons PHYSIQUES (pas une valeur monétaire) -
			// currentValue reste donc ce décompte tel quel, pour l'affichage
			// "X jetons" avant la mort.
			const currentValue = coins.weak + (2 * coins.medium) + (4 * coins.strong);
			// Le DU (voir computeCurrentDU) est une VALEUR MONÉTAIRE, PAS un
			// nombre de jetons - jamais afficher "du" directement comme un
			// compte de jetons (voir computeDuBreakdown, qui fait la VRAIE
			// conversion monnaie -> jetons via weakCoinValue).
			const breakdown = computeDuBreakdown(du);
			fieldset.querySelector(".du-result").innerHTML =
				`${escapeHtml(t("wiz.death_du_result", { currentValue, du: breakdown.weak }))}<br>` +
				t("wiz.death_du_breakdown", { weak: breakdown.weak });
		}
		document.querySelectorAll(".death-inventory-player").forEach((fieldset) => updatePlayerResult(fieldset));
	}

	// Troc (voir Game.MONEY_TROC, docs/10-etape-plugins-troc.md) : morts/
	// renaissances d'abord, comme demandé - biens comptés (pré-remplis avec ce
	// que le logiciel suit déjà en direct, voir Player.goodsCount), puis
	// renaissance avec la dotation de départ (moteur, voir Event.applyEvent cas
	// DEATH). Contrairement à la monnaie libre, PAS d'étape séparée pour les
	// autres joueurs : le renouvellement du temps de vie de tout le monde est
	// entièrement automatique (voir Event.applyEvent, cas TURN) dès que
	// l'animateur valide le récap de fin de tour (renderStep4) - les échanges
	// eux-mêmes se font en plein tour, pas ici (voir btnTrocTrade).
	async function renderStepDeathTroc() {
		hideGenericButtons();
		if (selectedDeathIds.length === 0)
		// Personne ne meurt ce tour : rien à faire ici, direction le récap.
		{
			renderStep4();
			return;
		}
		const dying = sortByName(game.players.filter((p) => p.active && selectedDeathIds.includes(p.id)));

		// Étape 3, troc + SMARTPHONE (18/09/2026, remonté par l'utilisateur :
		// "la partie troc sur smartphone... a des morts aussi. À la mort d'un
		// joueur, il faut dresser son inventaire de cartes avant de le faire
		// mourir puis renaître.") - même principe que la dette+smartphone
		// (renderStepDeathInventory) : pour un joueur INDIVIDUELLEMENT suivi
		// par smartphone (hasStartingAllocation), préremplit depuis son VRAI
		// inventaire (pioche partagée, voir computeEndGamePrefill - déjà
		// générique, jamais spécifique à un système monétaire) plutôt que
		// depuis p.weakGoods/mediumGoods/strongGoods (jamais mis à jour par un
		// échange smartphone, seulement par "Échange entre joueurs" côté
		// animateur en troc CLASSIQUE - voir GameService.applyGoodsLevelDelta).
		// Un joueur classique dans la même partie garde le comportement
		// historique inchangé (p.weakGoods&co, déjà à jour dans ce mode).
		let levelById = new Map();
		if (dying.some((p) => p.hasStartingAllocation)) {
			try {
				const catalog = await Api.getCatalog("cartes");
				levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
			} catch (err) {
				pushDebugLog("ERREUR", "renderStepDeathTroc: échec du chargement du catalogue -", err);
			}
		}
		const prefills = await Promise.all(dying.map((p) => computeEndGamePrefill(p, levelById)));
		const prefillByPlayerId = new Map(dying.map((p, i) => [p.id, prefills[i]]));

		el("dlgTitle").textContent = t("wiz.death_troc_title");
		el("dlgBody").innerHTML = `
			<p>${t("wiz.death_troc_intro", { n: game.startingGoods })}</p>
			<p class="galilee-explainer">${t("wiz.death_troc_prefill_note")}</p>
			${dying.map((p) => {
				const tracked = !!p.hasStartingAllocation;
				const pre = prefillByPlayerId.get(p.id);
				return `
				<fieldset class="death-inventory-player" data-player-id="${p.id}">
					<legend>${t("wiz.dying_this_turn", { name: escapeHtml(p.name) })}</legend>
					<label>${t("game.field_weak_cards")}</label>
					<input type="number" class="trocWeak" value="${tracked ? pre.weak : p.weakGoods}" min="0">
					<label>${t("game.field_medium_cards")}</label>
					<input type="number" class="trocMedium" value="${tracked ? pre.medium : p.mediumGoods}" min="0">
					<label>${t("game.field_strong_cards")}</label>
					<input type="number" class="trocStrong" value="${tracked ? pre.strong : p.strongGoods}" min="0">
				</fieldset>`;
			}).join("")}
			<button type="button" class="btn btn-primary btn-block" id="wizNextDeathTroc">${t("wiz.validate_rebirth_btn")}</button>`;
		el("wizNextDeathTroc").onclick = async () => {
			for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
				const playerId = parseInt(fieldset.dataset.playerId, 10);
				// Détail par niveau (voir Player.java/Event.java, ajouté le
				// 28/08/2026) : depuis la reprise du système de valeur ×4 par
				// niveau (voir docs/10-etape-plugins-troc.md, mise à jour du même
				// jour), la richesse d'un joueur troc à la mort se calcule
				// désormais à partir de CES trois champs (StatsService.computeGain)
				// - jamais un simple total pondéré également, comme c'était le cas
				// avant cette reprise. goodsFromPlayer reste envoyé en plus, pour
				// compatibilité avec l'affichage "nombre d'objets en main" existant
				// (voir Player.goodsCount, qui lui reste un simple total).
				const weak = parseInt(fieldset.querySelector(".trocWeak").value || "0", 10);
				const medium = parseInt(fieldset.querySelector(".trocMedium").value || "0", 10);
				const strong = parseInt(fieldset.querySelector(".trocStrong").value || "0", 10);
				await Api.recordEvent(state.currentGameId, {
					type: "D", playerId, goodsFromPlayer: weak + medium + strong,
					weakCards: weak, mediumCards: medium, strongCards: strong,
				});
			}
			state.currentGame = await Api.getGame(state.currentGameId);
			Object.assign(game, state.currentGame);
			renderStep4();
		};
	}

	// Étape finale : distribution du DU aux joueurs restés en jeu tout le tour.
	// Remonté par un utilisateur : leurs jetons ont déjà été collectés et
	// vérifiés à l'étape 1 (renderStepAllPlayersMoney) - plus besoin de les
	// redemander ici, cette étape se contente d'indiquer, pour chacun, quoi lui
	// redonner (actuel + DU).
	function renderStepOtherDU() {
		hideGenericButtons();
		const du = computeCurrentDU();
		// Élargi à p.quit (04/10/2026, voir PlayerDto.quit, même raisonnement que
		// renderStepAllPlayersMoney ci-dessus) : un joueur sorti continue de
		// toucher le DU, l'animateur doit donc voir sa prévision ici aussi -
		// jamais dans selectedDeathIds (il ne peut plus mourir, voir renderStep2).
		const staying = sortByName(
			game.players.filter((p) => (p.active || p.quit) && !selectedDeathIds.includes(p.id)));

		el("dlgTitle").textContent = t("wiz.other_du_title");
		// BUG TROUVÉ ET CORRIGÉ (11/09/2026, retour utilisateur sur une partie
		// test réelle avec weakCoinValue=0.5) : ce texte affichait DEUX erreurs
		// d'unité à la fois. (1) "wiz.du_value_intro" appelait "du" (une VALEUR
		// MONÉTAIRE, voir computeCurrentDU) un nombre de "jetons" - visible dès
		// que weakCoinValue != 1, où les deux valeurs diffèrent réellement.
		// (2) "wiz.du_formula"/"wiz.target_formula" décrivaient encore
		// l'ANCIENNE formule simple (masse ÷ (7 × joueurs × facteur), plus
		// utilisée depuis le passage à la vraie formule TRM le 09/09/2026) et
		// une "cible théorique" en jetons (via l'ex-computeWeakJetonsPerDU)
		// étiquetée à tort "masse monétaire" - un residu de l'ancien mode non
		// strict TRM (convergence vers une cible), sans aucun sens en strict
		// TRM (la masse ne fait jamais que croître). Les deux textes étaient
		// donc à la fois FAUX (ne correspondant plus au calcul réel) et
		// AMBIGUS (confondant valeur monétaire et nombre de jetons) - remplacés
		// par une seule ligne correcte, qui montre explicitement les DEUX
		// valeurs (DU en unités monétaires, ET sa conversion en jetons) sans
		// jamais les confondre.
		const duBreakdown = computeDuBreakdown(du);
		el("dlgBody").innerHTML = `
			<p>${t("wiz.du_value_intro", { du })}</p>
			<p style="font-size:0.85rem;color:var(--text-dim);">${t("wiz.du_formula_trm", { jetons: duBreakdown.weak, weakCoinValue: game.weakCoinValue })}</p>
			<p>${t("wiz.other_du_intro")}</p>
			${staying.length === 0 ? `<p>${t("wiz.no_other_active_player")}</p>` : staying.map((p) => {
				const coins = allPlayersMoneyInventory[p.id] || { weak: 0, medium: 0, strong: 0 };
				// CONCEPTION FINALE (remonté par l'utilisateur, 09/09/2026) :
				// "coins" est un décompte de jetons PHYSIQUES (pas une valeur
				// monétaire) - currentValue reste ce décompte tel quel.
				const currentValue = coins.weak + (2 * coins.medium) + (4 * coins.strong);
				// Le DU (voir computeCurrentDU) est une VALEUR MONÉTAIRE - jamais
				// l'afficher/l'additionner directement comme un nombre de jetons
				// (voir computeDuBreakdown, la VRAIE conversion monnaie -> jetons).
				const duBreakdown = computeDuBreakdown(du);
				const total = currentValue + duBreakdown.weak;
				const breakdown = { weak: coins.weak + duBreakdown.weak, medium: coins.medium, strong: coins.strong };
				return `
			<fieldset class="death-inventory-player" data-player-id="${p.id}">
				<legend>${escapeHtml(p.name)}${p.quit ? ` <span class="status-badge status-quit">${t("game.status_quit_still_receiving_du")}</span>` : ""}</legend>
				<p class="du-result" style="font-size:0.82rem;color:var(--text-dim);">
					${escapeHtml(t("wiz.du_result", { currentValue, du: duBreakdown.weak, total }))}<br>
					${t("wiz.death_du_breakdown", { weak: breakdown.weak })}
				</p>
			</fieldset>`;
			}).join("")}
			<button type="button" class="btn btn-primary btn-block" id="wizNextOtherDU">${t("wiz.continue_btn")}</button>`;
		el("wizNextOtherDU").onclick = () => renderStep4();
	}

	// Remonté par un utilisateur : "avant toute chose, il faut faire un état
	// inventaire pour chaque joueur endetté - capable de rembourser ou pas". Cette
	// étape liste chaque joueur ayant une dette en cours, avec un accès rapide aux
	// 3 actions possibles (réutilise exactement la même logique de classification
	// automatique que le formulaire par joueur, voir classifyCannotPay plus haut).
	function renderStep0() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.step0_title");
		// Remonté par un utilisateur : un joueur ayant remboursé ses intérêts pendant
		// le tour (mais pas forcément le crédit en entier) n'est "pas fautif" et n'a
		// rien à faire de plus à l'entre-deux-tours - il ne sera tenu de rembourser
		// intégralement qu'à la fin du tour SUIVANT, pas celui-ci.
		const indebted = computeIndebtedPlayers();
		// Remonté par un utilisateur, avec un document de spécification détaillé à
		// l'appui : un joueur qui meurt CE tour a l'OBLIGATION de régler son crédit
		// maintenant (la banque ne peut pas "attendre" avec un joueur qui va
		// disparaître) - alors qu'un joueur qui reste en jeu peut tout à fait
		// continuer à devoir de l'argent d'un tour sur l'autre, parfois toute la
		// partie, au bon vouloir de la banque/animateur. D'où deux listes
		// distinctes : l'une bloquante, l'autre facultative.
		const dyingIndebted = indebted.filter((p) => selectedDeathIds.includes(p.id));
		const otherIndebted = indebted.filter((p) => !selectedDeathIds.includes(p.id));

		function renderIndebtedRow(p, isDying) {
			// BUG TROUVÉ ET CORRIGÉ (20/10/2026, remonté par l'utilisateur, PDF
			// "Retours - 20261020" : "il ne semble pas possible de le rembourser
			// car l'assistant de l'entre deux tours semble ne pas savoir qui a
			// contracté le crédit par le smartphone") : ces deux conditions
			// comparaient le montant dû À LA MASSE MONÉTAIRE GLOBALE de la
			// partie (game.moneyMass) - un repère hérité du mode CLASSIQUE, où
			// l'argent est un unique pot commun de jetons physiques dans la
			// salle. En dette+SMARTPHONE, chaque joueur a son propre solde
			// individuel (Player.jetonWeak) - comparer au total global n'a
			// aucun sens et bloque le cas le plus courant de tous : UN SEUL
			// crédit en cours dans toute la partie. NEW_CREDIT n'ajoute que le
			// PRINCIPAL à moneyMass (jamais l'intérêt, voir Event.java) - donc
			// moneyMass (3 pour un crédit de 3) est TOUJOURS strictement
			// inférieure à curDebt+curInterest (3+1=4) pour ce cas le plus
			// simple qui soit, quel que soit le solde RÉEL du joueur sur son
			// téléphone : le bouton "Rembourser le crédit" ne s'affichait donc
			// JAMAIS, même quand le joueur avait largement de quoi payer -
			// reproduit en HTTP réel + Playwright (partie 2 joueurs, 1 crédit
			// de 3+1, moneyMass=3 : canPayCredit = (3+1<=3) = false en
			// permanence, à chaque tour, alors que jetonWeak=3 suffit presque
			// et que le joueur peut avoir bien plus après quelques ventes).
			// Incohérent avec le gestionnaire de clic juste en dessous
			// (document.querySelectorAll(...).forEach), qui, lui, vérifie DÉJÀ
			// correctement player.jetonWeak pour un joueur smartphone depuis le
			// correctif du 11/10/2026 ("Bloquer au solde réel") - cette
			// fonction d'AFFICHAGE n'avait simplement jamais été mise à jour en
			// miroir, empêchant le bouton d'apparaître alors que le clic,
			// s'il avait pu avoir lieu, aurait été accepté. Corrigé en
			// utilisant la MÊME référence que le clic : le solde réel du
			// joueur (jetonWeak) pour un joueur suivi par smartphone
			// (hasStartingAllocation), la masse monétaire globale inchangée
			// pour la dette CLASSIQUE (aucun solde individuel réel à y
			// comparer dans ce mode).
			const availableFunds = p.hasStartingAllocation ? p.jetonWeak : game.moneyMass;
			const canPayInterest = p.curInterest > 0 && p.curInterest <= availableFunds;
			const canPayCredit = (p.curDebt + p.curInterest) <= availableFunds;
			return `
				<li data-player-id="${p.id}" data-dying="${isDying ? "1" : "0"}">
					<strong>${escapeHtml(p.name)}</strong>
					${isDying ? `<span class="status-badge status-bank">${t("wiz.mandatory_dying_badge")}</span>` : ""}
					<span class="event-meta">${t("wiz.debt_interest_meta", { debt: p.curDebt, interest: p.curInterest })}</span>
					<span class="wizard-inline-actions">
						${canPayInterest ? `<button type="button" class="btn btn-small" data-action="interest">${t("wiz.repay_interest_btn")}</button>` : ""}
						${canPayCredit ? `<button type="button" class="btn btn-small" data-action="credit">${t("wiz.repay_credit_btn")}</button>` : ""}
						<button type="button" class="btn btn-small" data-action="cannotpay">${t("event.type.CANNOT_PAY")}</button>
					</span>
				</li>`;
		}

		el("dlgBody").innerHTML = `
			<p style="font-size:0.82rem;color:var(--text-dim)">${t("wiz.current_money_mass_label")}
				<strong id="wizStep0MoneyMass">${game.moneyMass}</strong></p>
			${dyingIndebted.length > 0 ? `
			<p><strong>${t("wiz.dying_indebted_intro")}</strong></p>
			<ul class="wizard-checklist" id="wizIndebtedList">
				${dyingIndebted.map((p) => renderIndebtedRow(p, true)).join("")}
			</ul>` : ""}
			<p>${t("wiz.other_indebted_intro")}</p>
			<ul class="wizard-checklist" id="wizOtherIndebtedList">
				${otherIndebted.length === 0 ? `<li>${t("wiz.no_other_indebted")}</li>` : otherIndebted.map((p) => renderIndebtedRow(p, false)).join("")}
			</ul>
			<button type="button" class="btn btn-primary btn-block" id="wizNext0">${t("wiz.continue_btn")}</button>`;
		el("wizNext0").onclick = () => {
			// Remonté par un utilisateur : impossible de continuer tant qu'un joueur
			// qui meurt ce tour a encore un crédit en cours non réglé - contrairement
			// aux autres joueurs endettés, ce n'est pas facultatif pour lui.
			if (dyingIndebted.length > 0) {
				alert(t("wiz.dying_indebted_alert"));
				return;
			}
			if (isLastTurn) renderEndGameInventory();
			else if (selectedDeathIds.length > 0) renderStepDeathInventory();
			else renderStep3();
		};

		document.querySelectorAll("#wizIndebtedList [data-action], #wizOtherIndebtedList [data-action]").forEach((btn) => {
			btn.onclick = async () => {
				const li = btn.closest("[data-player-id]");
				const playerId = parseInt(li.dataset.playerId, 10);
				const isDying = li.dataset.dying === "1";
				const player = game.players.find((p) => p.id === playerId);
				const action = btn.dataset.action;
				if (action === "interest" || action === "credit") {
					const principal = action === "credit" ? player.curDebt : 0;
					const interest = player.curInterest; // remboursé en entier dans les deux cas
					// BUG TROUVÉ ET CORRIGÉ (11/10/2026, campagne de validation dette+
					// smartphone, décision utilisateur explicite : "Bloquer au solde
					// réel") : ces deux boutons rapides envoyaient toujours le montant
					// NOMINAL dû (player.curDebt+curInterest), sans jamais vérifier que
					// le joueur possède réellement ce montant en jetons à cet instant
					// précis (un solde qui a pu baisser depuis l'octroi du crédit, ex.
					// après un achat) - voir Event.applyEvent(), cas REIMB_CREDIT :
					// jetonWeak est débité EXACTEMENT du principal+intérêt déclaré ici,
					// jamais plafonné côté moteur, tandis que la masse monétaire globale
					// est réduite du même montant NOMINAL, toujours ≥ ce que le joueur
					// possède réellement une fois son solde insuffisant - un déficit
					// fantôme mesuré en conditions réelles par les deux agents de revue
					// (masse finale -8/-17/-28 sur 4/8/16 joueurs dans la campagne
					// principale). Uniquement pertinent pour un joueur RÉELLEMENT suivi
					// par smartphone (hasStartingAllocation) - la dette CLASSIQUE n'a
					// jamais de jetonWeak réel à comparer, comportement historique
					// inchangé pour elle (bouton toujours actif sans ce contrôle).
					if (player.hasStartingAllocation && ((principal + interest) > player.jetonWeak)) {
						alert(t("wiz.quick_repay_insufficient_balance_alert",
							{ name: player.name, owed: principal + interest, balance: player.jetonWeak }));
						return;
					}
					await Api.recordEvent(state.currentGameId, { type: action === "credit" ? "R" : "I", playerId, principal, interest });
				} else {
					// "Ne peut pas payer" pendant le bilan de tour utilise exactement le même
					// formulaire (avec saisie de cartes et classification automatique) que
					// l'icône "+" d'une ligne de joueur - pas de logique dupliquée. On sait
					// déjà pourquoi on est là : pas besoin de reproposer le choix du type.
					// Remonté par un utilisateur : "Annuler" doit revenir au bilan des
					// joueurs endettés plutôt que fermer tout l'assistant. Un joueur qui
					// meurt ce tour (ou n'importe qui au dernier tour de la partie) n'est
					// jamais mis en banqueroute/prison - la banque saisit, c'est tout.
					dlg.close();
					openPlayerEventDialog(player, {
						allowedTypes: ["C"],
						exemptOfStatus: isDying || isLastTurn,
						onCancel: renderStep0,
						onSuccess: async () => {
							state.currentGame = await Api.getGame(state.currentGameId);
							Object.assign(game, state.currentGame);
							// Remonté par un utilisateur : si ce joueur était le dernier
							// endetté (banqueroute/prison venant de le régler), il n'y a
							// plus de raison de revenir sur cette étape - on passe
							// directement à la suivante plutôt que de réafficher un bilan
							// vide "aucun joueur endetté ce tour-ci".
							const stillIndebted = computeIndebtedPlayers();
							if (stillIndebted.length > 0) renderStep0();
							else if (isLastTurn) renderEndGameInventory();
							else if (selectedDeathIds.length > 0) renderStepDeathInventory();
							else renderStep3();
						},
					});
					return; // la partie sera rafraîchie par openPlayerEventDialog lui-même
				}
				// Rafraîchit l'état local du jeu (dette mise à jour) avant de redessiner cette
				// même étape, pour que la liste reflète immédiatement le remboursement.
				state.currentGame = await Api.getGame(state.currentGameId);
				Object.assign(game, state.currentGame);
				renderStep0();
			};
		});
	}

	// Remonté par un utilisateur : au dernier tour, une fois les crédits réglés
	// (étape 0), chaque joueur actif quitte la partie - il faut dresser
	// l'inventaire de chacun (monnaie restante + cartes par valeur), exactement
	// comme le fait déjà "Un joueur quitte la partie" à tout moment de la partie,
	// mais ici pour tout le monde d'un coup plutôt qu'un joueur à la fois.
	// Correctif (12/09/2026, retour utilisateur) : à la toute dernière étape
	// de l'assistant (bilan de sortie de tous les joueurs en fin de
	// PARTIE), aucun champ n'était préremplu - contrairement à toutes les
	// autres étapes (jetons de l'entre-deux-tours, préremplis depuis
	// PlayerDto.jetonWeak). Calcule ici, pour un joueur suivi par
	// smartphone, son solde en jetons ET son inventaire de cartes par
	// niveau (via Api.getCardInventoryByToken + pLevelById, le catalogue
	// pour connaître le niveau de chaque carte, chargé UNE SEULE FOIS pour
	// tous les joueurs par l'appelant) - jamais bloquant en cas d'échec
	// réseau (l'animateur peut toujours corriger un champ resté à 0),
	// jamais utilisé pour un joueur non suivi (classique/dette), qui garde
	// le champ à 0 comme avant.
	async function computeEndGamePrefill(pPlayer, pLevelById) {
		const coins = pPlayer.hasStartingAllocation ? pPlayer.jetonWeak : computeLibrePrefill(pPlayer.id).weak;
		let weak = 0, medium = 0, strong = 0;
		if (pPlayer.hasStartingAllocation && pPlayer.accessToken) {
			try {
				const inventory = await Api.getCardInventoryByToken(state.currentGameId, pPlayer.accessToken);
				for (const [cardId, qty] of Object.entries(inventory)) {
					const level = pLevelById.get(cardId);
					if (level === "faible") weak += qty;
					else if (level === "moyenne") medium += qty;
					else if ((level === "forte") || (level === "tresforte")) strong += qty;
				}
			} catch (err) {
				pushDebugLog("ERREUR", "computeEndGamePrefill: échec du chargement de l'inventaire de cartes -", err);
			}
		}
		return { coins, weak, medium, strong };
	}

	async function renderEndGameInventory() {
		hideGenericButtons();
		const activePlayers = sortByName(game.players.filter((p) => p.active));

		// Troc : demande le détail par niveau de carte (comme en dette/libre),
		// pas un seul chiffre - une carte compte toujours pour 1 quel que soit
		// son niveau (règle 7 de docs/10-etape-plugins-troc.md), donc le total
		// envoyé reste une simple somme, sans pondération. Contrairement aux
		// deux autres systèmes, pas de distinction monnaie/cartes ni de calcul
		// de masse monétaire à vérifier.
		if (isTroc) {
			el("dlgTitle").textContent = t("wiz.end_inventory_title");
			// Préremplissage (retour utilisateur 12/09/2026) : Player.weakGoods/
			// mediumGoods/strongGoods sont déjà suivis en direct (voir
			// Event.applyEvent, cas GOODS_TRADE) - même prérempli que celui déjà
			// utilisé en cours de partie pour la mort/renaissance (voir
			// renderStepDeathTroc), aucun appel réseau nécessaire ici.
			// Élargi au troc+smartphone (18/09/2026) : un joueur INDIVIDUELLEMENT
			// suivi (hasStartingAllocation) a désormais un vrai inventoire par
			// modèle (pioche partagée, voir dealStartingHandsForLibreIfNeeded) que
			// weakGoods&co ne reflète plus (jamais mis à jour par un échange
			// smartphone) - même source que renderStepDeathTroc ci-dessus
			// (computeEndGamePrefill, déjà générique).
			let levelById = new Map();
			if (activePlayers.some((p) => p.hasStartingAllocation)) {
				try {
					const catalog = await Api.getCatalog("cartes");
					levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
				} catch (err) {
					pushDebugLog("ERREUR", "renderEndGameInventory (troc smartphone): échec du chargement du catalogue -", err);
				}
			}
			const prefills = await Promise.all(activePlayers.map((p) => computeEndGamePrefill(p, levelById)));
			const prefillByPlayerId = new Map(activePlayers.map((p, i) => [p.id, prefills[i]]));
			el("dlgBody").innerHTML = `
				<p>${t("wiz.end_inventory_intro")}</p>
				${activePlayers.length === 0 ? `<p>${t("game.legend_no_active_players")}</p>` : activePlayers.map((p) => {
					const tracked = !!p.hasStartingAllocation;
					const pre = prefillByPlayerId.get(p.id);
					return `
					<fieldset class="death-inventory-player" data-player-id="${p.id}">
						<legend>${escapeHtml(p.name)}</legend>
						<label>${t("game.field_weak_cards")}</label>
						<input type="number" class="eqWeak" value="${tracked ? pre.weak : p.weakGoods}" min="0">
						<label>${t("game.field_medium_cards")}</label>
						<input type="number" class="eqMedium" value="${tracked ? pre.medium : p.mediumGoods}" min="0">
						<label>${t("game.field_strong_cards")}</label>
						<input type="number" class="eqStrong" value="${tracked ? pre.strong : p.strongGoods}" min="0">
					</fieldset>`;
				}).join("")}
				<button type="button" class="btn btn-primary btn-block" id="wizNextEndInventory">${t("wiz.validate_continue_btn")}</button>`;
			el("wizNextEndInventory").onclick = async () => {
				for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
					const playerId = parseInt(fieldset.dataset.playerId, 10);
					const weak = parseInt(fieldset.querySelector(".eqWeak").value || "0", 10);
					const medium = parseInt(fieldset.querySelector(".eqMedium").value || "0", 10);
					const strong = parseInt(fieldset.querySelector(".eqStrong").value || "0", 10);
					await Api.recordEvent(state.currentGameId, {
						type: "Q", playerId, goodsFromPlayer: weak + medium + strong,
					});
				}
				state.currentGame = await Api.getGame(state.currentGameId);
				Object.assign(game, state.currentGame);
				renderEndGameSummary();
			};
			return;
		}

		// Monnaie libre : demande les jetons ET les cartes valeurs (faible/
		// moyenne/forte) séparément - même principe que dans l'entre-deux-tours
		// (bug remonté par un utilisateur : jusqu'ici, un seul "Monnaie
		// restante" ne permettait pas à StatsService.computeGain() de calculer
		// correctement la richesse d'un joueur en monnaie libre, qui a besoin
		// des jetons ET des cartes séparément). Remonté par l'utilisateur
		// (08/09/2026) : "il n'y a que des jetons de valeur faible que l'on
		// appellera simplement jetons" - un seul champ de jetons désormais.
		if (!isDebt) {
			el("dlgTitle").textContent = t("wiz.end_inventory_title");
			// Préremplissage (retour utilisateur 12/09/2026) : chargement du
			// catalogue UNE SEULE FOIS pour tous les joueurs (jamais un appel par
			// joueur), puis calcul en parallèle du solde/inventaire de chacun -
			// un court message de chargement remplace le formulaire pendant ce
			// court instant plutôt que de l'afficher à moitié prêt.
			el("dlgBody").innerHTML = `<p style="color:var(--text-dim);">${t("settings.catalog_loading")}</p>`;
			let levelById = new Map();
			try {
				const catalog = await Api.getCatalog("cartes");
				levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
			} catch (err) {
				pushDebugLog("ERREUR", "renderEndGameInventory: échec du chargement du catalogue -", err);
			}
			const prefills = await Promise.all(activePlayers.map((p) => computeEndGamePrefill(p, levelById)));
			const prefillByPlayerId = new Map(activePlayers.map((p, i) => [p.id, prefills[i]]));
			// BUG TROUVÉ ET CORRIGÉ (13/09/2026, PDF "Retours_-_20260913_2.pdf") :
			// "remplacer le comptage des jetons par le comptage des unités
			// monétaires" - en monnaie libre suivie par smartphone UNIQUEMENT
			// (isSmartphoneLibre, voir plus haut). Même principe qu'à l'étape
			// renderStepAllPlayersMoney ci-dessus : la donnée envoyée au serveur
			// (weakCoins) reste TOUJOURS un compte de jetons - seule la SAISIE
			// de l'animateur change d'unité dans ce mode précis.
			el("dlgBody").innerHTML = `
				<p>${t("wiz.end_inventory_intro")}</p>
				<p class="du-remaining" style="font-weight:600;"></p>
				<p class="du-remaining hidden" id="eqCoinsRemaining" style="font-weight:600;"></p>
				${activePlayers.length === 0 ? `<p>${t("game.legend_no_active_players")}</p>` : activePlayers.map((p) => {
					const pre = prefillByPlayerId.get(p.id);
					// BUG TROUVÉ ET CORRIGÉ (04/10/2026, PDF "Retours_-_20261004.pdf") :
					// "à la fin du dernier tour lorsque les joueurs quittent la
					// partie, on a eu un écart entre l'affichage mobile et
					// l'affichage desktop sur les unités monétaires" (ex. téléphone
					// "208", assistant "207,5"). Cause : cette étape de fin de
					// partie utilisait un simple round2(), jamais le même arrondi
					// vers le haut sur une moitié d'unité EXACTE
					// (roundUpIfExactlyHalf) déjà appliqué à la fois par le
					// téléphone du joueur (voir PlayerView.statCoins) ET par
					// l'étape ÉQUIVALENTE en cours de partie (renderStepAllPlayersMoney,
					// WEALTH_CHECKPOINT) - seule cette étape de FIN de partie (QUIT)
					// avait été oubliée lors de l'ajout de cet arrondi le
					// 21/09/2026. Corrigé en reprenant EXACTEMENT le même mécanisme
					// anti-dérive que renderStepAllPlayersMoney (voir son
					// commentaire détaillé un peu plus haut dans ce fichier) :
					// data-true-weak/data-prefill-display mémorisent le vrai compte
					// de jetons et la valeur affichée d'origine, pour ne reconvertir
					// l'arrondi en jetons QUE si l'animateur l'a lui-même modifié -
					// jamais de monnaie créée/détruite par la seule présentation.
					const displayCoins = isSmartphoneLibre ? roundUpIfExactlyHalf(pre.coins * game.weakCoinValue) : pre.coins;
					return `
					<fieldset class="death-inventory-player" data-player-id="${p.id}">
						<legend>${escapeHtml(p.name)}</legend>
						<p class="cannot-pay-inventory-title">${t(isSmartphoneLibre
							? "wiz.field_monetary_units_simple" : "wiz.death_du_tokens_subtitle")}</p>
						<label>${t(isSmartphoneLibre ? "wiz.field_monetary_units_simple" : "wiz.field_tokens_simple")}</label>
						<input type="number" class="eqCoinWeak" value="${displayCoins}" min="0" step="${isSmartphoneLibre ? "0.1" : "1"}" data-true-weak="${pre.coins}" data-prefill-display="${displayCoins}">
						<p class="cannot-pay-inventory-title" style="margin-top:0.6rem;">${t("wiz.death_du_cards_subtitle")}</p>
						<div class="field-row">
							<div><label>${t("game.field_weak_cards")}</label><input type="number" class="eqWeak" value="${pre.weak}" min="0"></div>
							<div><label>${t("game.field_medium_cards")}</label><input type="number" class="eqMedium" value="${pre.medium}" min="0"></div>
						</div>
						<label>${t("game.field_strong_cards")}</label>
						<input type="number" class="eqStrong" value="${pre.strong}" min="0">
					</fieldset>`;
				}).join("")}
				<button type="button" class="btn btn-primary btn-block" id="wizNextEndInventory">${t("wiz.validate_continue_btn")}</button>`;
			el("wizNextEndInventory").onclick = async () => {
				for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
					const playerId = parseInt(fieldset.dataset.playerId, 10);
					const input = fieldset.querySelector(".eqCoinWeak");
					const enteredCoins = parseFloat(input.value || "0");
					// Même anti-dérive que renderStepAllPlayersMoney (voir le
					// commentaire au prefill ci-dessus, correctif du 04/10/2026) :
					// champ intact -> vrai compte de jetons non arrondi, jamais
					// l'arrondi affiché reconverti.
					const prefillDisplay = parseFloat(input.dataset.prefillDisplay || "0");
					const trueWeak = parseInt(input.dataset.trueWeak || "0", 10);
					const untouched = Math.abs(enteredCoins - prefillDisplay) < 1e-9;
					// Reconversion en jetons (unité réellement stockée côté
					// serveur, voir Player.jetonWeak) - seulement nécessaire en
					// mode smartphone, où l'animateur vient de saisir une valeur
					// monétaire, pas un compte de jetons.
					const weakCoins = isSmartphoneLibre
						? (untouched ? trueWeak : Math.max(0, Math.round(enteredCoins / (game.weakCoinValue || 1))))
						: Math.max(0, Math.round(enteredCoins));
					await Api.recordEvent(state.currentGameId, {
						type: "Q", playerId,
						weakCoins, mediumCoins: 0, strongCoins: 0,
						weakCards: parseInt(fieldset.querySelector(".eqWeak").value || "0", 10),
						mediumCards: parseInt(fieldset.querySelector(".eqMedium").value || "0", 10),
						strongCards: parseInt(fieldset.querySelector(".eqStrong").value || "0", 10),
					});
				}
				state.currentGame = await Api.getGame(state.currentGameId);
				Object.assign(game, state.currentGame);
				renderEndGameSummary();
			};

			// Remonté par un utilisateur : en plus de la valeur monétaire déjà
			// suivie (game.moneyMass), un second compteur en direct affiche le
			// nombre BRUT de jetons/pièces restant à collecter (indépendant de leur
			// valeur) - utile pour vérifier qu'aucune pièce physique n'a été
			// oubliée, pas seulement que le compte est bon en valeur.
			function updateRemainingLibre() {
				// BUG TROUVÉ ET CORRIGÉ (12/09/2026, retour utilisateur - visible dès
				// que weakCoinValue != 1) : malgré le commentaire ci-dessous
				// (laissé par un correctif du 09/09/2026 qui n'avait en réalité
				// jamais touché CETTE fonction précise, seulement updateCheck/
				// renderStepOtherDU), collectedValue additionnait les jetons SAISIS
				// tels quels, jamais multipliés par weakCoinValue, alors que
				// game.moneyMass est toujours une VALEUR MONÉTAIRE - "Reste à
				// collecter" affichait donc un écart absurde (ex. -14 avec
				// weakCoinValue=0.5) même quand la collecte était en réalité exacte.
				// Correctif (13/09/2026) : en mode smartphone, l'animateur saisit
				// désormais DÉJÀ une valeur monétaire (voir plus haut) - ne plus
				// la multiplier une seconde fois par weakCoinValue. Le compteur
				// "Nombre de pièces/jetons" (collectedCoinCount) n'a lui plus de
				// sens dans ce mode (le champ ne représente plus un compte de
				// jetons) - masqué, jamais affiché à zéro ou à une valeur
				// trompeuse.
				let collectedValue = 0;
				let collectedCoinCount = 0;
				document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
					const entered = parseFloat(fieldset.querySelector(".eqCoinWeak").value || "0");
					collectedValue += isSmartphoneLibre ? entered : entered * (game.weakCoinValue || 1);
					collectedCoinCount += entered;
				});
				const remainingValue = game.moneyMass - collectedValue;
				const el1 = document.querySelector(".du-remaining");
				el1.textContent = t("wiz.remaining_to_collect", { remaining: remainingValue, mass: game.moneyMass, collected: collectedValue });
				el1.style.color = remainingValue === 0 ? "var(--accent-libre)" : "var(--text-dim)";
				el("eqCoinsRemaining").classList.toggle("hidden", isSmartphoneLibre);
				if (!isSmartphoneLibre) {
					el("eqCoinsRemaining").textContent = t("wiz.remaining_coins_collected", { count: collectedCoinCount });
				}
			}
			document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
				fieldset.addEventListener("input", updateRemainingLibre);
			});
			updateRemainingLibre();
			return;
		}

		// Étape 3, monnaie dette + SMARTPHONE (17/09/2026, remonté par
		// l'utilisateur : "il faut aussi que l'assistant ait la proposition de
		// l'inventaire des cartes des joueurs... au moment où ils quittent la
		// partie en fin de partie") - mêmes étapes que la dette CLASSIQUE
		// ci-dessous (un seul champ monétaire + 3 champs de cartes par niveau),
		// mais préremplies depuis le VRAI solde/inventaire du téléphone
		// (computeEndGamePrefill, déjà générique - voir son propre commentaire)
		// et relabellisées "Unités monétaires" plutôt que "Monnaie restante"
		// (isSmartphoneDebt, voir plus haut) - jamais pour la dette CLASSIQUE,
		// qui tombe directement dans le bloc suivant, inchangé.
		if (isDebt && isSmartphoneDebt)
		{
			el("dlgTitle").textContent = t("wiz.end_inventory_title");
			el("dlgBody").innerHTML = `<p style="color:var(--text-dim);">${t("settings.catalog_loading")}</p>`;
			let levelById = new Map();
			try {
				const catalog = await Api.getCatalog("cartes");
				levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
			} catch (err) {
				pushDebugLog("ERREUR", "renderEndGameInventory (dette smartphone): échec du chargement du catalogue -", err);
			}
			const prefills = await Promise.all(activePlayers.map((p) => computeEndGamePrefill(p, levelById)));
			const prefillByPlayerId = new Map(activePlayers.map((p, i) => [p.id, prefills[i]]));
			el("dlgBody").innerHTML = `
				<p>${t("wiz.end_inventory_intro")}</p>
				<p class="du-remaining" style="font-weight:600;"></p>
				${activePlayers.length === 0 ? `<p>${t("game.legend_no_active_players")}</p>` : activePlayers.map((p) => {
					const pre = prefillByPlayerId.get(p.id);
					const displayCoins = round2(pre.coins * game.weakCoinValue);
					return `
					<fieldset class="death-inventory-player" data-player-id="${p.id}">
						<legend>${escapeHtml(p.name)}</legend>
						<div class="field-row">
							<div><label>${t("wiz.field_monetary_units_simple")}</label><input type="number" class="eqMoney" value="${displayCoins}" min="0" step="0.1"></div>
							<div><label>${t("game.field_weak_cards")}</label><input type="number" class="eqWeak" value="${pre.weak}" min="0"></div>
						</div>
						<div class="field-row">
							<div><label>${t("game.field_medium_cards")}</label><input type="number" class="eqMedium" value="${pre.medium}" min="0"></div>
							<div><label>${t("game.field_strong_cards")}</label><input type="number" class="eqStrong" value="${pre.strong}" min="0"></div>
						</div>
					</fieldset>`;
				}).join("")}
				<button type="button" class="btn btn-primary btn-block" id="wizNextEndInventory">${t("wiz.validate_continue_btn")}</button>`;
			el("wizNextEndInventory").onclick = async () => {
				for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
					const playerId = parseInt(fieldset.dataset.playerId, 10);
					const enteredCoins = parseFloat(fieldset.querySelector(".eqMoney").value || "0");
					const money = Math.max(0, Math.round(enteredCoins / (game.weakCoinValue || 1)));
					await Api.recordEvent(state.currentGameId, {
						type: "Q", playerId,
						principal: money, interest: 0,
						weakCards: parseInt(fieldset.querySelector(".eqWeak").value || "0", 10),
						mediumCards: parseInt(fieldset.querySelector(".eqMedium").value || "0", 10),
						strongCards: parseInt(fieldset.querySelector(".eqStrong").value || "0", 10),
					});
				}
				state.currentGame = await Api.getGame(state.currentGameId);
				Object.assign(game, state.currentGame);
				renderEndGameSummary();
			};

			function updateRemainingDebtSmartphone() {
				let collected = 0;
				document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
					const entered = parseFloat(fieldset.querySelector(".eqMoney").value || "0");
					collected += entered;
				});
				const remaining = game.moneyMass - collected;
				const el3 = document.querySelector(".du-remaining");
				el3.textContent = t("wiz.remaining_to_collect", { remaining, mass: game.moneyMass, collected });
				el3.style.color = remaining === 0 ? "var(--accent-libre)" : "var(--text-dim)";
			}
			document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
				fieldset.addEventListener("input", updateRemainingDebtSmartphone);
			});
			updateRemainingDebtSmartphone();
			return;
		}

		el("dlgTitle").textContent = t("wiz.end_inventory_title");
		el("dlgBody").innerHTML = `
			<p>${t("wiz.end_inventory_intro")}</p>
			<p class="du-remaining" style="font-weight:600;"></p>
			${activePlayers.length === 0 ? `<p>${t("game.legend_no_active_players")}</p>` : activePlayers.map((p) => `
				<fieldset class="death-inventory-player" data-player-id="${p.id}">
					<legend>${escapeHtml(p.name)}</legend>
					<div class="field-row">
						<div><label>${t("game.field_remaining_money")}</label><input type="number" class="eqMoney" value="0"></div>
						<div><label>${t("game.field_weak_cards")}</label><input type="number" class="eqWeak" value="0"></div>
					</div>
					<div class="field-row">
						<div><label>${t("game.field_medium_cards")}</label><input type="number" class="eqMedium" value="0"></div>
						<div><label>${t("game.field_strong_cards")}</label><input type="number" class="eqStrong" value="0"></div>
					</div>
				</fieldset>`).join("")}
			<button type="button" class="btn btn-primary btn-block" id="wizNextEndInventory">${t("wiz.validate_continue_btn")}</button>`;
		el("wizNextEndInventory").onclick = async () => {
			for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
				const playerId = parseInt(fieldset.dataset.playerId, 10);
				await Api.recordEvent(state.currentGameId, {
					type: "Q", playerId,
					principal: parseInt(fieldset.querySelector(".eqMoney").value || "0", 10), interest: 0,
					weakCards: parseInt(fieldset.querySelector(".eqWeak").value || "0", 10),
					mediumCards: parseInt(fieldset.querySelector(".eqMedium").value || "0", 10),
					strongCards: parseInt(fieldset.querySelector(".eqStrong").value || "0", 10),
				});
			}
			state.currentGame = await Api.getGame(state.currentGameId);
			Object.assign(game, state.currentGame);
			renderEndGameSummary();
		};

		// Remonté par un utilisateur : le logiciel connaît exactement la masse
		// monétaire globale en circulation (game.moneyMass) - un compteur en direct
		// aide l'animateur à vérifier, au fur et à mesure qu'il saisit l'inventaire
		// de chaque joueur, que le total collecté correspond bien à ce qui est
		// attendu (aucune monnaie oubliée ou comptée en double).
		function updateRemaining() {
			let collected = 0;
			document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
				const money = parseInt(fieldset.querySelector(".eqMoney").value || "0", 10);
				collected += money;
			});
			const remaining = game.moneyMass - collected;
			const el2 = document.querySelector(".du-remaining");
			el2.textContent = t("wiz.remaining_to_collect", { remaining, mass: game.moneyMass, collected });
			el2.style.color = remaining === 0 ? "var(--accent-libre)" : "var(--text-dim)";
		}
		document.querySelectorAll(".death-inventory-player").forEach((fieldset) => {
			fieldset.addEventListener("input", updateRemaining);
		});
		updateRemaining();
	}

	// Portage du principe de l'app Swing originale (StatsFrame.java) : la banque
	// est traitée comme un "joueur" à part entière dans le bilan final.
	// Remonté par un utilisateur : ce bilan doit refléter le même calcul net que
	// l'écran de statistiques (StatsService#computeBankWealth, qui rejoue
	// l'historique et soustrait le principal détruit sur les défauts), pas les
	// compteurs bruts de Game - on réutilise donc l'endpoint /report déjà exposé
	// plutôt que de dupliquer la logique côté client. Il n'y a pas de banque en
	// monnaie libre (cahier des charges), donc ce bloc ne s'affiche qu'en monnaie
	// dette.
	async function renderEndGameSummary() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.end_game_title");
		el("dlgBody").innerHTML = `
			<p>${t("wiz.end_game_thanks", { system: isDebt ? t("wiz.money_system_debt") : t("wiz.money_system_libre") })}</p>
			<p id="wizBankSummary"></p>
			<label class="checkbox-label">
				<input type="checkbox" id="wizGoToStats">
				${t("wiz.go_to_stats_label")}
			</label>
			<button type="button" class="btn btn-new-turn btn-block" id="wizEndGame">${t("wiz.finish_btn")}</button>`;
		if (isDebt) {
			try {
				const report = await Api.getReport(state.currentGameId, true);
				const bank = report.playerWealths.find((p) => p.playerName === "Banque");
				el("wizBankSummary").innerHTML = `
					<span class="cannot-pay-inventory-title">${t("wiz.bank_summary_title")}</span>
					<ul class="wizard-checklist">
						<li>${t("wiz.bank_net_balance", { amount: bank ? bank.wealth : 0 })}</li>
					</ul>`;
			} catch (err) {
				el("wizBankSummary").textContent = "";
			}
		}
		el("wizEndGame").onclick = async () => {
			await Api.recordEvent(state.currentGameId, { type: "E", playerId: null, principal: 0, interest: 0 });
			const goToStats = el("wizGoToStats").checked;
			dlg.close();
			restoreDefaultButtons();
			state.wizardOpen = false;
			// Remonté par un utilisateur, avec un document de spécification détaillé :
			// une case à cocher (décochée par défaut) permet de rediriger vers les
			// statistiques de la partie plutôt que vers "Nouvelle partie".
			if (goToStats) renderReport(state.currentGameId);
			else renderGamesList();
		};
	}

	async function renderStep2() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.step2_title");
		const activePlayers = sortByName(game.players.filter((p) => p.active));
		// Suggestion de l'algorithme (portage de l'app originale) : affichée en
		// chargement, puis les cases correspondantes sont pré-cochées une fois
		// connue - l'animateur reste libre de tout décocher/cocher à sa guise.
		el("dlgBody").innerHTML = `
			<p>${t("wiz.step2_intro")}</p>
			<p id="wizDeathSuggestion" style="font-size:0.82rem;color:var(--text-dim)">${t("wiz.suggestion_computing")}</p>
			<ul class="wizard-checklist">
				${activePlayers.length === 0 ? `<li>${t("game.legend_no_active_players")}</li>` : activePlayers.map((p) => `
					<li><label><input type="checkbox" value="${p.id}" class="wizDeathCheck" data-name="${escapeHtml(p.name)}"> ${escapeHtml(p.name)} (${t("wiz.age_meta", { age: p.age })})</label></li>`).join("")}
			</ul>
			<button type="button" class="btn btn-primary btn-block" id="wizNext2">${t("wiz.continue_btn")}</button>`;
		el("wizNext2").onclick = () => {
			selectedDeathIds = [...document.querySelectorAll(".wizDeathCheck:checked")].map((cb) => parseInt(cb.value, 10));
			// Remonté par un utilisateur, avec un document de spécification détaillé à
			// l'appui : il faut savoir QUI meurt AVANT de regarder les crédits, pas
			// l'inverse - un joueur qui meurt a l'obligation de régler son crédit
			// (la banque ne peut pas "attendre" avec lui comme elle pourrait le faire
			// avec un joueur qui reste en jeu). D'où la bascule vers le bilan des
			// joueurs endettés ici, plutôt que directement vers l'inventaire des morts.
			// En monnaie libre (pas de crédit), on démarre maintenant par l'inventaire
			// en jetons de TOUS les joueurs actifs (voir renderStepAllPlayersMoney),
			// qui enchaîne ensuite sur les cartes des mourants puis la distribution du
			// DU aux survivants. Le troc suit le même principe mort-d'abord (voir
			// renderStepDeathTroc), mais avec des biens et du temps de vie plutôt
			// qu'un DU.
			if (isDebt) renderStep0(); else if (isTroc) renderStepDeathTroc(); else renderStepAllPlayersMoney();
		};

		try {
			const suggested = await Api.getSuggestedDeaths(state.currentGameId);
			el("wizDeathSuggestion").textContent = suggested.length
				? t("wiz.suggestion_found", { names: suggested.join(", ") })
				: t("wiz.suggestion_none");
			document.querySelectorAll(".wizDeathCheck").forEach((cb) => {
				if (suggested.includes(cb.dataset.name)) cb.checked = true;
			});
		} catch (err) {
			el("wizDeathSuggestion").textContent = "";
		}
	}

	// Remonté par un utilisateur : "quand un joueur meurt, il faut dresser son
	// inventaire (monnaie restante, cartes faibles/moyennes/fortes) - c'est très
	// important afin de le faire renaître complètement neuf et de remettre en jeu
	// son capital". Rien n'était demandé jusqu'ici à la mort d'un joueur. Cette
	// étape s'intercale entre la sélection des morts et les nouveaux-nés - après
	// le bilan des joueurs endettés (étape 0), qui a déjà géré la saisie
	// éventuelle par la banque avant que l'animateur ne fasse cet inventaire.
	async function renderStepDeathInventory() {
		hideGenericButtons();
		if (selectedDeathIds.length === 0) {
			renderStep3();
			return;
		}
		el("dlgTitle").textContent = t("wiz.death_inventory_title");
		// Étape 3, monnaie dette + smartphone (17/09/2026, remonté par
		// l'utilisateur : "il faut aussi que l'assistant ait la proposition de
		// l'inventaire des cartes des joueurs, au moment où ils meurent") - pour
		// un joueur INDIVIDUELLEMENT suivi par smartphone (hasStartingAllocation,
		// jamais vrai en dette classique), préremplit ce même formulaire avec son
		// VRAI solde/inventaire (même fonction que la fin de partie libre/dette
        // smartphone, voir computeEndGamePrefill) plutôt que de laisser
		// l'animateur deviner - ce dernier garde toujours la main pour corriger
		// si la réalité physique diffère. Un joueur classique dans la même
		// partie (mélange improbable mais jamais exclu techniquement) garde le
		// comportement historique (0, saisie manuelle intégrale).
		let levelById = new Map();
		if (selectedDeathIds.some((id) => game.players.find((pl) => pl.id === id)?.hasStartingAllocation)) {
			try {
				const catalog = await Api.getCatalog("cartes");
				levelById = new Map(catalog.map((c) => [c.id, c.niveau]));
			} catch (err) {
				pushDebugLog("ERREUR", "renderStepDeathInventory: échec du chargement du catalogue -", err);
			}
		}
		const dyingPlayers = selectedDeathIds.map((id) => game.players.find((pl) => pl.id === id));
		const prefills = await Promise.all(dyingPlayers.map((p) => computeEndGamePrefill(p, levelById)));
		const prefillByPlayerId = new Map(dyingPlayers.map((p, i) => [p.id, prefills[i]]));
		el("dlgBody").innerHTML = `
			<p>${t("wiz.death_inventory_intro")}</p>
			${dyingPlayers.map((p) => {
				const tracked = !!p.hasStartingAllocation;
				const pre = prefillByPlayerId.get(p.id);
				const displayCoins = tracked ? round2(pre.coins * game.weakCoinValue) : 0;
				return `
				<fieldset class="death-inventory-player" data-player-id="${p.id}">
					<legend>${escapeHtml(p.name)}</legend>
					<!-- Remonté par un utilisateur : la monnaie dette n'a jamais eu qu'un
					     seul type de jeton (contrairement aux cartes valeurs, qui existent
					     bien à trois niveaux) - vérifié directement dans le code de
					     l'application Swing d'origine (StatsFrame.addFromEvent). Retour à
					     un seul champ "Monnaie restante", après une tentative erronée
					     d'alignement sur un tableur transmis qui ne reflétait pas
					     fidèlement les règles réelles. En dette SMARTPHONE (17/09/2026),
					     ce même champ unique se relabellise "Unités monétaires" et se
					     préremplit depuis le vrai solde du téléphone (jetonWeak) -
					     jamais en dette classique, qui garde "Monnaie restante" à 0. -->
					<div class="field-row">
						<div><label>${t(tracked ? "wiz.field_monetary_units_simple" : "game.field_remaining_money")}</label><input type="number" class="diMoney" value="${displayCoins}" min="0" step="${tracked ? "0.1" : "1"}"></div>
						<div><label>${t("game.field_weak_cards")}</label><input type="number" class="diWeak" value="${tracked ? pre.weak : 0}" min="0"></div>
					</div>
					<div class="field-row">
						<div><label>${t("game.field_medium_cards")}</label><input type="number" class="diMedium" value="${tracked ? pre.medium : 0}" min="0"></div>
						<div><label>${t("game.field_strong_cards")}</label><input type="number" class="diStrong" value="${tracked ? pre.strong : 0}" min="0"></div>
					</div>
				</fieldset>`;
			}).join("")}
			<button type="button" class="btn btn-primary btn-block" id="wizNextDeathInventory">${t("wiz.validate_inventory_btn")}</button>`;
		el("wizNextDeathInventory").onclick = async () => {
			for (const fieldset of document.querySelectorAll(".death-inventory-player")) {
				const playerId = parseInt(fieldset.dataset.playerId, 10);
				const player = game.players.find((pl) => pl.id === playerId);
				const tracked = !!player.hasStartingAllocation;
				const enteredMoney = parseFloat(fieldset.querySelector(".diMoney").value || "0");
				// Reconversion en jetons (voir la même logique déjà en place pour la
				// libre+smartphone, renderEndGameInventory ci-dessus) - seulement
				// nécessaire pour un joueur suivi, où l'animateur vient de saisir une
				// valeur monétaire, jamais un compte de jetons.
				const money = tracked ? Math.max(0, Math.round(enteredMoney / (game.weakCoinValue || 1)))
					: Math.max(0, Math.round(enteredMoney));
				const weakCards = parseInt(fieldset.querySelector(".diWeak").value || "0", 10);
				const mediumCards = parseInt(fieldset.querySelector(".diMedium").value || "0", 10);
				const strongCards = parseInt(fieldset.querySelector(".diStrong").value || "0", 10);
				await Api.recordEvent(state.currentGameId, {
					type: "D", playerId, principal: money, interest: 0,
					weakCards, mediumCards, strongCards,
				});
			}
			// Remonté par un utilisateur (avec un plantage à la clé) : l'état local de
			// la partie n'était jamais rafraîchi après l'enregistrement des morts,
			// contrairement à ce qui est fait ailleurs dans l'assistant - les étapes
			// suivantes (Nouveaux-nés, Nouveaux crédits) travaillaient donc sur des
			// données périmées ne reflétant pas encore les morts qui viennent d'être
			// enregistrées.
			state.currentGame = await Api.getGame(state.currentGameId);
			Object.assign(game, state.currentGame);
			renderStep3();
		};
	}

	function renderStep3() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.step3_title");
		const names = game.players.filter((p) => selectedDeathIds.includes(p.id)).map((p) => p.name);
		el("dlgBody").innerHTML = `
			<p>${names.length ? t("wiz.step3_intro_with_deaths") : t("wiz.step3_intro_no_deaths")}</p>
			<ul class="wizard-checklist">${names.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>
			<button type="button" class="btn btn-primary btn-block" id="wizNext3">${t("wiz.continue_btn")}</button>`;
		el("wizNext3").onclick = () => { if (isDebt) renderStepCredits(); else renderStep4(); };
	}

	// Remonté par un utilisateur : "avant de lancer un nouveau tour, il faut savoir
	// si d'autres personnes souhaitent faire des crédits - actuellement on n'a pas
	// la possibilité de refaire des crédits entre chaque tour". Cette étape permet
	// d'accorder autant de nouveaux crédits que nécessaire avant de continuer.
	function renderStepCredits() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.step_credits_title");
		// Remonté par un utilisateur, avec un exemple précis (Porthos en prison) :
		// un joueur qui vient de se retrouver en prison, en banqueroute, ou mort ce
		// tour-ci "passe son tour" - il ne doit pas non plus être proposé pour un
		// nouveau crédit. Réutilise directement getPlayerStatusBadge (même
		// détection que le badge affiché sur sa ligne), plutôt que de dupliquer la
		// logique une troisième fois.
		// Filet de sécurité : si ce calcul échoue pour une raison quelconque (ex.
		// donnée inattendue), on revient au filtrage simple plutôt que de laisser
		// l'étape bloquée avec un titre à jour mais un contenu resté sur l'étape
		// précédente (symptôme observé suite à un retour utilisateur).
		let eligiblePlayers;
		try {
			eligiblePlayers = sortByName(game.players.filter((p) => {
				if (!p.active || selectedDeathIds.includes(p.id)) return false;
				const status = getPlayerStatusBadge(p, game);
				// Remonte par l'utilisateur (24/10/2026, PDF "Retours - 20261024", page 3) :
				// "lorsqu'un joueur meurt et renait a l'entre-deux tours, il faut qu'il
				// puisse faire un credit. Seul le joueur en prison ne doit pas s'afficher."
				// En dette+smartphone, DEATH = mort ET renaissance INSTANTANEES dans le meme
				// evenement (voir Event.java, cas DEATH) : le joueur reste `active` et
				// continue de jouer normalement ce tour-ci - "status-dead" ne doit donc PLUS
				// l'exclure. Meme raisonnement pour "status-bankrupt" (page 6 du meme PDF) :
				// une banqueroute personnelle simple (cas 2 de la page 6) lui redonne 4
				// cartes et il continue de jouer ce tour - seule la PRISON (cas 3) lui fait
				// vraiment manquer un tour entier, donc seule "status-prison" doit encore
				// exclure le joueur de la liste des credits proposables.
				const blockedStatuses = ["status-prison"];
				return !status || !blockedStatuses.includes(status.cls);
			}));
		} catch (err) {
			console.error("Filtrage avancé des joueurs éligibles a échoué, repli sur le filtrage simple :", err);
			eligiblePlayers = sortByName(game.players.filter((p) => p.active && !selectedDeathIds.includes(p.id)));
		}
		el("dlgBody").innerHTML = `
			<p>${t("wiz.step_credits_intro")}</p>
			<p style="font-size:0.82rem;color:var(--text-dim)">${t("wiz.current_money_mass_label")}
				<strong id="wizCreditMoneyMass">${game.moneyMass}</strong></p>
			<div class="credit-row">
				<select id="wizCreditPlayer">
					${eligiblePlayers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("")}
				</select>
				<input id="wizCreditAmount" type="number" value="3" title="${t("game.field_principal")}">
				<input id="wizCreditInterest" type="number" value="1" title="${t("game.field_interest")}">
				<button type="button" class="btn btn-new-turn" id="wizAddCredit">${t("wiz.grant_credit_btn")}</button>
			</div>
			<ul class="wizard-checklist" id="wizCreditsGranted"></ul>
			<button type="button" class="btn btn-primary btn-block" id="wizNextCredits">${t("wiz.continue_btn")}</button>`;
		el("wizNextCredits").onclick = renderStep4;
		if (eligiblePlayers.length === 0) {
			el("wizAddCredit").disabled = true;
			return;
		}
		el("wizAddCredit").onclick = async () => {
			const playerId = parseInt(el("wizCreditPlayer").value, 10);
			const principal = parseInt(el("wizCreditAmount").value || "0", 10);
			const interest = parseInt(el("wizCreditInterest").value || "0", 10);
			const player = game.players.find((p) => p.id === playerId);
			// Remonté par un utilisateur : possibilité de retirer un crédit accordé par
			// erreur (ex. double-clic sur "+ Accorder") - on garde l'ID de l'événement
			// créé pour pouvoir le supprimer via la croix, sans quitter cette étape.
			const event = await Api.recordEvent(state.currentGameId, { type: "N", playerId, principal, interest });
			// Remonté par un utilisateur, avec un document de spécification détaillé :
			// "au fur et à mesure que les crédits sont ajoutés, les joueurs sont mis à
			// jour ainsi que la masse monétaire globale" - rafraîchi ici à chaque
			// ajout, pas seulement à la suppression comme c'était le cas jusqu'ici.
			state.currentGame = await Api.getGame(state.currentGameId);
			Object.assign(game, state.currentGame);
			el("wizCreditMoneyMass").textContent = game.moneyMass;
			const li = document.createElement("li");
			li.innerHTML = `<span>${t("wiz.credit_granted_line", { name: escapeHtml(player.name), principal, interest })}</span>
				<button type="button" class="event-action-btn event-action-delete" title="${escapeHtml(t("wiz.remove_credit_title"))}">✕</button>`;
			li.querySelector(".event-action-btn").onclick = async () => {
				await Api.deleteEvent(state.currentGameId, event.id);
				state.currentGame = await Api.getGame(state.currentGameId);
				Object.assign(game, state.currentGame);
				el("wizCreditMoneyMass").textContent = game.moneyMass;
				li.remove();
			};
			el("wizCreditsGranted").appendChild(li);
		};
	}

	function renderStep4() {
		hideGenericButtons();
		el("dlgTitle").textContent = t("wiz.step4_title", { n: game.turnNumber });
		// Remonté par un utilisateur, avec un document de spécification détaillé à
		// l'appui : le récap final doit reprendre mort/renaissance + prison +
		// crédits - calculé fraîchement (pas depuis une variable figée à
		// l'ouverture de l'assistant, qui ne refléterait pas tout ce qui vient de
		// se passer pendant cette même session de l'assistant).
		const sinceLastTurn = computeEventsSinceLastTurn();
		const sumBy = (type, field) => sinceLastTurn.filter((e) => e.type === type).reduce((s, e) => s + e[field], 0);
		const namesByType = (type) => [...new Set(sinceLastTurn.filter((e) => e.type === type).map((e) => e.playerName))];
		const deadNames = namesByType("DEATH");
		const prisonNames = namesByType("PRISON");
		const bankruptNames = namesByType("BANKRUPT");
		const tradeGoodsCount = sinceLastTurn.filter((e) => e.type === "GOODS_TRADE").length;
		el("dlgBody").innerHTML = `
			<p>${t("wiz.step4_intro")}</p>
			<dl class="summary-list">
				${deadNames.length ? `<dt>${t("wiz.summary_deaths_label")}</dt><dd>${deadNames.map(escapeHtml).join(", ")}</dd>` : ""}
				${prisonNames.length ? `<dt>${t("event.type.PRISON")}</dt><dd>${prisonNames.map(escapeHtml).join(", ")}</dd>` : ""}
				${bankruptNames.length ? `<dt>${t("event.type.BANKRUPT")}</dt><dd>${bankruptNames.map(escapeHtml).join(", ")}</dd>` : ""}
				${isTroc ? `
				<dt>${t("event.type.GOODS_TRADE")}</dt><dd>${tradeGoodsCount}</dd>
				<dt>${t("game.stat_goods")}</dt><dd>${game.players.filter((p) => p.active).reduce((s, p) => s + p.goodsCount, 0)}</dd>`
				: isDebt ? `
				<dt>${t("wiz.summary_credits_granted_label")}</dt><dd>${sumBy("NEW_CREDIT", "principal")}</dd>
				<dt>${t("wiz.summary_repayments_label")}</dt><dd>${sumBy("REIMB_CREDIT", "principal")}</dd>
				<dt>${t("wiz.summary_interest_collected_label")}</dt><dd>${sumBy("INTEREST_ONLY", "interest")}</dd>
				<dt>${t("game.stat_mass")}</dt><dd>${game.moneyMass}</dd>` : `
				<dt>${t("wiz.summary_du_distributed_label")}</dt><dd>${computeCurrentDU()}</dd>
				<dt>${t("game.stat_mass")}</dt><dd>${game.moneyMass}</dd>`}
			</dl>
			<label class="checkbox-label">
				<input type="checkbox" id="wizAutoStart" checked>
				${t("wiz.autostart_label", { n: game.turnNumber + 1 })}
			</label>
			<button type="button" class="btn btn-new-turn btn-block" id="wizFinish">${t("common.validate")}</button>`;
		el("wizFinish").onclick = async () => {
			const autoStart = el("wizAutoStart").checked;
			// Étape 3, monnaie libre : pose un WEALTH_CHECKPOINT pour CHAQUE joueur
			// actif (pas seulement les survivants) - voir Event.java pour le
			// raisonnement complet. Toujours posé, que "démarrer automatiquement le
			// tour suivant" soit coché ou non : ce point représente le solde
			// confirmé à l'instant où l'animateur valide cette dernière étape, pas
			// une conséquence du démarrage du tour suivant. Posé AVANT l'événement
			// TURN (voir plus bas) - StatsService.computeWealthOverTime lit cette
			// valeur fraîche au moment même où il traite le point TURN qui suit.
			//
			// Cas particulier des joueurs qui viennent de mourir/renaître CE
			// tour-ci (voir selectedDeathIds) : leur DEATH event ne représente que
			// ce qu'ils avaient AVANT renaissance (l'inventaire saisi à la mort),
			// pas leur nouveau départ - sans ce point de contrôle séparé pour eux
			// aussi, le pré-remplissage du PROCHAIN tour lirait à tort cette valeur
			// pré-mort comme "dernier solde connu". Leur renaissance se fait avec
			// le DU seul (voir plugins/libre/manifest.json, "onRebirth").
			// BUG TROUVÉ ET CORRIGÉ (04/10/2026, seconde relecture indépendante du
			// commit 8006d14 - voir Player.quit) : CETTE boucle précise est celle qui
			// poste RÉELLEMENT le WEALTH_CHECKPOINT (Api.recordEvent plus bas) qui
			// fait grandir le solde d'un joueur à chaque tour - le commit 8006d14
			// avait élargi `renderStepAllPlayersMoney`/`renderStepOtherDU` (étapes
			// d'AFFICHAGE/prévisualisation de ce même assistant) à `p.active ||
			// p.quit`, mais avait laissé CETTE boucle de POSTE réel filtrée sur
			// `pl.active` seul. Conséquence mesurée : un joueur qui quitte continuait
			// d'apparaître avec son bon badge et sa bonne prévision dans l'assistant,
			// mais ne recevait plus jamais, dans l'usage RÉEL via l'interface (pas via
			// un appel direct à l'API comme le faisait verify_quit_feature.py), le
			// moindre WEALTH_CHECKPOINT - son jetonWeak restait donc figé pour
			// toujours à sa valeur au moment du QUIT, à l'exact opposé de l'objectif
			// de cette fonctionnalité ("continue de toucher le DU"). Élargi à
			// `pl.active || pl.quit`, en miroir des deux autres étapes de ce même
			// assistant.
			if (!isDebt && !isTroc) {
				const du = computeCurrentDU();
				for (const p of game.players.filter((pl) => pl.active || pl.quit)) {
					let breakdown;
					if (selectedDeathIds.includes(p.id)) {
						breakdown = computeDuBreakdown(du);
					} else {
						// Remonté par l'utilisateur (08/09/2026) : le DU est désormais
						// ADDITIONNÉ tel quel (en jetons faibles, voir
						// computeDuBreakdown) au solde RÉEL déjà détenu par ce joueur -
						// jamais reconstruit en repartant du TOTAL combiné via
						// computeTokenBreakdown, qui aurait pu "utilement" convertir
						// certains jetons faibles existants en plus grosses coupures,
						// défaisant justement l'objectif recherché (éviter la
						// fragmentation en dénominations qui ne peuvent plus se rendre
						// la monnaie entre elles).
						const coins = allPlayersMoneyInventory[p.id] || { weak: 0, medium: 0, strong: 0 };
						const duBreakdown = computeDuBreakdown(du);
						breakdown = { weak: coins.weak + duBreakdown.weak, medium: coins.medium, strong: coins.strong };
					}
					await Api.recordEvent(state.currentGameId, {
						type: "W", playerId: p.id, principal: 0, interest: 0,
						weakCoins: breakdown.weak, mediumCoins: breakdown.medium, strongCoins: breakdown.strong,
					});
				}
			}
			// Remonté par un utilisateur : une case à cocher (cochée par défaut, mais
			// décochable) permet de démarrer automatiquement le tour suivant en même
			// temps qu'on valide cette dernière étape, plutôt que de devoir fermer puis
			// recliquer séparément sur le bouton "Nouveau tour" du tableau de bord.
			if (autoStart) {
				await Api.recordEvent(state.currentGameId, { type: "T", playerId: null, principal: 0, interest: 0 });
				// BUG TROUVÉ ET CORRIGÉ (21/09/2026, remonté par l'utilisateur :
				// "il n'y a pas de coup de sifflet lorsque la partie redémarre et
				// que le compte à rebours s'enclenche") : contrairement aux deux
				// autres chemins qui démarrent un tour (btnStartNewTurn,
				// btnStartGame, voir plus bas dans ce fichier), ce démarrage
				// automatique depuis l'assistant de fin de tour n'appelait
				// jamais playWhistle("start") - un simple oubli, sans rapport
				// avec une mort/renaissance éventuelle ce tour-là (le bug
				// touchait TOUT tour démarré automatiquement depuis l'assistant).
				playWhistle("start");
			}
			dlg.close();
			restoreDefaultButtons();
			state.turnEnded = !autoStart;
			state.wizardOpen = false;
			renderGameDetail(state.currentGameId);
			// Remonté par un utilisateur : une info-bulle "Nouveau tour" doit
			// apparaître, symétrique à celle de "Fin de tour", quand le tour suivant
			// démarre automatiquement depuis cette case à cocher.
			if (autoStart) {
				const toast = el("turnEndToast");
				toast.textContent = "▶ " + window.GecoI18n.t("game.toast_new_turn");
				toast.classList.remove("hidden");
				setTimeout(() => { toast.classList.add("hidden"); toast.textContent = window.GecoI18n.t("game.toast_end_turn"); }, 3000);
			}
		};
	}

	dlg.showModal();
	// Remonté par un utilisateur, avec le document de spécification détaillé à
	// l'appui : à la fin du DERNIER tour, il n'y a jamais de mort (dans aucun des
	// deux systèmes de monnaie) - l'assistant doit vérifier que c'est bien la fin
	// de partie et aller directement à l'inventaire de sortie de tous les joueurs,
	// sans jamais passer par l'étape de sélection des morts. En monnaie dette,
	// renderStep0 (bilan des crédits en cours) reste malgré tout la première étape,
	// car les crédits en cours doivent être vérifiés avant que les joueurs ne
	// quittent la partie (cf. PDF : "l'assistant de fin de partie ... commence par
	// vérifier les crédits bancaires en cours").
	if (isLastTurn) {
		if (isDebt) renderStep0();
		else renderEndGameInventory();
	} else {
		// Tour normal : en monnaie libre aussi, il faut savoir qui meurt AVANT de
		// faire les inventaires/distribuer le DU - les deux systèmes démarrent donc
		// par la même étape de sélection des morts.
		renderStep2();
	}
}

// ---------- Navigation entre vues ----------
function showView(id) {
	document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
	el(id).classList.remove("hidden");
}

// ---------- Dialogues ----------
// Compteur global de "génération" d'ouverture - voir son usage dans
// openDialog() ci-dessous (bug trouvé le 11/10/2026, seconde relecture
// indépendante du chantier dette+smartphone : "Un joueur quitte").
let dlgOpenSeq = 0;
function openDialog(title, bodyHtml, onSubmit, onCancel) {
	// BUG TROUVÉ ET CORRIGÉ (11/10/2026, seconde relecture indépendante de la
	// campagne de test dette+smartphone, scénario explicitement demandé par
	// l'utilisateur final : "vérifie que les comptages de cartes et des
	// jetons sont bons même lorsqu'un joueur quitte la partie") : un numéro de
	// génération, incrémenté et posé sur <dialog id="dlg"> à CHAQUE appel
	// d'openDialog(), capturé ici dans "mySeq" AVANT que onSubmit() ne
	// s'exécute plus bas. Nécessaire car openPlayerQuitDialog() (et tout
	// futur appelant du même genre) enchaîne plusieurs ÉTAPES dans la MÊME
	// boîte de dialogue en rappelant openDialog() DEPUIS l'intérieur de
	// onSubmit() (ex: "Un joueur quitte" → sélection du joueur → onSubmit
	// appelle renderInventory(player), qui rouvre la boîte avec le
	// formulaire "jetons/cartes réels restants" pour CE joueur) : sans cette
	// garde, le `dlg.close()` générique ci-dessous s'exécutait TOUJOURS
	// après `await onSubmit()`, y compris quand onSubmit() venait tout juste
	// de rouvrir la boîte avec le contenu de l'ÉTAPE SUIVANTE - la refermant
	// donc IMMÉDIATEMENT, avant que l'animateur ait pu la voir ou la
	// remplir, sans la moindre erreur visible. Confirmé par capture d'écran
	// et inspection directe de `dlg.open` (Playwright, partie réelle) :
	// `dlgTitle` passait bien à "Alice quitte — inventaire de départ" mais
	// `dlg.open` retombait à `false` dans la foulée. Conséquence en usage
	// réel : "Un joueur quitte" n'enregistrait JAMAIS l'événement QUIT pour
	// un joueur sans dette en cours (curDebt<=0) - de très loin le cas le
	// plus fréquent, et le SEUL cas possible en monnaie libre/troc (qui
	// n'ont jamais de dette) - le joueur restait actif malgré le clic de
	// l'animateur, sans aucun message d'erreur. Avec cette garde, le
	// `dlg.close()` de CETTE génération ne s'exécute que si aucun appel
	// imbriqué plus récent à openDialog() n'a entre-temps fait avancer la
	// boîte vers une étape suivante (mySeq toujours courant) - cas normal
	// (pas de ré-ouverture imbriquée) inchangé, puisque dlgOpenSeq reste
	// alors égal à mySeq.
	const mySeq = ++dlgOpenSeq;
	el("dlgTitle").textContent = title;
	el("dlgBody").innerHTML = bodyHtml;
	renderIcons(el("dlgBody"));
	// Bug réel confirmé par une capture d'écran utilisateur : le bouton "Valider"
	// pouvait rester invisible et "Annuler" afficher "Fermer" si l'assistant de fin
	// de tour avait été utilisé juste avant (il les modifie temporairement pour ses
	// propres besoins). openDialog() restaure désormais SYSTÉMATIQUEMENT l'état par
	// défaut des deux boutons à chaque ouverture, plutôt que de compter sur chaque
	// appelant pour le faire correctement - la robustesse ne doit pas dépendre de
	// la discipline de tous les appelants.
	el("dlgOk").textContent = window.GecoI18n.t("common.validate");
	el("dlgOk").classList.remove("hidden");
	el("dlgCancel").textContent = window.GecoI18n.t("common.cancel");
	const dlg = el("dlg");
	dlg.showModal();
	el("dlgForm").onsubmit = async (e) => {
		e.preventDefault();
		// Attend la fin de onSubmit (souvent un appel réseau) avant de fermer, et ne
		// ferme PAS en cas d'erreur - ce qui permet à onSubmit d'afficher un message
		// d'erreur dans le corps du dialogue sans perdre la saisie de l'utilisateur
		// (ex: renommage avec un nom déjà pris). Bug trouvé en construisant cette
		// fonctionnalité : auparavant le dialogue se fermait immédiatement, sans
		// attendre, quel que soit le résultat de l'action.
		try {
			await onSubmit();
			// Voir le commentaire détaillé de mySeq/dlgOpenSeq ci-dessus : ne ferme
			// CETTE génération de la boîte que si onSubmit() n'en a pas entre-temps
			// ouvert une PLUS RÉCENTE (étape suivante d'un enchaînement).
			if (dlgOpenSeq === mySeq) dlg.close();
		}
		catch (err) {
			console.error(err);
		}
	};
	// Remonté par un utilisateur : "Annuler" pendant l'assistant de fin de tour
	// doit revenir à l'étape précédente plutôt que tout fermer. Comportement par
	// défaut inchangé (fermeture) pour tous les autres appels, qui ne fournissent
	// pas ce paramètre.
	el("dlgCancel").onclick = () => { dlg.close(); if (onCancel) onCancel(); };
}

// Remonté par l'utilisateur (01/01/2027 : "une fois le paramétrage de
// l'assistant d'accueil terminé, la pop-up se ferme et l'animateur est
// redirigé sur l'écran 'Partie en cours'") - extrait de l'ancien
// btnNewGame.onclick (portée globale, PAS à l'intérieur de bindActions() :
// openOnboardingWizard(), qui a aussi besoin de cette fonction, est une
// fonction de portée globale distincte - même piège déjà rencontré et
// corrigé le 20/10/2026 avec getPlayerStatusBadge, voir CLAUDE.md) -
// l'assistant doit désormais créer la partie lui-même plutôt que de se
// contenter de préremplir le formulaire et laisser l'animateur cliquer
// "Créer la partie" à la main. Fonction partagée pour ne jamais dupliquer
// cette logique entre le clic manuel (voir btnNewGame.onclick dans
// bindActions()) et l'assistant (voir stepPlayers() dans
// openOnboardingWizard()) - aucun changement de comportement pour le clic
// manuel.
async function createGameFromForm() {
	// Garde-fou (le bouton est déjà désactivé dans ce cas, voir
	// selectMoneyChoice() - ceci protège contre un appel direct malgré tout,
	// ex. depuis les outils de développement) : impossible de créer une
	// partie dans un système que le moteur ne sait pas encore faire
	// fonctionner (voir plugin.engineReady).
	if (state.newGame.moneySystem === undefined) {
		alert(window.GecoI18n.t("newgame.not_playable_yet_title"));
		return undefined;
	}
	const game = await Api.createGame({
		moneySystem: state.newGame.moneySystem,
		nbTurnsPlanned: state.newGame.turns,
		animatorPseudo: el("fAnimatorName").value,
		animatorEmail: "",
		description: el("fDesc").value,
		curDate: new Date().toISOString().slice(0, 10),
		location: el("fLoc").value,
		moneyCardsFactor: parseInt(el("fMoneyCardsFactor").value || "1", 10),
		weakCoinValue: parseFloat(el("fWeakCoinValue").value || "1"),
		// Monnaie libre + smartphone uniquement (voir Game.weakCardValueInDU,
		// isLibreSmartphoneNewGame ci-dessus) - 0 ailleurs, sans effet
		// (GameService.createGame ne l'applique que si > 0, gardant alors la
		// valeur par défaut du moteur).
		weakCardValueInDU: isLibreSmartphoneNewGame(state.newGame.pluginId)
			? parseFloat(el("fWeakCardValueInDU").value || "0.4") : 0,
		tokenPenalty: el("fTokenPenalty").checked,
		turnDurationSeconds: state.newGame.turnDuration * 60,
		// Troc uniquement (voir plugins/troc/manifest.json) : 0 signifie "garder
		// la valeur par défaut du moteur" (voir GameService.createGame).
		startingGoods: 0,
		// Monnaie libre uniquement (voir Game.strictTrm côté moteur) - false pour
		// les deux autres systèmes, où le réglage n'a aucun effet de toute façon.
		strictTrm: state.newGame.pluginId === "libre" && el("fStrictTrm").checked,
	});
	// Remonté par un utilisateur : le PIN tout juste généré (si la protection
	// est active) doit être mémorisé IMMÉDIATEMENT, avant tout autre appel API
	// concernant cette partie (voir renderGameDetail juste après, qui
	// échouerait sinon en 403 sans que l'animateur ait eu la moindre chance de
	// connaître ce PIN - c'est exactement le bug remonté et corrigé ici).
	if (game.pin) {
		storeGamePin(game.id, game.pin);
		alert(window.GecoI18n.t("game.pin_created_alert", { pin: game.pin }));
	}
	// Reprise des joueurs d'une partie existante (option A) : les ajoute un par
	// un après la création, en réutilisant simplement la route d'ajout de
	// joueur déjà existante - pas de mécanisme spécial nécessaire.
	if (el("fPlayerSourceReuse").checked) {
		const names = [...document.querySelectorAll(".fReusePlayerCheck:checked")].map((cb) => cb.value);
		for (const name of names) {
			await Api.addPlayer(game.id, name);
		}
	}
	await renderGameDetail(game.id);
	// Remonté par l'utilisateur (31/12/2026, complété le 01/01/2027) : "je
	// souhaite que le joueur [l'animateur] arrive sur l'écran de la partie
	// toujours via l'assistant et qu'il soit guidé pour ajouter des
	// joueurs" - voir openOnboardingWizard(), seul endroit qui pose ce
	// drapeau. Complété le 01/01/2027 ("si l'animateur a sélectionné
	// l'option partie avec le smartphone et qu'il s'agit d'une nouvelle
	// partie, il faut que la section Joueurs affiche le QRcode") : la
	// valeur du drapeau distingue désormais le mode smartphone (ouvre le
	// panneau QR, ce que font réellement les joueurs pour s'inscrire) du
	// mode classique (met juste en évidence le bouton "Ajouter un
	// joueur", saisi à la main par l'animateur) - jamais affiché pour une
	// reprise de joueurs existants (ils sont déjà ajoutés ci-dessus).
	if (state.onboardingGuideAddPlayer) {
		const guideMode = state.onboardingGuideAddPlayer;
		state.onboardingGuideAddPlayer = false;
		if (guideMode === "qr") {
			const playersTabBtn = document.querySelector('#navGame [data-tab="players"]');
			if (playersTabBtn) playersTabBtn.click();
			renderInviteQr(game.id);
		} else if (guideMode === "manual") {
			guideAnimatorToAddPlayer();
		}
	}
	return game;
}

// ---------- Actions ----------
function bindActions() {
	// Navigation sidebar : les boutons portant data-view basculent d'écran
	document.querySelectorAll("[data-view]").forEach((btn) => {
		btn.addEventListener("click", () => renderGamesList());
	});

	// "Connexion joueurs" (étape 3, Phase A) n'est plus un item de la barre
	// latérale (31/12/2026, retiré car redondant en apparence avec le QR
	// "Inviter" propre à chaque partie) - accessible depuis le bouton
	// "Diagnostic réseau" des Paramètres, avec un retour symétrique.
	el("btnOpenNetworkDiag").addEventListener("click", () => renderConnect());
	el("btnBackToSettingsFromConnect").addEventListener("click", () => renderSettingsView());

	// Documentation : accessible depuis l'accueil ET pendant une partie (l'animateur
	// peut vouloir s'y référer à tout moment), d'où deux boutons distincts appelant
	// la même fonction.
	el("navDocsHome").addEventListener("click", () => renderDocs());
	// Lien "Documentation" dans l'écran Connexion joueurs : pointe vers la page de
	// documentation dédiée à la connexion des joueurs (docs/<langue>/html/...),
	// PAS vers la documentation générale du jeu (monnaie dette/libre) qui n'a pas
	// de rapport avec cet écran - corrige un lien qui menait au mauvais contenu.
	// Ouvert dans un nouvel onglet pour ne pas interrompre la partie en cours.
	function fixConnectDocsLink() {
		const link = document.getElementById("connectDocsLink");
		if (!link) return;
		const lang = (window.GecoI18n && window.GecoI18n.getActiveLang()) || "fr";
		link.href = `/docs/${lang}/html/connexion-joueurs.html`;
		link.target = "_blank";
		link.rel = "noopener";
	}
	fixConnectDocsLink();
	// Le lien est recréé à chaque (re)traduction (voir data-i18n-html dans
	// i18n.js) : on le corrige de nouveau à chaque fois plutôt qu'une seule fois.
	if (window.GecoI18n) window.GecoI18n.onChange(fixConnectDocsLink);

	// Remonté par un utilisateur, en traitant l'écran "Nouvelle partie" : les
	// textes générés dynamiquement (résumé, badge "en ligne", cartes de parties)
	// ne passent pas par data-i18n - il faut donc explicitement les régénérer à
	// chaque changement de langue, sinon ils restent bloqués dans l'ancienne
	// langue jusqu'au prochain événement qui les redessine.
	if (window.GecoI18n) window.GecoI18n.onChange(() => {
		if (!el("view-games").classList.contains("hidden")) { updateNewGameSummary(); renderGamesList(); }
		if (!el("view-all-games").classList.contains("hidden")) renderAllGames();
		if (!el("view-game").classList.contains("hidden") && state.currentGameId) renderGameDetail(state.currentGameId);
		if (!el("view-settings").classList.contains("hidden")) renderSettingsView();
		if (!el("view-docs").classList.contains("hidden")) renderDocs();
		setConnStatus(el("connStatus").classList.contains("conn-online"));
	});

	el("navDocsGame").addEventListener("click", () => renderDocs());

	// "Nouvelle partie" (menu) : ramène à l'écran de création + 5 dernières parties.
	el("navNewGame").addEventListener("click", () => renderGamesList());

	// "Parties récentes" (menu) et "Voir + →" (écran Nouvelle partie) mènent tous
	// deux à la liste complète des parties, avec suppression possible.
	el("navRecent").addEventListener("click", () => renderAllGames());
	el("btnSeeAllGames").addEventListener("click", () => renderAllGames());

	// "Statistiques" (menu, hors partie) : comparaison de plusieurs parties, voir
	// renderCompareView (équivalent web de ChooseGamesDialog + StatsFrame(List<Game>)).
	el("navCompare").addEventListener("click", () => renderCompareView());
	el("navSettings").addEventListener("click", () => renderSettingsView());
	// Remonté par un utilisateur : le mode strict TRM verrouille le facteur
	// carte/monnaie à 1 - terrain de jeu simplifié pour ce mode, sans facteur à
	// gérer. Le champ redevient modifiable si l'animateur décoche l'option.
	el("fStrictTrm").addEventListener("change", () => {
		const factorField = el("fMoneyCardsFactor");
		factorField.disabled = el("fStrictTrm").checked;
		if (el("fStrictTrm").checked) factorField.value = "1";
	});

	// "Réglages avancés" (écran Nouvelle partie) : accordéon animé, remonté par
	// l'utilisateur (13/09/2026) - un simple toggle de classe suffit, la
	// transition elle-même est gérée par CSS (grid-template-rows, voir
	// style.css) dans les deux sens (ouverture ET fermeture).
	el("btnToggleAdvanced").addEventListener("click", () => {
		const panel = el("advancedSettingsPanel");
		const expanded = panel.classList.toggle("open");
		el("btnToggleAdvanced").setAttribute("aria-expanded", String(expanded));
	});
	el("btnCompareStandard").addEventListener("click", () => { compareMode = "standard"; renderComparisonChart(); });
	el("btnCompareCorrected").addEventListener("click", () => { compareMode = "corrected"; renderComparisonChart(); });

	// Onglets "en partie" (Partie en cours / Joueurs / Événements) : on affiche/masque
	// les panneaux correspondants dans le tableau de bord. On y revient aussi si on
	// était sur la vue "Statistiques" (Phase D), d'où le showView() explicite ici.
	document.querySelectorAll("#navGame [data-tab]").forEach((btn) => {
		btn.addEventListener("click", () => {
			document.querySelectorAll("#navGame .active").forEach((b) => b.classList.remove("active"));
			btn.classList.add("active");
			showView("view-game");
			// Bug trouvé le 31/12/2026 en testant l'assistant d'accueil (celui-ci
			// amène l'animateur sur cet onglet juste après la création d'une partie
			// libre/troc, via guideAnimatorToAddPlayer()) : cet appel n'était pas
			// gardé par le même test "started" que renderGameDetail() plus haut
			// (voir son commentaire "le chrono ne doit être visible/actif qu'une
			// fois la partie explicitement démarrée") - pour une partie jamais
			// démarrée, game.turnStartedAtEpochMs vaut 0, donc un temps écoulé
			// énorme (epoch 1970) et un temps restant immédiatement nul :
			// déclenchait aussitôt le sifflet de fin de tour ET l'ouverture
			// automatique de l'assistant de fin de tour (ex. "Décès", 0 joueur)
			// au moindre clic sur "Joueurs"/"Événements", avant même d'avoir
			// cliqué "Démarrer la partie".
			if (state.currentGame && state.currentGame.turnStartedAtEpochMs > 0) startTurnTimer(state.currentGame); // relance si on revenait de la vue rapport
			const tab = btn.dataset.tab;
			document.querySelectorAll(".game-layout > .panel-card").forEach((panel) => panel.classList.remove("hidden"));
			if (tab === "players") document.querySelector(".game-layout > .panel-card:nth-child(2)").classList.add("hidden");
			if (tab === "events") document.querySelector(".game-layout > .panel-card:nth-child(1)").classList.add("hidden");
		});
	});

	// Bouton "Statistiques" du menu : ouvre le rapport de fin de partie (Phase D).
	el("navStats").addEventListener("click", () => {
		document.querySelectorAll("#navGame .active").forEach((b) => b.classList.remove("active"));
		el("navStats").classList.add("active");
		renderReport(state.currentGameId);
	});

	// Sélecteur type de monnaie (écran "Nouvelle partie") : remonté par un
	// utilisateur, les choix proposés ici dépendent maintenant des systèmes
	// activés dans les Paramètres (voir plugins/*/manifest.json et l'écran
	// Paramètres) plutôt que de deux boutons figés en dur - les boutons sont
	// donc générés dynamiquement, voir renderMoneyTypeChoices()/
	// wireMoneyChoiceClicks(), appelées depuis renderGamesList() à chaque
	// affichage de l'écran (pas ici, au chargement de la page, puisque les
	// boutons n'existent pas encore à ce moment-là).

	el("fTurns").addEventListener("change", (e) => {
		state.newGame.turns = parseInt(e.target.value, 10);
		updateNewGameSummary();
	});

	// Remonté par un utilisateur : reprendre les joueurs d'une partie existante
	// (option A, choisie pour l'étape 2) - utile pour comparer monnaie dette et
	// monnaie libre avec les mêmes joueurs, l'intérêt même du jeu. S'appuie
	// uniquement sur les routes déjà existantes (liste des parties, ajout de
	// joueur), pas de nouvelle route nécessaire.
	document.querySelectorAll('input[name="playerSource"]').forEach((radio) => {
		radio.addEventListener("change", async () => {
			const reuse = el("fPlayerSourceReuse").checked;
			el("fReusePlayersBlock").classList.toggle("hidden", !reuse);
			if (!reuse || el("fReuseGameSelect").options.length > 0) return;
			// Chargement paresseux : seulement au premier choix de "Reprendre",
			// pour ne pas interroger le serveur si l'animateur ne s'en sert jamais.
			const games = await Api.listGames();
			el("fReuseGameSelect").innerHTML = games
				.map((g) => `<option value="${g.id}">${escapeHtml(g.description || "Partie #" + g.id)}</option>`).join("");
			if (games.length > 0) await loadReusePlayersList(games[0].id);
		});
	});
	el("fReuseGameSelect").addEventListener("change", (e) => loadReusePlayersList(parseInt(e.target.value, 10)));
	async function loadReusePlayersList(gameId) {
		const game = await Api.getGame(gameId);
		el("fReusePlayersList").innerHTML = game.players.length === 0
			? "<li>Cette partie n'a aucun joueur.</li>"
			: game.players.map((p) => `
				<li><label><input type="checkbox" class="fReusePlayerCheck" value="${escapeHtml(p.name)}" checked> ${escapeHtml(p.name)}</label></li>`).join("");
	}

	el("fTurnDuration").addEventListener("change", (e) => {
		state.newGame.turnDuration = parseInt(e.target.value, 10);
		updateNewGameSummary();
	});

	// Remonté par l'utilisateur (31/12/2026) : relance manuelle de l'assistant
	// d'accueil (voir openOnboardingWizard()) - toujours disponible, pas
	// seulement au tout premier lancement.
	el("btnRelaunchOnboarding").onclick = () => openOnboardingWizard();

	el("btnNewGame").onclick = () => createGameFromForm();

	el("btnAddPlayer").onclick = () => {
		openDialog(window.GecoI18n.t("game.add_player_title"), `
			<label>${window.GecoI18n.t("game.add_player_name_label")}</label>
			<input id="fName" type="text" autofocus>
		`, async () => {
			await Api.addPlayer(state.currentGameId, el("fName").value);
			renderGameDetail(state.currentGameId);
		});
	};

	// Étape 3 : invitation par QR code/lien, propre à CETTE partie (voir
	// index.html pour le raisonnement complet - ce bouton avait été retiré à
	// l'étape 2, prévu pour revenir ici une fois l'étape 3 commencée).
	// Bascule affiché/masqué plutôt qu'une boîte de dialogue séparée : les
	// joueurs scannent souvent en regardant l'écran de l'animateur par-dessus
	// son épaule, pas confortable dans une modale qui se referme au clic
	// extérieur.
	el("btnInvitePlayers").onclick = () => renderInviteQr(state.currentGameId);
	el("btnToggleTransactions").onclick = () => toggleTransactionsPanel(state.currentGameId);

	// Ouvre l'assistant de fin de tour (résumé -> décès -> nouveaux-nés -> préparation)
	// au lieu d'enregistrer directement l'événement "nouveau tour".
	// "Fin de tour" ouvre le bilan complet (remboursements, décès, nouveaux
	// crédits) - distinct de "Nouveau tour" ci-dessous, qui ne fait qu'enregistrer
	// l'événement de tour et relancer le chrono, sans aucune autre étape.
	// Remonté par un utilisateur, avec un document de spécification détaillé : la
	// fin d'un tour est déclenchée soit par le compte à rebours à 0, soit par un
	// clic manuel ici - les deux doivent afficher la même info-bulle.
	el("btnEndTurn").onclick = () => {
		// Remonté par un utilisateur : le chrono continuait de tourner en arrière-
		// plan après un clic manuel sur "Fin de tour" (seul le passage naturel à 0
		// l'arrêtait indirectement, via la garde sur le compte à rebours dans
		// update()) - arrêté ici explicitement, comme il se doit dès que le tour
		// est terminé, quelle que soit la façon dont ça a été déclenché.
		stopTurnTimer();
		playWhistle("stop");
		// Animation "Stop !" plein écran sur les smartphones (10/10/2026) -
		// même appel fire-and-forget que le chemin automatique ci-dessous
		// (update()), pour ce déclenchement manuel.
		announceTurnEndWithRetry(state.currentGameId);
		// BUG TROUVÉ ET CORRIGÉ (21/09/2026, remonté par l'utilisateur : "au
		// moment où [un joueur] renaît, l'application donne un coup de sifflet
		// [...] il ne faut pas le faire ici") : contrairement au chemin
		// automatique ci-dessus (compte à rebours arrivé à 0, voir update()),
		// ce clic manuel ne posait jamais state.timer.endToastShown à true.
		// Tant que l'assistant de fin de tour restait ouvert après un "Fin de
		// tour" manuel, CHAQUE rafraîchissement reçu par WebSocket (dont celui
		// déclenché par la validation de la renaissance d'un joueur pendant
		// l'assistant) retombait dans la même branche de update() et rejouait
		// le sifflet - symétrique au chemin automatique, qui le pose
		// immédiatement pour la même raison.
		state.timer.endToastShown = true;
		const toast = el("turnEndToast");
		toast.textContent = state.currentGame.turnNumber >= state.currentGame.nbTurnsPlanned
			? window.GecoI18n.t("game.toast_end_last_turn") : window.GecoI18n.t("game.toast_end_turn");
		toast.classList.remove("hidden");
		setTimeout(() => { toast.classList.add("hidden"); toast.textContent = window.GecoI18n.t("game.toast_end_turn"); }, 3000);
		openEndOfTurnWizard();
	};

	// Remonté par un utilisateur (avec schéma à l'appui) : "Nouveau tour" doit être
	// une action simple et directe, sans fenêtre, qui enregistre l'événement de
	// tour et relance immédiatement le chrono.
	el("btnStartNewTurn").onclick = async () => {
		// Remonté par un utilisateur : impossible de se retrouver avec un tour au-delà
		// de ceux prévus (ex. tour 9/8) - double garde-fou, ici et sur la visibilité
		// du bouton lui-même (voir plus haut dans renderGameDetail).
		if (state.currentGame.turnNumber >= state.currentGame.nbTurnsPlanned) return;
		// Remonté par un utilisateur : le bouton ne doit pas rester cliquable pendant
		// qu'un tour est en cours - désactivé immédiatement ici (avant même l'appel
		// réseau) pour empêcher un double-clic rapide d'enregistrer deux fois
		// l'événement de tour avant que l'affichage n'ait eu le temps de se mettre à
		// jour, en plus du masquage habituel une fois la partie rafraîchie.
		el("btnStartNewTurn").disabled = true;
		await Api.recordEvent(state.currentGameId, { type: "T", playerId: null, principal: 0, interest: 0 });
		playWhistle("start");
		state.turnEnded = false;
		renderGameDetail(state.currentGameId);
	};

	// Actions générales de la partie (remonté par un utilisateur : disponibles
	// directement sur la page plutôt que dans un formulaire générique mélangé avec
	// les actions par joueur - voir openGeneralEventForm ci-dessus).
	el("btnMoneyMassChange").onclick = () => openGeneralEventForm(window.GecoI18n.t("game.dialog_money_mass_title"), "M", "none");
	el("btnPlayerQuit").onclick = () => openPlayerQuitDialog();
	el("btnTechBreakthrough").onclick = () => openGeneralEventForm(window.GecoI18n.t("game.action_tech"), "X", "required");
	el("btnBankInvestment").onclick = () => openBankForm(window.GecoI18n.t("game.action_bank_investment"), "S", window.GecoI18n.t("game.bank_form_invested_amount"));
	el("btnBankAssessment").onclick = () => openBankForm(window.GecoI18n.t("game.action_bank_assessment"), "A", window.GecoI18n.t("game.bank_form_final_amount"));
	el("btnTrocTrade").onclick = () => openTrocTradeDialog();
	el("btnEndGame").onclick = () => openGeneralEventForm(window.GecoI18n.t("game.action_end_game"), "E", "none");

	// Démarre effectivement la partie (lance le chrono) : distinct de la création,
	// remonté par un utilisateur pour que le chrono ne tourne pas "dans le vide"
	// pendant que l'animateur configure encore ses joueurs. Bug corrigé : ce
	// premier démarrage doit enregistrer un vrai événement de tour (comme le fait
	// le bouton "Nouveau tour" par la suite), pas seulement démarrer le chrono en
	// silence - sinon rien n'apparaît dans l'historique des événements pour le
	// début du tour 1.
	el("btnStartGame").onclick = async () => {
		await Api.recordEvent(state.currentGameId, { type: "T", playerId: null, principal: 0, interest: 0 });
		playWhistle("start");
		renderGameDetail(state.currentGameId);
	};

	// Remonté par un utilisateur : la pause doit être partagée par tous les écrans
	// connectés (tableau de bord ET assistant de fin de tour), pas seulement
	// visuelle sur l'écran qui a cliqué "Pause" - d'où un vrai appel API plutôt
	// qu'un simple indicateur local.
	el("btnTimerPause").onclick = async () => {
		if (state.currentGame.pausedRemainingSeconds != null) {
			await Api.resumeTurn(state.currentGameId);
			playWhistle("start");
		} else {
			await Api.pauseTurn(state.currentGameId);
			playWhistle("stop");
		}
		renderGameDetail(state.currentGameId);
	};
	el("btnTimerExtend").onclick = async () => {
		await Api.extendTurn(state.currentGameId, 30);
		renderGameDetail(state.currentGameId);
	};

	// Annule la dernière action enregistrée (équivalent touche [z] de l'app Swing
	// originale). Rappelable plusieurs fois de suite pour annuler successivement
	// plusieurs actions.
	el("btnUndo").onclick = async () => {
		try {
			await Api.undo(state.currentGameId);
			renderGameDetail(state.currentGameId);
		} catch (err) {
			alert(window.GecoI18n.t("game.undo_nothing_alert"));
		}
	};
}

function escapeHtml(str) {
	const div = document.createElement("div");
	div.textContent = str ?? "";
	return div.innerHTML;
}

// ---------- Zoom plein écran sur un graphique (Statistiques) ----------
// Remonté par un utilisateur : un bouton sur chaque graphique l'ouvre en grand,
// par-dessus l'écran, avec une animation de zoom, une bordure qui encadre et une
// croix pour fermer (voir #chartZoomOverlay dans index.html). Générique : un seul
// mécanisme pour TOUS les graphiques Chart.js de l'application (actuels et futurs),
// plutôt qu'un bouton câblé à la main pour chacun.
// Remonté par un utilisateur, avec la trace d'erreur exacte de la console
// ("TypeError: t.startsWith is not a function" dans chart.umd.js) : s'appuyer sur
// Chart.getChart() puis relire chart.options ne fonctionne PAS, parce que
// chart.options n'est plus un objet normal une fois le graphique construit -
// c'est un Proxy interne de résolution des options, que Chart.js refuse de
// réutiliser tel quel pour un second graphique. La solution retenue : voir
// trackChart() ci-dessus, qui conserve la config d'origine (plate, non
// transformée) de chaque graphique dans mChartOriginalConfigs.
let mZoomChart = null;
function openChartZoom(sourceCanvas, title) {
	if (typeof Chart === "undefined") {
		console.error("Zoom impossible : Chart.js n'est pas chargé.");
		return;
	}
	const original = mChartOriginalConfigs.get(sourceCanvas);
	if (!original) {
		console.error("Zoom impossible : aucune configuration d'origine retrouvée pour ce <canvas>.", sourceCanvas);
		return;
	}
	el("chartZoomTitle").textContent = title || "";
	if (mZoomChart) mZoomChart.destroy();
	// On ne déplace jamais le <canvas> d'origine (Chart.js n'aime pas qu'on lui
	// retire son canvas pendant qu'une instance y est attachée) : on recrée une
	// deuxième instance, dans le canvas du zoom, avec le même type/données/options
	// - la donnée (`data`) est la MÊME référence d'objet que celle du petit
	// graphique (mise à jour automatiquement si ce dernier change en direct,
	// ex. le camembert de la partie en cours), mais les "options" sont clonées
	// pour ne jamais faire fuiter maintainAspectRatio/animation vers le petit
	// graphique d'origine.
	mZoomChart = new Chart(el("chartZoomCanvas"), {
		type: original.type,
		data: original.data,
		options: { ...original.options, maintainAspectRatio: false, animation: false },
	});
	el("chartZoomOverlay").classList.remove("hidden");
}

function closeChartZoom() {
	el("chartZoomOverlay").classList.add("hidden");
	if (mZoomChart) { mZoomChart.destroy(); mZoomChart = null; }
}

function initChartZoomButtons() {
	el("chartZoomClose").addEventListener("click", closeChartZoom);
	el("chartZoomOverlay").addEventListener("click", (e) => { if (e.target === el("chartZoomOverlay")) closeChartZoom(); });
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !el("chartZoomOverlay").classList.contains("hidden")) closeChartZoom();
	});
	// Un bouton par conteneur de graphique existant dans la page au chargement -
	// ajouté une seule fois (les futurs rendus/mises à jour de graphiques
	// réutilisent le même <canvas>, pas besoin de reposer le bouton à chaque fois).
	// Remonté par un utilisateur : le zoom est retiré des graphiques du tableau
	// de bord "Partie en cours" (masse monétaire, camembert crédits/richesse) -
	// il reste disponible sur les écrans Statistiques/Comparer des parties.
	// Chaque conteneur est traité indépendamment (try/catch) : un souci sur l'un
	// d'entre eux ne doit jamais empêcher les autres boutons d'être posés (un
	// .forEach() normal se serait arrêté net au premier throw).
	document.querySelectorAll(".chart-container canvas[id]").forEach((canvas) => {
		try {
			if (canvas.closest("#view-game")) return;
			const container = canvas.closest(".chart-container");
			if (!container) {
				console.error("Zoom : impossible de trouver le conteneur .chart-container pour ce canvas.", canvas.id);
				return;
			}
			if (container.querySelector(".chart-zoom-btn")) return;
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "chart-zoom-btn";
			btn.title = "Agrandir";
			btn.setAttribute("aria-label", "Agrandir ce graphique");
			btn.textContent = "⛶";
			btn.addEventListener("click", () => {
				try {
					const titleEl = container.closest(".panel-card")?.querySelector(".chart-title");
					openChartZoom(canvas, titleEl ? titleEl.textContent.trim() : "");
				} catch (err) {
					console.error("Zoom : erreur au clic sur le bouton d'agrandissement.", err);
				}
			});
			container.appendChild(btn);
		} catch (err) {
			console.error("Zoom : impossible de poser le bouton d'agrandissement sur ce graphique.", canvas.id, err);
		}
	});
}

// ---------- Init ----------
// Remonté par un utilisateur (le bouton de zoom ne réagissait pas du tout, sans la
// moindre erreur visible) : chaque étape d'initialisation est isolée dans son
// propre try/catch. Avant ce correctif, une erreur non attrapée dans n'importe
// laquelle de ces fonctions (ex. bindActions(), très volumineuse) aurait empêché
// TOUTES les suivantes de s'exécuter - y compris initChartZoomButtons() - sans
// qu'aucun message ne s'affiche nulle part si la console n'était pas ouverte.
function safeInit(label, fn) {
	try {
		fn();
	} catch (err) {
		console.error(`Échec de l'initialisation "${label}" :`, err);
	}
}
// Multi-session serveur, Phase 2 (21/09/2026) : bindAuthForms() est liée
// INCONDITIONNELLEMENT, avant même de savoir si l'animateur est déjà
// connecté - le formulaire de connexion doit fonctionner AVANT toute
// connexion, par définition. Tout le reste de l'initialisation (ci-dessous,
// dans initAppAfterAuth) est en revanche différé jusqu'à connexion réussie
// (voir ensureAuthenticated()) : bindActions() attache des gestionnaires sur
// des écrans/boutons qui manipulent des parties, connectWs() ouvre un
// WebSocket qui a besoin d'un animateur identifié, etc. - aucun des deux ne
// doit s'exécuter tant que l'écran de connexion est affiché.
safeInit("bindAuthForms", bindAuthForms);

// BUG TROUVÉ ET CORRIGÉ (19/09/2026, remonté par l'utilisateur, PDF "Retours -
// 20260919" : "Attention aux erreurs de label par moment" sur l'écran
// "Nouvelle partie") : refreshAppSettings() (qui peuple mAppSettings.gameMode,
// lu par selectMoneyChoice/isLibreSmartphoneNewGame/debtSmartphone pour
// décider quels champs afficher où) est asynchrone - jusqu'ici lancée en
// "fire-and-forget" via safeInit (qui n'attend jamais une promesse) juste
// AVANT renderGamesList(), qui déclenche lui-même une requête réseau
// INDÉPENDANTE (Api.listPlugins(), voir renderMoneyTypeChoices) puis
// sélectionne aussitôt le premier système de monnaie. Vraie course entre les
// deux requêtes : si Api.listPlugins() répondait en premier (fréquent - une
// route locale déjà rapide), l'écran "Nouvelle partie" se construisait
// entièrement avec mAppSettings.gameMode encore à sa valeur PLACEHOLDER
// (undefined, jamais égal à "smartphone") - donc TOUJOURS avec la
// disposition CLASSIQUE des champs et les libellés classiques, quel que soit
// le réglage réel, jusqu'à ce que l'animateur clique une première fois sur
// un système de monnaie (qui relance selectMoneyChoice, cette fois avec les
// bons réglages enfin chargés) - une désynchronisation invisible tant que
// "classique" était le réglage par défaut de toute façon, mais qui affichait
// à tort l'écran classique dès la toute première ouverture de l'application
// une fois "smartphone" devenu le réglage par défaut (voir AppSettings.java).
// Corrigé en attendant explicitement la fin de refreshAppSettings() avant de
// lancer renderGamesList() - mAppSettings est alors garanti à jour avant la
// première sélection automatique de plugin. Cet ordre (refreshAppSettings
// avant renderGamesList) est PRÉSERVÉ tel quel ci-dessous, seulement déplacé
// dans une fonction nommée pour pouvoir être relancé après une connexion
// réussie (voir bindAuthForms) sans dupliquer cette séquence.
let mAppInitializedAfterAuth = false;
async function initAppAfterAuth() {
	// Grade-fou : la connexion réussie déclenche cette fonction, mais
	// ensureAuthenticated() peut aussi être rappelée plus tard (session
	// expirée puis reconnexion, voir api()) - ne réexécute bindActions()/
	// connectWs() qu'une seule fois par vraie ouverture de page, pour ne
	// jamais attacher deux fois les mêmes gestionnaires d'événements ni
	// ouvrir un second WebSocket.
	if (mAppInitializedAfterAuth) return;
	mAppInitializedAfterAuth = true;
	safeInit("renderIcons", renderIcons);
	safeInit("bindActions", bindActions);
	safeInit("initChartZoomButtons", initChartZoomButtons);
	safeInit("connectWs", connectWs);
	await refreshAppSettings();
	applyEffectiveGameModeOverride();
	safeInit("renderGamesList", renderGamesList);
	// Remonté par l'utilisateur (31/12/2026) : "assistant d'accueil au
	// démarrage" - lancé automatiquement une seule fois par navigateur (voir
	// ONBOARDING_DONE_KEY), relançable ensuite à tout moment via le bouton
	// dédié de l'écran "Nouvelle partie" (voir btnRelaunchOnboarding).
	if (!localStorage.getItem(ONBOARDING_DONE_KEY))
		openOnboardingWizard();
}

(async () => {
	if (await ensureAuthenticated())
		await initAppAfterAuth();
	// Sinon, l'écran de connexion/création du premier compte est affiché
	// (voir ensureAuthenticated()) - initAppAfterAuth() sera appelée après
	// une connexion réussie, voir bindAuthForms() ci-dessus.
})();
