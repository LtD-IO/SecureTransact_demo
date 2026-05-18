# Here lives the Engine
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

# 1. The Connection String
DATABASE_URL = "sqlite:///local_file_system.db"

# 2. Create the Engine
engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False},
    echo=True  # Keep this True to see the raw SQL in your terminal!
)

# 3. Create the SessionLocal class
# This is a "factory" that generates a new database workspace for every single web request.
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)