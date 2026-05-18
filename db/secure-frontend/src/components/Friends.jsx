import { useState, useEffect } from 'react';
import { api } from '../api';

export default function Friends() {
  const [friends, setFriends] = useState([]);
  const [pendingRequests, setPendingRequests] = useState([]);
  const [searchUsername, setSearchUsername] = useState('');

  // UI States
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(null); // { type: 'success' | 'error', text: '...' }

  // 1. Fetch both lists from the server
  const fetchSocialData = async () => {
    setLoading(true);
    try {
      const [friendsRes, pendingRes] = await Promise.all([
        api.get('/friends/'),
        api.get('/friends/pending')
      ]);
      setFriends(friendsRes.data.friends);
      setPendingRequests(pendingRes.data.pending_requests);
    } catch (err) {
      console.error("Failed to fetch social data", err);
    } finally {
      setLoading(false);
    }
  };

  // Run once when the component loads
  useEffect(() => {
    fetchSocialData();
  }, []);

  // 2. Send a new friend request
  const handleSendRequest = async (e) => {
    e.preventDefault();
    if (!searchUsername.trim()) return;

    try {
      const res = await api.post('/friends/request', { username: searchUsername });
      setMessage({ type: 'success', text: res.data.message });
      setSearchUsername(''); // Clear the input box
    } catch (err) {
      // Display the specific error message from FastAPI (e.g., "User not found")
      const errorText = err.response?.data?.detail || "Failed to send request.";
      setMessage({ type: 'error', text: errorText });
    }

    // Clear message after 4 seconds
    setTimeout(() => setMessage(null), 4000);
  };

  // 3. Accept or Reject incoming requests
  const handleAction = async (username, action) => {
    try {
      // action will be either 'accept' or 'reject'
      const res = await api.post(`/friends/${action}`, { username });
      setMessage({ type: 'success', text: res.data.message });

      // Refresh the lists to instantly move them from Pending to Friends (or remove them)
      fetchSocialData();
    } catch (err) {
      setMessage({ type: 'error', text: "Something went wrong." });
    }
    setTimeout(() => setMessage(null), 4000);
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', borderRadius: '8px', marginTop: '20px', backgroundColor: '#fff' }}>
      <h3 style={{ margin: '0 0 15px 0' }}>Network & Friends</h3>

      {/* --- NOTIFICATION MESSAGES --- */}
      {message && (
        <div style={{
          padding: '10px',
          marginBottom: '15px',
          borderRadius: '4px',
          backgroundColor: message.type === 'success' ? '#d4edda' : '#f8d7da',
          color: message.type === 'success' ? '#155724' : '#721c24'
        }}>
          {message.text}
        </div>
      )}

      {/* --- SECTION 1: ADD FRIEND --- */}
      <form onSubmit={handleSendRequest} style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
        <input
          type="text"
          placeholder="Enter username to add..."
          value={searchUsername}
          onChange={(e) => setSearchUsername(e.target.value)}
          style={{ flex: 1, padding: '8px', borderRadius: '4px', border: '1px solid #ccc' }}
        />
        <button type="submit" style={{ padding: '8px 16px', backgroundColor: '#007bff', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
          Send Request
        </button>
      </form>

      {loading ? (
        <p>Loading network...</p>
      ) : (
        <div style={{ display: 'flex', gap: '20px' }}>

          {/* --- SECTION 2: PENDING REQUESTS --- */}
          <div style={{ flex: 1, borderRight: '1px solid #eee', paddingRight: '20px' }}>
            <h4 style={{ borderBottom: '2px solid #ffc107', paddingBottom: '5px' }}>Pending Requests</h4>
            {pendingRequests.length === 0 ? (
              <p style={{ color: '#666', fontSize: '0.9em' }}>No incoming requests.</p>
            ) : (
              <ul style={{ listStyleType: 'none', padding: 0 }}>
                {pendingRequests.map(req => (
                  <li key={req.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', padding: '10px', backgroundColor: '#f9f9f9', borderRadius: '4px' }}>
                    <strong>{req.username}</strong>
                    <div style={{ display: 'flex', gap: '5px' }}>
                      <button onClick={() => handleAction(req.username, 'accept')} style={{ background: '#28a745', color: 'white', border: 'none', padding: '5px 10px', borderRadius: '3px', cursor: 'pointer' }}>✓</button>
                      <button onClick={() => handleAction(req.username, 'reject')} style={{ background: '#dc3545', color: 'white', border: 'none', padding: '5px 10px', borderRadius: '3px', cursor: 'pointer' }}>✕</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* --- SECTION 3: MY FRIENDS --- */}
          <div style={{ flex: 1 }}>
            <h4 style={{ borderBottom: '2px solid #28a745', paddingBottom: '5px' }}>My Friends</h4>
            {friends.length === 0 ? (
              <p style={{ color: '#666', fontSize: '0.9em' }}>You haven't added any friends yet.</p>
            ) : (
              <ul style={{ listStyleType: 'none', padding: 0 }}>
                {friends.map(friend => (
                  <li key={friend.username} style={{ padding: '10px 0', borderBottom: '1px solid #eee' }}>
                    👤 <strong>{friend.username}</strong>
                  </li>
                ))}
              </ul>
            )}
          </div>

        </div>
      )}
    </div>
  );
}