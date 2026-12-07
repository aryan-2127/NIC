# Student Details FastAPI

A clean, beginner-friendly Python REST API built with **FastAPI** and **Uvicorn** that returns student details by roll number.

## Project Structure

- `main.py` — FastAPI application, `Student` Pydantic model, in-memory sample dataset, and API routes.
- `requirements.txt` — Required Python packages (`fastapi`, `uvicorn`).

## Setup & Installation

1. Open a terminal in the `student_Details_fast_api` directory.
2. Create and activate a virtual environment (recommended):

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```

3. Install the dependencies:

   ```powershell
   pip install -r requirements.txt
   ```

## Start the Server

Run Uvicorn from inside `student_Details_fast_api`:

```powershell
uvicorn main:app --reload
```

The server will start at `http://127.0.0.1:8000`.

## Testing the API

### 1. Interactive Swagger UI (`/docs`)

1. Open your browser and go to: `http://127.0.0.1:8000/docs`
2. Click **GET /** -> **Try it out** -> **Execute** to confirm the server is running (`200 OK`).
3. Click **GET /students/{roll_no}** -> **Try it out**:
   - Enter a valid roll number (`101` through `105`) and click **Execute** to see the `200 OK` JSON student record.
   - Enter a missing roll number (e.g., `999`) and click **Execute** to see the `404 Not Found` response with `{"detail": "Student not found"}`.

### 2. Sample Roll Numbers

| Roll No | Name | Department | Year | CGPA |
| --- | --- | --- | --- | --- |
| 101 | Aarav Sharma | Computer Science | 3 | 8.9 |
| 102 | Priya Nair | Electronics | 2 | 9.2 |
| 103 | Rohan Verma | Mechanical | 4 | 8.1 |
| 104 | Sneha Iyer | Information Technology | 1 | 9.4 |
| 105 | Kabir Patel | Civil | 3 | 7.8 |
