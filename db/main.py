# The FastAPI web server

from fastapi import FastAPI, Depends, HTTPException, File, UploadFile, Response, Cookie, status, BackgroundTasks, Form
from fastapi.responses import FileResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session
from sqlalchemy import or_
from pydantic import BaseModel
import os
import shutil
import asyncio
from contextlib import asynccontextmanager
import jwt
from jwt.exceptions import PyJWTError
from datetime import datetime, timedelta, timezone
import json

# Import the tools we built in the other files!
import models
from database import engine, SessionLocal

# Authentication libraries
from webauthn import generate_authentication_options, verify_authentication_response
from webauthn import generate_registration_options, verify_registration_response
from webauthn.helpers.structs import AuthenticatorSelectionCriteria, ResidentKeyRequirement, UserVerificationRequirement
from webauthn.helpers.options_to_json import options_to_json
import base64


# WebAuthn Configuration
RP_ID = "localhost" # Change to your actual domain (e.g., "my-secure-app.onrender.com") later!
RP_NAME = "SecureTransact"
ORIGIN = "http://localhost:5173" # Where the frontend lives during dev

# Temporary storage for challenges (In production, use Redis or a DB table)
challenge_store = {}

# JWT Configuration
# IN PRODUCTION: Load it from a .env file!
SECRET_KEY = "my-super-secret-dev-key-do-not-share"
ALGORITHM = "HS256"

# >>> Change Access & Refresh token expiration time <<<

ACCESS_TOKEN_EXPIRE_MINUTES = 15

REFRESH_TOKEN_EXPIRE_HOURS = 24

# This tells FastAPI to extract the token from the Authorization header.
# (The tokenUrl parameter helps the /docs Swagger UI know how to authenticate you!)
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/login/complete")
# Access JWToken for 15 minutes
def create_access_token(data: dict):
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
# Refresh JWToken for 1 day (24hours)
def create_refresh_token(data: dict):
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(hours=REFRESH_TOKEN_EXPIRE_HOURS)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


class RegisterBegin(BaseModel):
    username: str

class RegisterCompletePayload(BaseModel):
    attestation: dict  # The WebAuthn stuff
    public_key: str    # The new ECDH Public Key!

class LoginBegin(BaseModel):
    username: str

class ShareFilePayload(BaseModel):
    file_id: int
    username: str

# Create a dedicated folder for physical file storage
UPLOAD_DIR = "local_storage"
os.makedirs(UPLOAD_DIR, exist_ok=True)

# 1. Create the database tables (This replaces old Python script setup!)
models.Base.metadata.create_all(bind=engine)

# 2. Connect the Janitor to FastAPI and Initialize the FastAPI app
@asynccontextmanager
async def lifespan(app: FastAPI):
    # What happens when the server STARTS:
    janitor_task = asyncio.create_task(run_janitor())
    yield
    # What happens when the server STOPS:
    janitor_task.cancel()

# Attach the lifespan to your app!
app = FastAPI(lifespan=lifespan)

# --- THE BORDER PATROL EXCEPTION (CORS) ---
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"], # The exact URL of your Vite server
    allow_credentials=True, # MUST be True so our HttpOnly cookies work!
    allow_methods=["*"], # Allow GET, POST, PUT, DELETE
    allow_headers=["*"], # Allow all headers (like Authorization for our JWTs)
)


async def run_janitor():
    # The Throttled Background Sweeper
    print("🧹 The Janitor has clocked in.")

    while True:
        # 1. Go to sleep for 60 seconds so we don't hog the CPU
        await asyncio.sleep(60)

        # 2. Open a dedicated database connection just for the Janitor
        db = SessionLocal()
        try:
            now = datetime.now(timezone.utc)

            # 3. Find up to 50 files where clean_up is True OR the time has expired
            trash_files = db.query(models.File).filter(
                or_(
                    models.File.clean_up == True,
                    models.File.expires_at <= now
                )
            ).limit(50).all()

            if trash_files:
                print(f"🧹 Janitor found {len(trash_files)} files to destroy.")

                for f in trash_files:
                    # A. Destroy the physical file on the hard drive
                    try:
                        if os.path.exists(f.storage_path):
                            os.remove(f.storage_path)
                    except Exception as e:
                        print(f"⚠️ Janitor failed to delete physical file: {e}")

                    # B. Destroy all attached transactions first!
                    db.query(models.Transaction).filter(models.Transaction.file_id == f.id).delete()
                    # C. Destroy the database record
                    db.delete(f)

                # C. Commit the changes
                db.commit()
                print("🧹 Janitor finished a sweep.")

        except Exception as e:
            print(f"⚠️ Janitor encountered a database error: {e}")
        finally:
            print("🧹Janitor out baby")
            # Always close the DB connection so we don't cause a memory leak!
            db.close()


def finalize_download_ledger(transaction_id: int, file_id: int):
    # Runs AFTER the file finishes streaming to update the ledger safely.
    # 1. Open a fresh, independent database connection
    db = SessionLocal()
    try:
        # 2. Find the specific transaction
        transaction = db.query(models.Transaction).filter(models.Transaction.id == transaction_id).first()
        if not transaction:
            print(f"🙈 No transaction found with transaction_id = {transaction_id} and file_id = {file_id}")
            return

        # 3. Mark it completed
        transaction.status = "completed"
        db.commit()
        print(f"✅ Ledger updated: Transaction {transaction_id} completed.")

        # 4. THE ALL CLEAR CHECK
        remaining_pending = db.query(models.Transaction).filter(
            models.Transaction.file_id == file_id,
            models.Transaction.status == "pending"
        ).count()

        if remaining_pending == 0:
            file_record = db.query(models.File).filter(models.File.id == file_id).first()
            if file_record:
                file_record.clean_up = True
                db.commit()
                print(f"🔒 File {file_id} flagged for Janitor cleanup.")

    except Exception as e:
        print(f"⚠️ Failed to update ledger after download: {e}")
    finally:
        # Always close the background connection!
        db.close()

# ================= REMOVE =======================================================
@app.get("/")
def read_root():
    return {"message": "FastAPI is securely connected to React!"}
# ================================================================================


# 3. The Database Dependency (The "Session Factory" in action)
# This gives every single web request its own temporary database workspace.
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()  # Always close the connection when the request is done!


# 4. Pydantic Schema (The Bouncer)
# FastAPI uses Pydantic to strictly check incoming JSON data before it ever hits SQLAlchemy.
class UserCreate(BaseModel):
    username: str
    email: str

class KeyUpdatePayload(BaseModel):
    public_key: str

class TransactionCreate(BaseModel):
    receiver_id: int
    file_id: int

class FriendActionPayload(BaseModel):
    username: str

# Catch the token, decrypt it, check if it's expired, extract the username, and fetch the real user from the Turso
# database
def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    # Prepare the exact error we will throw if ANY step fails
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    try:
        # 1. Decode the token using our top-secret key
        # If the token is expired or tampered with, this will instantly crash and jump to the 'except' block!
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")

        if username is None:
            raise credentials_exception

    except PyJWTError:
        raise credentials_exception

    # 2. Verify the user actually exists in the database
    # (Just in case the token is valid, but we deleted the user account 5 minutes ago!)
    user = db.query(models.User).filter(models.User.username == username).first()
    if user is None:
        raise credentials_exception

    # 3. SUCCESS! Hand the fully-loaded User object to the endpoint.
    return user


def get_current_device(
        token: str = Depends(oauth2_scheme),
        db: Session = Depends(get_db)
):
    try:
        # Decode the token
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        device_id: int = payload.get("device_id")

        if device_id is None:
            raise HTTPException(status_code=401, detail="Token is missing device binding.")

    except PyJWTError:
        raise HTTPException(status_code=401, detail="Could not validate credentials.")

    # Fetch the exact hardware device from the database
    device = db.query(models.Device).filter(models.Device.id == device_id).first()
    if not device:
        raise HTTPException(status_code=401, detail="Device no longer recognized.")

    return device


# ================ FRIENDS =================
# What can we do without them :)
# ==========================================
@app.get("/friends/")
def get_friends(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    # 1. Find all accepted friendships where we are EITHER the sender or the receiver
    accepted_relations = db.query(models.Friend).filter(
        models.Friend.status == "accepted",
        or_(
            models.Friend.user_id == current_user.id,
            models.Friend.friend_id == current_user.id
        )
    ).all()

    # 3. If we have no friends yet, return an empty list
    if not accepted_relations:
        return {"friends": []}

    # 2. Sift through the rows to extract the IDs of the "other" person
    friend_ids = []
    for rel in accepted_relations:
        if rel.user_id == current_user.id:
            friend_ids.append(rel.friend_id) # We sent it, they are the friend
        else:
            friend_ids.append(rel.user_id)   # They sent it, they are the friend

    # 4. Using `.in_()` to fetch all the user profiles in a single, fast query
    friends = db.query(models.User).filter(models.User.id.in_(friend_ids)).all()

    # 5. Package it cleanly for React
    return {
        "friends": [{"username": f.username} for f in friends]
    }

@app.get("/friends/pending")
def get_pending_requests(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    pending_relations = db.query(models.Friend).filter(
        models.Friend.status == "pending",
        models.Friend.friend_id == current_user.id
    ).all()

    # THE GUARD CLAUSE
    if not pending_relations:
        return {"pending_requests": []}

    sender_ids = [rel.user_id for rel in pending_relations]
    senders = db.query(models.User).filter(models.User.id.in_(sender_ids)).all()

    return {"pending_requests": [{"username": s.username} for s in senders]}

@app.post("/friends/accept")
def accept_friend_request(
    payload: FriendActionPayload,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user) # <-- The Bouncer
):
    # 1. Find the user who supposedly sent us the request
    sender = db.query(models.User).filter(models.User.username == payload.username).first()
    if not sender:
        raise HTTPException(status_code=404, detail="User not found.")

    # 2. Find the exact pending request.
    # NOTICE: No "or_" here! We specifically check that THEY sent it (user_id)
    # and WE received it (friend_id).
    pending_request = db.query(models.Friend).filter(
        models.Friend.user_id == sender.id,
        models.Friend.friend_id == current_user.id,
        models.Friend.status == "pending"
    ).first()

    # 3. If the request doesn't exist, or they are trying to accept something
    # that is already accepted, rejected, or blocked, stop them.
    if not pending_request:
        raise HTTPException(
            status_code=400,
            detail=f"You do not have a pending friend request from {sender.username}."
        )

    # 4. The contract is signed! Update the status.
    pending_request.status = "accepted"
    db.commit()

    return {"message": f"You are now friends with {sender.username}!"}

@app.post("/friends/reject")
def reject_friend_request(
        payload: FriendActionPayload,
        db: Session = Depends(get_db),
        current_user: models.User = Depends(get_current_user)
):
    sender = db.query(models.User).filter(models.User.username == payload.username).first()
    if not sender:
        raise HTTPException(status_code=404, detail="User not found.")

    pending_request = db.query(models.Friend).filter(
        models.Friend.user_id == sender.id,
        models.Friend.friend_id == current_user.id,
        models.Friend.status == "pending"
    ).first()

    if not pending_request:
        raise HTTPException(status_code=400, detail="No pending friend request to reject.")

    # SWAP THE IDs! The current_user is now the owner of the "rejected" status.
    pending_request.user_id = current_user.id
    pending_request.friend_id = sender.id
    pending_request.status = "rejected"

    db.commit()

    return {"message": f"Friend request from {sender.username} rejected."}

@app.post("/friends/request")
def send_friend_request(
        payload: FriendActionPayload,
        db: Session = Depends(get_db),
        current_user: models.User = Depends(get_current_user)  # <-- The Bouncer
):
    # 1. Prevent self-requests
    # if current_user.username == payload.username:
    #     raise HTTPException(status_code=400, detail="You cannot send a friend request to yourself.")

    # 2. Check if the target user actually exists
    target_user = db.query(models.User).filter(models.User.username == payload.username).first()
    if not target_user:
        raise HTTPException(status_code=404, detail="User not found.")

    # 3. Check for ANY existing relationship (Direction A->B OR Direction B->A)
    existing_rel = db.query(models.Friend).filter(
        or_(
            (models.Friend.user_id == current_user.id) & (models.Friend.friend_id == target_user.id),
            (models.Friend.user_id == target_user.id) & (models.Friend.friend_id == current_user.id)
        )
    ).first()

    # If a row already exists between these two users, analyze the status
    if existing_rel:
        if existing_rel.status == "accepted":
            raise HTTPException(status_code=400, detail=f"You are already friends with {target_user.username}.")

        if existing_rel.status == "rejected":
            # Did WE reject THEM previously? (We are the owner of the rejection)
            if existing_rel.user_id == current_user.id:
                # We changed our mind! Overwrite our old rejection with a new request.
                existing_rel.status = "pending"
                db.commit()
                return {"message": f"Friend request sent to {target_user.username}!"}

            # Did THEY reject US?
            else:
                # THE GHOST PROTOCOL 👻
                # We return a standard success message so the frontend shows green,
                # but we completely ignore the request and do NOT update the database.
                # The sender is none the wiser.
                return {"message": f"Friend request sent to {target_user.username}!"}

        if existing_rel.status == "pending":
            # Did WE send it?
            if existing_rel.user_id == current_user.id:
                raise HTTPException(status_code=400, detail="You already sent a friend request to this user.")
            # Did THEY send it to us? -> AUTO ACCEPT MAGIC!
            else:
                existing_rel.status = "accepted"
                db.commit()
                return {"message": f"You and {target_user.username} are now friends!"}

        if existing_rel.status == "blocked":
            # Did WE block THEM previously? (We own the block)
            if existing_rel.user_id == current_user.id:
                # We are changing our mind! We overwrite the block with a new pending request.
                existing_rel.status = "pending"
                db.commit()
                return {"message": f"You unblocked {target_user.username}, friend request sent!"}

            # Did THEY block US?
            else:
                # THE GHOST PROTOCOL 👻 (Maximum Security)
                # We return a standard success message so the frontend shows green,
                # completely protecting the blocker's privacy. The database is untouched.
                return {"message": f"Friend request sent to {target_user.username}!"}

    # 4. If no relationship exists at all, create the new Pending request
    new_request = models.Friend(
        user_id=current_user.id,
        friend_id=target_user.id,
        status="pending"
    )

    db.add(new_request)
    db.commit()

    return {"message": f"Friend request sent to {target_user.username}!"}

@app.post("/friends/block")
def block_user(
    payload: FriendActionPayload,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    # 1. Prevent self-blocking (because that's just a philosophical dilemma)
    if current_user.username == payload.username:
        raise HTTPException(status_code=400, detail="You cannot block yourself.")

    # 2. Find the target user
    target_user = db.query(models.User).filter(models.User.username == payload.username).first()
    if not target_user:
        raise HTTPException(status_code=404, detail="User not found.")

    # 3. Find ANY existing relationship, regardless of who started it
    existing_rel = db.query(models.Friend).filter(
        or_(
            (models.Friend.user_id == current_user.id) & (models.Friend.friend_id == target_user.id),
            (models.Friend.user_id == target_user.id) & (models.Friend.friend_id == current_user.id)
        )
    ).first()

    if existing_rel:
        # 4a. A relationship exists!
        # We forcefully take ownership of the row (SWAP if necessary)
        # and crush the status down to "blocked".
        existing_rel.user_id = current_user.id
        existing_rel.friend_id = target_user.id
        existing_rel.status = "blocked"
    else:
        # 4b. No relationship exists yet!
        # We create a brand new pre-emptive block.
        new_block = models.Friend(
            user_id=current_user.id,
            friend_id=target_user.id,
            status="blocked"
        )
        db.add(new_block)

    db.commit()

    return {"message": f"You have blocked {target_user.username}."}

# ============================================================
# ===================== FRIENDS END ==========================
# ============================================================

# 7. The Secure File Upload Endpoint
@app.post("/files/upload/")
def upload_file(
        file: UploadFile = File(...),
        transactions: str = Form(...), # <-- Catches the JSON string from React!
        db: Session = Depends(get_db),
        current_user: models.User = Depends(get_current_user)
):
    print(f"Receiving file '{file.filename}' from {current_user.username}")

    # 1. Parse the JSON string back into a Python list
    try:
        transaction_ledger = json.loads(transactions)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid transaction format")

    # 2. Save physical file
    os.makedirs("local_storage", exist_ok=True)
    file_location = f"local_storage/{file.filename}"
    with open(file_location, "wb+") as file_object:
        shutil.copyfileobj(file.file, file_object)

    file_size_mb = round(os.path.getsize(file_location) / (1024 * 1024), 3)

    # 3. Save the File Metadata to SQLite
    new_file_record = models.File(
        uploader_id=current_user.id,
        encrypted_filename=file.filename,
        file_size_mb=file_size_mb,
        storage_path=file_location,
        file_nonce="Embedded in blob", # Updated note
        uploader_signature="Pending ECDSA",
        expires_at=datetime.now(timezone.utc) + timedelta(hours=6),
    )
    db.add(new_file_record)
    db.flush() # Flushes to generate the file ID without finalizing the commit yet

    # 4. Generate the Transactions!
    for entry in transaction_ledger:
        new_tx = models.Transaction(
            file_id=new_file_record.id,
            sender_id=current_user.id,
            receiver_id=entry["user_id"],
            wrapped_file_key=entry["wrapped_key"],
            status="pending",
            expires_at=datetime.now(timezone.utc) + timedelta(hours=6)
        )
        db.add(new_tx)

    # 5. Commit everything at once safely
    db.commit()

    return {
        "message": "File and transactions secured successfully!",
        "file_id": new_file_record.id
    }

@app.get("/files/download/{file_id}")
def download_file(
        file_id: int,
        background_tasks: BackgroundTasks,  # <-- Inject the background worker
        db: Session = Depends(get_db),
        current_user: models.User = Depends(get_current_user)
):
    # 1. Find the file
    file_record = db.query(models.File).filter(models.File.id == file_id).first()
    if not file_record:
        raise HTTPException(status_code=404, detail="File not found.")

    # 2. Check physical existence
    if not os.path.exists(file_record.storage_path):
        raise HTTPException(status_code=404, detail="Physical file is missing.")

    # 3. Authorization Checks
    # is_uploader = (file_record.uploader_id == current_user.id)


    transaction = db.query(models.Transaction).filter(
        models.Transaction.file_id == file_id,
        models.Transaction.receiver_id == current_user.id,
        models.Transaction.status == "pending"
    ).first()

    # THE SHIELD: If they have no transaction, or they already burned it, stop them.
    if not transaction:
        raise HTTPException(status_code=403, detail="File already downloaded.")

    # 4. Attach the Ledger Update to run AFTER the stream finishes
    background_tasks.add_task(finalize_download_ledger, transaction.id, file_id)

    # 5. Stream the file! (The background task waits for this to finish)
    return FileResponse(
        path=file_record.storage_path,
        filename=file_record.encrypted_filename,
        media_type='application/octet-stream'
    )

@app.get("/files/shared-with-me")
def get_shared_files(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    # The SQLAlchemy Join: Fetch the Transaction, the File, the Sender's profile, AND the Sender's Device Key!
    results = db.query(
        models.Transaction.id.label("transaction_id"),
        models.Transaction.wrapped_file_key,
        models.File.id.label("file_id"),
        models.File.encrypted_filename,
        models.File.file_size_mb,
        models.User.username.label("sender_username"),
        models.Device.e2ee_ecdh_public_key.label("sender_public_key")
    ).join(
        models.File, models.Transaction.file_id == models.File.id
    ).join(
        models.User, models.Transaction.sender_id == models.User.id
    ).join(
        models.Device, models.User.id == models.Device.user_id # Gets the sender's active device key!
    ).filter(
        models.Transaction.receiver_id == current_user.id,
        models.Transaction.status == "pending",
        models.File.clean_up == False
    ).all()

    if not results:
        return {"shared_files": []}

    inbox = []
    for row in results:
        inbox.append({
            "transaction_id": row.transaction_id,
            "file_id": row.file_id,
            "filename": row.encrypted_filename,
            "size_mb": row.file_size_mb,
            "sender": row.sender_username,
            "sender_public_key": row.sender_public_key,
            "wrapped_key": row.wrapped_file_key
        })

    return {"shared_files": inbox}

@app.get("/files/")
def get_my_files(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)  # <-- The Bouncer is guarding this too!
):
    # Query SQLite: Give me every file where the uploader_id matches the token's ID
    user_files = db.query(models.File).filter(models.File.uploader_id == current_user.id).all()

    # Package the database rows into a clean list of dictionaries for React
    files_list = []
    for f in user_files:
        files_list.append({
            "id": f.id,
            "filename": f.encrypted_filename,  # This is the raw filename!
            "size_mb": f.file_size_mb
        })

    return {"files": files_list}

@app.delete("/files/{file_id}")
def delete_file(
    file_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    # 1. Find the file and verify ownership
    file_record = db.query(models.File).filter(
        models.File.id == file_id,
        models.File.uploader_id == current_user.id
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found or you do not have permission to delete it.")

    # 2. The Integrity Sweep: Destroy all attached transactions first!
    db.query(models.Transaction).filter(models.Transaction.file_id == file_id).delete()

    # 3. Destroy the physical file on the hard drive
    try:
        if os.path.exists(file_record.storage_path):
            os.remove(file_record.storage_path)
    except Exception as e:
        print(f"⚠️ Failed to delete physical file during manual deletion: {e}")

    # 4. Destroy the database record
    db.delete(file_record)
    db.commit()

    return {"message": "File permanently destroyed."}

# ===================================================================
# ========================== DEPRECATED =============================
# ===================================================================
@app.post("/files/share")
def share_file(
        payload: ShareFilePayload,
        db: Session = Depends(get_db),
        current_user: models.User = Depends(get_current_user)
):
    # 1. The Bouncer handles the JWT token automatically.

    # 2. The Ownership Check
    file_record = db.query(models.File).filter(
        models.File.id == payload.file_id,
        models.File.uploader_id == current_user.id
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found or you do not have permission to share it.")

    # Find the target user
    target_user = db.query(models.User).filter(models.User.username == payload.username).first()
    if not target_user:
        raise HTTPException(status_code=404, detail="Target user not found.")

    if current_user.id != target_user.id:
        # 3. Are they friends?
        friendship = db.query(models.Friend).filter(
            models.Friend.status == "accepted",
            or_(
                (models.Friend.user_id == current_user.id) & (models.Friend.friend_id == target_user.id),
                (models.Friend.user_id == target_user.id) & (models.Friend.friend_id == current_user.id)
            )
        ).first()

        if not friendship:
            raise HTTPException(status_code=403, detail="You can only share files with users on your friends list.")

    # 4. The Ledger Idempotency Check: Prevent duplicate shares
    existing_tx = db.query(models.Transaction).filter(
        models.Transaction.file_id == payload.file_id,
        models.Transaction.receiver_id == target_user.id,
        models.Transaction.status == "pending"
    ).first()

    if existing_tx:
        # We don't throw an error, we gently let the frontend know it's already done!
        return {"message": f"This file is already pending for {target_user.username}."}

    # XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
    # Delete the expires_at entry
    # XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
    # 5. The Ledger Entry: Forge the transaction!
    new_transaction = models.Transaction(
        file_id=payload.file_id,
        sender_id=current_user.id,  # You initiated the share
        receiver_id=target_user.id,  # They are the recipient
        wrapped_file_key="dummy_key_for_now",  # We will update this when we connect the frontend
        expires_at=datetime.now(timezone.utc) + timedelta(hours=6),  # Moved to files table for the Janitor!
        status="pending"
    )
    # XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
    # XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX

    db.add(new_transaction)
    db.commit()

    return {"message": f"File successfully shared with {target_user.username}!"}
# ===================================================================
# ===================================================================
# ===================================================================


#****************************
#========== LOBBY ===========
#****************************

# Registration (Check Username and send options to sign)
@app.post("/register/begin")
def register_begin(request: RegisterBegin, db: Session = Depends(get_db)):
    # 1. Check if username is taken
    existing_user = db.query(models.User).filter(models.User.username == request.username).first()
    if existing_user:
        raise HTTPException(status_code=400, detail="Username already exists")

    # 2. Generate the WebAuthn Options (The Challenge)
    # We generate a random user ID for the Passkey to store internally
    user_id_bytes = os.urandom(32)

    options = generate_registration_options(
        rp_id=RP_ID,
        rp_name=RP_NAME,
        user_id=user_id_bytes,
        user_name=request.username,
        # Force the device to create a Discoverable Credential (Resident Key) for passwordless login
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.PREFERRED
        )
    )

    # 3. Temporarily save the challenge so we can verify it in step 2!
    challenge_store[request.username] = options.challenge

    # 4. Send the options back to the browser as JSON
    return json.loads(options_to_json(options))

# Registration (Signature Verification and save User data)
@app.post("/register/complete")
def register_complete(username: str, payload: RegisterCompletePayload, db: Session = Depends(get_db)):
    # 1. Retrieve the challenge we issued in step 1
    expected_challenge = challenge_store.get(username)
    if not expected_challenge:
        raise HTTPException(status_code=400, detail="Challenge expired or not found")

    try:
        # 2. The Verification Step!
        # This function checks the math, the origin, and the signatures automatically.
        verification = verify_registration_response(
            credential=payload.attestation,
            expected_challenge=expected_challenge,
            expected_origin=ORIGIN,
            expected_rp_id=RP_ID
        )

        # 3. If the math checks out, save the User and Device to the Database!
        new_user = models.User(username=username)
        db.add(new_user)
        db.commit()  # Save user first to get the ID
        db.refresh(new_user)

        # Extract the secure data from the verification object
        new_device = models.Device(
            user_id=new_user.id,
            device_name="Default Device",  # The frontend can send a real name later!
            credential_id=base64.b64encode(verification.credential_id).decode('utf-8'),
            webauthn_public_key=base64.b64encode(verification.credential_public_key).decode('utf-8'),
            sign_count=verification.sign_count,
            e2ee_ecdh_public_key=payload.public_key,
            e2ee_ecdsa_public_key="pending"
        )

        db.add(new_device)
        db.commit()

        # Clean up the used challenge
        del challenge_store[username]

        return {"message": "Registration successful!", "user_id": new_user.id}

    except Exception as e:
        print(f"WebAuthn Error: {e}")
        raise HTTPException(status_code=400, detail="Registration failed")

# Generate new one-time Challenge and send it
@app.post("/login/begin")
def login_begin(request: LoginBegin, db: Session = Depends(get_db)):
    # 1. Verify the user actually exists
    user = db.query(models.User).filter(models.User.username == request.username).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # 2. Generate the Login Options (The new Challenge)
    options = generate_authentication_options(
        rp_id=RP_ID,
        user_verification=UserVerificationRequirement.PREFERRED
    )

    # 3. Store the challenge temporarily
    challenge_store[request.username] = options.challenge

    # 4. Send it to the browser
    return json.loads(options_to_json(options))

# Login, Clone Defence, Bipolar JWT's
@app.post("/login/complete")
def login_complete(username: str, response_data: dict, response: Response, db: Session = Depends(get_db)):
    # 1. Grab the expected challenge
    expected_challenge = challenge_store.get(username)
    if not expected_challenge:
        raise HTTPException(status_code=400, detail="Challenge expired or not found")

    # 2. Find specific device (with Base64 URL-Safe Padding fix!)
    clean_incoming_id = response_data.get("id").rstrip("=")

    # 3. Find the user who is trying to log in
    user = db.query(models.User).filter(models.User.username == username).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # 4. Fetch all devices belonging to this specific user
    user_devices = db.query(models.Device).filter(models.Device.user_id == user.id).all()

    # 5. Loop through the devices and compare the IDs without the '=' padding and Base64URL converted
    device = None
    for d in user_devices:
        # Removing the equals sign at the end
        db_id_clean = d.credential_id.rstrip("=")
        # Converting standard Base64 (+ /) to Base64URL (- _)
        db_id_urlsafe = db_id_clean.replace("+", "-").replace("/", "_")

        if db_id_clean == clean_incoming_id or db_id_urlsafe == clean_incoming_id:
            device = d
            break

    if not device:
        raise HTTPException(status_code=404, detail="Device not recognized")

    try:
        # 3. The Cryptographic Verification!
        # We feed the library the signature from the browser AND the public key from our database.
        verification = verify_authentication_response(
            credential=response_data,
            expected_challenge=expected_challenge,
            expected_rp_id=RP_ID,
            expected_origin=ORIGIN,
            credential_public_key=base64.b64decode(device.webauthn_public_key),
            credential_current_sign_count=device.sign_count
        )

        # 4. The Clone Defense (Sign Count Check)
        # Remember: 0 is the Passkey exception for Apple/Google cloud-synced keys!
        if verification.new_sign_count > 0 and verification.new_sign_count <= device.sign_count:
            # QUARANTINE PROTOCOL TRIGGERED!
            print(f"SECURITY ALERT: Potential cloned authenticator for user {username}!")
            raise HTTPException(status_code=403, detail="Security error: Invalid sign count. Account locked.")

        # 5. Update the database with the new sign count
        device.sign_count = verification.new_sign_count
        db.commit()

        # Clean up the challenge
        del challenge_store[username]

        # ==========================================
        # THE JWT SESSION LOGIC
        # ==========================================

        # 1. Generate the Tokens
        token_payload = {"sub": user.username, "user_id": user.id, "device_id": device.id}
        access_token = create_access_token(data=token_payload)
        refresh_token = create_refresh_token(data=token_payload)

        # 2. Set the Refresh Token in a strictly locked-down Cookie
        response.set_cookie(
            key="refresh_token",
            value=refresh_token,
            httponly=True,  # JavaScript CANNOT read this cookie (Defeats XSS)
            secure=False,  # Set to True in production so it only sends over HTTPS!
            samesite="lax",  # Protects against CSRF attacks
            max_age=REFRESH_TOKEN_EXPIRE_HOURS * 60 * 60  # 24 hours in seconds
        )

        # 3. Return the Access Token in the raw JSON body
        return {
            "message": "Login successful!",
            "access_token": access_token,
            "token_type": "bearer",
            "user_id": user.id
        }

    except Exception as e:
        print(f"Login failed: {e}")
        raise HTTPException(status_code=400, detail="Authentication failed")

# Logout
@app.post("/logout")
def logout(response: Response):
    # Delete the HttpOnly cookie
    response.delete_cookie(
        key="refresh_token",
        httponly=True,
        secure=False,  # Set to True in production!
        samesite="lax"
    )
    return {"message": "Successfully logged out."}

# Update browser/device specific public keys
@app.post("/device/keys/update")
def update_device_keys(
    payload: KeyUpdatePayload,
    db: Session = Depends(get_db),
    current_device: models.Device = Depends(get_current_device)
):
    current_device.e2ee_ecdh_public_key = payload.public_key
    db.commit()
    return {"message": "Cryptographic keys synchronized for this device."}

@app.post("/refresh")
def refresh_session(
        refresh_token: str = Cookie(None),  # Tell FastAPI to hunt for a cookie named "refresh_token"
        db: Session = Depends(get_db)
):
    # 1. Did the browser even send the cookie?
    if not refresh_token:
        raise HTTPException(status_code=401, detail="No refresh token found. Please log in again.")

    try:
        # 2. Decode the Refresh Token
        # If it has been more than 24 hours, this will crash and kick them out!
        payload = jwt.decode(refresh_token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")

        if username is None:
            raise HTTPException(status_code=401, detail="Invalid token payload.")

    except PyJWTError:
        # The refresh token is expired or tampered with
        raise HTTPException(status_code=401, detail="Refresh token expired. Please log in again.")

    # 3. Verify the user STILL exists in the database
    # (If an admin deleted their account yesterday, we shouldn't give them a new token today!)
    user = db.query(models.User).filter(models.User.username == username).first()
    if not user:
        raise HTTPException(status_code=401, detail="User account no longer exists.")

    # 4. SUCCESS! Generate a brand new 15-minute Access Token
    new_token_payload = {"sub": user.username, "user_id": user.id, "device_id": payload.get("device_id")}
    new_access_token = create_access_token(data=new_token_payload)

    return {
        "message": "Session refreshed successfully!",
        "access_token": new_access_token,
        "token_type": "bearer",
        "username": user.username
    }


@app.get("/users/me")
def read_users_me(
    current_user: models.User = Depends(get_current_user),
    current_device: models.Device = Depends(get_current_device)
):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "e2ee_ecdh_public_key": current_device.e2ee_ecdh_public_key
    }

#****************************
#======== END LOBBY =========
#****************************