import { useState, useEffect } from 'react';
import { api } from '../api';
import { getPrivateKey, importPublicKey, unwrapFileKey, decryptFile } from '../crypto';

export default function Inbox() {
  const [incomingFiles, setIncomingFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [activeDownload, setActiveDownload] = useState(null);

  const fetchInbox = async () => {
    try {
      const res = await api.get('/files/shared-with-me');
      setIncomingFiles(res.data.shared_files);
    } catch (err) {
      console.error("Failed to fetch inbox", err);
    } finally {
      setLoading(false);
    }
  };

  // Run once when component loads
  useEffect(() => {
    fetchInbox();
  }, []);

  const handleDownload = async (item) => {

    setActiveDownload(item.transaction_id);
    setStatus(`Decrypting ${item.filename}...`);

    try {
      // Step A: Download the raw scrambled blob
      const res = await api.get(`/files/download/${item.file_id}`, { responseType: 'blob' });
      const encryptedBlob = new Blob([res.data]);

      // Step B: Recreate the Shared Secret
      const myPrivateKey = await getPrivateKey();
      const senderPublicKey = await importPublicKey(item.sender_public_key);

      // Step C: Unwrap the AES Key
      const unlockedAesKey = await unwrapFileKey(item.wrapped_key, myPrivateKey, senderPublicKey);

      // Step D: Unscramble the File
      const decryptedBlob = await decryptFile(encryptedBlob, unlockedAesKey);

      // Step E: Trigger the browser download for the CLEAN file
      const url = window.URL.createObjectURL(decryptedBlob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', item.filename);
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);

      setStatus('✅ Decrypted successfully!');
      setTimeout(() => {
        setStatus('');
        fetchInbox(); // Refresh to remove the downloaded file
      }, 2000);

    } catch (err) {
      console.error("Decryption failed", err);
      setStatus('❌ Decryption failed. Keys may be out of sync.');
      setTimeout(() => setStatus(''), 4000);
    } finally {
      setActiveDownload(null);
    }
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', backgroundColor: '#fff', marginTop: '20px' }}>
      <h3 style={{ margin: '0 0 15px 0', color: '#dc3545' }}>📥 Secure Inbox</h3>

      {/* Feedback Status */}
      {status && <p style={{ color: '#0056b3', fontWeight: 'bold' }}>{status}</p>}

      {loading ? (
        <p>Checking for secure drops...</p>
      ) : incomingFiles.length === 0 ? (
        <p style={{ color: '#666' }}>No incoming files.</p>
      ) : (
        <ul style={{ listStyleType: 'none', padding: 0, margin: 0 }}>
          {incomingFiles.map(item => (
            <li key={item.transaction_id} style={{ borderBottom: '1px solid #eee', padding: '15px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong>{item.filename}</strong>
                <br/>
                <small style={{ color: '#888' }}>Size: {item.size_mb} MB</small>
                <br/>
                <small style={{ color: '#6f42c1', fontWeight: 'bold' }}>Sender: {item.sender}</small>
              </div>

              {/* Pass the entire 'item' object here */}
              <button
                onClick={() => handleDownload(item)}
                disabled={activeDownload === item.transaction_id}
                style={{
                  padding: '8px 15px',
                  background: activeDownload === item.transaction_id ? '#6c757d' : '#28a745',
                  color: 'white',
                  border: 'none',
                  borderRadius: '4px',
                  cursor: activeDownload === item.transaction_id ? 'not-allowed' : 'pointer'
                }}
              >
                {activeDownload === item.transaction_id ? 'Decrypting...' : 'Decrypt & Download'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}