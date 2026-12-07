from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(
    title="Student Details API",
    description="A beginner-friendly REST API to look up student details by roll number.",
    version="1.0.0",
)


class Student(BaseModel):
    """Schema representing a student's academic record."""

    roll_no: int
    name: str
    department: str
    year: int
    cgpa: float


# In-memory dataset of 5 sample students keyed by roll_no
STUDENTS: dict[int, Student] = {
    101: Student(
        roll_no=101,
        name="Aarav Sharma",
        department="Computer Science",
        year=3,
        cgpa=8.9,
    ),
    102: Student(
        roll_no=102,
        name="Priya Nair",
        department="Electronics",
        year=2,
        cgpa=9.2,
    ),
    103: Student(
        roll_no=103,
        name="Rohan Verma",
        department="Mechanical",
        year=4,
        cgpa=8.1,
    ),
    104: Student(
        roll_no=104,
        name="Sneha Iyer",
        department="Information Technology",
        year=1,
        cgpa=9.4,
    ),
    105: Student(
        roll_no=105,
        name="Kabir Patel",
        department="Civil",
        year=3,
        cgpa=7.8,
    ),
}


@app.get("/", tags=["Health"])
def read_root() -> dict[str, str]:
    """Health/welcome endpoint confirming the server is running."""
    return {
        "status": "ok",
        "message": "Student Details API is running. Visit /docs for interactive API documentation.",
    }


@app.get("/students/{roll_no}", response_model=Student, tags=["Students"])
def get_student(roll_no: int) -> Student:
    """Return a student's details by their integer roll number."""
    student = STUDENTS.get(roll_no)
    if student is None:
        raise HTTPException(status_code=404, detail="Student not found")
    return student
