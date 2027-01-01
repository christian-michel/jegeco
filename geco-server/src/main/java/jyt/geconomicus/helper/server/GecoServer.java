package jyt.geconomicus.helper.server;

import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;

import io.javalin.Javalin;
import io.javalin.http.BadRequestResponse;
import io.javalin.http.Context;
import io.javalin.http.ForbiddenResponse;
import io.javalin.http.NotFoundResponse;
import io.javalin.http.UnauthorizedResponse;
import io.javalin.http.staticfiles.Location;
import io.javalin.websocket.WsContext;

import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.Persistence;

import jyt.geconomicus.helper.CardSquareEvent;
import jyt.geconomicus.helper.PileExchangeEvent;
import jyt.geconomicus.helper.Event;
import jyt.geconomicus.helper.Game;
import jyt.geconomicus.helper.Player;
import jyt.geconomicus.helper.PlayerNotFoundException;
import jyt.geconomicus.helper.Transaction;
import jyt.geconomicus.helper.server.Dtos.AddPlayerRequest;
import jyt.geconomicus.helper.server.Dtos.CreateGameRequest;
import jyt.geconomicus.helper.server.Dtos.EditEventRequest;
import jyt.geconomicus.helper.server.Dtos.EnabledRequest;
import jyt.geconomicus.helper.server.Dtos.EventDto;
import jyt.geconomicus.helper.server.Dtos.GameDetailDto;
import jyt.geconomicus.helper.server.Dtos.GameSummaryDto;
import jyt.geconomicus.helper.server.Dtos.JoinRequest;
import jyt.geconomicus.helper.server.Dtos.PlayerDto;
import jyt.geconomicus.helper.server.Dtos.RecordEventRequest;
import jyt.geconomicus.helper.server.plugins.PluginManifest;
import jyt.geconomicus.helper.server.plugins.PluginPreferences;
import jyt.geconomicus.helper.server.plugins.PluginRegistry;

/**
 * Point d'entrée du serveur web local pour Ğeconomicus Helper (étape 2/3).
 * <p>
 * Sert :
 * <ul>
 * <li>une API REST (/api/...) qui expose le moteur métier de geco-engine ;</li>
 * <li>un canal WebSocket (/ws) qui diffuse en temps réel les événements de jeu à
 *     tous les clients connectés (écran de stats, futurs clients smartphones) ;</li>
 * <li>les fichiers statiques du front HTML/CSS/JS (dossier "public" du classpath).</li>
 * </ul>
 * Usage : {@code java -jar geco-server.jar [port]} (port par défaut : 7000).
 */
public class GecoServer
{
	// Port HTTP par défaut : 7000 (arbitraire, choisi libre pour ne pas entrer en conflit
	// avec les ports standards 8080/3000 souvent déjà utilisés sur les machines de développement).
	private static final int DEFAULT_PORT = 7000;	// Nom de l'unité de persistance JPA, doit correspondre à persistence.xml (module geco-engine).
	public static final String DB_DEFAULT_NAME = "geco"; //$NON-NLS-1$
	// Durée de vie d'une offre de vente (étape 3, achat de carte) - voir
	// TradeOfferService. Doit rester cohérente avec le compte à rebours
	// affiché au vendeur (voir QR_VALIDITY_SECONDS dans player-view.js).
	private static final long TRADE_OFFER_TTL_MS = 90_000;

	// Remonté par l'utilisateur (31/12/2026) : désactiver le mode debug (journal
	// d'erreurs/badge 🐞 côté client, voir pushDebugLog() dans app.js/
	// player-view.js) pour les versions release, qu'un animateur peut toujours
	// réactiver ponctuellement depuis Paramètres (voir AppSettings.
	// mDebugModeOverride). "Release" est détecté via une PROPRIÉTÉ SYSTÈME JVM
	// (pas une variable d'environnement : jpackage n'a aucun moyen natif de
	// positionner une variable d'environnement pour le launcher, alors que
	// --java-options "-DGECO_RELEASE_BUILD=true" est le mécanisme standard pour
	// passer un flag au JVM empaqueté) - posée UNIQUEMENT par les paquets du
	// pipeline CI (.github/workflows/release.yml) et par geconomicus.sh dans le
	// Flatpak, jamais par run.sh en développement ni en lançant le .jar nu à la
	// main (ces deux chemins restent donc en mode debug automatique).
	private static final boolean RELEASE_BUILD = "true".equalsIgnoreCase(System.getProperty("GECO_RELEASE_BUILD")); //$NON-NLS-1$ //$NON-NLS-2$

	// Connexions WebSocket actives, pour diffuser les mises à jour en temps réel.
	// ConcurrentHashMap.newKeySet() : plusieurs clients peuvent se (dé)connecter en parallèle
	// (un thread Javalin par requête), il faut donc une structure thread-safe.
	// Remonté par un utilisateur (02/09/2026, anticipation d'un hébergement
	// internet) : chaque session ne recevait auparavant AUCUN filtrage
	// serveur - toutes les diffusions (voir broadcast() plus bas) étaient
	// envoyées à TOUTES les connexions ouvertes, quelle que soit la partie
	// suivie, un filtrage purement côté client (donc contournable) faisait
	// le tri. Remplace Set<WsContext> par une association session -> partie
	// suivie (voir gameId, transmis en paramètre de requête à la connexion,
	// voir pApp.ws ci-dessous) : broadcast() peut désormais ne cibler QUE
	// les sessions réellement concernées par la partie en question.
	private final java.util.Map<WsContext, Integer> mSessionGameIds = new ConcurrentHashMap<>();

	// Le service métier est injecté plutôt qu'instancié ici : ça permet de le tester
	// indépendamment du serveur HTTP (pas besoin de démarrer Javalin pour tester GameService).
	private final GameService mGameService;
	// Service de calcul des statistiques (Phase B) : graphiques de masse monétaire et
	// de répartition des richesses, portés depuis StatsFrame.java (Swing).
	private final StatsService mStatsService = new StatsService();
	// Registre des plugins "système d'échange" (voir docs/11-plugin-api-contrat.md) -
	// chargé une fois au démarrage depuis le disque (jamais depuis le réseau, voir
	// PluginRegistry). Ne fait pour l'instant qu'exposer les manifestes en lecture
	// (GET /api/plugins) : le moteur de jeu ne le consulte pas encore.
	private final PluginRegistry mPluginRegistry = new PluginRegistry();
	// Quels plugins l'animateur a choisi d'activer (écran Paramètres) - voir
	// PluginPreferences. Initialisée dans main() une fois les plugins chargés
	// (a besoin de connaître les ids "prêts par défaut").
	private PluginPreferences mPluginPreferences;
	// Réglages globaux (écran Paramètres) : langue par défaut, son - voir AppSettings.
	private final AppSettings mAppSettings = new AppSettings(Path.of("app-settings.json")); //$NON-NLS-1$
	// Vérification de mise à jour (lecture seule, voir UpdateCheckService).
	private final UpdateCheckService mUpdateCheckService = new UpdateCheckService();
	// Langues personnalisées ajoutées par l'animateur (écran Paramètres) - voir
	// LanguageService. Servies statiquement depuis /lang-custom (voir plus bas),
	// ce service ne fait que lister/écrire les fichiers sur le disque.
	private final LanguageService mLanguageService = new LanguageService(Path.of("lang-custom")); //$NON-NLS-1$
	// Sauvegarde complète de la base (écran Paramètres) - demandé par
	// l'utilisateur pour finaliser l'étape 2. Réutilise l'EntityManagerFactory
	// déjà créée pour GameService plutôt que d'en ouvrir une seconde.
	private final BackupService mBackupService;
	// Étape 3, mode smartphone (écran Paramètres) : les trois tableaux de
	// gestion des visuels - Cartes (catalogue logique des types de carte),
	// Visuels (inventaire des fichiers image de fond de carte) et Avatars
	// (repris du catalogue existant, voir avatars-catalog.js) - voir §5.3 du
	// cahier des charges étape 3 et CatalogService. Catalogues de démonstration
	// PROVISOIRES (mêmes précautions que AVATARS_CATALOG côté front) : à
	// remplacer une fois le vrai catalogue (104 cartes, 4 niveaux de fond, ~100
	// avatars) importé - le format des entrées, lui, ne change pas.
	private final CatalogService mCardCatalogService = new CatalogService(Path.of("catalogs/cartes.json"), //$NON-NLS-1$
			CatalogSeeds::seedCards);
	private final CatalogService mVisualCatalogService = new CatalogService(Path.of("catalogs/visuels.json"), //$NON-NLS-1$
			CatalogSeeds::seedVisuals);
	private final CatalogService mBackgroundCatalogService = new CatalogService(Path.of("catalogs/fonds.json"), //$NON-NLS-1$
			CatalogSeeds::seedBackgrounds);
	private final CatalogService mAvatarCatalogService = new CatalogService(Path.of("catalogs/avatars.json"), //$NON-NLS-1$
			CatalogSeeds::seedAvatars);
	// Étape 3, achat/vente de carte (voir §5.1) : offres de vente à courte
	// durée de vie, voir TradeOfferService pour le raisonnement complet
	// (code court, scan caméra ET saisie manuelle partagent ce même service).
	private final TradeOfferService mTradeOfferService = new TradeOfferService();
	// Étape 3, monnaie dette : demandes de crédit smartphone - voir
	// CreditRequestService pour le raisonnement complet.
	private final CreditRequestService mCreditRequestService = new CreditRequestService();
	// Port du connecteur HTTPS (voir main()), null si indisponible - exposé
	// via GET /api/network-info pour que le frontend puisse construire des
	// liens joueur corrects (voir app.js, génération du lien "🔗" et écran
	// "Connexion joueurs") sans avoir à deviner ou dupliquer le calcul
	// "port + 8363" fait côté serveur.
	private Integer mHttpsPort;
	// Multi-session serveur, Phase 2 (21/09/2026) : comptes animateurs et
	// sessions de connexion - voir jyt.geconomicus.helper.server.auth.
	// mAnimatorService réutilise l'EntityManagerFactory déjà créée pour
	// GameService (même raisonnement que mBackupService ci-dessus), plutôt
	// que d'en ouvrir une seconde vers la même base.
	private final jyt.geconomicus.helper.server.auth.AnimatorService mAnimatorService;
	private final jyt.geconomicus.helper.server.auth.SessionService mSessionService = new jyt.geconomicus.helper.server.auth.SessionService();

	public GecoServer(final GameService pGameService)
	{
		mGameService = pGameService;
		mBackupService = new BackupService(pGameService.getEntityManagerFactory(), Path.of("backups-tmp")); //$NON-NLS-1$
		mAnimatorService = new jyt.geconomicus.helper.server.auth.AnimatorService(pGameService.getEntityManagerFactory());
	}

	/** Résout un des trois catalogues étape 3 par son nom d'URL ; 404 si inconnu. */
	private CatalogService catalogFor(final String pKind)
	{
		return switch (pKind)
		{
			case "cartes" -> mCardCatalogService; //$NON-NLS-1$
			case "visuels" -> mVisualCatalogService; //$NON-NLS-1$
			case "fonds" -> mBackgroundCatalogService; //$NON-NLS-1$
			case "avatars" -> mAvatarCatalogService; //$NON-NLS-1$
			default -> throw new io.javalin.http.NotFoundResponse("Catalogue inconnu : " + pKind); //$NON-NLS-1$
		};
	}

	public static void main(final String[] pArgs)
	{
		// Port configurable en argument de ligne de commande, pratique pour lancer plusieurs
		// instances en parallèle (ex: tester une partie en monnaie dette et une en monnaie libre).
		final int port = pArgs.length > 0 ? Integer.parseInt(pArgs[0]) : DEFAULT_PORT;
		// Décalage fixe pour le port HTTPS - arbitraire mais stable, pour ne pas
		// avoir à en configurer un deuxième explicitement (ex. port 8080 -> 8443).
		final int httpsPort = port + 8363;

		// HTTPS auto-signé (étape 3, achat de cartes par QR/caméra - voir §5.1 du
		// cahier des charges et SelfSignedCertService) : génère le certificat au
		// tout premier lancement si besoin, puis active le connecteur HTTPS en plus
		// du HTTP existant (jamais à la place - l'inscription joueur, elle, n'a
		// besoin d'aucun HTTPS, voir docs/05-etape3-connectivite.md). Toute la
		// logique est protégée : un souci de génération du certificat n'empêche
		// jamais le serveur de démarrer normalement en HTTP seul, comme avant.
		final Path certPath = Path.of("tls", "geco-cert.pem"); //$NON-NLS-1$
		final Path keyPath = Path.of("tls", "geco-key.pem"); //$NON-NLS-1$
		boolean httpsReady = false;
		try
		{
			final List<String> localIps = NetworkUtils.listLocalAddresses().stream()
					.map(NetworkUtils.NetworkAddress::address).toList();
			SelfSignedCertService.ensureCertificate(certPath, keyPath, localIps);
			httpsReady = true;
		}
		catch (final Exception e)
		{
			System.out.println("HTTPS indisponible (génération du certificat impossible) : " + e.getMessage() //$NON-NLS-1$
					+ " - l'application démarre en HTTP seul (le scan caméra d'achat de cartes ne fonctionnera pas)."); //$NON-NLS-1$
		}
		final boolean httpsEnabled = httpsReady;

		// Une seule EntityManagerFactory pour toute la durée de vie du serveur (coûteuse à créer,
		// thread-safe en lecture) ; chaque requête HTTP crée ensuite son propre EntityManager
		// (léger, non thread-safe) dans GameService - c'est le pattern JPA standard.
		final EntityManagerFactory emf = Persistence.createEntityManagerFactory(DB_DEFAULT_NAME);
		final GameService gameService = new GameService(emf);
		final GecoServer server = new GecoServer(gameService);
		server.mHttpsPort = httpsEnabled ? httpsPort : null;

		final Javalin app = Javalin.create(config -> {
			// Sert le front HTML/CSS/JS directement depuis les ressources embarquées dans le jar
			// (src/main/resources/public) : pas de serveur web séparé (nginx, etc.) à installer.
			config.staticFiles.add(staticFiles -> {
				staticFiles.hostedPath = "/"; //$NON-NLS-1$
				staticFiles.directory = "/public"; //$NON-NLS-1$
				staticFiles.location = Location.CLASSPATH;
			});
			// Langues personnalisées (écran Paramètres, voir LanguageService) : servies
			// depuis le disque (pas le jar, qui est en lecture seule une fois empaqueté) -
			// i18n.js essaie d'abord /lang/xx.po (intégré), puis /lang-custom/xx.po en repli.
			// Le dossier doit exister AVANT que Javalin ne configure ce chemin, sinon il
			// refuse de démarrer si le dossier est absent au tout premier lancement.
			try
			{
				java.nio.file.Files.createDirectories(Path.of("lang-custom")); //$NON-NLS-1$
			}
			catch (final java.io.IOException e)
			{
				System.out.println("Impossible de créer le dossier lang-custom : " + e.getMessage()); //$NON-NLS-1$
			}
			config.staticFiles.add(staticFiles -> {
				staticFiles.hostedPath = "/lang-custom"; //$NON-NLS-1$
				staticFiles.directory = "lang-custom"; //$NON-NLS-1$
				staticFiles.location = Location.EXTERNAL;
			});
			config.showJavalinBanner = false;

			// Connecteur HTTPS (voir plus haut) - en plus du HTTP normal, jamais à sa
			// place : app.start(port) continue de fonctionner pour tout le reste de
			// l'application (inscription joueur, animateur...), seul le scan caméra
			// d'achat de cartes a besoin de https://.
			if (httpsEnabled)
				config.registerPlugin(new io.javalin.community.ssl.SslPlugin(ssl -> {
					ssl.pemFromPath(certPath.toString(), keyPath.toString());
					ssl.insecure = true;
					ssl.insecurePort = port;
					ssl.secure = true;
					ssl.securePort = httpsPort;
					// Désactivé volontairement (remonté par un utilisateur au premier
					// test réel sur téléphone) : HTTP/2 par défaut dans ce plugin
					// déclenche une négociation ALPN via Conscrypt, qui échoue sur
					// certaines machines ("No ALPN Processor for
					// sun.security.ssl.SSLEngineImpl [...ConscryptServerALPNProcessor]")
					// - un problème connu de l'écosystème Jetty/Conscrypt, sans lien
					// avec notre certificat. On n'a de toute façon aucun besoin de
					// HTTP/2 ici (pas de flux vidéo/streaming, juste des requêtes API
					// classiques) : le désactiver évite complètement la négociation
					// ALPN, l'app tourne alors en HTTPS/1.1 simple, largement
					// suffisant pour getUserMedia (caméra) et tout le reste.
					ssl.http2 = false;
				}));
		});

		server.registerRoutes(app);

		// Remonté par l'utilisateur (09/09/2026) : "un ou plusieurs moyens...
		// pour ne plus avoir d'erreur silencieuse et toujours avoir des logs
		// ou des pistes en cas de problème" - suite directe du bug du
		// 08/09/2026 ("Confirmer l'achat" semblait ne rien faire) où Javalin,
		// sans gestionnaire explicite, sérialisait les erreurs en texte brut,
		// perdu côté client. Les deux gestionnaires ci-dessous couvrent les
		// erreurs ATTENDUES (solde insuffisant, etc.) - CELUI-CI, ajouté ce
		// jour, couvre TOUT LE RESTE : n'importe quelle exception NON prévue
		// (bug de programmation, requête malformée, etc.) qui aurait
		// autrement fait planter Javalin en silence côté client (texte brut
		// non-JSON, exactement le même piège que celui déjà corrigé) tout en
		// n'écrivant RIEN de spécifique dans le terminal serveur au-delà
		// d'une trace Jetty générique, difficile à repérer dans le flot des
		// autres journaux. Toujours enregistrée avec sa trace complète
		// (plus facile à diagnostiquer qu'un simple message), et toujours
		// renvoyée en JSON avec la clé "error" - jamais un texte brut perdu.
		app.exception(Exception.class, (e, ctx) -> {
			System.err.println("[ERREUR NON PRÉVUE] " + ctx.method() + " " + ctx.path() + " : " + e); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			e.printStackTrace();
			ctx.status(500).json(java.util.Map.of("error", //$NON-NLS-1$
					"Une erreur inattendue est survenue côté serveur. Voir le terminal pour le détail.")); //$NON-NLS-1$
		});
		app.exception(BadRequestResponse.class, (e, ctx) -> {
			System.out.println("[ERREUR 400] " + ctx.method() + " " + ctx.path() + " : " + e.getMessage()); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			ctx.status(400).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
		});
		app.exception(ForbiddenResponse.class, (e, ctx) -> {
			System.out.println("[ERREUR 403] " + ctx.method() + " " + ctx.path() + " : " + e.getMessage()); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			ctx.status(403).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
		});
		// Multi-session serveur, Phase 2 (21/09/2026) : 401, distinct du 403
		// ci-dessus - "pas connecté du tout" (voir requireAnimator) plutôt que
		// "connecté mais rôle insuffisant" (voir requireAdmin, qui lève un 403
		// ForbiddenResponse classique une fois l'identité déjà établie).
		app.exception(UnauthorizedResponse.class, (e, ctx) -> {
			System.out.println("[ERREUR 401] " + ctx.method() + " " + ctx.path() + " : " + e.getMessage()); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			ctx.status(401).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
		});

		// Chargement des plugins "système d'échange" (voir docs/11-plugin-api-contrat.md).
		// BUG TROUVÉ ET CORRIGÉ (remonté par l'utilisateur, 01/01/2027 : "le choix du
		// type de partie [...] est incomplet" à l'assistant de démarrage - en réalité
		// AUCUN choix ne s'affichait, et "Terminer et créer la partie" ne faisait rien
		// - les deux symptômes d'une seule et même cause, voir l'analyse complète dans
		// docs/03-architecture-technique.md) : "./plugins" n'est un chemin valable que
		// depuis un dépôt source lancé via run.sh (qui force le dossier de travail à la
		// racine du projet, voir run.sh) - jamais pour un paquet jpackage/Flatpak/Arch
		// installé et lancé depuis une icône graphique, où le dossier de travail du
		// processus est imprévisible (souvent le dossier personnel de l'utilisateur) ET
		// où, de toute façon, AUCUN paquet ne copie jamais le dossier "plugins/" du
        // dépôt dans son contenu installé (vérifié : seul geco-server.jar y est copié,
		// voir .github/workflows/release.yml) - les trois systèmes fournis par défaut
		// (dette/libre/troc) étaient donc introuvables dans TOUS les formats empaquetés,
		// sans exception, dès l'origine de cette fonctionnalité. Corrigé par
		// resolvePluginsDirectory() ci-dessous : utilise "./plugins" tel quel si ce
		// dossier existe (dépôt source, comportement inchangé), sinon bascule vers un
		// dossier stable dans le profil utilisateur (indépendant du dossier de travail,
		// donc fiable depuis n'importe quel lanceur graphique) et y recopie les trois
		// manifestes par défaut depuis les ressources embarquées dans le jar (voir
		// seedBuiltinPluginsIfMissing()) s'ils n'y sont pas déjà - jamais depuis une
		// route réseau, même décision de sécurité que l'original.
		server.mPluginRegistry.loadAll(resolvePluginsDirectory());
		System.out.println("Plugins charges : " + server.mPluginRegistry.getAll().size()); //$NON-NLS-1$
		for (final var manifest : server.mPluginRegistry.getAll())
			System.out.println("  - " + manifest.getId() + " (" + manifest.getSourceDirectory() + ")"); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
		for (final String error : server.mPluginRegistry.getLoadErrors())
			System.out.println("  ! " + error); //$NON-NLS-1$
		// Préférences d'activation (écran Paramètres) : par défaut, seuls les
		// systèmes déjà "prêts" (dette/libre) sont activés au tout premier
		// démarrage - voir PluginPreferences.
		server.mPluginPreferences = new PluginPreferences(Path.of("plugins-config.json"), //$NON-NLS-1$
				server.mPluginRegistry.getEngineReadyIds());

		// Ferme proprement la connexion à la base H2 quand le serveur s'arrête (Ctrl+C, kill...).
		Runtime.getRuntime().addShutdownHook(new Thread(emf::close));

		if (httpsEnabled)
			app.start(); // ports gérés par SslPlugin (insecurePort/securePort), voir ci-dessus
		else
			app.start(port);
		if (httpsEnabled)
			System.out.println("Geconomicus Helper Server demarre sur http://localhost:" + port //$NON-NLS-1$
					+ " (et https://localhost:" + httpsPort + " pour le scan camera d'achat de cartes)"); //$NON-NLS-1$ //$NON-NLS-2$
		else
			System.out.println("Geconomicus Helper Server demarre sur http://localhost:" + port); //$NON-NLS-1$

		// Remonté par l'utilisateur (29/12/2026, test réel de l'AppImage) : lancé en
		// double-cliquant depuis un gestionnaire de fichiers (donc sans terminal
		// visible), le serveur démarre bel et bien (le dossier lang-custom ci-dessus
		// est créé, preuve que main() s'exécute jusqu'au bout) mais RIEN ne
		// l'indique à l'utilisateur - aucune fenêtre, aucun navigateur ne s'ouvre :
		// "le jeu semble ne même pas se lancer". Cause : l'ouverture automatique du
		// navigateur n'existait jusqu'ici que côté run.sh (shell, un simple xdg-open
		// en tâche de fond après le lancement du jar) - jamais dans le jar lui-même,
		// donc absente de tous les paquets (.exe/.dmg/.deb/.rpm/.AppImage/.flatpak),
		// qui lancent directement cette classe sans passer par run.sh. Centralisé ici
		// (une seule fois, pour tous les modes de lancement) plutôt que dupliqué :
		// run.sh ne fait plus sa propre ouverture (voir ce fichier) pour éviter une
		// double ouverture en mode développement. Jamais bloquant : tourne dans un
		// thread démon séparé, toute erreur (pas de serveur graphique, pas d'outil
		// d'ouverture disponible - cas normal en CI/tests, qui n'appellent jamais
		// main() directement, mais aussi un poste Linux minimal sans xdg-open) est
		// rattrapée et simplement journalisée, ne doit jamais empêcher le serveur
		// HTTP de tourner.
		final String urlToOpen = "http://localhost:" + port; //$NON-NLS-1$
		final Thread browserThread = new Thread(() -> {
			try
			{
				Thread.sleep(1000); // laisse le temps à Jetty de finir son démarrage
				openBrowser(urlToOpen);
			}
			catch (final Exception e)
			{
				System.out.println("Ouverture automatique du navigateur impossible (" + e.getMessage() //$NON-NLS-1$
						+ ") - ouvrez " + urlToOpen + " vous-meme dans votre navigateur."); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});
		browserThread.setDaemon(true);
		browserThread.start();
	}

	// Trois plugins fournis par défaut (voir PluginRegistry.BUILTIN_IDS/ENGINE_READY_IDS)
	// - identique à la liste des sous-dossiers copiés dans
	// geco-server/src/main/resources/builtin-plugins/ (voir seedBuiltinPluginsIfMissing).
	private static final java.util.List<String> BUILTIN_PLUGIN_IDS = java.util.List.of("dette", "libre", "troc"); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$

	/**
	 * Détermine où lire les manifestes de plugins (voir le commentaire détaillé
	 * sur l'appel à {@code loadAll} ci-dessus pour le bug que ceci corrige,
	 * 01/01/2027). "./plugins" reste utilisé tel quel s'il existe (dépôt source
	 * via run.sh, comportement historique inchangé) ; sinon un dossier stable du
	 * profil utilisateur est utilisé à la place, et semé au besoin avec les
	 * manifestes par défaut.
	 */
	private static Path resolvePluginsDirectory()
	{
		final Path devDir = Path.of("plugins"); //$NON-NLS-1$
		if (java.nio.file.Files.isDirectory(devDir))
			return devDir;
		final Path userDataDir = Path.of(System.getProperty("user.home"), ".geconomicus-plugins"); //$NON-NLS-1$ //$NON-NLS-2$
		seedBuiltinPluginsIfMissing(userDataDir);
		return userDataDir;
	}

	/**
	 * Recopie, une seule fois (si le sous-dossier cible n'existe pas déjà), les
	 * manifestes des trois plugins par défaut depuis les ressources embarquées
	 * dans le jar (voir geco-server/src/main/resources/builtin-plugins/, simple
	 * copie de l'ancien dossier "plugins/" du dépôt, garantie présente dans
	 * TOUS les formats empaquetés puisque "src/main/resources" est inclus dans
	 * le jar par Maven sans configuration supplémentaire - déjà le mécanisme
	 * utilisé par "public/", voir le bloc config.staticFiles plus haut). Ne
	 * touche jamais à un dossier déjà présent : un animateur qui modifierait
	 * ses manifestes (ou ajouterait un plugin communautaire à côté) ne se les
	 * verrait jamais écrasés à un redémarrage suivant.
	 */
	private static void seedBuiltinPluginsIfMissing(final Path pTargetDir)
	{
		for (final String id : BUILTIN_PLUGIN_IDS)
		{
			final Path dest = pTargetDir.resolve(id);
			if (java.nio.file.Files.isDirectory(dest))
				continue;
			for (final String relativeFile : new String[] { "manifest.json", "docs/regles.fr.html", "docs/regles.en.html" }) //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			{
				final String resourcePath = "/builtin-plugins/" + id + "/" + relativeFile; //$NON-NLS-1$ //$NON-NLS-2$
				try (java.io.InputStream in = GecoServer.class.getResourceAsStream(resourcePath))
				{
					if (in == null)
					{
						System.out.println("Ressource de plugin par défaut introuvable : " + resourcePath); //$NON-NLS-1$
						continue;
					}
					final Path destFile = dest.resolve(relativeFile);
					java.nio.file.Files.createDirectories(destFile.getParent());
					java.nio.file.Files.copy(in, destFile);
				}
				catch (final java.io.IOException e)
				{
					System.out.println("Impossible de semer le plugin par défaut \"" + id + "\" (" //$NON-NLS-1$ //$NON-NLS-2$
							+ relativeFile + ") : " + e.getMessage()); //$NON-NLS-1$
				}
			}
		}
	}

	/**
	 * Ouvre l'URL donnée dans le navigateur par défaut du système. Essaie d'abord
	 * l'API standard {@link java.awt.Desktop} (multiplateforme), qui échoue
	 * silencieusement (retourne non supportée) sur de nombreux environnements
	 * Linux minimaux/sans bureau complet - d'où le repli sur les commandes système
	 * déjà utilisées par run.sh (xdg-open/open/cmd), qui couvrent ce cas.
	 */
	private static void openBrowser(final String pUrl) throws java.io.IOException
	{
		// Remonté par l'utilisateur (01/01/2027, test réel du .flatpak sur Zorin
		// OS après le correctif Terminal=false du 31/12/2026, qui ne suffisait
		// pas) : le Flatpak ne lance TOUJOURS aucun navigateur. Cause probable -
		// java.awt.Desktop.getDesktop().browse() est tenté EN PREMIER, y compris
		// à l'intérieur du bac à sable Flatpak, où son implémentation Linux
		// (GIO/GTK via JNI) shell-oute en interne vers des commandes comme
		// xdg-open/gio sans vérifier leur succès réel - elle peut donc retourner
		// SANS exception même quand rien ne s'est réellement ouvert (le bac à
		// sable bloque la commande en coulisses), empêchant alors le repli
		// gdbus/portail ci-dessous (déjà présent, voir son commentaire) de
		// jamais s'exécuter puisque ce "return" a déjà eu lieu. Corrigé en
		// sautant entièrement java.awt.Desktop quand FLATPAK_ID est présent :
		// direct vers la liste de candidats ci-dessous, où le portail
		// xdg-desktop-portal est tenté en premier - seule voie fiable et déjà
		// conçue pour ce cas précis. Comportement hors Flatpak strictement
		// inchangé.
		if (System.getenv("FLATPAK_ID") == null //$NON-NLS-1$
				&& java.awt.Desktop.isDesktopSupported()
				&& java.awt.Desktop.getDesktop().isSupported(java.awt.Desktop.Action.BROWSE))
		{
			try
			{
				java.awt.Desktop.getDesktop().browse(java.net.URI.create(pUrl));
				return;
			}
			catch (final Exception e)
			{
				// Repli sur les commandes système ci-dessous.
			}
		}
		final String osName = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT); //$NON-NLS-1$ //$NON-NLS-2$
		final List<String[]> candidates = new java.util.ArrayList<>();
		if (osName.contains("win")) //$NON-NLS-1$
			candidates.add(new String[] { "rundll32", "url.dll,FileProtocolHandler", pUrl }); //$NON-NLS-1$ //$NON-NLS-2$
		else if (osName.contains("mac")) //$NON-NLS-1$
			candidates.add(new String[] { "open", pUrl }); //$NON-NLS-1$
		else
		{
			// Remonté par l'utilisateur (30/12/2026, test réel du .flatpak sur
			// Zorin OS) : le paquet .flatpak s'installe et se lance correctement
			// (bien classé dans "Jeux"), mais aucun navigateur ne s'ouvre jamais -
			// contrairement à l'AppImage/.deb, qui fonctionnent. Cause : xdg-open
			// (tenté en dernier recours ci-dessous) n'est vraisemblablement pas
			// présent dans le runtime minimal org.freedesktop.Platform//23.08 de
			// notre manifeste (flatpak/org.jegeco.Geconomicus.yml) - cet échec est
			// rattrapé par le thread appelant (voir plus haut) mais invisible pour
			// l'utilisateur (aucun terminal). La voie correcte à l'intérieur d'un
			// bac à sable Flatpak est le portail xdg-desktop-portal (org.freedesktop.
			// portal.Desktop, méthode OpenURI) via D-Bus - toujours joignable sans
			// permission supplémentaire à déclarer dans le manifeste (Flatpak
			// proxifie automatiquement ce bus vers les portails, qu'importe
			// --socket=session-bus), tenté en premier uniquement si FLATPAK_ID est
			// présent (signe que l'on tourne dans un tel bac à sable). xdg-open
			// reste tenté en second recours (utile hors Flatpak, et sans effet
			// négatif si absent - l'échec est simplement ignoré).
			if (System.getenv("FLATPAK_ID") != null) //$NON-NLS-1$
				candidates.add(new String[] { "gdbus", "call", "--session", //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
						"--dest", "org.freedesktop.portal.Desktop", //$NON-NLS-1$ //$NON-NLS-2$
						"--object-path", "/org/freedesktop/portal/desktop", //$NON-NLS-1$ //$NON-NLS-2$
						"--method", "org.freedesktop.portal.OpenURI.OpenURI", //$NON-NLS-1$ //$NON-NLS-2$
						"", pUrl, "{}" }); //$NON-NLS-1$ //$NON-NLS-2$
			candidates.add(new String[] { "xdg-open", pUrl }); //$NON-NLS-1$
		}
		java.io.IOException lastError = null;
		for (final String[] command : candidates)
		{
			try
			{
				new ProcessBuilder(command).start();
				return;
			}
			catch (final java.io.IOException e)
			{
				lastError = e; // tente le candidat suivant, s'il y en a un
			}
		}
		if (lastError != null)
			throw lastError;
	}

	private void registerRoutes(final Javalin pApp)
	{
		// --- Plugins (systèmes d'échange) ---

		// Lecture seule pour l'instant : liste les manifestes chargés avec succès au
		// démarrage (voir main()). Pas encore utilisé par le front (écran "Nouvelle
		// partie" reste sur ses deux choix "en dur" dette/libre) - cette route sert de
		// base pour vérifier que le chargement fonctionne avant de brancher le reste.
		pApp.get("/api/plugins", ctx -> { //$NON-NLS-1$
			// Synchronise le champ "enabled" de chaque manifeste avec les préférences
			// actuelles avant de répondre (pas stocké dans le manifeste lui-même, voir
			// PluginManifest.enabled).
			for (final PluginManifest manifest : mPluginRegistry.getAll())
				manifest.setEnabled(mPluginPreferences.isEnabled(manifest.getId()));
			ctx.json(mPluginRegistry.getAll());
		});

		// Active/désactive un plugin pour l'écran "Nouvelle partie" (écran
		// Paramètres). Toujours autorisé, même pour un plugin pas encore
		// "engineReady" : ça permet de vérifier que la sélection fonctionne de bout
		// en bout côté interface, avant même que le moteur ne sache le faire
		// tourner (voir PluginManifest.engineReady et le garde-fou correspondant
		// côté écran "Nouvelle partie").
		pApp.put("/api/plugins/{id}/enabled", ctx -> { //$NON-NLS-1$
			final String pluginId = ctx.pathParam("id"); //$NON-NLS-1$
			if (mPluginRegistry.getById(pluginId) == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Plugin inconnu : " + pluginId)); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final EnabledRequest req = ctx.bodyAsClass(EnabledRequest.class);
			mPluginPreferences.setEnabled(pluginId, req.enabled());
			ctx.status(204);
		});

		// Téléchargement d'un plugin (écran Paramètres) : rassemble son dossier
		// (manifest.json + éventuels fragments de documentation, voir
		// docs/11-plugin-api-contrat.md) dans un .zip - jamais de .jar, cohérent
		// avec le choix "aucun code exécutable" déjà retenu pour les plugins. Une
		// simple lecture, sans risque particulier (contrairement à l'upload, voir
		// la route d'ajout plus bas).
		pApp.get("/api/plugins/{id}/download", ctx -> { //$NON-NLS-1$
			final PluginManifest manifest = mPluginRegistry.getById(ctx.pathParam("id")); //$NON-NLS-1$
			if (manifest == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Plugin inconnu : " + ctx.pathParam("id"))); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
				return;
			}
			final Path dir = Path.of(manifest.getSourceDirectory());
			final java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
			try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(buffer);
					java.util.stream.Stream<Path> entries = java.nio.file.Files.walk(dir))
			{
				for (final Path file : entries.filter(java.nio.file.Files::isRegularFile).toList())
				{
					zip.putNextEntry(new java.util.zip.ZipEntry(dir.relativize(file).toString()));
					java.nio.file.Files.copy(file, zip);
					zip.closeEntry();
				}
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible de préparer le téléchargement : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.contentType("application/zip"); //$NON-NLS-1$
			ctx.header("Content-Disposition", "attachment; filename=\"" + manifest.getId() + ".zip\""); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			ctx.result(buffer.toByteArray());
		});

		// Suppression d'un plugin (écran Paramètres) : jamais autorisée pour les
		// deux systèmes fournis par défaut (voir PluginRegistry.isBuiltin) - le
		// bouton est déjà masqué côté front pour eux, ceci est le garde-fou côté
		// serveur, au cas où l'appel est fait directement.
		pApp.delete("/api/plugins/{id}", ctx -> { //$NON-NLS-1$
			try
			{
				mPluginRegistry.deletePlugin(ctx.pathParam("id")); //$NON-NLS-1$
				// Un plugin peut disparaître sans qu'on efface la préférence
				// d'activation correspondante - inoffensif (elle sera simplement
				// ignorée), mais autant nettoyer pour ne pas laisser une trace
				// orpheline dans plugins-config.json.
				mPluginPreferences.setEnabled(ctx.pathParam("id"), false); //$NON-NLS-1$
				ctx.status(204);
			}
			catch (final IllegalArgumentException e)
			{
				ctx.status(400).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible de supprimer ce plugin : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// Fragment de documentation propre à un système d'échange (écran
		// Documentation, affiché quand une partie est ouverte - voir
		// docs/11-plugin-api-contrat.md, champ "documentation" du manifeste, et
		// docs/12-guide-creer-systeme-echange.md). Repli sur le français si la
		// langue demandée n'a pas de fragment dédié.
		// Précaution de sécurité : "lang" sert à construire un chemin de fichier -
		// validé strictement (deux lettres, éventuellement suivies d'une région)
		// pour ne jamais laisser passer une traversée de répertoire du type
		// "../../../etc/passwd".
		pApp.get("/api/plugins/{id}/docs/{lang}", ctx -> { //$NON-NLS-1$
			final PluginManifest manifest = mPluginRegistry.getById(ctx.pathParam("id")); //$NON-NLS-1$
			if (manifest == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Plugin inconnu : " + ctx.pathParam("id"))); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
				return;
			}
			final String lang = ctx.pathParam("lang"); //$NON-NLS-1$
			if (!lang.matches("[a-z]{2}(-[a-z]{2})?")) //$NON-NLS-1$
			{
				ctx.status(400).json(java.util.Map.of("error", "Code de langue invalide.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Path docsDir = Path.of(manifest.getSourceDirectory()).resolve("docs"); //$NON-NLS-1$
			Path docPath = docsDir.resolve("regles." + lang + ".html"); //$NON-NLS-1$ //$NON-NLS-2$
			if (!java.nio.file.Files.isRegularFile(docPath))
				docPath = docsDir.resolve("regles.fr.html"); // repli //$NON-NLS-1$
			if (!java.nio.file.Files.isRegularFile(docPath))
			{
				ctx.status(404).json(java.util.Map.of("error", "Aucune documentation disponible pour ce système.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			try
			{
				ctx.contentType("text/html; charset=utf-8"); //$NON-NLS-1$
				ctx.result(java.nio.file.Files.readString(docPath));
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Documentation illisible : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// --- Paramètres (langue par défaut, son, mise à jour) et langues personnalisées ---

		// Sauvegarde complète de la base de données (écran Paramètres) - demandé
		// par l'utilisateur pour finaliser l'étape 2. Toutes les parties, tous
		// systèmes confondus, dans un seul fichier .zip au format natif H2 (voir
		// BackupService, commande SQL BACKUP - un instantané cohérent, pas une
		// simple copie de fichier qui pourrait capturer un état à moitié écrit).
		pApp.get("/api/backup", ctx -> { //$NON-NLS-1$
			Path backupFile = null;
			try
			{
				backupFile = mBackupService.createBackup();
				ctx.contentType("application/zip"); //$NON-NLS-1$
				ctx.header("Content-Disposition", "attachment; filename=\"" + backupFile.getFileName() + "\""); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
				ctx.result(java.nio.file.Files.readAllBytes(backupFile));
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible de créer la sauvegarde : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
			finally
			{
				// Le fichier temporaire n'a plus d'utilité une fois envoyé (ou en cas
				// d'échec) - on ne laisse jamais s'accumuler des sauvegardes orphelines
				// sur le disque au fil des téléchargements.
				if (backupFile != null)
					try
					{
						java.nio.file.Files.deleteIfExists(backupFile);
					}
					catch (final java.io.IOException e)
					{
						System.out.println("Impossible de nettoyer le fichier de sauvegarde temporaire " + backupFile + " : " + e.getMessage()); //$NON-NLS-1$ //$NON-NLS-2$
					}
			}
		});

		pApp.get("/api/settings", ctx -> { //$NON-NLS-1$
			final String debugOverride = mAppSettings.getDebugModeOverride();
			final boolean debugModeEnabled = debugOverride != null ? "true".equals(debugOverride) : !RELEASE_BUILD; //$NON-NLS-1$
			ctx.json(java.util.Map.ofEntries( //$NON-NLS-1$
					java.util.Map.entry("defaultLanguage", mAppSettings.getDefaultLanguage()), //$NON-NLS-1$
					java.util.Map.entry("soundMuted", mAppSettings.isSoundMuted()), //$NON-NLS-1$
					java.util.Map.entry("soundVolume", mAppSettings.getSoundVolume()), //$NON-NLS-1$
					java.util.Map.entry("updateCheckUrl", mAppSettings.getUpdateCheckUrl()), //$NON-NLS-1$
					java.util.Map.entry("protectionEnabled", mAppSettings.isProtectionEnabled()), //$NON-NLS-1$
					java.util.Map.entry("gameMode", mAppSettings.getGameMode()), //$NON-NLS-1$
					java.util.Map.entry("currentVersion", AppVersion.CURRENT), //$NON-NLS-1$
					java.util.Map.entry("releaseBuild", RELEASE_BUILD), //$NON-NLS-1$
					java.util.Map.entry("debugModeOverride", debugOverride == null ? "auto" : debugOverride), //$NON-NLS-1$ //$NON-NLS-2$
					java.util.Map.entry("debugModeEnabled", debugModeEnabled))); //$NON-NLS-1$
		});

		pApp.put("/api/settings", ctx -> { //$NON-NLS-1$
			final Dtos.UpdateSettingsRequest req = ctx.bodyAsClass(Dtos.UpdateSettingsRequest.class);
			if (req.defaultLanguage() != null)
				mAppSettings.setDefaultLanguage(req.defaultLanguage());
			mAppSettings.setSoundMuted(req.soundMuted());
			mAppSettings.setSoundVolume(req.soundVolume());
			if (req.updateCheckUrl() != null)
				mAppSettings.setUpdateCheckUrl(req.updateCheckUrl());
			mAppSettings.setProtectionEnabled(req.protectionEnabled());
			if (req.gameMode() != null)
				mAppSettings.setGameMode(req.gameMode());
			if (req.debugModeOverride() != null)
				mAppSettings.setDebugModeOverride(req.debugModeOverride());
			ctx.status(204);
		});

		// Étape 3, mode smartphone (écran Paramètres) : les trois tableaux de
		// gestion des visuels - voir CatalogService. "kind" vaut "cartes",
		// "visuels" ou "avatars" ; toute autre valeur renvoie 404 plutôt que de
		// deviner. Édition de métadonnées uniquement (jamais l'image elle-même,
		// voir la zoombox côté front) : PUT applique un patch partiel par id.
		pApp.get("/api/catalogs/{kind}", ctx -> ctx.json(catalogFor(ctx.pathParam("kind")).list())); //$NON-NLS-1$ //$NON-NLS-2$

		pApp.put("/api/catalogs/{kind}/{id}", ctx -> { //$NON-NLS-1$
			try
			{
				final Dtos.CatalogEntryPatch patch = ctx.bodyAsClass(Dtos.CatalogEntryPatch.class);
				ctx.json(catalogFor(ctx.pathParam("kind")).patch(ctx.pathParam("id"), patch.fields())); //$NON-NLS-1$ //$NON-NLS-2$
			}
			catch (final IllegalArgumentException e)
			{
				throw new io.javalin.http.BadRequestResponse(e.getMessage());
			}
		});

		// Vérification de mise à jour (écran Paramètres) : lecture seule, voir
		// UpdateCheckService - ne télécharge et n'installe jamais rien, se contente
		// de comparer un numéro de version et de renvoyer le lien fourni par le
		// serveur distant, pour que l'animateur décide et agisse manuellement.
		pApp.get("/api/updates/check", ctx -> ctx.json(mUpdateCheckService.check(mAppSettings.getUpdateCheckUrl()))); //$NON-NLS-1$

		// Langues personnalisées : le français et l'anglais fournis avec
		// l'application ("intégrés") restent servis tels quels par le serveur de
		// fichiers statiques classique (voir /lang/*.po) - cette route ne liste
		// que celles ajoutées après coup par l'animateur (voir LanguageService),
		// servies séparément depuis /lang-custom/*.po. "overrides" : réglages
		// manuels de drapeau/libellé (voir LanguageService.getOverrides -
		// LANGUAGE_COUNTRY_MAP côté i18n.js fournit la déduction automatique,
		// ceci prend le pas dessus quand elle est présente pour un code donné).
		pApp.get("/api/languages", ctx -> ctx.json(java.util.Map.of( //$NON-NLS-1$
				"builtin", List.of("fr", "en"), //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
				"custom", mLanguageService.listCustomLanguageCodes(), //$NON-NLS-1$
				"overrides", mLanguageService.getOverrides()))); //$NON-NLS-1$

		// Définit ou efface (si le corps ne contient ni "flag" ni "label", tous
		// deux vides/absents) le réglage manuel de drapeau/libellé d'une langue -
		// écran Paramètres, pour corriger le cas où la déduction automatique
		// (une langue peut être parlée dans plusieurs pays) ne convient pas.
		pApp.put("/api/languages/{code}/display", ctx -> { //$NON-NLS-1$
			try
			{
				final Dtos.LanguageDisplayRequest req = ctx.bodyAsClass(Dtos.LanguageDisplayRequest.class);
				final boolean isEmpty = ((req.flag() == null) || req.flag().isBlank())
						&& ((req.label() == null) || req.label().isBlank());
				mLanguageService.setOverride(ctx.pathParam("code"), //$NON-NLS-1$
						isEmpty ? null : new LanguageService.LanguageDisplay(req.flag(), req.label()));
				ctx.status(204);
			}
			catch (final IllegalArgumentException e)
			{
				ctx.status(400).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible d'enregistrer ce réglage : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// Ajoute ou remplace un fichier de langue personnalisé (import depuis
		// l'écran Paramètres) - le corps de la requête est le contenu brut du
		// fichier .po, pas du JSON (voir Api.uploadLanguage côté front).
		pApp.post("/api/languages/{code}", ctx -> { //$NON-NLS-1$
			try
			{
				mLanguageService.saveCustomLanguage(ctx.pathParam("code"), ctx.body()); //$NON-NLS-1$
				ctx.status(204);
			}
			catch (final IllegalArgumentException e)
			{
				ctx.status(400).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible d'enregistrer le fichier : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// Supprime une langue personnalisée (écran Paramètres) - jamais autorisé
		// pour le français/anglais (voir LanguageService.deleteCustomLanguage).
		pApp.delete("/api/languages/{code}", ctx -> { //$NON-NLS-1$
			try
			{
				mLanguageService.deleteCustomLanguage(ctx.pathParam("code")); //$NON-NLS-1$
				ctx.status(204);
			}
			catch (final IllegalArgumentException e)
			{
				ctx.status(400).json(java.util.Map.of("error", e.getMessage())); //$NON-NLS-1$
			}
			catch (final java.io.IOException e)
			{
				ctx.status(500).json(java.util.Map.of("error", "Impossible de supprimer le fichier : " + e.getMessage())); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// --- Authentification (comptes animateurs, multi-session serveur, Phase 2, 21/09/2026) ---
		// Voir jyt.geconomicus.helper.server.auth (AnimatorService, SessionService) et
		// requireAnimator/requireAdmin plus bas dans ce fichier pour le détail du
		// mécanisme. Volontairement un en-tête "X-Session-Token" (voir Api.js, même
		// convention que "X-Game-Pin"), jamais un cookie.

		pApp.post("/api/auth/login", ctx -> { //$NON-NLS-1$
			// Même frein de débit que /unlock (10 tentatives/minute/IP) - un
			// mot de passe se devine par force brute exactement comme un PIN,
			// même raisonnement.
			if (!allowRequest(ctx, "login", 10, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Dtos.LoginRequest req = ctx.bodyAsClass(Dtos.LoginRequest.class);
			final jyt.geconomicus.helper.Animator animator = mAnimatorService.verifyLogin(req.login(), req.password());
			if (animator == null)
			{
				ctx.status(401).json(java.util.Map.of("error", "Identifiant ou mot de passe incorrect.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final String token = mSessionService.createSession(animator.getId());
			ctx.json(java.util.Map.of("token", token, "animator", Dtos.AnimatorDto.from(animator))); //$NON-NLS-1$ //$NON-NLS-2$
		});

		pApp.post("/api/auth/logout", ctx -> { //$NON-NLS-1$
			mSessionService.invalidateSession(ctx.header("X-Session-Token")); //$NON-NLS-1$
			ctx.status(204);
		});

		// Consultée au chargement de l'application (voir ensureAuthenticated()
		// côté app.js) pour savoir si l'écran de connexion doit s'afficher -
		// et, si oui, si c'est un premier démarrage (aucun compte du tout,
		// écran de création du premier administrateur) ou une reconnexion
		// normale (écran de connexion classique). setupNeeded n'a de sens que
		// dans la réponse 401 : un animateur déjà connecté n'a pas besoin de
		// cette information.
		pApp.get("/api/auth/me", ctx -> { //$NON-NLS-1$
			final jyt.geconomicus.helper.Animator animator = resolveCurrentAnimator(ctx);
			if (animator == null)
			{
				final boolean setupNeeded = mAnimatorService.listAnimators().isEmpty();
				ctx.status(401).json(java.util.Map.of("error", "Non connecté.", "setupNeeded", setupNeeded)); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(Dtos.AnimatorDto.from(animator));
		});

		// Liste des comptes - réservée à ADMIN (écran "Comptes animateurs",
		// Paramètres).
		pApp.get("/api/animators", ctx -> { //$NON-NLS-1$
			requireAdmin(ctx);
			ctx.json(mAnimatorService.listAnimators().stream().map(Dtos.AnimatorDto::from).toList());
		});

		// Création d'un compte. CAS PARTICULIER volontaire (bootstrap) : si
		// AUCUN compte n'existe encore sur ce serveur, cette route est
		// accessible SANS connexion (personne ne peut être connecté sur un
		// serveur qui n'a encore aucun compte !) et force le rôle ADMIN quel
		// que soit celui demandé - c'est la seule façon de créer le tout
		// premier compte (voir aussi AnimatorService.createAnimator, qui lui
		// rattache automatiquement toutes les parties déjà existantes). Dès
		// qu'au moins un compte existe, la route redevient normalement
		// réservée à ADMIN.
		pApp.post("/api/animators", ctx -> { //$NON-NLS-1$
			final boolean isBootstrap = mAnimatorService.listAnimators().isEmpty();
			if (!isBootstrap)
				requireAdmin(ctx);
			final Dtos.CreateAnimatorRequest req = ctx.bodyAsClass(Dtos.CreateAnimatorRequest.class);
			final jyt.geconomicus.helper.Animator.Role role = isBootstrap ? jyt.geconomicus.helper.Animator.Role.ADMIN
					: jyt.geconomicus.helper.Animator.Role.valueOf(req.role());
			try
			{
				final jyt.geconomicus.helper.Animator created = mAnimatorService.createAnimator(req.login(),
						req.displayName(), req.password(), role);
				ctx.status(201).json(Dtos.AnimatorDto.from(created));
			}
			catch (final jyt.geconomicus.helper.server.auth.AnimatorService.DuplicateLoginException e)
			{
				ctx.status(409).json(java.util.Map.of("error", "Cet identifiant est déjà pris.")); //$NON-NLS-1$ //$NON-NLS-2$
			}
		});

		// Réinitialisation d'un mot de passe - réservée à ADMIN (écran
		// "Comptes animateurs").
		pApp.put("/api/animators/{id}/password", ctx -> { //$NON-NLS-1$
			requireAdmin(ctx);
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final Dtos.ResetPasswordRequest req = ctx.bodyAsClass(Dtos.ResetPasswordRequest.class);
			mAnimatorService.resetPassword(id, req.newPassword());
			ctx.status(204);
		});

		// Multi-session serveur, Phase 4 (21/09/2026) : préférences
		// PERSONNELLES (langue, mode de jeu par défaut) - voir
		// Animator.preferredLanguage/preferredGameMode pour le raisonnement
		// complet. AUCUN requireAdmin() ici, volontairement : n'importe quel
		// animateur connecté peut modifier SA PROPRE préférence (résolue
		// depuis la session, jamais depuis un id dans l'URL - "/me", pas
		// "/{id}", pour qu'il soit structurellement impossible de modifier la
		// préférence de quelqu'un d'autre par ce chemin).
		pApp.put("/api/animators/me/preferences", ctx -> { //$NON-NLS-1$
			final jyt.geconomicus.helper.Animator animator = requireAnimator(ctx);
			final Dtos.UpdatePreferencesRequest req = ctx.bodyAsClass(Dtos.UpdatePreferencesRequest.class);
			mAnimatorService.updatePreferences(animator.getId(), req.preferredLanguage(), req.preferredGameMode());
			ctx.status(204);
		});

		// Protection des réglages PARTAGÉS PAR TOUT LE SERVEUR (catalogues,
		// plugins, réglages, sauvegarde) - décision utilisateur du 21/09/2026 :
		// réservés au rôle ADMIN, distinct des animateurs "simples" qui gèrent
		// seulement leurs propres parties (voir Phase 3, filtrage par
		// propriétaire, pas encore fait à ce stade). Regroupés ici en un seul
		// bloc plutôt qu'éparpillés à côté de chaque route, pour que
		// l'ensemble de la surface protégée reste visible et auditable en un
		// coup d'œil - voir requireAdmin/requireAnimator plus bas dans ce
		// fichier.
		//
		// IMPORTANT, vérifié explicitement (voir player-view.js/i18n.js) : les
		// routes de LECTURE /api/settings (GET), /api/catalogs/{kind} (GET) et
		// /api/languages (GET) restent volontairement SANS AUCUNE protection -
		// elles sont lues directement par les smartphones des JOUEURS (choix
		// de langue, rendu des cartes...), qui n'ont et n'auront jamais de
		// notion de compte. Seules les routes de LISTE/MUTATION réservées à
		// l'écran animateur sont protégées ci-dessous.
		pApp.before("/api/plugins", ctx -> requireAnimator(ctx)); //$NON-NLS-1$
		pApp.before("/api/plugins/*", ctx -> requireAnimator(ctx)); //$NON-NLS-1$
		pApp.before("/api/plugins/{id}/enabled", ctx -> requireAdmin(ctx)); //$NON-NLS-1$
		pApp.before("/api/plugins/{id}", ctx -> requireAdmin(ctx)); //$NON-NLS-1$
		pApp.before("/api/backup", ctx -> requireAdmin(ctx)); //$NON-NLS-1$
		// GET /api/settings reste ouvert (voir plus haut) - seule sa mutation
		// (PUT) est réservée à ADMIN, d'où la vérification de méthode plutôt
		// qu'un before() qui s'appliquerait aux deux (même chemin exact).
		pApp.before("/api/settings", ctx -> { //$NON-NLS-1$
			if (ctx.method() == io.javalin.http.HandlerType.PUT)
				requireAdmin(ctx);
		});
		pApp.before("/api/catalogs/{kind}/{id}", ctx -> requireAdmin(ctx)); //$NON-NLS-1$
		pApp.before("/api/languages/{code}", ctx -> requireAdmin(ctx)); //$NON-NLS-1$
		pApp.before("/api/languages/{code}/display", ctx -> requireAdmin(ctx)); //$NON-NLS-1$

		// --- Parties ---
		// Multi-session serveur, Phase 2 : la liste et la création de parties
		// exigent un animateur connecté, n'importe quel rôle - l'écran
		// "Nouvelle partie"/"Parties récentes" de l'animateur n'est de toute
		// façon plus atteignable côté front sans être déjà connecté (voir
		// ensureAuthenticated() dans app.js).
		pApp.before("/api/games", ctx -> requireAnimator(ctx)); //$NON-NLS-1$
		pApp.before("/api/games/compare", ctx -> requireAnimator(ctx)); //$NON-NLS-1$

		// Remonté par un utilisateur : protection par code PIN, activable/
		// désactivable globalement (écran Paramètres, AppSettings.protectionEnabled).
		// Une partie créée pendant que la protection est active reçoit un PIN
		// (voir Game.pin) qui doit alors être fourni (en-tête X-Game-Pin) pour
		// toute action d'administration sur CETTE partie précise. Exemptions
		// volontaires : voir isPlayerFacingGameRoute() plus bas dans ce fichier
		// (extrait le 21/09/2026, Phase 3, pour être partagé avec
		// checkGameOwnership ci-dessous - même liste de routes, même
		// raisonnement : un JOUEUR sur son propre smartphone n'a ni PIN
		// d'animateur ni session animateur, les deux mécanismes doivent donc
		// exempter exactement les mêmes routes).
		final java.util.function.Consumer<io.javalin.http.Context> checkGamePin = ctx -> {
			if (isPlayerFacingGameRoute(ctx))
				return;
			final int id;
			try
			{
				id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			}
			catch (final NumberFormatException e)
			{
				return; // pas un identifiant de partie valide - laisse la route elle-même répondre (404/400)
			}
			final Game game = mGameService.getGame(id);
			if (game == null)
				return; // laisse la route elle-même répondre 404
			final String pin = game.getPin();
			if ((pin == null) || pin.isEmpty())
				return; // partie non protégée (protection désactivée à sa création, ou partie ancienne)
			if (!pin.equals(ctx.header("X-Game-Pin"))) //$NON-NLS-1$
				throw new ForbiddenResponse("Code PIN requis ou incorrect pour cette partie."); //$NON-NLS-1$
		};
		pApp.before("/api/games/{id}", ctx -> checkGamePin.accept(ctx)); //$NON-NLS-1$
		pApp.before("/api/games/{id}/*", ctx -> checkGamePin.accept(ctx)); //$NON-NLS-1$

		// Multi-session serveur, Phase 3 (21/09/2026) : isolement des parties
		// par propriétaire - "chacun avec leur profil et leurs parties".
		// Indépendant du PIN ci-dessus (les deux avaient déjà cohabité sans
		// jamais dépendre l'un de l'autre) : un animateur connecté qui n'est
		// NI le propriétaire NI un ADMIN se voit refuser l'accès (403), même
		// s'il connaît/devine l'identifiant de la partie ET son PIN éventuel -
		// la liste (GET /api/games ci-dessous) ne les lui montre de toute
		// façon plus, mais ce garde-fou serveur reste nécessaire pour
		// quiconque taperait directement une URL. ADMIN voit et administre
		// TOUTES les parties du serveur, comme pour les réglages partagés
		// (voir requireAdmin) - un choix par défaut raisonnable pour un rôle
		// pensé comme superviseur du serveur, jamais explicitement demandé
		// par l'utilisateur pour CE cas précis (les parties, par opposition
		// aux réglages partagés) mais cohérent avec le reste du découpage des
		// droits déjà validé le 21/09/2026 - à revoir si l'usage réel montre
		// le contraire. game.getOwner() == null (partie orpheline - ne
		// devrait plus arriver après la migration de la Phase 1, sauf une
		// partie créée dans la fenêtre entre le déploiement de la Phase 1 et
		// celui de la Phase 2) : reste accessible à n'importe quel animateur
		// connecté plutôt que bloquée pour tout le monde - comportement
		// défensif, pas un cas normal.
		final java.util.function.Consumer<io.javalin.http.Context> checkGameOwnership = ctx -> {
			if (isPlayerFacingGameRoute(ctx))
				return;
			final int id;
			try
			{
				id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			}
			catch (final NumberFormatException e)
			{
				return; // pas un identifiant de partie valide - laisse la route elle-même répondre (404/400)
			}
			final Game game = mGameService.getGame(id);
			if ((game == null) || (game.getOwner() == null))
				return; // laisse la route elle-même répondre 404, ou partie orpheline (voir commentaire ci-dessus)
			final jyt.geconomicus.helper.Animator animator = requireAnimator(ctx);
			if ((animator.getRole() != jyt.geconomicus.helper.Animator.Role.ADMIN)
					&& !animator.getId().equals(game.getOwner().getId()))
				throw new ForbiddenResponse("Cette partie appartient à un autre animateur."); //$NON-NLS-1$
		};
		pApp.before("/api/games/{id}", ctx -> checkGameOwnership.accept(ctx)); //$NON-NLS-1$
		pApp.before("/api/games/{id}/*", ctx -> checkGameOwnership.accept(ctx)); //$NON-NLS-1$

		// Vérifie un PIN soumis par l'animateur (écran de saisie, une seule fois
		// par appareil/navigateur - voir Api.unlockGame côté front, qui mémorise
		// ensuite le PIN localement pour l'inclure automatiquement dans les
		// requêtes suivantes concernant cette partie).
		pApp.post("/api/games/{id}/unlock", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			// Remonté par un utilisateur (02/09/2026) : limite les tentatives de
			// PIN à 10 par minute par adresse IP - un PIN à 6 chiffres reste
			// bien trop facile à deviner par force brute sans un tel frein.
			if (!allowRequest(ctx, "unlock", 10, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Dtos.UnlockRequest req = ctx.bodyAsClass(Dtos.UnlockRequest.class);
			if (mGameService.verifyGamePin(id, req.pin()))
				ctx.status(204);
			else
				ctx.status(403).json(java.util.Map.of("error", "Code PIN incorrect.")); //$NON-NLS-1$ //$NON-NLS-2$
		});

		// Liste des parties : utilisé par la vue d'accueil du front (choix/création de partie),
		// équivalent web de ChooseGamesDialog côté Swing.
		// Multi-session serveur, Phase 3 (21/09/2026) : "chacun avec leur
		// profil et leurs parties" - un ANIMATEUR ne voit plus que SES
		// propres parties (voir GameService.listGamesByOwner), un ADMIN
		// continue de tout voir (listGames(), comme avant l'introduction des
		// comptes) - même raisonnement que pour les réglages partagés (voir
		// requireAdmin).
		pApp.get("/api/games", ctx -> { //$NON-NLS-1$
			final jyt.geconomicus.helper.Animator animator = requireAnimator(ctx);
			final List<Game> games = (animator.getRole() == jyt.geconomicus.helper.Animator.Role.ADMIN)
					? mGameService.listGames()
					: mGameService.listGamesByOwner(animator.getId());
			// On mappe vers des DTO plutôt que de sérialiser les entités JPA directement
			// (voir Dtos.java pour le pourquoi : lazy-loading, cycles Game<->Player<->Event).
			ctx.json(games.stream().map(GameSummaryDto::from).toList());
		});

		// Création d'une partie : équivalent web de la boîte de dialogue "nouvelle partie" Swing.
		pApp.post("/api/games", ctx -> { //$NON-NLS-1$
			// requireAnimator() a déjà été vérifié par le before() ci-dessus,
			// mais on a ici besoin de SON IDENTITÉ (pas juste sa présence) pour
			// rattacher la partie créée à son compte (voir Game.owner) - une
			// nouvelle partie a désormais TOUJOURS un propriétaire dès sa
			// création, plus besoin d'attendre une migration comme pour les
			// parties déjà existantes avant l'introduction des comptes (voir
			// AnimatorService.createAnimator).
			final jyt.geconomicus.helper.Animator currentAnimator = requireAnimator(ctx);
			final CreateGameRequest req = ctx.bodyAsClass(CreateGameRequest.class);
			final Game game = mGameService.createGame(req.moneySystem(), req.nbTurnsPlanned(), req.animatorPseudo(),
					req.animatorEmail(), req.description(), req.curDate(), req.location(), req.moneyCardsFactor(),
					req.turnDurationSeconds(), req.weakCoinValue(), req.tokenPenalty(), req.startingGoods(),
					req.strictTrm(), req.weakCardValueInDU());
			mGameService.setGameOwner(game.getId(), currentAnimator.getId());
			// Même raisonnement que game.setPin(pin) juste en dessous : reflète
			// localement, sur l'objet détaché déjà en main, l'écriture qui vient
			// d'être faite séparément en base par setGameOwner() ci-dessus -
			// cohérence de l'objet retourné avec la base, au cas où owner
			// deviendrait un jour utile à GameDetailDto.
			game.setOwner(currentAnimator);
			// Remonté par un utilisateur : PIN à 6 chiffres généré uniquement si la
			// protection est activée globalement (écran Paramètres) - une partie
			// créée pendant que la protection est désactivée reste accessible sans
			// PIN, même si l'animateur active la protection plus tard (voir
			// GameService.verifyGamePin, qui gère ce cas explicitement).
			if (mAppSettings.isProtectionEnabled())
			{
				final String pin = String.format("%06d", new java.security.SecureRandom().nextInt(1_000_000)); //$NON-NLS-1$
				mGameService.setGamePin(game.getId(), pin);
				game.setPin(pin);
			}
			// GameDetailDto plutôt que GameSummaryDto : le front a besoin du PIN tout
			// juste généré pour l'afficher immédiatement à l'animateur (seule
			// occasion pratique de le lui rappeler explicitement - ensuite, il devra
			// le retrouver via l'écran de la partie, où il reste affiché).
			ctx.status(201).json(GameDetailDto.from(game));
		});

		// Comparaison de N parties (dette et/ou libre), joueur par joueur : équivalent web de
		// ChooseGamesDialog + StatsFrame(List<Game>) côté Swing (onglets "Aggrégés standards" /
		// "Aggrégés corrigés"). Exemple : /api/games/compare?ids=3,7,9
		pApp.get("/api/games/compare", ctx -> { //$NON-NLS-1$
			final String idsParam = ctx.queryParam("ids"); //$NON-NLS-1$
			if ((idsParam == null) || idsParam.isBlank())
			{
				ctx.status(400).json(java.util.Map.of("error", "Paramètre 'ids' manquant ou vide")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			// Remonté par un utilisateur (02/09/2026, anticipation d'un
			// hébergement internet) : cette route acceptant PLUSIEURS
			// identifiants de partie à la fois (pas un simple {id} de chemin),
			// requireGamePin() ne s'applique pas directement - un seul en-tête
			// X-Game-Pin est reçu pour toute la requête, potentiellement
			// insuffisant si les parties comparées ont des PIN différents.
			// Plutôt que de tout rejeter dans ce cas (l'animateur voulait
			// peut-être comparer des parties SANS protection, ou partageant le
			// même PIN - les deux cas fonctionnent déjà), chaque partie est
			// filtrée INDIVIDUELLEMENT : incluse seulement si non protégée ou
			// si le PIN fourni lui correspond, jamais de fuite vers une partie
			// dont le PIN ne correspond pas.
			final List<Game> games = java.util.Arrays.stream(idsParam.split(",")) //$NON-NLS-1$
					.map(String::trim).filter(s -> !s.isEmpty()).map(Integer::parseInt).map(mGameService::getGame)
					.filter(java.util.Objects::nonNull)
					.filter(g -> !mAppSettings.isProtectionEnabled()
							|| mGameService.verifyGamePin(g.getId(), ctx.header("X-Game-Pin"))) //$NON-NLS-1$
					.toList();
			if (games.isEmpty())
			{
				ctx.status(404).json(java.util.Map.of("error", "Aucune des parties demandées n'a été trouvée")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(mStatsService.computeComparison(games));
		});

		// Détail d'une partie (joueurs + journal des événements) : c'est la vue principale
		// pendant le jeu, équivalent web de la fenêtre principale HelperUI.
		// Voir PublicGameInfoDto : route volontairement publique, à ne jamais
		// enrichir avec des données qui justifieraient la protection par PIN.
		pApp.get("/api/games/{id}/public-info", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			ctx.json(new Dtos.PublicGameInfoDto(game.getId(), game.getDescription()));
		});

		pApp.get("/api/games/{id}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			ctx.json(GameDetailDto.from(game));
		});

		// Export d'une seule partie (écran Statistiques ou "Parties récentes") -
		// demandé par l'utilisateur pour finaliser l'étape 2 : un fichier JSON
		// autonome par partie, plus facile à partager ou archiver individuellement
		// qu'une sauvegarde complète de la base (voir /api/backup ci-dessus).
		// Réutilise le même DTO que l'écran "Partie en cours" (GameDetailDto,
		// déjà exhaustif - joueurs, événements, réglages) plutôt que d'en
		// inventer un format d'export séparé à maintenir en double.
		pApp.get("/api/games/{id}/export", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final String safeDescription = (game.getDescription() == null ? "partie" : game.getDescription()) //$NON-NLS-1$
					.replaceAll("[^a-zA-Z0-9-]", "_"); //$NON-NLS-1$ //$NON-NLS-2$
			ctx.contentType("application/json"); //$NON-NLS-1$
			ctx.header("Content-Disposition", //$NON-NLS-1$
					"attachment; filename=\"geconomicus-partie-" + id + "-" + safeDescription + ".json\""); //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
			ctx.json(GameDetailDto.from(game));
		});

		// Suppression d'une partie (et de tout ce qui lui est rattaché : joueurs,
		// événements) - proposée depuis l'écran "Parties récentes" du front.
		pApp.delete("/api/games/{id}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			mGameService.deleteGame(id);
			ctx.status(204);
		});

		// Statistiques (Phase B) : masse monétaire dans le temps + répartition des
		// richesses, pour les graphiques du tableau de bord. Calculées à la volée à
		// chaque appel plutôt que mises en cache : une partie de Ğeconomicus a peu
		// d'événements (quelques centaines au plus), le recalcul est quasi instantané.
		pApp.get("/api/games/{id}/stats", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			ctx.json(mStatsService.computeStats(game));
		});

		// Démarre effectivement la partie (bouton "Démarrer la partie") : lance le
		// chrono du premier tour. Le chrono ne démarre plus automatiquement à la
		// création de la partie (remonté par un utilisateur).
		pApp.post("/api/games/{id}/start", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.startGame(id);
			// Mise en place smartphone (14/10/2026, remonté par l'utilisateur, PDF
			// "Retours - 20261014" : un joueur qui demande/reçoit un crédit AVANT
			// le premier tour ("Démarrer la partie" cliqué, mais aucun "Nouveau
			// tour" encore enregistré) voyait son crédit bien accepté côté
			// animateur, mais JAMAIS versé sur son "Solde jetons" smartphone -
			// voir performSmartphoneMiseEnPlaceIfNeeded() ci-dessous pour la cause
			// exacte (Event.isSmartphoneTrackedGame() ne peut pas encore voir
			// cette partie comme suivie par smartphone tant qu'aucun joueur n'a
			// startingCardsJson, lui-même posé seulement ici). Avancée ICI, au
			// moment naturel de la "mise en place" (plutôt que d'attendre le
			// premier événement TOUR, qui ne reflète que le moment où l'animateur
			// clique sur "Nouveau tour", potentiellement bien après que des
			// joueurs aient déjà commencé à interagir) - l'appel équivalent au
			// premier TOUR (voir plus bas, POST /events) reste en place tel quel,
			// par prudence et rétrocompatibilité (idempotent, donc sans effet
			// si déjà fait ici).
			performSmartphoneMiseEnPlaceIfNeeded(id);
			broadcast(id, "game_started", null); //$NON-NLS-1$
			ctx.json(GameDetailDto.from(mGameService.getGame(id)));
		});

		// Prolonge le tour en cours (bouton "+30s" du minuteur) : avance l'horodatage
		// de départ du tour, ce qui allonge le temps restant pour tous les clients
		// connectés (commentaire corrigé le 27/09/2026, seconde relecture
		// indépendante - il disait par erreur "recule", exactement le bug qui
		// faisait RACCOURCIR le tour au lieu de l'allonger, voir GameService.
		// extendCurrentTurn).
		pApp.post("/api/games/{id}/turn/extend", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final String secondsParam = ctx.queryParam("seconds"); //$NON-NLS-1$
			final int deltaSeconds = secondsParam != null ? Integer.parseInt(secondsParam) : 30;
			final Game game = mGameService.extendCurrentTurn(id, deltaSeconds);
			broadcast(id, "turn_extended", null); //$NON-NLS-1$
			ctx.json(GameDetailDto.from(game));
		});

		// Remonté par un utilisateur : la pause doit être partagée par tous les
		// écrans connectés (tableau de bord ET assistant de fin de tour), pas
		// seulement visuelle sur l'écran qui a cliqué "Pause" - d'où un vrai état
		// stocké côté serveur plutôt qu'un simple indicateur local au navigateur.
		pApp.post("/api/games/{id}/turn/pause", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.pauseTurn(id);
			broadcast(id, "turn_paused", null); //$NON-NLS-1$
			ctx.json(GameDetailDto.from(game));
		});
		pApp.post("/api/games/{id}/turn/resume", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.resumeTurn(id);
			broadcast(id, "turn_resumed", null); //$NON-NLS-1$
			ctx.json(GameDetailDto.from(game));
		});

		// Annonce "fin de tour" (10/10/2026) - remonté par l'utilisateur :
		// animation plein écran "Stop !" sur les smartphones des joueurs, "le
		// même temps à peu près" que l'animation de mort/renaissance. Contrairement
		// au début de tour (déjà couvert par la diffusion existante de
		// l'événement TURN, voir /api/games/{id}/events), AUCUNE diffusion
		// n'existait jusqu'ici pour la fin de tour : ni le clic sur "Terminer
		// le tour" (bouton animateur), ni l'expiration automatique du
		// minuteur à zéro n'appelaient le serveur - les deux restaient
		// purement locaux au navigateur de l'animateur (voir app.js,
		// btnEndTurn.onclick et startTurnTimer). Endpoint sert à relayer
		// l'instant exact du clic/de l'expiration à tous les smartphones
		// connectés, via une diffusion WS dédiée ("turn_ending"), agnostique
		// du système monétaire (dette/libre/troc) - même principe que la
		// diffusion "death", jamais réservée à un seul mode de jeu.
		// Mutation ajoutée le 11/10/2026 (animation "Prison !", dette+
		// smartphone) : lève le blocage des joueurs dont le tour en prison
		// s'achève ICI - voir GameService.clearExpiredPrisonStatus, sa
		// Javadoc, pour pourquoi ce point précis (avant le prochain TURN).
		pApp.post("/api/games/{id}/turn/announce-end", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			mGameService.clearExpiredPrisonStatus(id);
			// 18/10/2026 : ferme aussi les échanges smartphone pour ce tour, côté
			// serveur - voir GameService.isTradingAllowed (bug du "Fin de tour"
			// manuel qui laissait les échanges ouverts pendant l'assistant).
			mGameService.markTurnEndAnnounced(id);
			broadcast(id, "turn_ending", null); //$NON-NLS-1$
			ctx.json(java.util.Map.of("ok", true)); //$NON-NLS-1$
		});

		// Rapport de fin de partie (Phase D) : statistiques agrégées (moyenne, médiane,
		// écart-type, indice de Gini) et histogramme de répartition finale des richesses.
		pApp.get("/api/games/{id}/report", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			// Remonté par un utilisateur : deux vues possibles (avec/sans la banque
			// comptée comme un joueur de plus) - "sans banque" par défaut si non
			// précisé, pour rester cohérent avec le comportement d'avant cet ajout.
			final boolean includeBank = "true".equals(ctx.queryParam("includeBank")); //$NON-NLS-1$ //$NON-NLS-2$
			// Transactions désormais transmises (11/10/2026, parité des écrans
			// Statistiques demandée par l'utilisateur) - nécessaires à
			// StatsService.computeTrocStats pour compter aussi les échanges
			// carte-contre-carte du troc+smartphone, jamais seulement les
			// GOODS_TRADE classiques (voir son commentaire détaillé). Même appel
			// que /exchange-stats juste en dessous - aucun coût supplémentaire
			// pour les deux autres systèmes (computeTrocStats renvoie
			// immédiatement une liste vide hors MONEY_TROC).
			ctx.json(mStatsService.computeFinalReport(game, includeBank, mGameService.listTransactions(id)));
		});

		// Statistiques d'activité par joueur (qui a fait le plus de transactions, le
		// plus emprunté, brassé le plus de volume) + volume global de transactions.
		pApp.get("/api/games/{id}/activity", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			ctx.json(mStatsService.computeActivityReport(game));
		});

		// Suivi de richesse par joueur dans le temps (démonstration du "module
		// Galilée" de la TRM : convergence des comptes vers la moyenne).
		pApp.get("/api/games/{id}/wealth-over-time", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			ctx.json(mStatsService.computeWealthOverTime(game));
		});

		// Étape 3, mode smartphone (27/09/2026, remonté par un utilisateur) :
		// échanges individuels (nombre, valeur, répartition tours/joueurs) et
		// masse monétaire détaillée (création/destruction par tour, ratio
		// masse/joueurs) - voir StatsService.computeExchangeAndMoneyReport,
		// applicable uniquement en dette/libre suivies par smartphone
		// (ExchangeAndMoneyReport.applicable=false sinon, jamais une erreur).
		pApp.get("/api/games/{id}/exchange-stats", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final List<Transaction> transactions = mGameService.listTransactions(id);
			ctx.json(mStatsService.computeExchangeAndMoneyReport(game, transactions));
		});

		// Étape 3, troc+smartphone (11/10/2026, parité des écrans Statistiques
		// demandée par l'utilisateur) : équivalent troc de /exchange-stats
		// ci-dessus - échanges carte-contre-carte individuels (nombre, valeur
		// pondérée 1/4/16, répartition tours/joueurs), voir
		// StatsService.computeTrocExchangeReport, applicable uniquement en
		// troc suivi par smartphone (TrocExchangeReport.applicable=false
		// sinon, jamais une erreur).
		pApp.get("/api/games/{id}/troc-exchange-stats", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final List<Transaction> transactions = mGameService.listTransactions(id);
			ctx.json(mStatsService.computeTrocExchangeReport(game, transactions));
		});

		// --- Connectivité (étape 3, Phase A) ---
		// Liste les adresses IP locales de la machine, pour construire les QR codes
		// et URLs que les smartphones utiliseront pour rejoindre la partie. Voir
		// docs/05-etape3-connectivite.md pour le contexte complet. Le port n'est pas
		// renvoyé ici : le front le connaît déjà via window.location.port (même
		// processus Javalin, même port pour l'API et pour lui-même).
		pApp.get("/api/network-info", ctx -> ctx.json(new Dtos.NetworkInfoDto(NetworkUtils.listLocalAddresses(), mHttpsPort))); //$NON-NLS-1$

		// --- Joueurs ---

		// Ajout d'un joueur en cours de partie. On diffuse immédiatement l'info aux autres clients
		// connectés (broadcast) : c'est ce qui permettra, à l'étape 3, à l'écran de l'animateur de
		// voir apparaître un joueur qui vient de rejoindre depuis son smartphone.
		pApp.post("/api/games/{id}/players", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final AddPlayerRequest req = ctx.bodyAsClass(AddPlayerRequest.class);
			final Player player = mGameService.addPlayer(id, req.name());
			broadcast(id, "player_added", PlayerDto.from(player, 0)); //$NON-NLS-1$
			ctx.status(201).json(PlayerDto.from(player, 0));
		});

		// Remonté par un utilisateur : un joueur consultant SES PROPRES
		// informations avec son jeton individuel (voir Player.accessToken) - accès
		// volontairement restreint à un seul joueur, jamais aux autres ni aux
		// actions d'administration (contrairement au PIN de partie). Base pour
		// l'écran joueur de l'étape 3 - fonctionnel dès maintenant en lecture
		// seule, même sans cet écran encore construit.
		pApp.get("/api/games/{id}/players/by-token/{token}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(Dtos.PlayerSelfViewDto.from(player, mGameService.computeTradeBalance(id, player.getId()),
					game.getMoneySystem(), mGameService.isTradingAllowed(game), game.getWeakCoinValue(),
					game.getPausedRemainingSeconds() != null, game.computeCurrentDU(),
					game.getWeakCardValueInDU(), game.getRevolutionCount(), game.getTurnNumber(),
					mGameService.hasUsedPileExchangeThisTurn(id, player.getId())));
		});

		// Inventaire de cartes d'un joueur, par SON PROPRE jeton (voir "Mes
		// cartes", mockup de référence du 28/08/2026) - même principe
		// d'authentification que la route by-token ci-dessus. Renvoie un objet
		// {cardTypeId: quantité} - voir GameService.computePlayerCardInventory
		// pour la limite assumée (dérivé des transactions smartphone
		// seulement, rien avant leur mise en usage).
		pApp.get("/api/games/{id}/players/by-token/{token}/card-inventory", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(mGameService.computePlayerCardInventory(id, player.getId()));
		});

		// Historique personnel des transactions d'un joueur (voir "Historique",
		// même mockup) - distinct de GET /transactions (réservée à l'animateur,
		// protégée par le PIN) : un joueur sur son téléphone ne le connaît pas.
		pApp.get("/api/games/{id}/players/by-token/{token}/transactions", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(mGameService.listPlayerTransactions(id, player.getId()).stream()
					.map(Dtos.TransactionDto::from).toList());
		});

		// Historique des carrés d'UN joueur - voir "Historique" côté espace
		// joueur, remonté par l'utilisateur (31/08/2026) : "enregistrées dans
		// l'historique du tour, dans le smartphone du joueur". Même principe
		// d'exemption que la route transactions ci-dessus.
		pApp.get("/api/games/{id}/players/by-token/{token}/squares", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(mGameService.listPlayerSquares(id, player.getId()).stream()
					.map(Dtos.CardSquareEventDto::from).toList());
		});

		// Historique des échanges avec la pioche d'UN joueur - voir
		// "Historique" côté espace joueur (18/10/2026). Même principe
		// d'exemption que les routes transactions/squares ci-dessus.
		pApp.get("/api/games/{id}/players/by-token/{token}/pile-exchanges", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(mGameService.listPlayerPileExchanges(id, player.getId()).stream()
					.map(Dtos.PileExchangeEventDto::from).toList());
		});

		// Classement des joueurs actifs d'une partie (voir "Classement de la
		// partie", même mockup) - voir GameService.computeLeaderboard pour la
		// formule et sa portée assumée.
		pApp.get("/api/games/{id}/leaderboard", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			ctx.json(mGameService.computeLeaderboard(id));
		});

		// ============ Étape 3, monnaie dette : demandes de crédit smartphone ============
		// (voir CreditRequestService pour le raisonnement complet)

		// Création d'une demande - initiée par un JOUEUR depuis son téléphone,
		// authentifié par SON jeton (même principe que la vente de carte).
		pApp.post("/api/games/{id}/credit-requests", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final Dtos.CreateCreditRequestRequest req = ctx.bodyAsClass(Dtos.CreateCreditRequestRequest.class);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream().filter(p -> p.getId().equals(req.playerId()))
					.findFirst().orElse(null);
			if (player == null)
			{
				ctx.status(404);
				return;
			}
			if (mAppSettings.isProtectionEnabled() && ((player.getAccessToken() == null)
					|| !player.getAccessToken().equals(req.playerAccessToken())))
				throw new ForbiddenResponse("Jeton de joueur requis ou incorrect."); //$NON-NLS-1$
			if (req.requestedPrincipal() <= 0)
				throw new BadRequestResponse("Le montant demandé doit être positif."); //$NON-NLS-1$
			// Règle remontée par l'utilisateur (20/10/2026, PDF "Retours - 20261020",
			// point 2) : "lorsqu'un joueur a une dette (= il n'a pas remboursé
			// l'intégralité de son crédit avec les intérêts), il ne peut pas
			// contracter de nouveau crédit depuis son smartphone. S'il veut faire
			// un crédit supplémentaire, il doit obligatoirement aller le demander à
			// l'animateur." Vérifiée ICI (jamais seulement côté client, qui n'est
			// qu'un raccourci UX - voir player-view.js) : le seul chemin qui
			// contourne cette règle reste la demande MANUELLE directement par
			// l'animateur (bouton "+" sur la ligne du joueur / étape "Nouveaux
			// crédits" de l'assistant), jamais cette route-ci, réservée à
			// l'initiative du JOUEUR. curDebt > 0 : même condition que
			// GameService.isTradingAllowed/computeIndebtedPlayers côté app.js - un
			// crédit payé seulement en intérêt (INTEREST_ONLY) laisse curDebt
			// inchangé, donc toujours bloquant, cohérent avec "l'intégralité de son
			// crédit AVEC les intérêts".
			if (player.getCurDebt() > 0)
				throw new BadRequestResponse( //$NON-NLS-1$
						"Vous avez déjà une dette en cours : demandez un crédit supplémentaire directement à l'animateur."); //$NON-NLS-1$
			// BUG TROUVÉ ET CORRIGÉ (audit indépendant du 20/10/2026, reproduit en
			// HTTP réel - deux POST simultanés pour un même joueur sans dette en
			// cours) : le contrôle ci-dessus (curDebt > 0) ne bloque qu'une
			// redemande APRÈS qu'un crédit a été APPROUVÉ - rien n'empêchait
			// jusqu'ici un même joueur de déposer PLUSIEURS demandes "pending"
			// simultanées (double-tap sur "Demander un crédit", qui n'a aucun
			// verrou "déjà en cours" côté client - voir submitCreditRequest()
			// dans player-view.js), chacune visible et approuvable séparément au
			// tableau de bord animateur - un animateur approuvant les deux sans
			// s'en rendre compte accordait un crédit DOUBLE. Voir
			// CreditRequestService.createIfNoPending pour le détail complet du
			// correctif (réservation atomique par joueur, jamais par demande).
			final Integer requestId = mCreditRequestService.createIfNoPending(id, player.getId(), player.getName(),
					req.requestedPrincipal());
			if (requestId == null)
				throw new BadRequestResponse( //$NON-NLS-1$
						"Vous avez déjà une demande de crédit en attente : patientez le temps que l'animateur la traite."); //$NON-NLS-1$
			// Notifie le tableau de bord animateur en direct (même canal que les
			// événements/transactions) - inutile d'attendre un rafraîchissement
			// périodique pour voir apparaître une demande.
			broadcast(id, "creditRequest", //$NON-NLS-1$
					Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId)));
			ctx.status(201).json(Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId)));
		});

		// Liste des demandes en attente - écran animateur, protégée par le PIN normalement.
		pApp.get("/api/games/{id}/credit-requests", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			ctx.json(mCreditRequestService.listPending(id).stream().map(Dtos.CreditRequestDto::from).toList());
		});

		// Approbation - réutilise EXACTEMENT le mécanisme de crédit déjà
		// existant (recordEvent, type "N"/NEW_CREDIT) : cette route n'ajoute
		// qu'une couche de demande/notification par-dessus, aucun nouveau
		// chemin d'écriture dans le moteur.
		//
		// BUG TROUVÉ ET CORRIGÉ (11/10/2026, seconde relecture indépendante du
		// commit 220b6c2, confirmé par un vrai test de concurrence HTTP - voir
		// le commentaire détaillé de CreditRequestService.tryClaim) : la
		// vérification "pending" ci-dessous se faisait via un simple get() PUIS
		// recordEvent() PUIS markResolved(), sans aucun verrou entre les trois -
		// deux requêtes POST .../approve quasi simultanées pour la MÊME demande
		// passaient toutes les deux le contrôle et accordaient CHACUNE un
		// crédit, donc deux fois le montant pour une seule demande (mesuré :
		// +20 au lieu de +10 en conditions réelles). Même famille de bug que
		// celui déjà trouvé et corrigé le 27/09/2026 pour les échanges troc par
		// QR code (voir CLAUDE.md, GameService.withGameLock) - mais
		// withGameLock, lui, protège l'état DE LA PARTIE pendant recordEvent,
		// jamais l'état séparé, en mémoire, de CreditRequestService. Corrigé en
		// réservant atomiquement la demande via tryClaim() AVANT tout appel à
		// recordEvent : seul l'appelant qui gagne la course continue, l'autre
		// est rejeté immédiatement (400) sans jamais toucher au moteur.
		pApp.post("/api/games/{id}/credit-requests/{requestId}/approve", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int requestId = Integer.parseInt(ctx.pathParam("requestId")); //$NON-NLS-1$
			final CreditRequestService.Request request = mCreditRequestService.get(requestId);
			if ((request == null) || (request.gameId() != id))
			{
				throw new BadRequestResponse("Cette demande n'existe plus ou a déjà été traitée."); //$NON-NLS-1$
			}
			if (!mCreditRequestService.tryClaim(requestId))
			{
				throw new BadRequestResponse("Cette demande n'existe plus ou a déjà été traitée."); //$NON-NLS-1$
			}
			final Dtos.ApproveCreditRequestRequest req = ctx.bodyAsClass(Dtos.ApproveCreditRequestRequest.class);
			try
			{
				// BUG TROUVÉ ET CORRIGÉ (15/10/2026, voir le commentaire détaillé sur
				// le même correctif dans POST .../events plus bas) : cette route
				// appelle mGameService.recordEvent() DIRECTEMENT - jamais via POST
				// .../events - donc jamais couverte par le correctif du 14/10/2026
				// (qui ne touchait que l'AUTRE route). Un crédit DEMANDÉ PAR LE
				// JOUEUR (bouton "Demander un crédit", visible même avant que la
				// partie n'ait jamais démarré, voir btnOpenCreditRequest/isDebtGame()
				// dans player-view.js) puis approuvé ICI par l'animateur AVANT que
				// "Démarrer la partie" n'ait jamais été cliqué restait donc
				// définitivement invisible sur le smartphone du joueur (jetonWeak
				// jamais crédité, même après le démarrage ultérieur de la partie) -
				// reproduit en HTTP réel. Même correctif : performSmartphoneMiseEnPlaceIfNeeded()
				// (idempotente) appelée ICI avant recordEvent().
				performSmartphoneMiseEnPlaceIfNeeded(id);
				mGameService.recordEvent(id, "N", request.playerId(), req.principal(), req.interest(), 0, 0, 0, //$NON-NLS-1$
						null, 0, 0, 0, 0, 0, 0, 0, 0);
			}
			catch (final PlayerNotFoundException e)
			{
				// Réservée mais jamais réellement accordée (le crédit n'a pas été
				// enregistré) - revient à "pending" pour que l'animateur puisse
				// réessayer, plutôt que de rester bloquée sur un statut
				// intermédiaire que l'écran ne sait pas afficher.
				mCreditRequestService.revertToPending(requestId);
				throw new BadRequestResponse(e.getMessage());
			}
			mCreditRequestService.markResolved(requestId, true);
			broadcast(id, "creditRequest", Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId))); //$NON-NLS-1$
			ctx.status(200).json(Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId)));
		});

		// Refus - la demande passe simplement à "declined", rien d'autre à faire.
		// Même garde tryClaim()/revertToPending() qu'approve() ci-dessus (voir
		// son commentaire) : deux refus/approbations concurrents pour la même
		// demande ne doivent jamais tous les deux "gagner".
		pApp.post("/api/games/{id}/credit-requests/{requestId}/decline", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int requestId = Integer.parseInt(ctx.pathParam("requestId")); //$NON-NLS-1$
			final CreditRequestService.Request request = mCreditRequestService.get(requestId);
			if ((request == null) || (request.gameId() != id))
			{
				throw new BadRequestResponse("Cette demande n'existe plus ou a déjà été traitée."); //$NON-NLS-1$
			}
			if (!mCreditRequestService.tryClaim(requestId))
			{
				throw new BadRequestResponse("Cette demande n'existe plus ou a déjà été traitée."); //$NON-NLS-1$
			}
			mCreditRequestService.markResolved(requestId, false);
			broadcast(id, "creditRequest", Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId))); //$NON-NLS-1$
			ctx.status(200).json(Dtos.CreditRequestDto.from(mCreditRequestService.get(requestId)));
		});

		// Dernière demande d'UN joueur (n'importe quel statut) - pour que son
		// téléphone affiche l'état ("en attente"/"acceptée"/"refusée").
		pApp.get("/api/games/{id}/players/by-token/{token}/credit-requests", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String token = ctx.pathParam("token"); //$NON-NLS-1$
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream()
					.filter(p -> (p.getAccessToken() != null) && p.getAccessToken().equals(token)).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404).json(java.util.Map.of("error", "Jeton inconnu.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final CreditRequestService.Request request = mCreditRequestService.findLatestForPlayer(id, player.getId());
			if (request == null)
			{
				// Corrigé le 14/10/2026 (remonté par l'utilisateur, PDF "Retours -
				// 20261014", log console à l'appui) : un 404 ici signifiait
				// auparavant "aucune demande encore faite par ce joueur", un état
				// NORMAL et même le plus fréquent (tout joueur qui n'a jamais
				// demandé de crédit) - jamais une vraie erreur. Or le
				// correcteur-réseau global côté client (pushDebugLog(), voir
				// CLAUDE.md "Système de journalisation") journalise AUTOMATIQUEMENT
				// toute réponse HTTP non-OK comme "Requête échouée", quel que soit
				// le code - ce 404 déclenchait donc une fausse alerte d'erreur
				// (badge 🐞) à chaque tout premier affichage de cet écran pour
				// CHAQUE joueur, sans qu'il se soit rien passé d'anormal. Corrigé
				// en renvoyant 200 avec un corps JSON `null` plutôt qu'un 404 -
				// voir renderCreditRequest() côté player-view.js, qui distingue
				// désormais explicitement "aucune demande" (corps null) d'une
				// vraie erreur réseau. 404 reste utilisé juste au-dessus pour une
				// partie/un jeton réellement inconnu - ça, c'est une vraie erreur.
				//
				// ctx.json(null) lève une NullPointerException (Javalin refuse
				// explicitement un argument null, vérifié en conditions réelles -
				// 500 au lieu du 200 attendu) - ctx.result() avec le littéral
				// JSON "null" écrit directement, même type de contenu, contourne
				// cette limite sans y être soumis.
				ctx.status(200).contentType("application/json").result("null"); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			ctx.json(Dtos.CreditRequestDto.from(request));
		});

		// Suppression totale d'un joueur (et de ses événements associés), avec recalcul
		// intégral de l'état de la partie. Diffusé avec le détail complet de la partie,
		// puisque la suppression peut affecter la masse monétaire et d'autres joueurs.
		pApp.delete("/api/games/{id}/players/{playerId}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int playerId = Integer.parseInt(ctx.pathParam("playerId")); //$NON-NLS-1$
			mGameService.deletePlayer(id, playerId);
			final Game updated = mGameService.getGame(id);
			broadcast(id, "game_recomputed", stripPin(GameDetailDto.from(updated))); //$NON-NLS-1$
			ctx.status(204);
		});

		// Renommage d'un joueur (icône crayon de la liste des joueurs) : le nouveau nom
		// est répercuté partout puisque toutes les vues lisent directement le nom stocké
		// côté serveur (pas de copie locale à synchroniser côté client).
		pApp.put("/api/games/{id}/players/{playerId}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int playerId = Integer.parseInt(ctx.pathParam("playerId")); //$NON-NLS-1$
			final AddPlayerRequest req = ctx.bodyAsClass(AddPlayerRequest.class);
			try
			{
				mGameService.renamePlayer(id, playerId, req.name());
				final Game updated = mGameService.getGame(id);
				broadcast(id, "game_recomputed", stripPin(GameDetailDto.from(updated))); //$NON-NLS-1$
				ctx.status(200).json(GameDetailDto.from(updated));
			}
			catch (final GameService.DuplicatePlayerNameException e)
			{
				ctx.status(409).json(java.util.Map.of("error", //$NON-NLS-1$
						"Ce prénom est déjà pris dans cette partie, choisissez-en un autre.")); //$NON-NLS-1$
			}
		});

		// Auto-inscription depuis le smartphone du joueur (étape 3, Phase B) : équivalent
		// de la route ci-dessus, mais avec les infos saisies par le joueur lui-même
		// (âge déclaré, couleur, avatar) et une vérification de nom dupliqué - deux
		// téléphones pourraient saisir le même prénom sans le savoir, contrairement à
		// l'animateur qui voit déjà la liste des joueurs à l'écran.
		pApp.post("/api/games/{id}/join", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final JoinRequest req = ctx.bodyAsClass(JoinRequest.class);
			if (req.name() == null || req.name().isBlank())
			{
				ctx.status(400).json(java.util.Map.of("error", "Le prénom est obligatoire.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			try
			{
				final Player player = mGameService.joinAsPlayer(id, req.name().trim(), req.declaredAge(),
						req.favoriteColor(), req.avatarConfigJson());
				final PlayerDto dto = PlayerDto.from(player, 0);
				broadcast(id, "player_added", dto); //$NON-NLS-1$
				ctx.status(201).json(dto);
			}
			catch (final GameService.DuplicatePlayerNameException e)
			{
				ctx.status(409).json(java.util.Map.of("error", //$NON-NLS-1$
						"Ce prénom est déjà pris dans cette partie, choisissez-en un autre.")); //$NON-NLS-1$
			}
		});

		// --- Evenements (credit, remboursement, mort, nouveau tour, etc.) ---

		// Enregistrement d'un événement de jeu : c'est LA route la plus utilisée pendant une partie
		// (chaque action de l'animateur/banquier). req.type() attend le code à une lettre défini
		// dans EventTypeConverter (ex: "J" pour JOIN, "C" pour NEW_CREDIT...).
		pApp.post("/api/games/{id}/events", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final RecordEventRequest req = ctx.bodyAsClass(RecordEventRequest.class);
			// BUG TROUVÉ ET CORRIGÉ (15/10/2026, seconde relecture indépendante du
			// correctif du 14/10/2026 ci-dessus, campagne de test réelle HTTP) : le
			// correctif du 14/10/2026 avançait la mise en place à POST
			// /api/games/{id}/start - mais CETTE route (POST .../events) n'est en
			// réalité JAMAIS appelée APRÈS lui en pratique : "Démarrer la partie"
			// côté animateur (voir btnStartGame.onclick dans app.js) n'appelle PAS
			// /start, il enregistre directement un événement TOUR ICI - et c'était
			// déjà vrai AVANT ce correctif. L'appel à performSmartphoneMiseEnPlaceIfNeeded()
			// se faisait donc toujours APRÈS mGameService.recordEvent(...) ci-dessous
			// (et seulement pour le type "T") - beaucoup trop tard pour un crédit
			// (type "N") enregistré ALORS QUE LA PARTIE N'A JAMAIS ENCORE ÉTÉ
			// DÉMARRÉE (aucun événement TOUR jamais enregistré) : Event.applyEvent(),
			// cas NEW_CREDIT, vérifie isSmartphoneTrackedGame(game) - FAUX à ce
			// moment précis puisqu'AUCUN joueur n'a encore startingCardsJson - le
			// principal est donc ajouté à curDebt (dette) mais JAMAIS à jetonWeak
			// (solde smartphone), et cette perte est DÉFINITIVE : la mise en place
			// qui suit (déclenchée par le "T" du "Démarrer la partie" venant APRÈS)
			// ne rejoue jamais les événements déjà appliqués. Reproduit en HTTP réel
			// (partie dette+smartphone, crédit demandé+approuvé AVANT tout "Démarrer
			// la partie" : curDebt=3 mais jetonWeak=0 et tradeBalance=0, y compris
			// APRÈS avoir démarré la partie ensuite). Corrigé en appelant cette
			// méthode (entièrement idempotente, sans effet si déjà faite) ICI, AVANT
			// mGameService.recordEvent() - pour TOUT type d'événement, pas seulement
			// "T" : garantit que la mise en place a déjà eu lieu avant que le PREMIER
			// événement quel qu'il soit (crédit direct inclus) ne soit appliqué,
			// quel que soit l'ordre réel des clics de l'animateur. Voir aussi
			// POST .../credit-requests/{requestId}/approve plus haut, qui appelle
			// mGameService.recordEvent() directement sans jamais passer par cette
			// route - même correctif appliqué là-bas séparément.
			performSmartphoneMiseEnPlaceIfNeeded(id);
			// BUG TROUVÉ ET CORRIGÉ (25/10/2026, audit indépendant de la campagne de
			// validation du PDF "Retours - 20261024", commit c71a74c) : enregistrer
			// l'événement C/B/P puis résoudre la saisie de cartes réelle par DEUX
			// appels séparés (chacun reprenant son propre verrou de partie) laissait
			// une fenêtre entre les deux où Player.prisonUntilTurn est déjà posé mais
			// où les cartes du joueur n'ont pas encore été retirées - un achat de ce
			// vendeur (offre créée AVANT sa mise en prison, jamais revérifiée côté
			// VENDEUR à la rédemption, voir isPlayerInPrison plus bas dans ce
			// fichier) pouvait alors passer. Voir
			// GameService.recordEventAndResolveCannotPaySeizure, sa Javadoc, pour le
			// détail complet - fusionne désormais les deux opérations sous UNE
			// SEULE acquisition du verrou.
			final Event event = mGameService.recordEventAndResolveCannotPaySeizure(id, req.type(), req.playerId(),
					req.principal(), req.interest(), req.weakCards(), req.mediumCards(), req.strongCards(),
					req.counterpartyPlayerId(), req.goodsFromPlayer(), req.goodsFromCounterparty(),
					req.weakCoins(), req.mediumCoins(), req.strongCoins(),
					req.weakGoodsFromCounterparty(), req.mediumGoodsFromCounterparty(), req.strongGoodsFromCounterparty());
			broadcast(id, "event", EventDto.from(event)); //$NON-NLS-1$
			// Animation "Mort du joueur" (26/09/2026, demande utilisateur : "à
			// l'entre deux tours, lorsque les morts sont annoncés... les
			// smartphones des joueurs déclenchent une animation") : uniquement
			// une VRAIE mort de vieillesse (jamais QUIT, un abandon volontaire
			// n'est pas "une mort"), et uniquement pour un joueur RÉELLEMENT
			// suivi par smartphone (Player.startingCardsJson != null, même
			// distinguo qu'ailleurs dans ce fichier) - le mode classique n'a
			// aucun écran joueur à animer. Agnostique du système monétaire
			// (dette/libre/troc) PAR CONSTRUCTION : ne dépend que du type
			// d'événement et du suivi smartphone du joueur, jamais d'un test
			// sur Game.getMoneySystem() - réutilisable d'emblée partout, comme
			// demandé ("pourra être réutilisée dans les parties en monnaie
			// dette avec smartphone et... en troc avec smartphone").
			if ((event.getEvt() == Event.EventType.DEATH) && (event.getPlayer() != null)
					&& (event.getPlayer().getStartingCardsJson() != null))
				broadcast(id, "death", //$NON-NLS-1$
						new Dtos.PlayerDeathAnimationDto(event.getPlayer().getId(), event.getPlayer().getName()));
			// Animation "Prison !" (11/10/2026, demande utilisateur, dette+
			// smartphone uniquement) : déclenchée au même instant que
			// Player.prisonUntilTurn est posé (voir Event.applyEvent, cas
			// PRISON) - c'est-à-dire ICI, à l'entre-deux-tours, pas au
			// prochain TURN. Voir Dtos.PlayerPrisonAnimationDto pour le
			// raisonnement complet.
			if ((event.getEvt() == Event.EventType.PRISON) && (event.getPlayer() != null)
					&& (event.getPlayer().getStartingCardsJson() != null))
				broadcast(id, "prison", //$NON-NLS-1$
						new Dtos.PlayerPrisonAnimationDto(event.getPlayer().getId(), event.getPlayer().getName()));
			ctx.status(201).json(EventDto.from(event));
		});

		// --- Transactions individuelles (étape 3, mode smartphone) ---

		// Enregistrement d'un échange carte-contre-jetons entre deux joueurs -
		// voir Transaction.java (geco-engine) et GameService.recordTransaction
		// pour le raisonnement complet. Contrairement à /events (déclenchée par
		// l'animateur, protégée par le PIN de partie), cette route est
		// exemptée du PIN (voir checkGamePin plus haut) : c'est un JOUEUR qui
		// l'appelle depuis son propre smartphone, authentifié par SON jeton
		// individuel plutôt que par le PIN de l'animateur.
		pApp.post("/api/games/{id}/transactions", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final Dtos.RecordTransactionRequest req = ctx.bodyAsClass(Dtos.RecordTransactionRequest.class);
			// Vérification du jeton de l'acheteur, uniquement quand la protection
			// par code est activée (même logique que le PIN de partie ci-dessus :
			// désactivée par défaut, n'affecte aucune installation existante tant
			// que l'animateur ne l'active pas explicitement).
			if (mAppSettings.isProtectionEnabled())
			{
				final Game game = mGameService.getGame(id);
				if (game == null)
				{
					ctx.status(404);
					return;
				}
				final boolean tokenMatches = game.getPlayers().stream()
						.anyMatch(p -> p.getId().equals(req.buyerPlayerId()) && (p.getAccessToken() != null)
								&& p.getAccessToken().equals(req.buyerAccessToken()));
				if (!tokenMatches)
					throw new ForbiddenResponse("Jeton d'acheteur requis ou incorrect."); //$NON-NLS-1$
			}
			try
			{
				final Transaction transaction = mGameService.recordTransaction(id, req.sellerPlayerId(),
						req.buyerPlayerId(), req.cardTypeId(), req.cardLevel(), req.weakCoins(), req.mediumCoins(),
						req.strongCoins(), req.buyerWeakGoods(), req.buyerMediumGoods(), req.buyerStrongGoods(),
						req.nonce(), req.expiresAt());
				broadcast(id, "transaction", Dtos.TransactionDto.from(transaction)); //$NON-NLS-1$
				ctx.status(201).json(Dtos.TransactionDto.from(transaction));
			}
			catch (final IllegalArgumentException | PlayerNotFoundException e)
			{
				throw new BadRequestResponse(e.getMessage());
			}
		});

		// Historique des transactions d'une partie - route d'administration
		// (protégée par le PIN comme les autres lectures détaillées d'une
		// partie), utile pour un futur écran de statistiques/historique
		// (StatsService.computeWealthOverTime notamment) - pas encore construit.
		pApp.get("/api/games/{id}/transactions", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			ctx.json(mGameService.listTransactions(id).stream().map(Dtos.TransactionDto::from).toList());
		});

		// Historique COMPLET des carrés d'une partie - écran animateur,
		// protégée par le PIN normalement (voir GameService.listGameSquares).
		// Remonté par l'utilisateur (31/08/2026) : "seront transmises à
		// l'application de l'animateur lors de l'entre-deux tour".
		pApp.get("/api/games/{id}/squares", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			ctx.json(mGameService.listGameSquares(id).stream().map(Dtos.CardSquareEventDto::from).toList());
		});

		// Historique COMPLET des échanges avec la pioche d'une partie - écran
		// animateur (18/10/2026, "échange avec la pioche"), même principe que
		// /squares ci-dessus.
		pApp.get("/api/games/{id}/pile-exchanges", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			ctx.json(mGameService.listGamePileExchanges(id).stream().map(Dtos.PileExchangeEventDto::from).toList());
		});

		// --- Offres de vente à courte durée de vie (scan caméra ET saisie
		// manuelle, voir TradeOfferService) : le vendeur en crée une, le QR
		// n'encode que son code, l'acheteur la résout (par scan ou en tapant
		// le code) puis la consomme (usage unique, ~90s de validité).

		pApp.post("/api/games/{id}/trade-offers", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final Dtos.CreateTradeOfferRequest req = ctx.bodyAsClass(Dtos.CreateTradeOfferRequest.class);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player seller = game.getPlayers().stream().filter(p -> p.getId().equals(req.sellerPlayerId()))
					.findFirst().orElse(null);
			if (seller == null)
			{
				ctx.status(404);
				return;
			}
			if (mAppSettings.isProtectionEnabled() && ((seller.getAccessToken() == null)
					|| !seller.getAccessToken().equals(req.sellerAccessToken())))
				throw new ForbiddenResponse("Jeton de vendeur requis ou incorrect."); //$NON-NLS-1$
			// Remonté par l'utilisateur (31/08/2026) : les échanges smartphone
			// doivent être bloqués pendant que le compte à rebours de tour est
			// arrêté (voir GameService.isTradingAllowed).
			if (!mGameService.isTradingAllowed(game))
				throw new BadRequestResponse("Les échanges sont actuellement en pause."); //$NON-NLS-1$
			// Vérification serveur de la prison (20/10/2026, demande explicite de
			// l'utilisateur - voir GameService.isPlayerInPrison pour le détail
			// complet) : un joueur en prison ne peut pas même CRÉER une offre de
			// vente.
			if (mGameService.isPlayerInPrison(seller, game))
				throw new BadRequestResponse("Ce joueur est en prison et ne peut pas échanger ce tour-ci."); //$NON-NLS-1$
			final String code = mTradeOfferService.create(id, req.sellerPlayerId(), seller.getName(),
					req.cardTypeId(), req.cardLevel(), req.cardName(), req.weakCoins(), req.mediumCoins(),
					req.strongCoins(), req.weakGoodsWanted(), req.mediumGoodsWanted(), req.strongGoodsWanted(),
					TRADE_OFFER_TTL_MS);
			ctx.status(201).json(Dtos.TradeOfferDto.from(code, mTradeOfferService.peek(code)));
		});

		// Résolution d'un code (par scan ou saisie manuelle) SANS le consommer -
		// permet d'afficher l'écran de confirmation avant paiement.
		pApp.get("/api/games/{id}/trade-offers/{code}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			// Même surface de devinette de code que la rédemption juste en
			// dessous (voir son commentaire) - même limite.
			if (!allowRequest(ctx, "redeem", 30, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final TradeOfferService.Offer offer = mTradeOfferService.peek(ctx.pathParam("code")); //$NON-NLS-1$
			if ((offer == null) || (offer.gameId() != id))
			{
				ctx.status(404);
				return;
			}
			ctx.json(Dtos.TradeOfferDto.from(ctx.pathParam("code"), offer)); //$NON-NLS-1$
		});

		pApp.post("/api/games/{id}/trade-offers/{code}/redeem", ctx -> { //$NON-NLS-1$
			final long diagStart = System.currentTimeMillis();
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String code = ctx.pathParam("code"); //$NON-NLS-1$
			System.out.println("[DIAG achat] requête reçue : partie=" + id + " code=" + code); //$NON-NLS-1$ //$NON-NLS-2$
			// Remonté par un utilisateur (02/09/2026) : limite les tentatives de
			// rédemption à 30 par minute par adresse IP - un code à 6
			// caractères (32^6 combinaisons) reste théoriquement soumis à une
			// force brute automatisée sur sa fenêtre de validité de 90
			// secondes sans un tel frein, même si peu probable en un seul essai.
			if (!allowRequest(ctx, "redeem", 30, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Dtos.RedeemTradeOfferRequest req = ctx.bodyAsClass(Dtos.RedeemTradeOfferRequest.class);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			if (mAppSettings.isProtectionEnabled())
			{
				final boolean tokenMatches = game.getPlayers().stream()
						.anyMatch(p -> p.getId().equals(req.buyerPlayerId()) && (p.getAccessToken() != null)
								&& p.getAccessToken().equals(req.buyerAccessToken()));
				if (!tokenMatches)
					throw new ForbiddenResponse("Jeton d'acheteur requis ou incorrect."); //$NON-NLS-1$
			}
			// Remonté par l'utilisateur (31/08/2026) : les échanges smartphone
			// doivent être bloqués pendant que le compte à rebours de tour est
			// arrêté (voir GameService.isTradingAllowed) - vérifié ICI, avant de
			// consommer l'offre (même principe que la vérification de solde
			// juste en dessous : ne jamais gâcher un QR pour une raison qui
			// aurait pu être détectée sans y toucher).
			if (!mGameService.isTradingAllowed(game))
				throw new BadRequestResponse("Les échanges sont actuellement en pause."); //$NON-NLS-1$
			// Vérification serveur de la prison (20/10/2026, demande explicite de
			// l'utilisateur - voir GameService.isPlayerInPrison) : un acheteur en
			// prison ne peut pas valider d'achat, vérifié ICI aussi AVANT de
			// consommer l'offre, même principe que isTradingAllowed juste
			// au-dessus.
			final Player buyerForPrisonCheck = game.getPlayers().stream()
					.filter(p -> p.getId().equals(req.buyerPlayerId())).findFirst().orElse(null);
			if ((buyerForPrisonCheck != null) && mGameService.isPlayerInPrison(buyerForPrisonCheck, game))
				throw new BadRequestResponse("Ce joueur est en prison et ne peut pas échanger ce tour-ci."); //$NON-NLS-1$
			// redeem() retire l'offre de façon atomique : un second appel avec le
			// même code (rejeu, double-clic, deux acheteurs qui scannent le même
			// QR...) échoue toujours, c'est la protection anti-rejeu principale
			// (voir TradeOfferService) - le nonce vérifié dans recordTransaction
			// ci-dessous n'est qu'une seconde protection, redondante par design.
			// Remonté par l'utilisateur (31/08/2026) : "au scan, on vérifie que
			// l'acheteur ait le montant en jetons et si c'est bon, la
			// transaction est faite automatiquement" - le solde est donc
			// vérifié AVANT de consommer l'offre (peek(), pas redeem()) :
			// sinon, un acheteur à solde insuffisant "gâcherait" le QR du
			// vendeur pour rien (l'offre aurait déjà été retirée avant l'échec).
			final TradeOfferService.Offer preview = mTradeOfferService.peek(code);
			if ((preview == null) || (preview.gameId() != id))
			{
				throw new BadRequestResponse("Ce code est invalide, déjà utilisé, ou a expiré."); //$NON-NLS-1$
			}
			final int previewPrice = preview.weakCoins() + (2 * preview.mediumCoins()) + (4 * preview.strongCoins());
			if (previewPrice > 0)
			{
				if (game.getMoneySystem() == Game.MONEY_LIBRE)
				{
					// Remonté par l'utilisateur (08/09/2026) : vérifie ICI, AVANT de
					// consommer le QR, que l'achat pourrait vraiment aboutir - pas
					// seulement que le solde GLOBAL suffit (insuffisant depuis
					// l'introduction du rendu de monnaie, voir
					// GameService.findPaymentWithChange) : un acheteur avec assez en
					// valeur mais sans combinaison de jetons possible (et un vendeur
					// sans de quoi rendre la monnaie) ne doit jamais gâcher le QR
					// pour un achat voué à l'échec de toute façon. Deux messages
					// DISTINCTS, comme le reste de l'application (voir
					// player-view.js, confirmPurchase) : solde insuffisant en
					// VALEUR (première vérification, déjà en place), ou solde
					// suffisant mais rendu de monnaie impossible (nouvelle
					// vérification, mGameService.canAffordLibrePurchase).
					final int buyerBalance = mGameService.computeTradeBalance(id, req.buyerPlayerId());
					if (buyerBalance < previewPrice)
						throw new BadRequestResponse("Solde insuffisant pour cet achat."); //$NON-NLS-1$
					if (!mGameService.canAffordLibrePurchase(id, req.buyerPlayerId(), preview.sellerPlayerId(),
							preview.cardTypeId(), preview.cardLevel()))
						throw new BadRequestResponse("Impossible de rendre la monnaie pour cet achat."); //$NON-NLS-1$
				}
				else
				{
					final int buyerBalance = mGameService.computeTradeBalance(id, req.buyerPlayerId());
					if (buyerBalance < previewPrice)
						throw new BadRequestResponse("Solde insuffisant pour cet achat."); //$NON-NLS-1$
				}
			}
			// À ce stade, la transaction devrait réussir - on consomme l'offre
			// (atomique, voir le commentaire ci-dessous) seulement maintenant.
			System.out.println("[DIAG achat] pré-contrôles passés (" + (System.currentTimeMillis() - diagStart) //$NON-NLS-1$
					+ "ms écoulées) - consommation du QR."); //$NON-NLS-1$
			final TradeOfferService.Offer offer = mTradeOfferService.redeem(code);
			if ((offer == null) || (offer.gameId() != id))
			{
				throw new BadRequestResponse("Ce code est invalide, déjà utilisé, ou a expiré."); //$NON-NLS-1$
			}
			if (offer.sellerPlayerId() == req.buyerPlayerId())
				throw new BadRequestResponse("Le vendeur et l'acheteur ne peuvent pas être le même joueur."); //$NON-NLS-1$
			try
			{
				System.out.println("[DIAG achat] appel de recordTransaction (" + (System.currentTimeMillis() - diagStart) //$NON-NLS-1$
						+ "ms écoulées)"); //$NON-NLS-1$
				final Transaction transaction = mGameService.recordTransaction(id, offer.sellerPlayerId(),
						req.buyerPlayerId(), offer.cardTypeId(), offer.cardLevel(), offer.weakCoins(),
						offer.mediumCoins(), offer.strongCoins(), offer.weakGoodsWanted(), offer.mediumGoodsWanted(),
						offer.strongGoodsWanted(), code, offer.expiresAtEpochMs());
				System.out.println("[DIAG achat] transaction enregistrée avec succès (" //$NON-NLS-1$
						+ (System.currentTimeMillis() - diagStart) + "ms écoulées)"); //$NON-NLS-1$
				broadcast(id, "transaction", Dtos.TransactionDto.from(transaction)); //$NON-NLS-1$
				// Encaissement automatique des carrés (voir checkAndCashInSquares) -
				// ICI plutôt que dans GameService (remonté par l'utilisateur,
				// 31/08/2026) : une VRAIE animation doit se déclencher sur le
				// téléphone du joueur concerné, ce qui nécessite de diffuser
				// l'événement (voir broadcast(), accessible seulement ici).
				// BUG TROUVÉ ET CORRIGÉ (18/09/2026, en auditant le code avant de
				// démarrer le troc+smartphone) : ce gate était resté "monnaie libre
				// uniquement" alors que la dette+smartphone (ba1e8d8) partage
				// pourtant EXACTEMENT la même pioche/mécanique de carré depuis son
				// introduction - un carré en dette+smartphone n'était donc jamais
				// automatiquement encaissé après un achat (silencieux : aucune des
				// 3 parties de test jouées à l'époque n'avait déclenché de carré par
				// hasard, voir le commit ba1e8d8). checkAndCashInSquares lui-même
				// est déjà agnostique du système monétaire (seul
				// Game.smartphoneCardPileJson compte) - le bon test ici est donc "ce
				// joueur a-t-il une VRAIE pioche partagée", pas une liste figée de
				// systèmes monétaires qu'il faudrait mettre à jour à chaque nouveau
				// système qui la rejoint (dette hier, troc aujourd'hui).
				if (game.getSmartphoneCardPileJson() != null)
				{
					for (final CardSquareEvent square : mGameService.checkAndCashInSquares(id, offer.sellerPlayerId()))
						broadcast(id, "square", Dtos.CardSquareEventDto.from(square)); //$NON-NLS-1$
					for (final CardSquareEvent square : mGameService.checkAndCashInSquares(id, req.buyerPlayerId()))
						broadcast(id, "square", Dtos.CardSquareEventDto.from(square)); //$NON-NLS-1$
				}
				ctx.status(201).json(Dtos.TransactionDto.from(transaction));
			}
			catch (final IllegalArgumentException | PlayerNotFoundException e)
			{
				System.out.println("[DIAG achat] exception attrapée : " + e.getClass().getSimpleName() + " - " //$NON-NLS-1$ //$NON-NLS-2$
						+ e.getMessage());
				throw new BadRequestResponse(e.getMessage());
			}
		});

		// Étape 3, troc + SMARTPHONE (18/09/2026) : redemption d'une offre en
		// échange DIRECT carte-contre-carte, jamais contre des jetons (voir
		// /trade-offers/{code}/redeem juste au-dessus, qui reste inchangé pour
		// la dette/la libre) - voir GameService.recordCardSwap pour les règles
		// de validation (même valeur des deux côtés, réciprocité
		// bidirectionnelle). Réutilise la MÊME offre/le même code/le même QR
		// que l'écran de vente habituel (TradeOfferService, /trade-offers en
		// POST, jamais modifié) : les deux joueurs d'un échange troc créent
		// chacun leur propre offre (leur propre carte retournée + QR), l'un
		// des deux scanne le code de l'autre pour déclencher CETTE route.
		pApp.post("/api/games/{id}/trade-offers/{code}/redeem-swap", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			final String code = ctx.pathParam("code"); //$NON-NLS-1$
			// Même garde-fou anti-force-brute que /redeem ci-dessus.
			if (!allowRequest(ctx, "redeem", 30, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Dtos.RedeemSwapOfferRequest req = ctx.bodyAsClass(Dtos.RedeemSwapOfferRequest.class);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			if (mAppSettings.isProtectionEnabled())
			{
				final boolean tokenMatches = game.getPlayers().stream()
						.anyMatch(p -> p.getId().equals(req.buyerPlayerId()) && (p.getAccessToken() != null)
								&& p.getAccessToken().equals(req.buyerAccessToken()));
				if (!tokenMatches)
					throw new ForbiddenResponse("Jeton du joueur qui scanne requis ou incorrect."); //$NON-NLS-1$
			}
			if (!mGameService.isTradingAllowed(game))
				throw new BadRequestResponse("Les échanges sont actuellement en pause."); //$NON-NLS-1$
			// redeem() retire l'offre de façon atomique - mêmes garanties anti-rejeu
			// que /redeem ci-dessus (voir TradeOfferService).
			final TradeOfferService.Offer offer = mTradeOfferService.redeem(code);
			if ((offer == null) || (offer.gameId() != id))
			{
				throw new BadRequestResponse("Ce code est invalide, déjà utilisé, ou a expiré."); //$NON-NLS-1$
			}
			if (offer.sellerPlayerId() == req.buyerPlayerId())
				throw new BadRequestResponse("Vous ne pouvez pas échanger avec vous-même."); //$NON-NLS-1$
			// Vérification serveur de la prison (20/10/2026, demande explicite de
			// l'utilisateur - voir GameService.isPlayerInPrison) : un échange troc
			// transfère une carte dans LES DEUX sens, donc vérifié pour les DEUX
			// joueurs - celui qui scanne (req.buyerPlayerId()) ET celui qui avait
			// créé l'offre (offer.sellerPlayerId()), au cas où il serait passé en
			// prison entre-temps (l'offre reste valide ~90s).
			final Player swapOfferer = game.getPlayers().stream()
					.filter(p -> p.getId() == offer.sellerPlayerId()).findFirst().orElse(null);
			final Player swapRedeemer = game.getPlayers().stream()
					.filter(p -> p.getId().equals(req.buyerPlayerId())).findFirst().orElse(null);
			if (((swapOfferer != null) && mGameService.isPlayerInPrison(swapOfferer, game))
					|| ((swapRedeemer != null) && mGameService.isPlayerInPrison(swapRedeemer, game)))
				throw new BadRequestResponse("Un des deux joueurs est en prison et ne peut pas échanger ce tour-ci."); //$NON-NLS-1$
			try
			{
				final Transaction transaction = mGameService.recordCardSwap(id, offer.sellerPlayerId(),
						req.buyerPlayerId(), offer.cardTypeId(), offer.cardLevel(), req.offeredCardTypeId(),
						req.offeredCardLevel(), code, offer.expiresAtEpochMs());
				broadcast(id, "transaction", Dtos.TransactionDto.from(transaction)); //$NON-NLS-1$
				// Encaissement automatique des carrés pour les DEUX joueurs, même
				// principe que /redeem ci-dessus - un échange peut faire compléter un
				// carré à l'un comme à l'autre.
				for (final CardSquareEvent square : mGameService.checkAndCashInSquares(id, offer.sellerPlayerId()))
					broadcast(id, "square", Dtos.CardSquareEventDto.from(square)); //$NON-NLS-1$
				for (final CardSquareEvent square : mGameService.checkAndCashInSquares(id, req.buyerPlayerId()))
					broadcast(id, "square", Dtos.CardSquareEventDto.from(square)); //$NON-NLS-1$
				ctx.status(201).json(Dtos.TransactionDto.from(transaction));
			}
			catch (final IllegalArgumentException | PlayerNotFoundException e)
			{
				// Remonté par l'utilisateur : "si ce n'est pas le cas, la transaction
				// est refusée. Une infobulle s'affiche 3 secondes à l'écran avec le
				// texte 'Echange refusé'." - le message précis importe peu au joueur
				// (voir player-view.js, qui affiche toujours le même texte fixe quel
				// que soit le détail retourné ici), mais reste utile en journal
				// serveur/débogage (voir pushDebugLog côté client).
				throw new BadRequestResponse(e.getMessage());
			}
		});

		// Échange avec la pioche (18/10/2026, demandé par l'utilisateur suite à
		// la campagne de test 2/6/16 joueurs - voir docs/14-reflexion-echange-
		// pioche.md, document de cadrage validé, et GameService.exchangeWithPile
		// pour le raisonnement complet) : un joueur rend une carte à la pioche
		// partagée de son niveau et en reçoit une autre, tirée au hasard parmi
		// les AUTRES modèles de ce niveau - jamais son propre modèle, jamais de
		// jetons. Commun aux trois systèmes monétaires + smartphone, 1 fois par
		// joueur et par tour. Authentifiée par le jeton individuel du joueur
		// (voir Dtos.PileExchangeRequest), jamais une session animateur -
		// exemptée de PIN (voir isPlayerFacingGameRoute ci-dessous).
		pApp.post("/api/games/{id}/pile-exchange", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			// Même garde-fou anti-force-brute que /redeem et /redeem-swap.
			if (!allowRequest(ctx, "redeem", 30, 60)) //$NON-NLS-1$
			{
				ctx.status(429).json(java.util.Map.of("error", "Trop de tentatives, réessayez dans un instant.")); //$NON-NLS-1$ //$NON-NLS-2$
				return;
			}
			final Dtos.PileExchangeRequest req = ctx.bodyAsClass(Dtos.PileExchangeRequest.class);
			final Game game = mGameService.getGame(id);
			if (game == null)
			{
				ctx.status(404);
				return;
			}
			final Player player = game.getPlayers().stream().filter(p -> p.getId().equals(req.playerId())).findFirst()
					.orElse(null);
			if (player == null)
			{
				ctx.status(404);
				return;
			}
			// Même principe d'authentification que la création d'une demande de
			// crédit (voir POST /credit-requests) : le jeton individuel du joueur,
			// jamais vérifié dans GameService lui-même (voir
			// GameService.exchangeWithPile, "cohérence avec le reste de la
			// classe").
			if (mAppSettings.isProtectionEnabled()
					&& ((player.getAccessToken() == null) || !player.getAccessToken().equals(req.accessToken())))
				throw new ForbiddenResponse("Jeton de joueur requis ou incorrect."); //$NON-NLS-1$
			try
			{
				final PileExchangeEvent event = mGameService.exchangeWithPile(id, req.playerId(), req.cardTypeId());
				broadcast(id, "pile_exchange", Dtos.PileExchangeEventDto.from(event)); //$NON-NLS-1$
				// La carte reçue peut compléter un carré, même principe que
				// /redeem et /redeem-swap ci-dessus.
				for (final CardSquareEvent square : mGameService.checkAndCashInSquares(id, req.playerId()))
					broadcast(id, "square", Dtos.CardSquareEventDto.from(square)); //$NON-NLS-1$
				ctx.status(201).json(Dtos.PileExchangeEventDto.from(event));
			}
			catch (final IllegalArgumentException e)
			{
				throw new BadRequestResponse(e.getMessage());
			}
		});

		// Suppression d'un événement, avec recalcul intégral de l'état de la partie
		// (voir GameService.deleteEvent). Diffusé via WebSocket avec le détail complet
		// de la partie (pas juste l'événement supprimé) puisque dettes/masse monétaire
		// peuvent avoir changé en cascade pour d'autres joueurs.
		pApp.delete("/api/games/{id}/events/{eventId}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int eventId = Integer.parseInt(ctx.pathParam("eventId")); //$NON-NLS-1$
			mGameService.deleteEvent(id, eventId);
			final Game updated = mGameService.getGame(id);
			broadcast(id, "game_recomputed", stripPin(GameDetailDto.from(updated))); //$NON-NLS-1$
			ctx.status(204);
		});

		// Édition d'un événement (principal/intérêt/date/prénom pour JOIN), avec le même recalcul intégral.
		pApp.put("/api/games/{id}/events/{eventId}", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final int eventId = Integer.parseInt(ctx.pathParam("eventId")); //$NON-NLS-1$
			final EditEventRequest req = ctx.bodyAsClass(EditEventRequest.class);
			java.util.Date tstamp = null;
			if (req.tstamp() != null && !req.tstamp().isBlank())
			{
				tstamp = java.util.Date.from(java.time.Instant.parse(req.tstamp()));
			}
			mGameService.editEvent(id, eventId, req.principal(), req.interest(), tstamp, req.name());
			final Game updated = mGameService.getGame(id);
			broadcast(id, "game_recomputed", stripPin(GameDetailDto.from(updated))); //$NON-NLS-1$
			ctx.status(200).json(GameDetailDto.from(updated));
		});

		// Annule la dernière action enregistrée (équivalent touche [z] de l'app Swing).
		// Renvoie 204 si une action a bien été annulée, 404 s'il n'y avait rien à annuler
		// (partie vide de tout événement).
		pApp.post("/api/games/{id}/undo", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			final boolean undone = mGameService.undoLastEvent(id);
			if (!undone)
			{
				ctx.status(404);
				return;
			}
			final Game updated = mGameService.getGame(id);
			broadcast(id, "game_recomputed", stripPin(GameDetailDto.from(updated))); //$NON-NLS-1$
			ctx.status(200).json(GameDetailDto.from(updated));
		});

		// Suggestion des joueurs qui devraient mourir ce tour-ci (portage de
		// l'algorithme de l'app Swing originale - voir GameService.suggestDeaths).
		// Lecture seule, appelée typiquement à l'ouverture de l'assistant de fin de
		// tour, avant que l'animateur ne fasse sa propre sélection.
		pApp.get("/api/games/{id}/suggested-deaths", ctx -> { //$NON-NLS-1$
			final int id = Integer.parseInt(ctx.pathParam("id")); //$NON-NLS-1$
			requireGamePin(ctx, id);
			ctx.json(mGameService.suggestDeaths(id));
		});

		// --- WebSocket : diffusion temps reel (ecran de stats, futurs clients smartphones) ---
		// Chaque connexion transmet la partie qu'elle suit en paramètre de requête
		// (?gameId=X, voir connectWs()/connectPlayerWs() côté client) - c'est cette
		// association qui permet à broadcast() de ne cibler QUE les sessions
		// réellement concernées, plutôt que toutes les connexions ouvertes sur le
		// serveur (voir le commentaire au-dessus de mSessionGameIds).
		pApp.ws("/ws", ws -> { //$NON-NLS-1$
			ws.onConnect(ctx -> {
				final String gameIdParam = ctx.queryParam("gameId"); //$NON-NLS-1$
				if (gameIdParam != null)
				{
					try
					{
						mSessionGameIds.put(ctx, Integer.parseInt(gameIdParam));
					}
					catch (final NumberFormatException e)
					{
						// Paramètre invalide (ne devrait jamais arriver avec un client à jour) :
						// la session reste simplement non associée à une partie, aucune
						// diffusion ne lui parviendra plutôt que de planter la connexion.
					}
				}
			});
			ws.onClose(ctx -> mSessionGameIds.remove(ctx));
			// 18/10/2026 (voir le commentaire détaillé de broadcast()) : une
			// session en erreur (connexion coupée brutalement) est retirée tout de
			// suite, sans attendre un éventuel onClose.
			ws.onError(ctx -> mSessionGameIds.remove(ctx));
			// Remonté par un utilisateur (02/09/2026) : côté animateur (voir
			// connectWs dans app.js), la partie suivie peut changer EN COURS
			// DE SESSION (navigation entre plusieurs parties, connexion WS
			// restée ouverte) - un simple paramètre à la connexion (ci-dessus,
			// suffisant côté joueur, voir connectPlayerWs) ne peut pas
			// refléter ce changement. Le client envoie alors un message
			// {"type":"subscribe","gameId":X} à chaque changement, reçu ici.
			ws.onMessage(ctx -> {
				try
				{
					final java.util.Map<String, Object> msg = new com.fasterxml.jackson.databind.ObjectMapper()
							.readValue(ctx.message(), java.util.Map.class);
					if ("subscribe".equals(msg.get("type")) && (msg.get("gameId") != null)) //$NON-NLS-1$ //$NON-NLS-2$ //$NON-NLS-3$
					{
						mSessionGameIds.put(ctx, ((Number) msg.get("gameId")).intValue()); //$NON-NLS-1$
					}
				}
				catch (final com.fasterxml.jackson.core.JsonProcessingException e)
				{
					// Message mal formé (ne devrait jamais arriver avec un client à jour) :
					// ignoré silencieusement plutôt que de fermer la connexion pour si peu.
				}
			});
		});
	}

	/**
	 * Diffuse un evenement a tous les clients WebSocket connectes. C'est ce mecanisme
	 * qui, a l'etape 3, permettra a chaque smartphone connecte de voir en temps reel
	 * les actions des autres joueurs et de l'animateur.
	 */
	/**
	 * Vérifie que la requête porte le bon PIN (en-tête X-Game-Pin) pour une
	 * route ANIMATEUR - jamais les routes joueur, protégées par leur propre
	 * jeton d'accès individuel (voir Player.accessToken), un mécanisme
	 * entièrement différent et déjà correct. Lève ForbiddenResponse (403) si
	 * la protection est activée globalement (réglage Paramètres) ET que le
	 * PIN fourni ne correspond pas à celui de la partie - le client (voir
	 * api() dans app.js) sait déjà réagir à ce code : il redemande le PIN via
	 * une invite et réessaie automatiquement la requête d'origine, ce
	 * mécanisme existait déjà côté client, seule la vérification serveur
	 * manquait.
	 *
	 * Remonté par un utilisateur (02/09/2026, en anticipation d'un
	 * hébergement accessible depuis internet) : AUCUNE route de
	 * données/administration d'une partie ne vérifiait le PIN jusqu'ici (à
	 * l'exception de la route /unlock elle-même, qui ne fait QUE le
	 * vérifier) - n'importe qui connaissant (ou devinant, les identifiants
	 * de partie étant séquentiels) un identifiant de partie pouvait lire ou
	 * modifier n'importe quelle donnée, PIN ou pas, correct ou non. Sans
	 * conséquence tant que seul un réseau local isolé y avait accès, mais un
	 * vrai risque dès qu'un serveur devient joignable depuis internet.
	 */
	/**
	 * Routes /api/games/{id}/... atteintes par un JOUEUR depuis son propre
	 * smartphone (identifié par son propre jeton individuel, voir
	 * Player.accessToken, ou pas encore identifié du tout pour "/join"/
	 * "/public-info") - jamais par l'animateur. Un joueur n'a ni PIN de
	 * partie ni session animateur : ces routes doivent donc échapper aux
	 * DEUX mécanismes de protection réservés à l'animateur (checkGamePin ET
	 * checkGameOwnership, Phase 3 du 21/09/2026) - extrait ici pour que les
	 * deux partagent exactement la même liste plutôt que de risquer une
	 * divergence si l'une des deux est modifiée sans l'autre.
	 */
	private boolean isPlayerFacingGameRoute(final Context pCtx)
	{
		return pCtx.path().endsWith("/join") || pCtx.path().endsWith("/unlock") //$NON-NLS-1$ //$NON-NLS-2$
				|| pCtx.path().contains("/players/by-token/") //$NON-NLS-1$
				// POST /transactions : authentifiée par le jeton individuel de
				// l'acheteur (voir la route elle-même). GET /transactions
				// (écran animateur) reste protégée normalement.
				|| (pCtx.path().endsWith("/transactions") && (pCtx.method() == io.javalin.http.HandlerType.POST)) //$NON-NLS-1$
				// Offres de vente à courte durée de vie (scan/saisie manuelle,
				// voir TradeOfferService) : toutes initiées par un JOUEUR.
				|| pCtx.path().contains("/trade-offers") //$NON-NLS-1$
				// Infos publiques d'une partie, avant même d'avoir rejoint.
				|| pCtx.path().endsWith("/public-info") //$NON-NLS-1$
				// Inventaire de cartes et classement ("Mes cartes"/
				// "Classement" côté espace joueur).
				|| pCtx.path().contains("/card-inventory") //$NON-NLS-1$
				|| pCtx.path().endsWith("/leaderboard") //$NON-NLS-1$
				// Demande de crédit smartphone : la CRÉATION est initiée par
				// un joueur (POST, exemptée) ; liste/approbation/refus
				// restent réservés à l'animateur.
				|| (pCtx.path().endsWith("/credit-requests") && (pCtx.method() == io.javalin.http.HandlerType.POST)) //$NON-NLS-1$
				// Échange avec la pioche (18/10/2026) : la CRÉATION (POST, un
				// joueur rendant une carte à la pioche depuis son téléphone) est
				// exemptée, même principe que credit-requests ci-dessus ;
				// l'historique par joueur (.../players/by-token/{token}/pile-
				// exchanges) correspond déjà au motif "/players/by-token/"
				// ci-dessus, jamais besoin d'un cas séparé pour lui. GET
				// /pile-exchanges (écran animateur) reste protégé normalement.
				|| (pCtx.path().endsWith("/pile-exchange") && (pCtx.method() == io.javalin.http.HandlerType.POST)); //$NON-NLS-1$
	}

	/**
	 * Mise en place smartphone (pioches + distribution de la main/des jetons
	 * de départ) - voir {@link GameService#captureDeckPlayerCountIfNeeded}/
	 * {@link GameService#dealStartingHandsForLibreIfNeeded}, entièrement
	 * idempotentes (sans effet si déjà faites). Appelée depuis {@code POST
	 * /api/games/{id}/start} (14/10/2026) et, depuis le 15/10/2026, AVANT
	 * (jamais après) tout enregistrement d'événement - {@code POST
	 * .../events} (n'importe quel type, plus seulement "T") ET {@code POST
	 * .../credit-requests/{requestId}/approve} (qui appelle
	 * {@code GameService.recordEvent()} directement, sans jamais passer par
	 * la route précédente).
	 * <p>
	 * BUG TROUVÉ ET CORRIGÉ (15/10/2026, seconde relecture indépendante,
	 * campagne de test HTTP réelle) : le correctif du 14/10/2026 avait
	 * déplacé cet appel à POST /start (jamais appelé par l'interface réelle,
	 * voir btnStartGame.onclick dans app.js, qui enregistre directement un
	 * événement TOUR sans jamais appeler /start) et, pour POST .../events,
	 * seulement APRÈS {@code recordEvent()} et seulement pour le type "T" -
	 * beaucoup trop tard pour un crédit (direct ou via demande/approbation)
	 * enregistré alors qu'AUCUN événement TOUR n'a encore jamais eu lieu :
	 * {@code Event.applyEvent()}, cas NEW_CREDIT, vérifie
	 * {@code isSmartphoneTrackedGame()} - FAUX à ce moment précis - et cette
	 * perte (jetonWeak jamais crédité) est DÉFINITIVE, une mise en place
	 * ultérieure ne rejouant jamais les événements déjà appliqués. Reproduit
	 * en HTTP réel (curDebt=3 mais jetonWeak=0/tradeBalance=0, y compris
	 * après démarrage ultérieur de la partie). Corrigé en appelant
	 * systématiquement cette méthode (idempotente, donc sans risque même
	 * appelée à chaque requête) AVANT tout {@code recordEvent()}, aux DEUX
	 * points d'appel concernés - garantit que la mise en place a toujours
	 * déjà eu lieu avant le tout premier événement, quel qu'il soit et quel
	 * que soit l'ordre réel des actions de l'animateur/des joueurs.
	 * <p>
	 * Sans effet si le mode smartphone n'est pas actif globalement (réglage
	 * animateur, voir AppSettings.gameMode).
	 */
	private void performSmartphoneMiseEnPlaceIfNeeded(final int pGameId)
	{
		if (!AppSettings.GAME_MODE_SMARTPHONE.equals(mAppSettings.getGameMode()))
			return;
		mGameService.captureDeckPlayerCountIfNeeded(pGameId);
		// Catalogue résolu ICI (GecoServer a accès à mCardCatalogService,
		// GameService jamais directement) - regroupé par niveau, les 4
		// pioches (faible/moyenne/forte/tresforte) étant TOUTES préparées dès
		// le départ (modèle simplifié, voir docs/04-etape3-catalogue-cartes.md).
		final java.util.Map<String, List<String>> cardIdsByLevel = mCardCatalogService.list().stream()
				.collect(java.util.stream.Collectors.groupingBy(c -> (String) c.get("niveau"), //$NON-NLS-1$
						java.util.stream.Collectors.mapping(c -> (String) c.get("id"), //$NON-NLS-1$
								java.util.stream.Collectors.toList())));
		mGameService.dealStartingHandsForLibreIfNeeded(pGameId, cardIdsByLevel);
	}

	private void requireGamePin(final Context pCtx, final int pGameId)
	{
		if (!mAppSettings.isProtectionEnabled())
			return; // protection désactivée globalement : comportement historique inchangé, aucune installation existante affectée
		if (!mGameService.verifyGamePin(pGameId, pCtx.header("X-Game-Pin"))) //$NON-NLS-1$
			throw new ForbiddenResponse("PIN de partie requis ou incorrect."); //$NON-NLS-1$
	}

	/**
	 * Multi-session serveur, Phase 2 (21/09/2026) : résout l'animateur
	 * actuellement connecté depuis l'en-tête "X-Session-Token" (même
	 * convention que "X-Game-Pin" ci-dessus - voir SessionService pour le
	 * choix d'un en-tête plutôt qu'un cookie). Retourne null sans lever
	 * d'exception si non connecté/jeton invalide : laisse l'appelant décider
	 * (une route peut vouloir un comportement différent selon qu'un animateur
	 * est connecté ou non, voir GET /api/auth/me) - requireAnimator/
	 * requireAdmin ci-dessous sont les variantes qui lèvent directement.
	 */
	private jyt.geconomicus.helper.Animator resolveCurrentAnimator(final Context pCtx)
	{
		final Integer animatorId = mSessionService.resolveSession(pCtx.header("X-Session-Token")); //$NON-NLS-1$
		if (animatorId == null)
			return null;
		return mAnimatorService.getAnimator(animatorId);
	}

	/** Exige un animateur connecté, n'importe quel rôle. 401 sinon (voir UnauthorizedResponse ci-dessus). */
	private jyt.geconomicus.helper.Animator requireAnimator(final Context pCtx)
	{
		final jyt.geconomicus.helper.Animator animator = resolveCurrentAnimator(pCtx);
		if (animator == null)
			throw new UnauthorizedResponse("Connexion requise."); //$NON-NLS-1$
		return animator;
	}

	/**
	 * Exige un animateur connecté avec le rôle ADMIN (catalogues, plugins,
	 * réglages partagés, gestion des comptes - voir la discussion du
	 * 21/09/2026 avec l'utilisateur sur le découpage des droits). 401 si pas
	 * connecté du tout, 403 si connecté mais rôle ANIMATEUR insuffisant -
	 * distinction volontaire (voir les deux gestionnaires d'exception
	 * ci-dessus), utile pour que le front sache s'il doit renvoyer vers
	 * l'écran de connexion ou simplement masquer l'action.
	 */
	private jyt.geconomicus.helper.Animator requireAdmin(final Context pCtx)
	{
		final jyt.geconomicus.helper.Animator animator = requireAnimator(pCtx);
		if (animator.getRole() != jyt.geconomicus.helper.Animator.Role.ADMIN)
			throw new ForbiddenResponse("Réservé aux comptes administrateur."); //$NON-NLS-1$
		return animator;
	}

	/**
	 * Copie d'un GameDetailDto avec le PIN retiré (champ pin -> null) - voir
	 * broadcast() et le raisonnement complet à son sujet : les diffusions
	 * WebSocket "game_recomputed" ne servent au client (voir ws.onmessage
	 * dans app.js) que de SIGNAL pour redemander l'état à jour via un appel
	 * REST classique, déjà authentifié (voir requireGamePin) - jamais lues
	 * directement, le PIN qu'elles véhiculaient jusqu'ici n'avait donc aucune
	 * utilité pour le client mais restait visible à quiconque écoutait le
	 * canal WebSocket de cette partie (voir mSessionGameIds : un joueur de la
	 * même partie, qui connaît forcément l'identifiant de partie, aurait pu
	 * s'y connecter directement pour y lire le PIN sans jamais le
	 * deviner). Remonté par un utilisateur (02/09/2026, anticipation d'un
	 * hébergement internet).
	 */
	private static Dtos.GameDetailDto stripPin(final Dtos.GameDetailDto pDto)
	{
		return new Dtos.GameDetailDto(pDto.id(), pDto.description(), pDto.moneySystem(), pDto.turnNumber(),
				pDto.nbTurnsPlanned(), pDto.moneyMass(), pDto.interestGained(), pDto.activePlayersCount(),
				pDto.avgAge(), pDto.totalCreditsOutstanding(), pDto.turnDurationSeconds(),
				pDto.turnStartedAtEpochMs(), pDto.players(), pDto.events(), pDto.moneyCardsFactor(),
				pDto.weakCoinValue(), pDto.animatorPseudo(), pDto.seizedValues(), pDto.moneyInvestBank(),
				pDto.cardsInvestBank(), pDto.pausedRemainingSeconds(), pDto.startingGoods(), pDto.strictTrm(), null,
				// Correctif (11/09/2026) : champ currentDuValue ajouté au record GameDetailDto
				// (voir commit "le prix des cartes en monnaie libre smartphone est désormais
				// fixe en DU") sans mettre à jour cet appel - constructeur appelé avec un
				// argument manquant, erreur de compilation ("actual and formal argument lists
				// differ in length"). Simplement propagé depuis pDto, comme tous les autres champs.
				// Même chose pour weakCardValueInDU, ajouté le 13/09/2026, et pour
				// revolutionCount, ajouté le 22/09/2026 (voir Game.revolutionCount).
				pDto.currentDuValue(), pDto.weakCardValueInDU(), pDto.revolutionCount());
	}

	// Remonté par un utilisateur (02/09/2026, anticipation d'un hébergement
	// internet) : aucune limitation de débit n'existait nulle part - un PIN à
	// 6 chiffres ou un code d'échange à 6 caractères, même peu probables à
	// deviner en un seul essai, deviennent vulnérables à un grand nombre de
	// tentatives automatisées sans aucun frein. Implémentation volontairement
	// SANS nouvelle dépendance Maven (impossible de vérifier ici qu'une
	// bibliothèque tierce se télécharge/compile correctement sans accès
	// réseau) : une fenêtre glissante en mémoire, par adresse IP.
	private final java.util.Map<String, java.util.List<Long>> mRateLimitHits = new ConcurrentHashMap<>();

	/**
	 * Autorise ou refuse une requête selon une fenêtre glissante simple (au
	 * plus pMaxRequests requêtes par pWindowSeconds secondes, par adresse IP
	 * ET par pBucketKey - deux points sensibles différents ne partagent
	 * jamais le même compteur). Retourne true si la requête est autorisée.
	 */
	private boolean allowRequest(final Context pCtx, final String pBucketKey, final int pMaxRequests,
			final int pWindowSeconds)
	{
		final String key = pBucketKey + ':' + pCtx.ip();
		final long now = System.currentTimeMillis();
		final long windowStart = now - (pWindowSeconds * 1000L);
		final java.util.List<Long> hits = mRateLimitHits.computeIfAbsent(key,
				k -> java.util.Collections.synchronizedList(new java.util.ArrayList<>()));
		synchronized (hits)
		{
			hits.removeIf(t -> t < windowStart);
			if (hits.size() >= pMaxRequests)
				return false;
			hits.add(now);
			return true;
		}
	}

	private void broadcast(final int pGameId, final String pType, final Object pPayload)
	{
		final WsBroadcastMessage msg = new WsBroadcastMessage(pType, pGameId, pPayload);
		// Ne cible que les sessions suivant CETTE partie (voir mSessionGameIds,
		// alimentée à la connexion) - avant : envoyé à TOUTES les sessions
		// ouvertes sur le serveur, quelle que soit la partie suivie, filtrées
		// uniquement côté client (donc contournable). Sans effet sur une
        // installation locale à une seule partie à la fois (comportement
        // identique), mais nécessaire dès que plusieurs parties tournent en
        // même temps sur le même serveur.
		//
		// BUG TROUVÉ ET CORRIGÉ (18/10/2026, campagne de test 2/6/16 joueurs,
		// reproduit en HTTP réel) : un seul WebSocket déjà fermé côté client
		// mais pas encore retiré de mSessionGameIds (téléphone qui se verrouille,
		// onglet fermé, wifi perdu - onClose est traité de façon asynchrone par
		// Jetty, donc toujours avec un léger retard) faisait lever
		// ClosedChannelException par send() - exception NON rattrapée ici, donc
		// remontée jusqu'à la route HTTP appelante, qui répondait 500 ALORS
		// QUE son écriture était déjà persistée : "Fin de tour" (announce-end)
		// en échec observé, mais le même mécanisme touche POST /events
		// (événement enregistré, l'assistant de fin de tour voit une erreur et
		// s'interrompt au milieu de ses étapes) et /trade-offers/{code}/redeem
		// (achat enregistré mais le téléphone affiche une erreur, et
		// l'encaissement automatique des carrés - appelé APRÈS ce broadcast -
		// n'a jamais lieu). Une diffusion temps réel est un "plus" : elle ne
		// doit jamais faire échouer l'opération qui la déclenche, ni priver les
		// autres clients du message. Chaque envoi est donc désormais isolé : une
		// session fermée est retirée (sans envoi), une erreur d'envoi est
		// journalisée (jamais avalée en silence, voir CLAUDE.md, système de
		// journalisation) et la session fautive retirée, puis on continue avec
		// les suivantes. Voir aussi ws.onError (registerRoutes), ajouté le même
		// jour pour retirer la session dès qu'une erreur de connexion est
		// signalée.
		for (final java.util.Map.Entry<WsContext, Integer> entry : mSessionGameIds.entrySet())
		{
			if (entry.getValue() != pGameId)
				continue;
			final WsContext wsCtx = entry.getKey();
			try
			{
				if (!wsCtx.session.isOpen())
				{
					mSessionGameIds.remove(wsCtx);
					continue;
				}
				wsCtx.send(msg);
			}
			catch (final Exception e)
			{
				System.out.println("[WS] diffusion \"" + pType + "\" impossible vers une session de la partie " //$NON-NLS-1$ //$NON-NLS-2$
						+ pGameId + " (session retirée) : " + e); //$NON-NLS-1$
				mSessionGameIds.remove(wsCtx);
			}
		}
	}

	public record WsBroadcastMessage(String type, int gameId, Object payload)
	{
	}
}
