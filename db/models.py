# This handles the Users, the Files, and the Transactions connecting them

from sqlalchemy import Column, Integer, String, Float, ForeignKey, DateTime, UniqueConstraint, Boolean
from sqlalchemy.orm import declarative_base, relationship
import datetime

Base = declarative_base()

# 1. User Info
class User(Base):
    __tablename__ = 'users'
    id = Column(Integer, primary_key=True)
    username = Column(String, unique=True, nullable=False)
    # WebAuthn makes email and password optional/obsolete.

    # 1-to-Many Relationship: One user can have an iPhone, a PC, and an iPad.
    devices = relationship("Device", back_populates="user")
    uploaded_files = relationship("File", back_populates="uploader")

class Friend(Base):
    __tablename__ = 'friends'
    id = Column(Integer, primary_key=True, index=True)
    # The person who SENDs the friend request
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    # The person who RECEIVES the friend request
    friend_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    # The state of the relationship: 'pending', 'accepted', 'rejected', 'blocked'
    status = Column(String, default="pending", nullable=False)

    # This prevents User A from spamming User B with 100 friend requests.
    # It forces the combination of user_id and friend_id to be completely unique!
    __table_args__ = (
        UniqueConstraint('user_id', 'friend_id', name='_unique_friend_request_uc'),
    )

# 2. Device Information Table
class Device(Base):
    __tablename__ = 'devices'
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey('users.id'), nullable=False)

    # The User-Friendly Metadata
    device_name = Column(String, nullable=False)

    # --- 1. WEBAUTHN IDENTITY DATA ---
    credential_id = Column(String, unique=True, nullable=False)  # The unique ID of the passkey
    webauthn_public_key = Column(String, nullable=False)
    sign_count = Column(Integer, default=0)  # Cloning defense mechanism!

    # --- 2. E2EE CRYPTOGRAPHIC DATA ---
    # We store these so OTHER users can look them up and encrypt files FOR this device
    e2ee_ecdh_public_key = Column(String, nullable=False)
    e2ee_ecdsa_public_key = Column(String, nullable=False)

    user = relationship("User", back_populates="devices")

# 3. The Files Table (Metadata)
class File(Base):
    __tablename__ = 'files'
    id = Column(Integer, primary_key=True)
    uploader_id = Column(Integer, ForeignKey('users.id'), nullable=False)

    # The Encrypted Metadata (not to be confused with the actual encrypted file stored on disk!)
    encrypted_filename = Column(String, nullable=False)
    file_size_mb = Column(Float, nullable=False)
    storage_path = Column(String, nullable=False)

    # The Cryptographic Proofs
    file_nonce = Column(String, nullable=False)  # The 12-byte AES-GCM nonce (Base64 encoded)
    uploader_signature = Column(String, nullable=False)  # The ECDSA signature to prove who sent it

    upload_date = Column(DateTime, default=datetime.datetime.now)

    # ===============================================================
    expires_at = Column(DateTime, nullable=True)

    # If clean_up equals True, the Janitor will delete the file and the entry.
    clean_up = Column(Boolean, default=False, nullable=False)
    # ===============================================================

    uploader = relationship("User", back_populates="uploaded_files")
    transactions = relationship("Transaction", back_populates="file")

# 4. Transactions Table (Ledger)
class Transaction(Base):
    __tablename__ = 'transactions'
    id = Column(Integer, primary_key=True)
    file_id = Column(Integer, ForeignKey('files.id'), nullable=False)
    sender_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    receiver_id = Column(Integer, ForeignKey('users.id'), nullable=False)

    # 3. The Wrapped Key (The actual secret payload)
    # This is the AES file key, encrypted specifically for the receiver using ECDH
    wrapped_file_key = Column(String, nullable=False)

    # xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
    # Delete expires_at. Already exists in files table
    # 4. The 6-Hour Time Bomb
    expires_at = Column(DateTime, nullable=False)
    # xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

    status = Column(String, default="Pending")
    transfer_date = Column(DateTime, default=datetime.datetime.now)

    file = relationship("File", back_populates="transactions")
