import axios from 'axios';

// Create a custom instance of Axios
export const api = axios.create({
    baseURL: 'http://localhost:8000', // Point it to your Python server
    withCredentials: true // CRITICAL: Tells the browser to always send our HttpOnly refresh cookie!
});

// --- THE AXIOS INTERCEPTOR ---
// This listens to every single response coming BACK from FastAPI

api.interceptors.response.use(
  (response) => {
    return response;
  },
  async (error) => {
    const originalRequest = error.config;

    // We only intercept if it's a 401, it hasn't been retried, AND it's NOT the /refresh endpoint
    if (error.response && error.response.status === 401 && !originalRequest._retry && originalRequest.url !== '/refresh') {
      originalRequest._retry = true;

      try {
        console.log("Interceptor: Token expired! Running to the ticket booth...");
        const refreshResponse = await api.post('/refresh');
        const newAccessToken = refreshResponse.data.access_token;
        console.log("Interceptor: Got a new ticket! Retrying the upload...");

        api.defaults.headers.common['Authorization'] = `Bearer ${newAccessToken}`;
        originalRequest.headers['Authorization'] = `Bearer ${newAccessToken}`;

        return api(originalRequest);

      } catch (refreshError) {
        console.error("Interceptor: The 24-hour cookie is dead. User must log in manually.");
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);