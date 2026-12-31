package jyt.geconomicus.helper.server;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Réglages globaux de l'application (écran Paramètres) : langue par défaut,
 * coupure du son, volume sonore. Persistés dans un simple fichier JSON sur le
 * disque de la machine hôte - même principe que
 * {@link jyt.geconomicus.helper.server.plugins.PluginPreferences} : ce n'est
 * pas une donnée de partie, c'est une préférence globale de l'installation.
 */
public class AppSettings
{
	private static final String DEFAULT_LANGUAGE = "fr"; //$NON-NLS-1$

	private final Path mFile;
	private String mDefaultLanguage = DEFAULT_LANGUAGE;
	private boolean mSoundMuted;
	private int mSoundVolume = 100;
	// Remonté par un utilisateur : URL (encore inconnue au moment de l'écriture
	// de ce code) d'un fichier JSON décrivant la dernière version disponible -
	// voir UpdateCheckService. Vide par défaut : la vérification reste
	// silencieusement désactivée tant que l'animateur n'a pas renseigné une URL
	// dans les Paramètres.
	private String mUpdateCheckUrl = ""; //$NON-NLS-1$
	// Remonté par un utilisateur : protection par code PIN (par partie) et jeton
	// individuel (par joueur) - voir Game.pin, Player.accessToken,
	// GecoServer (vérification sur les routes /api/games/{id}/*). Désactivée
	// par défaut : ne change rien pour les installations existantes tant que
	// l'animateur ne l'active pas explicitement.
	private boolean mProtectionEnabled;
	// Étape 3 : bascule "classique" (cartes/jetons physiques, comportement
	// historique inchangé) / "smartphone" (chaque joueur avec son téléphone) -
	// choix exclusif par bouton radio (écran Paramètres), pas une case à
	// cocher indépendante. Voir GecoServer pour la validation des valeurs
	// acceptées. "smartphone" par défaut depuis le 18/09/2026 (remonté par
	// l'utilisateur, PDF "Ajustements... smartphone et classique" : "passer la
	// case à cocher sur 'Smartphone' par défaut au lieu de 'Classique' par
	// défaut") - ne change rien pour les installations existantes : ce champ
	// n'est utilisé que tant qu'aucune valeur n'a encore été enregistrée dans
	// le fichier de réglages (voir load() ci-dessous), jamais pour écraser un
	// choix déjà fait par l'animateur.
	public static final String GAME_MODE_CLASSIC = "classique"; //$NON-NLS-1$
	public static final String GAME_MODE_SMARTPHONE = "smartphone"; //$NON-NLS-1$
	private String mGameMode = GAME_MODE_SMARTPHONE;
	// Remonté par l'utilisateur (31/12/2026) : le journal d'erreurs/badge 🐞
	// (voir pushDebugLog() dans app.js/player-view.js) tournait jusqu'ici en
	// permanence, qu'on soit en développement (run.sh) ou dans un paquet
	// installé (.exe/.deb/...) - souhait explicite de pouvoir le désactiver
	// pour les versions release. null = automatique (suit GecoServer.
	// RELEASE_BUILD, lui-même posé par la variable d'environnement
	// GECO_RELEASE_BUILD que seuls les paquets CI définissent, jamais
	// run.sh) ; "true"/"false" = forçage explicite par l'animateur depuis
	// l'écran Paramètres, prioritaire sur RELEASE_BUILD (utile pour
	// diagnostiquer un bug signalé sur une installation release).
	private String mDebugModeOverride;

	public AppSettings(final Path pFile)
	{
		mFile = pFile;
		load();
	}

	private void load()
	{
		if (!Files.isRegularFile(mFile))
			return; // pas encore de réglages enregistrés - on garde les valeurs par défaut
		try
		{
			final Data data = new ObjectMapper().readValue(mFile.toFile(), Data.class);
			if ((data.defaultLanguage != null) && !data.defaultLanguage.isBlank())
				mDefaultLanguage = data.defaultLanguage;
			mSoundMuted = data.soundMuted;
			mSoundVolume = clampVolume(data.soundVolume);
			if (data.updateCheckUrl != null)
				mUpdateCheckUrl = data.updateCheckUrl;
			mProtectionEnabled = data.protectionEnabled;
			if ((data.gameMode != null) && (GAME_MODE_CLASSIC.equals(data.gameMode) || GAME_MODE_SMARTPHONE.equals(data.gameMode)))
				mGameMode = data.gameMode;
			if ("true".equals(data.debugModeOverride) || "false".equals(data.debugModeOverride)) //$NON-NLS-1$ //$NON-NLS-2$
				mDebugModeOverride = data.debugModeOverride;
		}
		catch (final IOException e)
		{
			System.out.println("Réglages illisibles (" + mFile + "), on repart des valeurs par défaut : " //$NON-NLS-1$ //$NON-NLS-2$
					+ e.getMessage());
		}
	}

	private void save()
	{
		try
		{
			if (mFile.getParent() != null)
				Files.createDirectories(mFile.getParent());
			final Data data = new Data();
			data.defaultLanguage = mDefaultLanguage;
			data.soundMuted = mSoundMuted;
			data.soundVolume = mSoundVolume;
			data.updateCheckUrl = mUpdateCheckUrl;
			data.protectionEnabled = mProtectionEnabled;
			data.gameMode = mGameMode;
			data.debugModeOverride = mDebugModeOverride;
			new ObjectMapper().writerWithDefaultPrettyPrinter().writeValue(mFile.toFile(), data);
		}
		catch (final IOException e)
		{
			System.out.println("Impossible d'enregistrer les réglages (" + mFile + ") : " + e.getMessage()); //$NON-NLS-1$ //$NON-NLS-2$
		}
	}

	private static int clampVolume(final int pVolume)
	{
		return Math.max(0, Math.min(100, pVolume));
	}

	public String getDefaultLanguage()
	{
		return mDefaultLanguage;
	}

	public void setDefaultLanguage(final String pDefaultLanguage)
	{
		mDefaultLanguage = (pDefaultLanguage == null) || pDefaultLanguage.isBlank() ? DEFAULT_LANGUAGE
				: pDefaultLanguage;
		save();
	}

	public boolean isSoundMuted()
	{
		return mSoundMuted;
	}

	public void setSoundMuted(final boolean pSoundMuted)
	{
		mSoundMuted = pSoundMuted;
		save();
	}

	public int getSoundVolume()
	{
		return mSoundVolume;
	}

	public void setSoundVolume(final int pSoundVolume)
	{
		mSoundVolume = clampVolume(pSoundVolume);
		save();
	}

	public String getUpdateCheckUrl()
	{
		return mUpdateCheckUrl;
	}

	public void setUpdateCheckUrl(final String pUpdateCheckUrl)
	{
		mUpdateCheckUrl = pUpdateCheckUrl == null ? "" : pUpdateCheckUrl.trim(); //$NON-NLS-1$
		save();
	}

	public boolean isProtectionEnabled()
	{
		return mProtectionEnabled;
	}

	public void setProtectionEnabled(final boolean pProtectionEnabled)
	{
		mProtectionEnabled = pProtectionEnabled;
		save();
	}

	public String getGameMode()
	{
		return mGameMode;
	}

	/** Ignore silencieusement toute valeur autre que "classique"/"smartphone" (garde-fou identique à {@link #load()}). */
	public void setGameMode(final String pGameMode)
	{
		if (GAME_MODE_CLASSIC.equals(pGameMode) || GAME_MODE_SMARTPHONE.equals(pGameMode))
			mGameMode = pGameMode;
		save();
	}

	/** null (automatique) ou "true"/"false" (forçage explicite). */
	public String getDebugModeOverride()
	{
		return mDebugModeOverride;
	}

	/** "true"/"false" pour forcer, toute autre valeur (dont "auto"/null) revient à l'automatique. */
	public void setDebugModeOverride(final String pDebugModeOverride)
	{
		mDebugModeOverride = ("true".equals(pDebugModeOverride) || "false".equals(pDebugModeOverride)) //$NON-NLS-1$ //$NON-NLS-2$
				? pDebugModeOverride : null;
		save();
	}

	// Simple structure de (dé)sérialisation JSON - volontairement minimale.
	private static class Data
	{
		public String defaultLanguage;
		public boolean soundMuted;
		public int soundVolume = 100;
		public String updateCheckUrl;
		public boolean protectionEnabled;
		public String gameMode;
		public String debugModeOverride;
	}
}
