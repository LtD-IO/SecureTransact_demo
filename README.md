
#                          SecureTransact APPLICATION

-------------------------------------------------------------------------------
1. IMPORTANT DISCLAIMER
-------------------------------------------------------------------------------
This project is for EDUCATIONAL AND LEARNING PURPOSES ONLY. 
- It is not intended for production use.
- It is not actively maintained.
- It has not undergone a formal security audit.
- Do not host this application in a live environment or use it to store 
  sensitive data.

-------------------------------------------------------------------------------
2. PROJECT OVERVIEW
-------------------------------------------------------------------------------
SecureTransact is a full-stack web application designed to demonstrate 
End-to-End Encryption (E2EE) and Passwordless Authentication. The system 
allows users to upload files that are encrypted locally in the browser 
before being sent to the server.

-------------------------------------------------------------------------------
3. TECHNOLOGY STACK
-------------------------------------------------------------------------------
- BACKEND: FastAPI (Python), SQLAlchemy, SQLite
- FRONTEND: React (Vite), Axios, Web Crypto API
- AUTHENTICATION: WebAuthn (FIDO2), JWT (Access/Refresh Tokens)
- CRYPTOGRAPHY: AES-GCM (256-bit), ECDH (P-256 Curve), AES-KW

-------------------------------------------------------------------------------
4. CORE FEATURES
-------------------------------------------------------------------------------
* PASSWORDLESS LOGIN: Uses hardware security keys or biometrics via WebAuthn.
* E2EE: Files are encrypted on the client side; the server never sees raw data.
* SECURE KEY EXCHANGE: Uses Elliptic Curve Diffie-Hellman to share keys.
* SILENT REFRESH: Automated JWT session management via HttpOnly cookies.
* THE JANITOR: A backend background task that purges files and logs based on specific parameters.

-------------------------------------------------------------------------------
5. LOCAL SETUP INSTRUCTIONS
-------------------------------------------------------------------------------

A. BACKEND SETUP (/server)
1. Ensure Python 3.8+ is installed.
2. Create a virtual environment: python -m venv venv
3. Activate environment: source venv/bin/activate (--for Windows-- venv\Scripts\activate)
4. Install dependencies: pip install fastapi uvicorn sqlalchemy pyjwt webauthn
5. Start server (with hot-reloading): fastapi dev main.py (run this from the main.py directory)

B. FRONTEND SETUP (/client)
1. Ensure Node.js is installed.
2. Install dependencies: npm install
3. Start development server: npm run dev

-------------------------------------------------------------------------------
6. REPOSITORY STRUCTURE
-------------------------------------------------------------------------------
- main.py      : FastAPI entry point and WebAuthn logic.
- models.py    : Database schemas for Users, Files, and Transactions.
- database.py  : SQLite engine and session configuration.
- crypto.js    : Frontend cryptographic operations (AES/ECDH).
- api.js       : Axios configuration and token interceptors.
- App.jsx      : Main React component and state management.

-------------------------------------------------------------------------------
7. CONTACT / ATTRIBUTION
-------------------------------------------------------------------------------
Developed as a technical learning exercise.  
Version: 1.0.0 (Educational Prototype)