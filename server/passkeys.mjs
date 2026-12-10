import { randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { fault } from './http.mjs';

/**
 * Passkeys (WebAuthn) for the login: a security key, Face ID, Touch ID or Windows Hello.
 *
 * A passkey is added from admin while logged in and is bound to the site's host name, so it only
 * works on the public origin. Signing in with one needs no password. Only the public key is
 * stored; the private key never leaves the device.
 */
const challengeMinutes = 5;
const maxPending = 100;
const credentialId = /^[A-Za-z0-9_-]{16,1024}$/;

export function passkeysStore(db, { origin, username }) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_passkeys(id TEXT PRIMARY KEY, public_key BLOB NOT NULL,
    counter INTEGER NOT NULL, transports TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL,
    last_used TEXT)`);
  const rpID = new URL(origin).hostname;
  // Login challenges wait here until the browser answers; each can be used once.
  const pending = new Map();

  const rows = () => db.prepare('SELECT * FROM admin_passkeys ORDER BY created').all();
  const list = () =>
    rows().map(({ id, name, created, last_used }) => ({ id, name, created, lastUsed: last_used }));
  const toCredential = row => ({
    id: row.id,
    publicKey: new Uint8Array(row.public_key),
    counter: row.counter,
    transports: JSON.parse(row.transports),
  });

  return {
    list,
    count: () => db.prepare('SELECT COUNT(*) AS n FROM admin_passkeys').get().n,

    /** Options for adding a passkey; the challenge is kept in the admin session. */
    async registrationOptions(session) {
      const options = await generateRegistrationOptions({
        rpName: 'Slides',
        rpID,
        userName: username,
        userDisplayName: `Slides (${username})`,
        userID: new TextEncoder().encode('slides-admin'),
        attestationType: 'none',
        excludeCredentials: rows().map(row => ({ id: row.id, transports: JSON.parse(row.transports) })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      session.passkeyChallenge = {
        challenge: options.challenge,
        expires: Date.now() + challengeMinutes * 60000,
      };
      return options;
    },

    async register(session, body) {
      const expected = session.passkeyChallenge;
      delete session.passkeyChallenge;
      if (!expected || expected.expires < Date.now())
        throw fault(400, 'Försöket tog för lång tid. Försök igen.');
      const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
      let result;
      try {
        result = await verifyRegistrationResponse({
          response: body.credential,
          expectedChallenge: expected.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
        });
      } catch {
        throw fault(400, 'Passkeyn kunde inte verifieras.');
      }
      if (!result.verified) throw fault(400, 'Passkeyn kunde inte verifieras.');
      const { credential } = result.registrationInfo;
      db.prepare(
        'INSERT INTO admin_passkeys(id,public_key,counter,transports,name,created) VALUES(?,?,?,?,?,?)',
      ).run(
        credential.id,
        Buffer.from(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        name || 'Passkey',
        new Date().toISOString(),
      );
      return list();
    },

    remove(id) {
      if (typeof id !== 'string' || !credentialId.test(id)) throw fault(400, 'Ogiltig passkey.');
      db.prepare('DELETE FROM admin_passkeys WHERE id=?').run(id);
      return list();
    },

    /** Options for signing in. The browser offers the passkeys it has for this site. */
    async authenticationOptions() {
      const now = Date.now();
      for (const [key, value] of pending) if (value.expires < now) pending.delete(key);
      if (pending.size >= maxPending) pending.delete(pending.keys().next().value);
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
      const request = randomBytes(16).toString('hex');
      pending.set(request, { challenge: options.challenge, expires: now + challengeMinutes * 60000 });
      return { request, options };
    },

    /** True when the answer is a valid signature by a stored passkey; the challenge is used up. */
    async authenticate(body) {
      const expected = typeof body.request === 'string' && pending.get(body.request);
      if (expected) pending.delete(body.request);
      const id = body.credential?.id;
      const row =
        typeof id === 'string' && credentialId.test(id)
          ? db.prepare('SELECT * FROM admin_passkeys WHERE id=?').get(id)
          : null;
      if (!expected || expected.expires < Date.now() || !row) return false;
      try {
        const result = await verifyAuthenticationResponse({
          response: body.credential,
          expectedChallenge: expected.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          credential: toCredential(row),
          requireUserVerification: true,
        });
        if (!result.verified) return false;
        db.prepare('UPDATE admin_passkeys SET counter=?, last_used=? WHERE id=?').run(
          result.authenticationInfo.newCounter,
          new Date().toISOString(),
          row.id,
        );
        return true;
      } catch {
        return false;
      }
    },
  };
}
