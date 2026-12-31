package jyt.geconomicus.helper.server;

import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import jyt.geconomicus.helper.Event;
import jyt.geconomicus.helper.Event.EventType;
import jyt.geconomicus.helper.Game;
import jyt.geconomicus.helper.Player;

/**
 * Objets de transfert JSON. On ne sérialise jamais directement les entités JPA :
 * ça évite les soucis de lazy-loading / références cycliques (Game -> Player -> Game)
 * et ça découple le contrat de l'API du schéma de persistance interne.
 *
 * Pourquoi c'est important ici précisément : Game a une collection @OneToMany de Player,
 * et chaque Player a un @ManyToOne vers Game (voir Player.java) : sérialiser l'entité Game
 * telle quelle produirait une boucle infinie Game -> players -> Player -> game -> ... .
 * Les DTO définis ci-dessous (des "record" Java, immuables) ne gardent que les champs
 * utiles à l'affichage, dans un seul sens (Game contient ses Players, pas l'inverse).
 */
public class Dtos
{
	public record PlayerDto(Integer id, String name, boolean active, int curDebt, int curInterest,
			boolean visitedBank, int age, Integer declaredAge, String favoriteColor, String avatarConfigJson,
			int goodsCount, String accessToken, int weakGoods, int mediumGoods, int strongGoods,
			boolean hasStartingAllocation, int jetonWeak, int jetonMedium, int jetonStrong, boolean quit)
	{
		static PlayerDto from(final Player p, final int pAge)
		{
			return new PlayerDto(p.getId(), p.getName(), p.isActive(), p.getCurDebt(), p.getCurInterest(),
					p.isVisitedBank(), pAge, p.getDeclaredAge(), p.getFavoriteColor(), p.getAvatarConfigJson(),
					// weakGoods/mediumGoods/strongGoods : ajoutés le 28/08/2026 (voir
					// Player.java) - manquaient jusqu'ici côté DTO, alors que le moteur
					// les tient déjà à jour en direct à chaque GOODS_TRADE. Nécessaires
					// pour pré-remplir l'inventaire de mort troc dans l'assistant (voir
					// renderStepDeathTroc dans app.js), sur le même principe que le
					// pré-remplissage déjà en place pour la monnaie libre.
					p.getGoodsCount(), p.getAccessToken(), p.getWeakGoods(), p.getMediumGoods(), p.getStrongGoods(),
					// hasStartingAllocation : ajouté le même jour - vrai dès que ce
					// joueur a reçu sa mise en place (4 cartes + 1/1/1 jetons, voir
					// GameService.dealStartingHandsForLibreIfNeeded). Sans lui,
					// computeLibrePrefill (app.js) ne saurait jamais que le tout
					// premier tour d'un joueur libre part d'un solde de 7, pas de 0.
					p.getStartingCardsJson() != null,
					// jetonWeak/mediumJeton/strongJeton : ajoutés le 07/09/2026, remonté
					// par l'utilisateur ("il faut que chaque jeton en circulation
					// puisse être traçable et à un seul endroit à la fois") - le VRAI
					// compte par dénomination de ce joueur (voir Player.jetonWeak&co),
					// pour que l'assistant puisse enfin LIRE la réalité au lieu de la
					// RECONSTRUIRE après coup depuis une simple valeur (voir
					// computeTokenBreakdown côté client, désormais réservé à la seule
					// distribution d'une NOUVELLE création monétaire, jamais à
					// l'affichage d'un solde déjà existant).
					p.getJetonWeak(), p.getJetonMedium(), p.getJetonStrong(),
					// quit : ajouté le 04/10/2026 (voir Player.quit) - permet au client
					// de distinguer visuellement un joueur qui continue de toucher le DU
					// après avoir quitté (classement, graphiques de richesse) d'un
					// simple joueur inactif ordinaire.
					p.isQuit());
		}
	}

	// Réponse de GET /api/games/{id}/players/by-token/{token} (écran joueur,
	// player-view.html) - PlayerDto + le solde de jetons dérivé (voir
	// GameService.computeTradeBalance). Volontairement séparé de PlayerDto
	// (utilisé ailleurs pour des LISTES de joueurs - y ajouter une requête
	// supplémentaire par joueur y créerait un problème de performance N+1) :
	// cette route ne renvoie jamais qu'UN seul joueur, le coût est négligeable.
	public record PlayerSelfViewDto(Integer id, String name, boolean active, int curDebt, int curInterest,
			boolean visitedBank, Integer declaredAge, String favoriteColor, String avatarConfigJson,
			int goodsCount, String accessToken, int tradeBalance, int weakGoods, int mediumGoods, int strongGoods,
			int moneySystem, boolean tradingAllowed, double weakCoinValue, boolean isPaused, int jetonWeak,
			int jetonMedium, int jetonStrong, int currentDuValue, double weakCardValueInDU,
			boolean hasStartingAllocation, int revolutionCount, boolean quit, boolean inPrisonThisTurn,
			boolean pileExchangeUsedThisTurn)
	{
		static PlayerSelfViewDto from(final Player p, final int pTradeBalance, final int pMoneySystem,
				final boolean pTradingAllowed, final double pWeakCoinValue, final boolean pIsPaused,
				final int pCurrentDuValue, final double pWeakCardValueInDU, final int pRevolutionCount,
				final int pGameTurnNumber, final boolean pPileExchangeUsedThisTurn)
		{
			return new PlayerSelfViewDto(p.getId(), p.getName(), p.isActive(), p.getCurDebt(), p.getCurInterest(),
					p.isVisitedBank(), p.getDeclaredAge(), p.getFavoriteColor(), p.getAvatarConfigJson(),
					p.getGoodsCount(), p.getAccessToken(), pTradeBalance, p.getWeakGoods(), p.getMediumGoods(),
					p.getStrongGoods(), pMoneySystem, pTradingAllowed, pWeakCoinValue, pIsPaused, p.getJetonWeak(),
					p.getJetonMedium(), p.getJetonStrong(), pCurrentDuValue, pWeakCardValueInDU,
					// hasStartingAllocation : ajouté le 17/09/2026 (étape 3, monnaie
					// dette + smartphone) - même champ que PlayerDto (voir plus haut),
					// manquant ici jusqu'ici. Nécessaire côté player-view.js pour
					// distinguer un joueur RÉELLEMENT suivi par smartphone (pioche de
					// cartes + jetons physiques, quel que soit le système monétaire) d'un
					// joueur classique qui ouvrirait cette page par erreur (aucun des
					// deux ne doit être confondu avec isDebtGame()/isLibreGame() seuls,
					// qui ne reflètent que le système MONÉTAIRE, pas le mode de suivi) -
					// voir isSmartphoneTrackedPlayer() dans player-view.js.
					p.getStartingCardsJson() != null,
					// revolutionCount : ajouté le 22/09/2026 ("rotation des valeurs",
					// voir Game.revolutionCount/cardPriceInDU) - nécessaire pour que
					// cardPriceInDuTable() côté player-view.js reste synchronisé avec
					// le serveur, même principe que weakCardValueInDU juste au-dessus.
					pRevolutionCount,
					// quit : ajouté le 04/10/2026 (voir Player.quit, PlayerDto plus
					// haut) - permet à player-view.js d'afficher un message distinct
					// ("vous continuez de toucher le DU") plutôt que le simple
					// "partie terminée pour vous" d'un joueur inactif ordinaire.
					p.isQuit(),
					// inPrisonThisTurn : ajouté le 11/10/2026 (dette+smartphone,
					// animation "Prison !" demandée par l'utilisateur) - état DÉRIVÉ
					// (voir Player.prisonUntilTurn, sa Javadoc) plutôt qu'un booléen
					// persistant séparé : vrai seulement si ce joueur doit rester
					// bloqué PENDANT le tour en cours actuellement côté partie. Permet
					// à player-view.js de savoir, à chaque refreshPlayer() (y compris
					// au rechargement/reconnexion, pas seulement à la réception du
					// message WebSocket qui déclenche l'animation), s'il doit garder
					// l'écran figé.
					//
					// BUG TROUVÉ ET CORRIGÉ (11/10/2026, agent de contrôle, campagne de
					// test dette+smartphone réelle) : cette comparaison était une
					// égalité stricte ("=="), jamais ">=" - or prisonUntilTurn vaut
					// game.getTurnNumber()+1 au moment PRÉCIS où l'événement PRISON est
					// enregistré (voir Event.applyEvent, cas PRISON), c'est-à-dire
					// PENDANT l'assistant de fin de tour, AVANT que le prochain
					// événement TURN n'incrémente game.getTurnNumber(). À cet instant,
					// cette comparaison stricte valait donc déjà FAUX
					// (prisonUntilTurn=N+1, pGameTurnNumber encore égal à N) - seule la
					// diffusion WebSocket "prison" (déclenchée une seule fois, voir
					// GecoServer, route POST /events) affichait l'overlay IMMÉDIATEMENT
					// comme prévu ; mais dès le refreshPlayer() PÉRIODIQUE suivant (5s,
					// voir player-view.js) - presque systématique si l'animateur met plus
					// de 5 secondes à terminer l'assistant (très réaliste : solder
					// d'autres joueurs endettés, accorder de nouveaux crédits...) -
					// syncPrisonOverlayFromPlayerState() lisait inPrisonThisTurn=false
					// et REFERMAIT l'overlay À TORT, en PLEIN milieu de
					// l'entre-deux-tours, bien avant que le tour de blocage n'ait même
					// commencé. Reproduit en conditions réelles (scénario HTTP complet,
					// Playwright) : overlay actif juste après l'événement PRISON, fermé
					// tout seul après ~4-6s d'attente côté assistant animateur (aucun
					// nouveau tour démarré entre-temps), avant de se réafficher une fois
					// le vrai tour suivant enregistré - un effet de clignotement qui
					// laissait le joueur croire, à tort et pendant plusieurs secondes,
					// qu'il avait retrouvé un écran normal et jouable. Corrigé en ">="
					// plutôt que "==" : couvre à la fois l'entre-deux-tours (dès l'instant
					// où PRISON est enregistré, prisonUntilTurn devient strictement
					// supérieur au tour EN COURS) ET tout le tour de blocage lui-même
					// (une fois TURN incrémenté, prisonUntilTurn == pGameTurnNumber) -
					// sans toucher à la remise à null explicite de
					// GameService.clearExpiredPrisonStatus (toujours une égalité stricte
					// LÀ-BAS, à dessein : c'est elle qui détermine QUAND lever le
					// blocage, pas quand l'afficher).
					(p.getPrisonUntilTurn() != null) && (p.getPrisonUntilTurn().intValue() >= pGameTurnNumber),
					// pileExchangeUsedThisTurn : ajouté le 18/10/2026 ("échange avec la
					// pioche", voir GameService.exchangeWithPile/hasUsedPileExchangeThisTurn)
					// - permet à player-view.js de désactiver le bouton correspondant sans
					// attendre un refus serveur, dès que ce joueur a déjà utilisé son
					// échange gratuit du tour.
					pPileExchangeUsedThisTurn);
		}
	}

	public record EventDto(Integer id, String type, String typeLabel, Integer playerId, String playerName,
			long timestamp, int principal, int interest, Integer counterpartyPlayerId, String counterpartyPlayerName,
			int goodsFromPlayer, int goodsFromCounterparty, int weakCoins, int mediumCoins, int strongCoins,
			int weakCards, int mediumCards, int strongCards)
	{
		static EventDto from(final Event e)
		{
			return new EventDto(e.getId(), e.getEvt().name(), e.getEvt().getDescription(),
					e.getPlayer() == null ? null : e.getPlayer().getId(),
					e.getPlayer() == null ? null : e.getPlayer().getName(),
					e.getTstamp() == null ? 0 : e.getTstamp().getTime(), e.getPrincipal(), e.getInterest(),
					e.getCounterpartyPlayer() == null ? null : e.getCounterpartyPlayer().getId(),
					e.getCounterpartyPlayer() == null ? null : e.getCounterpartyPlayer().getName(),
					e.getGoodsFromPlayer(), e.getGoodsFromCounterparty(),
					// Étape 3, monnaie libre : ces trois champs manquaient jusqu'ici -
					// jamais nécessaires avant (le client ne faisait qu'ÉCRIRE ces
					// valeurs, ex. l'inventaire saisi à une mort, jamais les RELIRE
					// après coup). Nécessaires maintenant pour retrouver le dernier
					// solde connu d'un joueur (voir renderStepAllPlayersMoney côté
					// front, qui pré-remplit désormais l'assistant de fin de tour à
					// partir du dernier WEALTH_CHECKPOINT/DEATH/QUIT enregistré).
					e.getWeakCoins(), e.getMediumCoins(), e.getStrongCoins(),
					e.getWeakCards(), e.getMediumCards(), e.getStrongCards());
		}
	}

	// Étape 3, mode smartphone : une transaction individuelle carte-contre-
	// jetons entre deux joueurs - voir Transaction.java (geco-engine) pour le
	// raisonnement complet et sa portée volontairement limitée à ce stade.
	public record TransactionDto(Integer id, String uuid, Integer sellerPlayerId, String sellerPlayerName,
			Integer buyerPlayerId, String buyerPlayerName, int turnNumber, long timestamp, String cardTypeId,
			String cardLevel, int weakCoins, int mediumCoins, int strongCoins, int weakChangeCoins,
			int mediumChangeCoins, int strongChangeCoins, int totalCoinsValue, int buyerWeakGoods,
			int buyerMediumGoods, int buyerStrongGoods, boolean isGoodsTrade, int totalGoodsValue,
			String swapCardTypeId, String swapCardLevel, boolean isCardSwap)
	{
		static TransactionDto from(final jyt.geconomicus.helper.Transaction t)
		{
			return new TransactionDto(t.getId(), t.getUuid(), t.getSeller().getId(), t.getSeller().getName(),
					t.getBuyer().getId(), t.getBuyer().getName(), t.getTurnNumber(),
					t.getTstamp() == null ? 0 : t.getTstamp().getTime(), t.getCardTypeId(), t.getCardLevel(),
					t.getWeakCoins(), t.getMediumCoins(), t.getStrongCoins(),
					// weakChangeCoins&co : ajoutés le 07/09/2026, remonté par
					// l'utilisateur ("chaque jeton en circulation doit être
					// traçable") - la monnaie rendue par le VENDEUR à l'acheteur,
					// pour une traçabilité complète de l'historique (voir
					// Transaction.java, GameService.findPaymentWithChange).
					t.getWeakChangeCoins(), t.getMediumChangeCoins(), t.getStrongChangeCoins(), t.totalCoinsValue(),
					t.getBuyerWeakGoods(), t.getBuyerMediumGoods(), t.getBuyerStrongGoods(), t.isGoodsTrade(),
					t.totalGoodsValue(),
					// swapCardTypeId&co : ajoutés le 18/09/2026, troc+smartphone (voir
					// Transaction.forCardSwap) - la carte donnée en retour par
					// l'acheteur dans un VRAI échange direct, jamais renseignée pour
					// les autres types de transaction.
					t.getSwapCardTypeId(), t.getSwapCardLevel(), t.isCardSwap());
		}
	}

	/**
	 * Encaissement d'un carré (voir CardSquareEvent) - remonté par
	 * l'utilisateur (31/08/2026) : "toutes ces opérations sont enregistrées
	 * dans l'historique du tour... et seront transmises à l'application de
	 * l'animateur".
	 */
	public record CardSquareEventDto(Integer id, Integer playerId, String playerName, int turnNumber, long timestamp,
			String cashedCardTypeId, String cashedLevel, String promotedCardTypeId, String promotedLevel,
			java.util.List<String> replenishedCardIds, boolean triggeredBreakthrough,
			// triggeredRevolution/revolutionCountAfter : ajoutés le 22/09/2026
			// ("rotation des valeurs" - voir CardSquareEvent/Game.revolutionCount) -
			// permettent à app.js/player-view.js de déclencher l'animation
			// "RÉVOLUTION !" et d'afficher le nouveau barème sans requête séparée.
			boolean triggeredRevolution, int revolutionCountAfter)
	{
		static CardSquareEventDto from(final jyt.geconomicus.helper.CardSquareEvent s)
		{
			java.util.List<String> replenished;
			try
			{
				replenished = new com.fasterxml.jackson.databind.ObjectMapper().readValue(s.getReplenishedCardIdsJson(),
						new com.fasterxml.jackson.core.type.TypeReference<java.util.ArrayList<String>>()
						{
						});
			}
			catch (final com.fasterxml.jackson.core.JsonProcessingException e)
			{
				replenished = java.util.List.of(); // donnée corrompue (ne devrait jamais arriver) : liste vide plutôt qu'une erreur
			}
			return new CardSquareEventDto(s.getId(), s.getPlayer().getId(), s.getPlayer().getName(), s.getTurnNumber(),
					s.getTstamp() == null ? 0 : s.getTstamp().getTime(), s.getCashedCardTypeId(), s.getCashedLevel(),
					s.getPromotedCardTypeId(), s.getPromotedLevel(), replenished, s.isTriggeredBreakthrough(),
					s.isTriggeredRevolution(), s.getRevolutionCountAfter());
		}
	}

	/**
	 * Échange avec la pioche (voir PileExchangeEvent) - demandé par
	 * l'utilisateur (18/10/2026) sur le même principe que CardSquareEventDto
	 * ci-dessus : "toutes ces opérations sont enregistrées dans l'historique
	 * du tour... et seront transmises à l'application de l'animateur".
	 */
	public record PileExchangeEventDto(Integer id, Integer playerId, String playerName, int turnNumber,
			long timestamp, String givenCardTypeId, String level, String receivedCardTypeId)
	{
		static PileExchangeEventDto from(final jyt.geconomicus.helper.PileExchangeEvent p)
		{
			return new PileExchangeEventDto(p.getId(), p.getPlayer().getId(), p.getPlayer().getName(),
					p.getTurnNumber(), p.getTstamp() == null ? 0 : p.getTstamp().getTime(), p.getGivenCardTypeId(),
					p.getLevel(), p.getReceivedCardTypeId());
		}
	}

	// Requête de POST /api/games/{id}/pile-exchange - authentifiée par le
	// jeton individuel du joueur (même principe que RedeemSwapOfferRequest),
	// jamais une session animateur : cardTypeId est la carte que CE joueur
	// choisit de rendre à la pioche, son niveau est résolu côté serveur
	// (jamais déclaré par le client, voir GameService.exchangeWithPile).
	public record PileExchangeRequest(Integer playerId, String accessToken, String cardTypeId)
	{
	}

	/**
	 * Notification de l'animation "Mort du joueur" (26/09/2026, demande
	 * utilisateur : "à l'entre deux tours, lorsque les morts sont annoncés...
	 * les smartphones des joueurs déclenchent une animation") - diffusée via
	 * WebSocket UNIQUEMENT au joueur concerné (playerId filtré côté client,
	 * même principe que {@link CardSquareEventDto}), jamais à toute la
	 * partie. Voir GecoServer, route POST /api/games/{id}/events.
	 */
	public record PlayerDeathAnimationDto(Integer playerId, String playerName)
	{
	}

	/**
	 * Notification de l'animation "Prison !" (11/10/2026, demande
	 * utilisateur, dette+smartphone uniquement) - diffusée via WebSocket
	 * UNIQUEMENT au joueur concerné (playerId filtré côté client), au même
	 * instant que l'événement PRISON est enregistré (voir GecoServer, route
	 * POST /api/games/{id}/events) - c'est-à-dire à l'entre-deux-tours,
	 * PENDANT l'assistant de fin de tour, bien avant que le prochain
	 * événement TURN n'incrémente le numéro de tour. Voir
	 * Player.prisonUntilTurn pour la mécanique de persistance complète
	 * (contrairement à "death", cette animation ne se referme pas toute
	 * seule après quelques secondes - elle reste figée jusqu'à la fin du
	 * tour suivant).
	 */
	public record PlayerPrisonAnimationDto(Integer playerId, String playerName)
	{
	}

	public record GameSummaryDto(Integer id, String description, int moneySystem, int turnNumber,
			int nbTurnsPlanned, String location, String curdate)
	{
		static GameSummaryDto from(final Game g)
		{
			return new GameSummaryDto(g.getId(), g.getDescription(), g.getMoneySystem(), g.getTurnNumber(),
					g.getNbTurnsPlanned(), g.getLocation(), g.getCurdate());
		}
	}

	public record GameDetailDto(Integer id, String description, int moneySystem, int turnNumber,
			int nbTurnsPlanned, int moneyMass, int interestGained, int activePlayersCount, double avgAge,
			int totalCreditsOutstanding, int turnDurationSeconds, long turnStartedAtEpochMs, List<PlayerDto> players,
			List<EventDto> events, int moneyCardsFactor, double weakCoinValue, String animatorPseudo,
			int seizedValues, int moneyInvestBank, int cardsInvestBank, Integer pausedRemainingSeconds,
			int startingGoods, boolean strictTrm, String pin, int currentDuValue, double weakCardValueInDU,
			int revolutionCount)
	{
		static GameDetailDto from(final Game g)
		{
			// Calcul de "l'âge" (en tours) de chaque joueur : nombre de tours écoulés
			// depuis sa dernière naissance/renaissance (événement JOIN ou DEATH). On
			// rejoue la liste d'événements triée chronologiquement, comme le fait déjà
			// StatsFrame côté Swing pour ses propres calculs, plutôt que d'inventer un
			// chiffre : un tour ne compte que lorsqu'un événement TURN est rencontré.
			final List<Event> sortedEvents = g.getEvents().stream()
					.sorted(Comparator.comparing(Event::getTstamp, Comparator.nullsLast(Comparator.naturalOrder())))
					.collect(Collectors.toList());
			final Map<Integer, Integer> birthTurnByPlayerId = new HashMap<>();
			int turnCounterMutable = 0;
			for (final Event e : sortedEvents)
			{
				if (e.getEvt() == EventType.TURN)
					turnCounterMutable++;
				else if ((e.getEvt() == EventType.JOIN || e.getEvt() == EventType.DEATH) && e.getPlayer() != null)
					birthTurnByPlayerId.put(e.getPlayer().getId(), turnCounterMutable);
			}
			final int turnCounter = turnCounterMutable;

			final List<Player> activePlayers = g.getPlayers().stream().filter(Player::isActive)
					.collect(Collectors.toList());
			final List<PlayerDto> players = g.getPlayers().stream()
					.map(p -> PlayerDto.from(p, turnCounter - birthTurnByPlayerId.getOrDefault(p.getId(), 0)))
					.collect(Collectors.toList());
			final List<EventDto> events = g.getEvents().stream().map(EventDto::from).collect(Collectors.toList());

			final double avgAge = activePlayers.isEmpty() ? 0
					: activePlayers.stream()
							.mapToInt(p -> turnCounter - birthTurnByPlayerId.getOrDefault(p.getId(), 0)).average()
							.orElse(0);
			// Remonté par un utilisateur : le libellé promet "crédits + intérêts" -
			// le total doit donc bien inclure les deux, pas seulement le principal
			// comme c'était le cas jusqu'ici.
			final int totalCredits = activePlayers.stream().mapToInt(p -> p.getCurDebt() + p.getCurInterest()).sum();

			return new GameDetailDto(g.getId(), g.getDescription(), g.getMoneySystem(), g.getTurnNumber(),
					g.getNbTurnsPlanned(), g.getMoneyMass(), g.getInterestGained(), activePlayers.size(), avgAge,
					totalCredits, g.getTurnDurationSeconds(),
					g.getTurnStartedAt() == null ? 0 : g.getTurnStartedAt().getTime(), players, events,
					g.getMoneyCardsFactor(), g.getWeakCoinValue(), g.getAnimatorPseudo(),
					g.getSeizedValues(), g.getMoneyInvestBank(), g.getCardsInvestBank(), g.getPausedRemainingSeconds(),
					g.getStartingGoods(), g.isStrictTrm(), g.getPin(), g.computeCurrentDU(),
					g.getWeakCardValueInDU(),
					// revolutionCount : ajouté le 22/09/2026 ("rotation des valeurs", voir
					// Game.revolutionCount/cardPriceInDU) - lu par app.js pour afficher le
					// barème de prix courant à l'animateur, jamais recalculé séparément.
					g.getRevolutionCount());
		}
	}

	// Corps de requête pour la création de partie
	public record CreateGameRequest(int moneySystem, int nbTurnsPlanned, String animatorPseudo, String animatorEmail,
			String description, String curDate, String location, int moneyCardsFactor, int turnDurationSeconds,
			double weakCoinValue, boolean tokenPenalty, int startingGoods, boolean strictTrm,
			double weakCardValueInDU)
	{
	}

	public record AddPlayerRequest(String name)
	{
	}

	// Corps de requête pour PUT /api/plugins/{id}/enabled (écran Paramètres).
	public record EnabledRequest(boolean enabled)
	{
	}

	// Corps de requête pour PUT /api/languages/{code}/display (écran Paramètres) -
	// réglage manuel de drapeau/libellé. flag/label vides ou absents = efface le
	// réglage manuel (retour à la déduction automatique, voir LanguageService).
	public record LanguageDisplayRequest(String flag, String label)
	{
	}

	// Corps de requête pour POST /api/games/{id}/unlock (vérification du PIN).
	public record UnlockRequest(String pin)
	{
	}

	// Corps de requête pour PUT /api/settings (écran Paramètres). gameMode :
	// "classique" ou "smartphone" (voir AppSettings.GAME_MODE_*) - absent/null
	// laisse la valeur actuelle inchangée, comme defaultLanguage/updateCheckUrl.
	// debugModeOverride : "true"/"false" pour forcer le mode debug, "auto" (ou
	// absent/null) pour revenir au comportement automatique suivant
	// GecoServer.RELEASE_BUILD - voir AppSettings.setDebugModeOverride().
	public record UpdateSettingsRequest(String defaultLanguage, boolean soundMuted, int soundVolume,
			String updateCheckUrl, boolean protectionEnabled, String gameMode, String debugModeOverride)
	{
	}

	// Corps de requête pour PUT /api/catalogs/{kind}/{id} (écran Paramètres,
	// mode smartphone - tableaux Cartes/Visuels/Avatars) : patch partiel des
	// métadonnées d'une entrée de catalogue, jamais l'image elle-même (voir
	// CatalogService). Les clés absentes du patch laissent le champ existant
	// inchangé.
	public record CatalogEntryPatch(java.util.Map<String, Object> fields)
	{
	}

	/** Requête d'auto-inscription depuis le smartphone du joueur (étape 3, Phase B). */
	public record JoinRequest(String name, Integer declaredAge, String favoriteColor, String avatarConfigJson)
	{
	}

	public record RecordEventRequest(String type, Integer playerId, int principal, int interest, int weakCards,
			int mediumCards, int strongCards, Integer counterpartyPlayerId, int goodsFromPlayer,
			int goodsFromCounterparty, int weakCoins, int mediumCoins, int strongCoins,
			// Troc uniquement : détail par niveau donné par la CONTREPARTIE d'un
			// GOODS_TRADE - manquait ici jusqu'au 28/08/2026, malgré leur présence
			// déjà effective dans GameService.recordEvent (jamais vraiment
			// exploitable côté client faute d'un moyen de les transmettre).
			int weakGoodsFromCounterparty, int mediumGoodsFromCounterparty, int strongGoodsFromCounterparty)
	{
	}

	// Corps de requête pour POST /api/games/{id}/transactions (étape 3, mode
	// smartphone). buyerAccessToken : jeton individuel de l'acheteur (voir
	// Player.accessToken) - preuve que c'est bien lui qui initie l'achat,
	// vérifié uniquement quand la protection par code est activée (voir
	// AppSettings.protectionEnabled), exactement comme pour le PIN de partie.
	public record RecordTransactionRequest(String buyerAccessToken, Integer sellerPlayerId, Integer buyerPlayerId,
			String cardTypeId, String cardLevel, int weakCoins, int mediumCoins, int strongCoins, String nonce,
			long expiresAt, int buyerWeakGoods, int buyerMediumGoods, int buyerStrongGoods)
	{
	}

	/** Requête d'édition d'un événement existant (annuler/supprimer/éditer). tstamp
	 * est optionnel (format ISO-8601, ex. "2026-08-16T10:30:00Z") - null ou absent
	 * pour ne pas changer la date. */
	public record EditEventRequest(int principal, int interest, String tstamp, String name)
	{
	}

	// Corps de requête pour POST /api/games/{id}/trade-offers/{code}/redeem
	// (étape 3, achat de carte). buyerAccessToken : jeton individuel de
	// l'acheteur, mêmes règles que RecordTransactionRequest ci-dessus.
	public record RedeemTradeOfferRequest(Integer buyerPlayerId, String buyerAccessToken)
	{
	}

	// Corps de requête pour POST /api/games/{id}/trade-offers (étape 3, vente
	// de carte). sellerAccessToken : mêmes règles que buyerAccessToken plus
	// haut, côté vendeur cette fois. cardName : la table {code langue -> texte}
	// du catalogue "Cartes" (voir CatalogService), embarquée telle quelle pour
	// que l'acheteur affiche le nom dans SA PROPRE langue (voir player-view.js).
	public record CreateTradeOfferRequest(Integer sellerPlayerId, String sellerAccessToken, String cardTypeId,
			String cardLevel, java.util.Map<String, Object> cardName, int weakCoins, int mediumCoins, int strongCoins,
			int weakGoodsWanted, int mediumGoodsWanted, int strongGoodsWanted)
	{
	}

	// Corps de requête pour POST /api/games/{id}/trade-offers/{code}/redeem-swap
	// (étape 3, troc+smartphone, 18/09/2026) - voir GameService.recordCardSwap.
	// buyerAccessToken : même principe que RedeemTradeOfferRequest ci-dessus.
	// offeredCardTypeId/offeredCardLevel : la carte que CE joueur (celui qui
	// scanne) donne en retour - déjà sélectionnée/retournée sur son propre
	// téléphone avant de scanner (voir player-view.js), jamais choisie a
	// posteriori côté serveur.
	public record RedeemSwapOfferRequest(Integer buyerPlayerId, String buyerAccessToken, String offeredCardTypeId,
			String offeredCardLevel)
	{
	}

	// Réponse de POST /api/games/{id}/trade-offers et de
	// GET /api/games/{id}/trade-offers/{code} (avant confirmation d'achat).
	public record TradeOfferDto(String code, Integer sellerPlayerId, String sellerPlayerName, String cardTypeId,
			String cardLevel, java.util.Map<String, Object> cardName, int weakCoins, int mediumCoins, int strongCoins,
			int weakGoodsWanted, int mediumGoodsWanted, int strongGoodsWanted, long expiresAt)
	{
		static TradeOfferDto from(final String pCode, final TradeOfferService.Offer pOffer)
		{
			return new TradeOfferDto(pCode, pOffer.sellerPlayerId(), pOffer.sellerPlayerName(), pOffer.cardTypeId(),
					pOffer.cardLevel(), pOffer.cardName(), pOffer.weakCoins(), pOffer.mediumCoins(),
					pOffer.strongCoins(), pOffer.weakGoodsWanted(), pOffer.mediumGoodsWanted(),
					pOffer.strongGoodsWanted(), pOffer.expiresAtEpochMs());
		}
	}

	// Réponse de GET /api/network-info (étape 3, écran "Connexion joueurs" +
	// génération du lien personnel d'un joueur, voir app.js) : les adresses
	// locales détectées, et le port HTTPS s'il est disponible (null sinon -
	// voir SelfSignedCertService/GecoServer.mHttpsPort). Sans ce port, le
	// frontend n'a aucun moyen de savoir sur quel port se trouve le
	// connecteur HTTPS (il diffère du port HTTP normal).
	public record NetworkInfoDto(java.util.List<NetworkUtils.NetworkAddress> addresses, Integer httpsPort)
	{
	}

	// Réponse de GET /api/games/{id}/public-info (écran d'inscription joueur,
	// join.html) - remonté par un utilisateur (28/08/2026) : GET /api/games/{id}
	// (utilisée par join.html pour vérifier que la partie existe et afficher
	// son nom) est protégée par le PIN dès que la partie en a un - un joueur,
	// qui ne le connaît jamais, se voyait donc refuser jusqu'à la simple
	// CONSULTATION de l'écran d'inscription, avec un message trompeur
	// ("partie introuvable" au lieu de la vraie cause). Cette route est donc
	// volontairement PUBLIQUE (exemptée du PIN, voir checkGamePin) et ne
	// renvoie QUE l'information déjà destinée à être publique (le nom de la
	// partie affiché sur l'écran d'inscription) - jamais les joueurs, les
	// finances, ni quoi que ce soit qui justifierait la protection par PIN.
	public record PublicGameInfoDto(Integer id, String description)
	{
	}

	// Réponse de GET /api/games/{id}/leaderboard - voir GameService.computeLeaderboard.
	// value : double depuis le 19/09/2026 (remonté par l'utilisateur, PDF
	// "Retours - 20260919" : "mettre l'affichage du classement en unités
	// monétaires (il est actuellement en jetons)") - en monnaie libre/dette,
	// ce classement affichait auparavant le nombre BRUT de jetons
	// (GameService.computeTradeBalance, une valeur en jetons faibles
	// ÉQUIVALENTS, jamais convertie par "Valeur d'une pièce faible"), alors
	// que tout le reste de l'écran joueur (solde, dernière activité...)
	// affiche systématiquement des UNITÉS MONÉTAIRES (voir jetonsToMoney
	// côté client). int -> double : cette conversion peut être fractionnaire
	// dès que weakCoinValue != 1 (ex. 7 jetons à weakCoinValue=0.4 = 2.8).
	// avatarConfigJson ajouté le 24/10/2026 (PDF "Retours - 20261024", page 1 -
	// "remplacer les badges 'lettre colorée' du classement par de petits
	// portraits avatar réels") : réutilisé tel quel par buildProfileAvatarHtml()
	// côté client (player-view.js), déjà utilisé par l'écran Profil - jamais
	// recalculé séparément ici.
	public record LeaderboardEntryDto(Integer playerId, String playerName, double value, int rank,
			String avatarConfigJson)
	{
	}

	// ============ Étape 3, monnaie dette : demandes de crédit smartphone ============
	// (voir CreditRequestService pour le raisonnement complet)

	public record CreateCreditRequestRequest(Integer playerId, String playerAccessToken, int requestedPrincipal)
	{
	}

	public record ApproveCreditRequestRequest(int principal, int interest)
	{
	}

	public record CreditRequestDto(Integer id, Integer playerId, String playerName, int requestedPrincipal,
			long createdAt, String status)
	{
		static CreditRequestDto from(final CreditRequestService.Request r)
		{
			return new CreditRequestDto(r.id(), r.playerId(), r.playerName(), r.requestedPrincipal(),
					r.createdAtEpochMs(), r.status());
		}
	}

	// ============ Multi-session serveur, Phase 2 (21/09/2026) : comptes animateurs ============
	// Voir jyt.geconomicus.helper.server.auth (AnimatorService, SessionService).

	// Jamais de champ passwordHash ici : ce DTO est ce que le client reçoit en
	// JSON (après connexion, ou dans la liste des comptes pour un ADMIN) - le
	// hash n'a rien à y faire, même si techniquement inutilisable sans le sel
	// (défense en profondeur, pas de raison de l'exposer du tout).
	public record AnimatorDto(Integer id, String login, String displayName, String role, String preferredLanguage,
			String preferredGameMode)
	{
		static AnimatorDto from(final jyt.geconomicus.helper.Animator a)
		{
			return new AnimatorDto(a.getId(), a.getLogin(), a.getDisplayName(), a.getRole().name(),
					a.getPreferredLanguage(), a.getPreferredGameMode());
		}
	}

	public record LoginRequest(String login, String password)
	{
	}

	public record CreateAnimatorRequest(String login, String displayName, String password, String role)
	{
	}

	public record ResetPasswordRequest(String newPassword)
	{
	}

	// Multi-session serveur, Phase 4 (21/09/2026) : préférences personnelles
	// (voir Animator.preferredLanguage/preferredGameMode). Les deux champs
	// sont nullables : le front n'envoie que celui qu'il vient de changer
	// (voir AnimatorService.updatePreferences, qui laisse l'autre inchangé).
	public record UpdatePreferencesRequest(String preferredLanguage, String preferredGameMode)
	{
	}
}
