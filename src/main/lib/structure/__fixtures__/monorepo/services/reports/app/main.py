from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/reports/{report_id}")
def report(report_id: int):
    return {"id": report_id}
