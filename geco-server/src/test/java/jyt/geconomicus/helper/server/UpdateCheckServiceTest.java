package jyt.geconomicus.helper.server;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import com.sun.net.httpserver.HttpServer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Remonté par l'utilisateur (31/12/2026) : "dans les paramètres, il y a la
 * possibilité de proposer les mises à jour. Je souhaite que ce champ soit
 * préremplie... avec l'URL GitHub de la dernière version release" - plutôt
 * que de faire publier à l'animateur un fichier JSON séparé au format
 * propriétaire ({@code latestVersion}/{@code downloadUrl}/{@code
 * releaseNotes}) à chaque release, UpdateCheckService comprend désormais
 * directement le format natif renvoyé par
 * https://api.github.com/repos/{owner}/{repo}/releases/latest ({@code
 * tag_name}/{@code html_url}/{@code body}), en plus de l'ancien format.
 * Utilise un vrai serveur HTTP local (JDK, pas de mock) pour servir les deux
 * formats de réponse - mêmes conditions réseau qu'en production.
 */
class UpdateCheckServiceTest
{
	private HttpServer mServer;

	@AfterEach
	void stopServer()
	{
		if (mServer != null)
			mServer.stop(0);
	}

	private String startServerServing(final String pBody, final int pStatus) throws IOException
	{
		mServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0); //$NON-NLS-1$
		mServer.createContext("/update.json", exchange -> { //$NON-NLS-1$
			final byte[] bytes = pBody.getBytes(StandardCharsets.UTF_8);
			exchange.sendResponseHeaders(pStatus, bytes.length);
			try (OutputStream os = exchange.getResponseBody())
			{
				os.write(bytes);
			}
		});
		mServer.start();
		return "http://127.0.0.1:" + mServer.getAddress().getPort() + "/update.json"; //$NON-NLS-1$ //$NON-NLS-2$
	}

	@Test
	void testFormatProprietaireInchange() throws IOException
	{
		final String url = startServerServing(
				"{\"latestVersion\":\"999.0.0\",\"downloadUrl\":\"https://example.org/x\",\"releaseNotes\":\"Notes\"}", //$NON-NLS-1$
				200);
		final UpdateCheckService.UpdateCheckResult result = new UpdateCheckService().check(url);
		assertTrue(result.success());
		assertTrue(result.updateAvailable());
		assertEquals("999.0.0", result.latestVersion()); //$NON-NLS-1$
		assertEquals("https://example.org/x", result.downloadUrl()); //$NON-NLS-1$
		assertEquals("Notes", result.releaseNotes()); //$NON-NLS-1$
	}

	@Test
	void testFormatNatifApiGitHubReleasesLatest() throws IOException
	{
		// Réponse réelle de l'API GitHub : beaucoup plus de champs que ceux
		// utilisés ici (id, assets, author...) - vérifie au passage que
		// FAIL_ON_UNKNOWN_PROPERTIES est bien désactivé, pas seulement que les
		// trois champs utiles sont lus.
		final String url = startServerServing(
				"{\"id\":123456,\"tag_name\":\"v999.0.0\","
				+ "\"html_url\":\"https://github.com/christian-michel/jegeco/releases/tag/v999.0.0\","
				+ "\"body\":\"Notes de version\",\"author\":{\"login\":\"github-actions[bot]\"},"
				+ "\"assets\":[{\"name\":\"Geconomicus-999.0.0.exe\"}]}", //$NON-NLS-1$
				200);
		final UpdateCheckService.UpdateCheckResult result = new UpdateCheckService().check(url);
		assertTrue(result.success());
		assertTrue(result.updateAvailable());
		// Le préfixe "v" conventionnel des tags GitHub est retiré, pour rester
		// comparable à AppVersion.CURRENT qui n'en porte pas.
		assertEquals("999.0.0", result.latestVersion()); //$NON-NLS-1$
		assertEquals("https://github.com/christian-michel/jegeco/releases/tag/v999.0.0", result.downloadUrl()); //$NON-NLS-1$
		assertEquals("Notes de version", result.releaseNotes()); //$NON-NLS-1$
	}

	@Test
	void testVersionActuelleOuPlusAncienneNePasSignalerUneMiseAJour() throws IOException
	{
		final String url = startServerServing(
				"{\"tag_name\":\"v0.0.1\",\"html_url\":\"https://example.org\",\"body\":\"\"}", //$NON-NLS-1$
				200);
		final UpdateCheckService.UpdateCheckResult result = new UpdateCheckService().check(url);
		assertTrue(result.success());
		assertFalse(result.updateAvailable());
	}

	@Test
	void testReponseSansLatestVersionNiTagNameEstUneErreur() throws IOException
	{
		final String url = startServerServing("{\"foo\":\"bar\"}", 200); //$NON-NLS-1$
		final UpdateCheckService.UpdateCheckResult result = new UpdateCheckService().check(url);
		assertFalse(result.success());
	}

	@Test
	void testAucuneUrlConfigureeNeTenteAucuneRequete()
	{
		final UpdateCheckService.UpdateCheckResult result = new UpdateCheckService().check("");
		assertFalse(result.checkConfigured());
		assertFalse(result.success());
	}
}
