import { useState } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import { api } from '../api';
import { generateAndStoreVaultKeys } from '../crypto';

export default function Register() {
  const [username, setUsername] = useState('');
  const [status, setStatus] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleRegister = async () => {
    if (!username) {
      setStatus("Please enter a username first.");
      return;
    }

    setIsLoading(true);
    setStatus("Generating secure challenge...");

    try {
      // 1. Hit the BEGIN endpoint to get the challenge
      const beginResponse = await api.post('/register/begin', { username });
      const options = beginResponse.data;

      setStatus("Please touch your authenticator / use FaceID...");

      // 2. Pass the challenge to the TPM and get the attestation response
      // Trigger the native popup on your OS!
      const attestationResponse = await startRegistration({ optionsJSON: options });

      // --- NEW E2EE LOGIC ---
      setStatus("Generating End-to-End Encryption Keys...");
      // This buries the Private Key and hands us the Public Key
      const publicKeyString = await generateAndStoreVaultKeys();

      setStatus("Verifying cryptographic signature with server...");

      // Send BOTH the WebAuthn proof AND the new Public Key to Python!
      const completeResponse = await api.post(`/register/complete?username=${username}`, {
        attestation: attestationResponse, // The FaceID proof
        public_key: publicKeyString       // The E2EE padlock
      });

      setStatus(`✅ Success! ${completeResponse.data.message}`);

    } catch (error) {
      console.error("Registration failed:", error);
      // Clean up error messages from FastAPI if they exist
      if (error.response && error.response.data) {
        setStatus(`❌ Error: ${error.response.data.detail}`);
      } else {
        setStatus(`❌ Error: ${error.message}`);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', maxWidth: '400px', marginTop: '20px' }}>
      <h2>Create Passwordless Account</h2>

      <div style={{ marginBottom: '15px' }}>
        <input
          type="text"
          placeholder="Enter a unique username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          style={{ width: '100%', padding: '8px', boxSizing: 'border-box' }}
        />
      </div>

      <button
        onClick={handleRegister}
        disabled={isLoading}
        style={{ width: '100%', padding: '10px', cursor: isLoading ? 'not-allowed' : 'pointer' }}
      >
        {isLoading ? 'Processing...' : 'Register with Passkey'}
      </button>

      {status && (
        <p style={{ marginTop: '15px', fontWeight: 'bold', color: status.includes('Error') ? 'red' : '#333' }}>
          {status}
        </p>
      )}
    </div>
  );
}