// src/crypto.js

// --- 1. INDEXEDDB HELPER ---
// A tiny wrapper to turn the clunky IndexedDB into clean, modern Promises
const savePrivateKey = async (privateKey) => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("VaultE2EE", 2);

    // If the database doesn't exist yet, create a "keys" table
    request.onupgradeneeded = (e) => {
      e.target.result.createObjectStore("keys");
    };

    request.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction("keys", "readwrite");

      // Store the un-extractable CryptoKey object safely!
      tx.objectStore("keys").put(privateKey, "ecdh_private_key");

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
};

// --- 2. Private Key saved in INDEXEDDB (True/False) ---
export const checkPrivateKeyExists = async () => {
  return new Promise((resolve) => {
    const request = indexedDB.open("VaultE2EE", 2);

    // We must build the table even if we are just looking,
    // otherwise it creates an empty database!
    request.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("keys")) {
        db.createObjectStore("keys");
      }
    };

    request.onsuccess = (e) => {
      const db = e.target.result;

      // If the 'keys' table doesn't even exist, we definitely don't have a key!
      if (!db.objectStoreNames.contains("keys")) {
        resolve(false);
        return;
      }

      const tx = db.transaction("keys", "readonly");
      const getReq = tx.objectStore("keys").get("ecdh_private_key");

      getReq.onsuccess = () => {
        // Returns true if the key is there, false if it is undefined
        resolve(!!getReq.result);
      };
      getReq.onerror = () => resolve(false);
    };

    request.onerror = () => resolve(false);
  });
};

// --- 3. THE GENERATOR ---
export const generateAndStoreVaultKeys = async () => {
  console.log("🔐 Generating Elliptic Curve Key Pair...");

  // Generate the ECDH Key Pair using the P-256 curve
  const keyPair = await window.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false, // CRITICAL: The private key cannot be extracted or stolen!
    ["deriveKey", "deriveBits"]
  );

  // 1. Bury the Private Key locally in the browser's IndexedDB
  await savePrivateKey(keyPair.privateKey);
  console.log("🤫 Private Key safely buried in IndexedDB.");

  // 2. Export the Public Key so we can send it to the Python server
  // We export it as a JWK (JSON Web Key) because it's easy to send via HTTP
  const exportedPublicKey = await window.crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey
  );

  // Return it as a stringified JSON object for FastAPI!
  return JSON.stringify(exportedPublicKey);
};

// --- 4. THE UPLOAD SCRAMBLER (AES-GCM) ---
export const encryptFile = async (file) => {
  console.log("Scrambling file...");

  // 1. Generate a single-use 256-bit AES-GCM Key
  const fileKey = await window.crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );

  // 2. Generate a random 12-byte Initialization Vector (IV)
  const iv = window.crypto.getRandomValues(new Uint8Array(12));

  // 3. Read the physical file into browser memory
  const arrayBuffer = await file.arrayBuffer();

  // 4. Scramble the bytes!
  const encryptedBuffer = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv },
    fileKey,
    arrayBuffer
  );

  // 5. The Magic Trick: Prepend the IV to the front of the file!
  const encryptedBlob = new Blob([iv, encryptedBuffer], { type: 'application/octet-stream' });

  return {
    encryptedBlob: encryptedBlob,
    fileKey: fileKey
  };
};

// --- 5. GET PRIVATE KEY FROM INDEXEDDB ---
export const getPrivateKey = async () => {
  return new Promise((resolve, reject) => {
    // We are on version 3 now!
    const request = indexedDB.open("VaultE2EE", 3);
    request.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction("keys", "readonly");
      const getReq = tx.objectStore("keys").get("ecdh_private_key");
      getReq.onsuccess = () => resolve(getReq.result);
      getReq.onerror = () => reject("Private key not found");
    };
    request.onerror = () => reject(request.error);
  });
};


// --- 6. IMPORT A PUBLIC KEY FROM THE SERVER ---
// The server sends us strings. The Crypto API needs 'CryptoKey' objects.
export const importPublicKey = async (jwkString) => {
  const jwk = JSON.parse(jwkString);
  return await window.crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [] // Public keys don't have operations in ECDH deriveKey, so this is empty!
  );
};


// --- 7. THE MASTER WRAPPER (ECDH -> AES-KW) ---
export const wrapFileKey = async (fileKeyToWrap, myPrivateKey, targetPublicKey) => {
  // Step A: The Mathematical Handshake
  // We mash your Private Key and the target's Public Key together to create a Shared Secret.
  // We tell the engine to format this secret specifically as an "AES-KW" (Key Wrap) key.
  const sharedSecretWrappingKey = await window.crypto.subtle.deriveKey(
    {
      name: "ECDH",
      public: targetPublicKey,
    },
    myPrivateKey,
    {
      name: "AES-KW",
      length: 256,
    },
    false, // The shared secret itself shouldn't be extractable
    ["wrapKey"]
  );

  // Step B: The Lock
  // Use the new Shared Secret to physically lock the AES File Key
  const wrappedKeyBuffer = await window.crypto.subtle.wrapKey(
    "raw",
    fileKeyToWrap,
    sharedSecretWrappingKey,
    { name: "AES-KW" }
  );

  // Step C: The Export
  // Convert the raw binary buffer into a Base64 string so we can send it in a JSON payload to Python
  const base64WrappedKey = btoa(String.fromCharCode(...new Uint8Array(wrappedKeyBuffer)));
  return base64WrappedKey;
};

// --- 8. REVERSE ECDH (UNWRAP THE AES KEY) ---
export const unwrapFileKey = async (base64WrappedKey, myPrivateKey, senderPublicKey) => {
  // Convert Base64 back to binary buffer
  const binaryString = atob(base64WrappedKey);
  const wrappedKeyBuffer = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    wrappedKeyBuffer[i] = binaryString.charCodeAt(i);
  }

  // Recreate the Shared Secret
  const sharedSecretUnwrappingKey = await window.crypto.subtle.deriveKey(
    { name: "ECDH", public: senderPublicKey },
    myPrivateKey,
    { name: "AES-KW", length: 256 },
    false,
    ["unwrapKey"]
  );

  // Unlock the AES Key
  return await window.crypto.subtle.unwrapKey(
    "raw",
    wrappedKeyBuffer,
    sharedSecretUnwrappingKey,
    { name: "AES-KW" },
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
};

// --- 9. THE DESCRAMBLER (AES-GCM) ---
export const decryptFile = async (encryptedBlob, unlockedFileKey) => {
  const arrayBuffer = await encryptedBlob.arrayBuffer();

  // Slice the 12-byte IV off the front
  const iv = arrayBuffer.slice(0, 12);
  const ciphertext = arrayBuffer.slice(12);

  // Unscramble the payload
  const decryptedBuffer = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv },
    unlockedFileKey,
    ciphertext
  );

  return new Blob([decryptedBuffer]);
};