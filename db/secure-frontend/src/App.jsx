import { useState, useEffect } from 'react'
import { api } from './api'
import Register from './components/Register'
import Login from './components/Login'
import Upload from './components/Upload'
import FileList from './components/FileList';
import Friends from './components/Friends';
import Inbox from './components/Inbox';

function App() {
  // Global memory for our App!
  const [token, setToken] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [vaultRefreshTrigger, setVaultRefreshTrigger] = useState(0);

  // This function gets called by Login.jsx when the math succeeds
  const handleLoginSuccess = (jwt, username) => {
    setToken(jwt);
    setCurrentUser(username);

    // We attach the token to our 'api' radio!
    // Now, every future request will automatically show the Bouncer the badge.
    api.defaults.headers.common['Authorization'] = `Bearer ${jwt}`;
  };

  const handleLogout = async () => {
    try {
        // 1. Kills the 24-hour HttpOnly cookie on Python
        await api.post('/logout');
    } catch (error) {
        console.error("Logout failed on server:", error);
    } finally {
        // 2. Kills the short-term Access Token in React
        setToken(null);
        setCurrentUser(null);

        // 3. Kills the token in Axios's memory
        delete api.defaults.headers.common['Authorization'];
    }
  };

  // The "Wake Up" Routine
  useEffect(() => {
    const attemptSilentRefresh = async () => {
      try {
        // Ping Python /refresh endpoint.
        // Axios will automatically include the HttpOnly cookie in this request!
        const response = await api.post('/refresh');

        // If the Bouncer approves the cookie, we get a fresh Access Token!
        const newAccessToken = response.data.access_token;
        const recoveredUsername = response.data.username || "Vault User";

        handleLoginSuccess(newAccessToken, recoveredUsername);
      } catch (error) {
        // If it fails (cookie expired or missing), we just do nothing and let them see the Login screen.
        console.log("Silent refresh failed. User needs to log in manually.");
      }
    };

    // Run this function the moment the app boots up!
    attemptSilentRefresh();
  }, []); // Only run this ONCE when the page first loads


  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif', maxWidth: '800px', margin: '0 auto' }}>
      <h1>My Secure File Vault</h1>

      {/* If we DO NOT have a token, show the Login/Register screens */}
      {!token ? (
        <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
          <Login onLoginSuccess={handleLoginSuccess} />
          <Register />
        </div>
      ) : (
        /* If we DO have a token, show the Vault! */
        <div style={{ padding: '20px', backgroundColor: '#e8f5e9', borderRadius: '8px', marginTop: '20px' }}>
          <h2>Welcome, {currentUser}!</h2>

          {/* THE VAULT DASHBOARD */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
          <div>
            <Upload onUploadSuccess={() => setVaultRefreshTrigger(prev => prev + 1)} />
            <FileList refreshTrigger={vaultRefreshTrigger} />
          </div>
          <div>
            <Friends />
            <Inbox />
          </div>
        </div>
          <button onClick={handleLogout} style={{ padding: '8px 16px', marginTop: '10px' }}>
            Logout
          </button>
        </div>
      )}
    </div>
  )
}

export default App