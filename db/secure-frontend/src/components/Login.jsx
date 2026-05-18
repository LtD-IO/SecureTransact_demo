import { useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { api } from '../api';
import { checkPrivateKeyExists, generateAndStoreVaultKeys } from '../crypto';

// We pass a function 'onLoginSuccess' so we can hand the token back to the main App!
export default function Login({ onLoginSuccess }) {
  const [username, setUsername] = useState('');
  const [status, setStatus] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // --- THE WARNING MODAL ---
  const [showWarning, setShowWarning] = useState(false);
  const [tempAuth, setTempAuth] = useState(null); // Holds the token while we wait for their decision

  const handleLogin = async () => {
    if (!username) {
      setStatus("Please enter a username first.");
      return;
    }

    setIsLoading(true);
    setStatus("Requesting secure challenge...");

    try {
      // 1. Hit the BEGIN endpoint to get the login challenge
      const beginResponse = await api.post('/login/begin', { username });
      const options = beginResponse.data;

      setStatus("Please touch your authenticator / enter PIN...");

      // 2. Pass the challenge to the browser's fingerprint scanner
      // This asks the OS: "Do you have a passkey for this website?"
      const assertionResponse = await startAuthentication({ optionsJSON: options });

      setStatus("Verifying signature and checking sign_count...");

      // 3. Send the biometric proof back to the COMPLETE endpoint
      const completeResponse = await api.post(`/login/complete?username=${username}`, assertionResponse);

      // 4. THE VAULT OPENS! We get our JWTs.
      const accessToken = completeResponse.data.access_token;

      setStatus(`✅ Success! We have the token.`);

      // --- THE SILENT UPGRADE MIGRATION ---
      setStatus("Checking cryptographic keys...");
      const hasKeys = await checkPrivateKeyExists();

      if (!hasKeys) {
        // PAUSE THE LOGIN! Show the warning and save the token for later.
        setTempAuth({ token: accessToken, user: username });
        setShowWarning(true);
        setStatus("Waiting for user confirmation...");
        setIsLoading(false);
        return; // Stop execution here!
      }

      // (They have keys) Send the token up to our Master Component (App.jsx) to hold in memory
      if (onLoginSuccess) {
        onLoginSuccess(accessToken, username);
      }

    } catch (error) {
      console.error(error);
      setStatus("❌ Login failed.");
      setIsLoading(false);
    }
  };

  // --- HANDLE THEIR DECISION ---
  const confirmNewDevice = async () => {
    setShowWarning(false);
    setIsLoading(true);
    setStatus("Generating new E2EE keys...");

    try {
      const newPublicKey = await generateAndStoreVaultKeys();
      await api.post('/device/keys/update',
        { public_key: newPublicKey },
        { headers: { Authorization: `Bearer ${tempAuth.token}` } }
      );

      // Keys upgraded! Let them in.
      if (onLoginSuccess) onLoginSuccess(tempAuth.token, tempAuth.user);
    } catch (err) {
      setStatus("❌ Failed to upgrade keys.");
    } finally {
      setIsLoading(false);
    }
  };

  const cancelLogin = () => {
    setShowWarning(false);
    setTempAuth(null);
    setStatus("Login cancelled to protect your existing files.");
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', maxWidth: '400px', marginTop: '20px' }}>
      <h2>Sign In</h2>

      <div style={{ marginBottom: '15px' }}>
        <input
          type="text"
          placeholder="Enter your username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          style={{ width: '100%', padding: '8px', boxSizing: 'border-box' }}
        />
      </div>

      <button
        onClick={handleLogin}
        disabled={isLoading}
        style={{ width: '100%', padding: '10px', cursor: isLoading ? 'not-allowed' : 'pointer', backgroundColor: '#0056b3', color: 'white', border: 'none', borderRadius: '4px' }}
      >
        {isLoading ? 'Processing...' : 'Login with Passkey'}
      </button>

      {status && (
        <p style={{ marginTop: '15px', fontWeight: 'bold', color: status.includes('Error') ? 'red' : '#333' }}>
          {status}
        </p>
        )}

        {/* --- THE WARNING MODAL --- */}
      {showWarning && (
        <div style={{ marginTop: '20px', padding: '15px', backgroundColor: '#fff3cd', color: '#856404', border: '1px solid #ffeeba', borderRadius: '4px' }}>
          <h4 style={{ margin: '0 0 10px 0' }}>⚠️ Unrecognized Browser</h4>
          <p style={{ fontSize: '0.9em' }}>
            We do not recognize this device or browser. If you are in Incognito Mode, or if you continue, <strong>your old files will become permanently unreadable.</strong>
          </p>
          <div style={{ display: 'flex', gap: '10px', marginTop: '15px' }}>
            <button onClick={cancelLogin} style={{ flex: 1, padding: '8px', background: '#6c757d', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
              Cancel
            </button>
            <button onClick={confirmNewDevice} style={{ flex: 1, padding: '8px', background: '#dc3545', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}>
              Initialize Anyway
            </button>
          </div>
        </div>
      )}
    </div>
  );
}