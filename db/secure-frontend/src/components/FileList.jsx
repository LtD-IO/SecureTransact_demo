import { useState, useEffect } from 'react';
import { api } from '../api';

export default function FileList({ refreshTrigger }) {
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);

  // --- SHARE UI STATE ---
  const [sharingFileId, setSharingFileId] = useState(null);
  const [friends, setFriends] = useState([]);
  const [selectedFriend, setSelectedFriend] = useState('');
  const [shareMessage, setShareMessage] = useState(null);

  const fetchFiles = async () => {
    try {
      // Assuming you have a GET /files/ endpoint to list your files!
      const res = await api.get('/files/');
      setFiles(res.data.files || res.data); // Adjust based on your FastAPI return shape
    } catch (err) {
      console.error("Failed to fetch files", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFiles();
  }, [refreshTrigger]);

  // --- 1. OPEN THE SHARE PANEL ---
  const handleOpenShare = async (fileId) => {
    // Toggle it closed if we click the same button again
    if (sharingFileId === fileId) {
      setSharingFileId(null);
      return;
    }

    setSharingFileId(fileId);
    setShareMessage(null);

    // Fetch the freshest friends list so we know who we can share with!
    try {
      const res = await api.get('/friends/');
      const myFriends = res.data.friends;
      setFriends(myFriends);
      if (myFriends.length > 0) {
        setSelectedFriend(myFriends[0].username); // Default to the first friend
      }
    } catch (err) {
      console.error("Failed to fetch friends for sharing", err);
    }
  };

  // --- 2. EXECUTE THE SHARE ---
  const handleShareSubmit = async (e) => {
    e.preventDefault(); // Stop the browser from refreshing!
    setShareMessage(null);

    try {
      const res = await api.post('/files/share', {
        file_id: sharingFileId,
        username: selectedFriend
      });

      setShareMessage({ type: 'success', text: res.data.message });

      // Close the panel automatically after 2 seconds on success
      setTimeout(() => {
        setSharingFileId(null);
        setShareMessage(null);
      }, 2000);

    } catch (err) {
      setShareMessage({
        type: 'error',
        text: err.response?.data?.detail || "Failed to share file."
      });
    }
  };

  // --- 4. THE MANUAL KILL SWITCH ---
  const handleDelete = async (fileId) => {
    // Add a safety check so they don't misclick!
    const isConfirmed = window.confirm("Are you sure you want to permanently delete this file? This will instantly revoke access for anyone you shared it with and the file will be permanently deleted in the next couple of minutes.");

    if (!isConfirmed) return;

    try {
      await api.delete(`/files/${fileId}`);
      // Refresh the list immediately so the file vanishes from the screen
      fetchFiles();
    } catch (err) {
      console.error("Failed to delete file", err);
      alert("Failed to delete the file. It may have already been removed.");
    }
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', backgroundColor: '#fff' }}>
      <h3 style={{ margin: '0 0 15px 0' }}>My Vault</h3>

      {loading ? (
        <p>Loading files...</p>
      ) : files.length === 0 ? (
        <p style={{ color: '#666' }}>Your vault is empty.</p>
      ) : (
        <ul style={{ listStyleType: 'none', padding: 0, margin: 0 }}>
          {files.map(file => (
            <li key={file.id} style={{ borderBottom: '1px solid #eee', padding: '15px 0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong>{file.filename}</strong>
                  <br/>
                  <small style={{ color: '#888' }}>Size: {file.size_mb} MB</small>
                </div>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    onClick={() => handleOpenShare(file.id)}
                    style={{ padding: '6px 12px', backgroundColor: '#6f42c1', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                  >
                    {sharingFileId === file.id ? 'Cancel' : 'Share'}
                  </button>
                  <button
                    onClick={() => handleDelete(file.id)}
                    style={{ padding: '6px 12px', backgroundColor: '#dc3545', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
                  >
                  Delete
                  </button>
                </div>
              </div>

              {/* --- THE INLINE SHARE PANEL --- */}
              {sharingFileId === file.id && (
                <div style={{ marginTop: '15px', padding: '15px', backgroundColor: '#f8f9fa', borderLeft: '4px solid #6f42c1', borderRadius: '4px' }}>
                  <h5 style={{ margin: '0 0 10px 0' }}>Share this file</h5>

                  {friends.length === 0 ? (
                    <p style={{ margin: 0, color: '#dc3545', fontSize: '0.9em' }}>You need to add friends before you can share files!</p>
                  ) : (
                    <form onSubmit={handleShareSubmit} style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                      <select
                        value={selectedFriend}
                        onChange={(e) => setSelectedFriend(e.target.value)}
                        style={{ padding: '8px', borderRadius: '4px', border: '1px solid #ccc', flex: 1 }}
                      >
                        {friends.map(friend => (
                          <option key={friend.id} value={friend.username}>
                            {friend.username}
                          </option>
                        ))}
                      </select>
                      <button type="submit" style={{ padding: '8px 16px', backgroundColor: '#007bff', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
                        Confirm Share
                      </button>
                    </form>
                  )}

                  {/* Share Notification Message */}
                  {shareMessage && (
                    <div style={{
                      marginTop: '10px',
                      padding: '8px',
                      borderRadius: '4px',
                      backgroundColor: shareMessage.type === 'success' ? '#d4edda' : '#f8d7da',
                      color: shareMessage.type === 'success' ? '#155724' : '#721c24',
                      fontSize: '0.9em'
                    }}>
                      {shareMessage.text}
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}