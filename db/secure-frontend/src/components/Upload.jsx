import { useState, useEffect } from 'react';
import { api } from '../api';
import { encryptFile, getPrivateKey, importPublicKey, wrapFileKey } from '../crypto';

export default function Upload({ onUploadSuccess }) {
  const [file, setFile] = useState(null);
  const [status, setStatus] = useState('');
  const [isUploading, setIsUploading] = useState(false);

  // --- NEW STATE FOR SECURE DROP ---
  const [friends, setFriends] = useState([]);
  const [selectedReceiverId, setSelectedReceiverId] = useState('');
  const [showWarning, setShowWarning] = useState(false);

  // 1. Fetch the friends list (and their public keys) when the component loads
  useEffect(() => {
    const fetchFriends = async () => {
      try {
        const response = await api.get('/friends');
        setFriends(response.data.friends || response.data || []);
      } catch (error) {
        console.error("Could not load friends list", error);
      }
    };
    fetchFriends();
  }, []);

  const handleFileChange = (e) => {
    if (e.target.files) {
      setFile(e.target.files[0]);
      setShowWarning(false); // Reset warning if they pick a new file
    }
  };

  // 2. The Initial Button Click (Checks for the Receiver)
  const triggerUploadProcess = () => {
    if (!file) {
      setStatus("Please select a file first.");
      return;
    }
    if (!selectedReceiverId) {
      // Pause the upload and show the warning!
      setShowWarning(true);
      return;
    }
    // If they selected a friend, proceed immediately
    executeCryptographicUpload();
  };

  // 3. The Mathematical Scrambler
  const executeCryptographicUpload = async () => {
    setShowWarning(false);
    setIsUploading(true);

    try {
      setStatus("Generating AES key and scrambling file...");

      // Step A: Scramble the physical file
      const { encryptedBlob, fileKey } = await encryptFile(file);

      // Step B: Get Private Key from IndexedDB
      setStatus("Unlocking local cryptographic engine...");
      const myPrivateKey = await getPrivateKey();

      // Step C: Fetch User's own Public Key from the server to create the "Self-Wrap"
      const meResponse = await api.get('/users/me');
      const myPublicKey = await importPublicKey(meResponse.data.e2ee_ecdh_public_key);

      // The Self-Wrap: Lock a copy of the AES key for yourself so you can decrypt later (but only on this device/browser)
      const personalWrappedKey = await wrapFileKey(fileKey, myPrivateKey, myPublicKey);

      // Prepare the payload instructions for the Python Server
      // We use JSON stringify because we have to send it alongside the physical File Blob
      const transactionLedger = [
        { user_id: meResponse.data.id, wrapped_key: personalWrappedKey }
      ];

      // Step D: The Friend-Wrap (If a friend was selected)
      if (selectedReceiverId) {
        setStatus("Wrapping decryption key for receiver...");
        const receiver = friends.find(f => f.id === parseInt(selectedReceiverId));

        if (!receiver || !receiver.e2ee_ecdh_public_key) {
           throw new Error("Receiver does not have a valid E2EE key set up.");
        }

        const friendPublicKey = await importPublicKey(receiver.e2ee_ecdh_public_key);
        const friendWrappedKey = await wrapFileKey(fileKey, myPrivateKey, friendPublicKey);

        // Add the friend's locked key to the ledger!
        transactionLedger.push(
          { user_id: receiver.id, wrapped_key: friendWrappedKey }
        );
      }

      // Step E: Package it all up and send it to Python
      setStatus("Uploading secure payload to the Vault...");
      const formData = new FormData();
      formData.append("file", encryptedBlob, file.name);
      formData.append("transactions", JSON.stringify(transactionLedger));

      await api.post('/files/upload/', formData);

      setStatus(`✅ Success! File securely uploaded.`);
      setFile(null);
      setSelectedReceiverId('');
      if (onUploadSuccess) onUploadSuccess();

    } catch (error) {
      console.error(error);
      setStatus(`❌ Upload failed: ${error.message || "Cryptographic error"}`);
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', marginTop: '20px' }}>
      <h2>Secure Drop</h2>

      <input type="file" onChange={handleFileChange} style={{ marginBottom: '15px' }} />

      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Send to Friend (Optional):</label>
        <select
          value={selectedReceiverId}
          onChange={(e) => setSelectedReceiverId(e.target.value)}
          style={{ width: '100%', padding: '8px' }}
        >
          <option value="">-- Personal Vault Only --</option>
          {friends.map(friend => (
            <option key={friend.id} value={friend.id}>
              {friend.username}
            </option>
          ))}
        </select>
      </div>

      {!showWarning ? (
        <button onClick={triggerUploadProcess} disabled={isUploading} style={{ width: '100%', padding: '10px' }}>
          {isUploading ? 'Encrypting & Uploading...' : 'Upload File'}
        </button>
      ) : (
        /* --- THE ARCHITECTURAL WARNING MODAL --- */
        <div style={{ padding: '15px', backgroundColor: '#e2e3e5', border: '1px solid #d6d8db', borderRadius: '4px' }}>
          <h4 style={{ margin: '0 0 10px 0' }}>🔒 Personal Vault Upload</h4>
          <p style={{ fontSize: '0.9em' }}>
            If you do not select a receiver, <strong>only you</strong> will be able to download and decrypt this file, and <strong>only from this specific device and browser.</strong>
          </p>
          <div style={{ display: 'flex', gap: '10px', marginTop: '15px' }}>
            <button onClick={() => setShowWarning(false)} style={{ flex: 1, padding: '8px', background: '#6c757d', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
              Select Receiver
            </button>
            <button onClick={executeCryptographicUpload} style={{ flex: 1, padding: '8px', background: '#28a745', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}>
              Encrypt and Upload
            </button>
          </div>
        </div>
      )}

      <p style={{ marginTop: '15px' }}>{status}</p>
    </div>
  );
}