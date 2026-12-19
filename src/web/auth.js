// Reviewer sign-in: OIDC code flow + PKCE against Keycloak's access-review
// client. Only the reviewer's username is kept in the session; the app needs
// no API token for the user (the bot has its own client).
import * as oidc from 'openid-client';

export async function createAuth(cfg) {
  const k = cfg.keycloak;
  const options = k.issuer.startsWith('http://') ? { execute: [oidc.allowInsecureRequests] } : undefined;
  const config = await oidc.discovery(new URL(k.issuer), k.reviewClientId, k.reviewClientSecret, undefined, options);
  const redirectUri = `${cfg.publicUrl}/callback`;

  async function login(req, res) {
    const verifier = oidc.randomPKCECodeVerifier();
    req.session.pending = { verifier, state: oidc.randomState(), nonce: oidc.randomNonce() };
    res.redirect(oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: 'openid profile',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state: req.session.pending.state,
      nonce: req.session.pending.nonce,
    }).href);
  }

  async function callback(req, res) {
    const pending = req.session.pending;
    if (!pending) return res.status(400).send('No sign-in in progress. Start again from the home page.');
    delete req.session.pending;
    const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, cfg.publicUrl), {
      pkceCodeVerifier: pending.verifier,
      expectedState: pending.state,
      expectedNonce: pending.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.user = { username: claims.preferred_username, name: claims.name ?? claims.preferred_username };
    req.session.idToken = tokens.id_token;
    res.redirect('/');
  }

  function logout(req, res) {
    const idToken = req.session.idToken;
    req.session.destroy(() => {
      if (!idToken) return res.redirect('/');
      res.redirect(oidc.buildEndSessionUrl(config, { id_token_hint: idToken, post_logout_redirect_uri: `${cfg.publicUrl}/` }).href);
    });
  }

  return { login, callback, logout };
}
